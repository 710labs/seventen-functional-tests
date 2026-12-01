// These workflows use two-space job keys and a single production test job.
// Validate dependency identity, not just whether their YAML parses successfully.
function validateProductionWorkflow(source) {
	const marker = /^jobs:\s*$/m.exec(source)
	if (!marker) return ['Missing jobs block']
	const sections = source.slice(marker.index + marker[0].length).split(/^  ([\w-]+):\s*$/m)
	const jobs = new Map()
	for (let index = 1; index < sections.length; index += 2) jobs.set(sections[index], sections[index + 1])
	const testJobs = [...jobs].filter(([, body]) => /run: npm run smoke:test:prod:[a-z]+/.test(body))
	if (testJobs.length !== 1) return ['Expected one production test job']
	const [testJob, testBody] = testJobs[0]
	const cleanup = jobs.get('cleanup')
	if (!cleanup) return ['Missing production order cleanup job']
	const errors = []
	const dependency = /^    needs:\s*([\w-]+)\s*$/m.exec(cleanup)?.[1]
	if (dependency !== testJob) errors.push('Cleanup must depend on the actual production test job')
	const references = [...cleanup.matchAll(/\bneeds\.([\w-]+)\.outputs\.order_ids_json/g)]
	if (!references.length || references.some(match => match[1] !== testJob || !jobs.has(match[1]))) {
		errors.push('Cleanup order-ID outputs must come from the actual production test job')
	}
	if (!/order_ids_json:\s*\$\{\{ steps\.extract\.outputs\.order_ids_json \}\}/.test(testBody)) errors.push('Production test job must expose collected order IDs')
	if (!testBody.includes('run: node scripts/health/collect-order-ids.js')) errors.push('Production test job must collect all recorded order IDs')
	if (!cleanup.includes('always()') || !cleanup.includes('fail-fast: false')) errors.push('Cleanup must run after failures and attempt every recorded order')
	return errors
}

module.exports = { validateProductionWorkflow }
