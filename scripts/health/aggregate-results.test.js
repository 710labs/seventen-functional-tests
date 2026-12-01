const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { aggregate, toMarkdown, toSlack } = require('./aggregate-results')
const { manifest } = require('./result-utils')

function createDirectory() {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'daily-system-health-'))
}

function writeCheck(directory, check, status = 'passed') {
	fs.writeFileSync(
		path.join(directory, `${check.id}.json`),
		JSON.stringify({
			id: check.id,
			label: check.label,
			group: check.group,
			status,
			counts: { passed: status === 'passed' ? 1 : 0, failed: status === 'failed' ? 1 : 0, flaky: status === 'flaky' ? 1 : 0, skipped: 0 },
			failureSummary: status === 'passed' ? [] : [`Synthetic ${status}`],
			reportUrl: `https://example.com/${check.id}`,
		}),
	)
}

test('manifest defines the 24 required checks with unique IDs', () => {
	assert.equal(manifest.checks.length, 24)
	assert.equal(new Set(manifest.checks.map(check => check.id)).size, 24)
})

test('aggregate passes only when every expected check reports passed', () => {
	const directory = createDirectory()
	manifest.checks.forEach(check => writeCheck(directory, check))
	const summary = aggregate(directory)
	assert.equal(summary.status, 'passed')
	assert.equal(summary.totals.passed, 24)
	assert.match(toMarkdown(summary), /24\/24 passed/)
	assert.match(toSlack(summary).blocks[0].text.text, /24\/24 passed/)
})

test('aggregate treats a missing result as a failure', () => {
	const directory = createDirectory()
	manifest.checks.slice(0, -1).forEach(check => writeCheck(directory, check))
	const summary = aggregate(directory)
	assert.equal(summary.status, 'failed')
	assert.equal(summary.results.at(-1).status, 'missing')
	assert.match(summary.results.at(-1).failureSummary[0], /did not produce/)
})

test('inventory-skipped production checks are not failures and Slack explains the missing stock', () => {
	const directory = createDirectory()
	try {
		manifest.checks.forEach(check => writeCheck(directory, check))
		const check = manifest.checks.find(check => check.id === 'list-prod-ca')
		const file = path.join(directory, `${check.id}.json`)
		const stock = { ...JSON.parse(fs.readFileSync(file)), status: 'skipped',
			counts: { passed: 0, failed: 0, skipped: 2, inventorySkipped: 2 },
			skipSummary: 'PRIVATE_SKIP_CANARY', failureSummary: [] }
		fs.writeFileSync(file, JSON.stringify(stock))
		const summary = aggregate(directory)
		assert.equal(summary.status, 'passed')
		assert.equal(summary.totals.skipped, 1)
		assert.match(toMarkdown(summary), /0 failed\/missing · 1 skipped/)
		const slack = JSON.stringify(toSlack(summary))
		assert.match(slack, /There were no products in stock on the page/)
		assert.match(slack, /List \/ Prod \/ CA: 2 skipped/)
		assert.doesNotMatch(slack, /PRIVATE_SKIP_CANARY/)
		stock.status = 'failed'; stock.counts.failed = 1
		fs.writeFileSync(file, JSON.stringify(stock))
		assert.equal(aggregate(directory).status, 'failed')
	} finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('daily health includes all eight batch rows in one digest and fails an unsuccessful or missing generator', t => {
	const { createBatch } = require('../../support/live-order-generator/batch.cjs')
	const { targets } = require('../../support/live-order-generator/targets.cjs')
	const { orderProfiles, customerName } = require('../../support/live-order-generator/profiles.cjs')
	const { summarize } = require('../live-order-generator/summarize.cjs')
	const { buildResult } = require('./write-order-generator-result')
	const { writeResult, getCheck } = require('./result-utils')
	const directory = createDirectory()
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
	const ordersDirectory = path.join(directory, 'orders')
	const healthDirectory = path.join(directory, 'health')
	fs.mkdirSync(healthDirectory)
	const { batchId } = createBatch(ordersDirectory)
	let id = 78041
	for (const target of targets) for (const profile of orderProfiles) {
		fs.writeFileSync(path.join(ordersDirectory, `${target.pos}-${profile.sequence}.json`), JSON.stringify({
			...target, batchId, sequence: profile.sequence, userType: profile.userType,
			customerName: customerName(target.pos, profile, batchId), medicalProfileVerified: profile.userType === 'med',
			status: 'verified', phase: 'verification', orderId: String(id++), externalId: `pos-${id}`,
		}))
	}
	manifest.checks.forEach(check => writeCheck(healthDirectory, check))
	const check = getCheck('live-stage-order-generator')
	const file = path.join(healthDirectory, `${check.id}.json`)
	writeResult(check, buildResult(summarize(ordersDirectory)), file)
	const summary = aggregate(healthDirectory)
	assert.equal(summary.status, 'passed')
	const slack = toSlack(summary)
	const serialized = JSON.stringify(slack)
	assert.equal(slack.blocks.filter(block => block.type === 'header').length, 1)
	assert.match(slack.blocks.find(block => block.type === 'header').text.text, /Daily System Health/)
	assert.equal(slack.blocks.filter(block => block.text?.text === '*LIVE STAGE POS ORDER BATCH*').length, 1)
	assert.match(serialized, new RegExp(`Batch .${batchId}.`))
	assert.match(serialized, /8 requested • 8 created • 8 POS verified/)
	for (let orderId = 78041; orderId < 78049; orderId++) {
		assert.match(serialized, new RegExp(`post=${orderId}&action=edit`))
		assert.match(toMarkdown(summary), new RegExp(`post=${orderId}&action=edit`))
	}
	assert.equal(slack.unfurl_links, false)
	// Identical Woo IDs on different sites remain separate, correctly linked rows.
	const devCheck = getCheck('live-dev-order-generator')
	const devBatch = { ...summarize(ordersDirectory), environment: 'live-dev', batchId: 'DEVB01',
		orders: summarize(ordersDirectory).orders.map(order => ({ ...order, batchId: 'DEVB01',
			adminUrl: order.adminUrl.replace('live-stage.', 'live-dev.') })) }
	writeResult(devCheck, buildResult(devBatch), path.join(healthDirectory, `${devCheck.id}.json`))
	const combined = toSlack(aggregate(healthDirectory))
	assert.equal(combined.blocks.filter(block => block.type === 'header').length, 1)
	assert.equal(combined.blocks.filter(block => block.text?.text === '*LIVE DEV POS ORDER BATCH*').length, 1)
	assert.equal(combined.blocks.filter(block => block.text?.text === '*LIVE STAGE POS ORDER BATCH*').length, 1)
	for (let orderId = 78041; orderId < 78049; orderId++) {
		for (const environment of ['live-dev', 'live-stage']) {
			assert.ok(JSON.stringify(combined).includes(`https://${environment}.710labs.com/wp-admin/post.php?post=${orderId}&action=edit`))
		}
	}
	assert.ok(combined.blocks.length <= 50)
	writeResult(check, buildResult(summarize(ordersDirectory), 'failure'), file)
	assert.equal(aggregate(healthDirectory).status, 'failed')
	fs.unlinkSync(file)
	assert.equal(aggregate(healthDirectory).status, 'failed')
	assert.equal(aggregate(healthDirectory).results.find(result => result.id === check.id).status, 'missing')
	writeResult(check, buildResult(summarize(ordersDirectory)), file)
	fs.unlinkSync(path.join(healthDirectory, `${devCheck.id}.json`))
	assert.equal(aggregate(healthDirectory).status, 'failed')
	assert.equal(aggregate(healthDirectory).results.find(result => result.id === devCheck.id).status, 'missing')
})

test('QueueIt is visible as deferred, excluded from failures, and never hides a real failure', () => {
	const directory = createDirectory()
	try {
		manifest.checks.forEach(check => writeCheck(directory, check, check.id.startsWith('list-prod-') ? 'queued' : 'passed'))
		const summary = aggregate(directory)
		assert.equal(summary.status, 'queued')
		assert.equal(summary.totals.queued, 4)
		assert.equal(summary.totals.passed, 20)
		assert.match(toMarkdown(summary), /0 failed\/missing · 4 QueueIt deferred/)
		const slack = JSON.stringify(toSlack(summary))
		assert.match(slack, /⏳ Daily System Health/)
		assert.match(slack, /QueueIt active — checks deferred/)
		assert.match(slack, /CA\s+\| ✅\s+\| ✅\s+\| ⏳/)
		writeCheck(directory, manifest.checks[0], 'failed')
		const mixed = aggregate(directory)
		assert.equal(mixed.status, 'failed')
		assert.match(JSON.stringify(toSlack(mixed)), /1 failed\/missing · 4 QueueIt deferred/)
		fs.unlinkSync(path.join(directory, `${manifest.checks[1].id}.json`))
		assert.equal(aggregate(directory).status, 'failed')
	} finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('aggregate treats a retry-recovered flaky result as passed', () => {
	const directory = createDirectory()
	manifest.checks.forEach((check, index) => writeCheck(directory, check, index === 0 ? 'flaky' : 'passed'))
	const summary = aggregate(directory)
	assert.equal(summary.status, 'passed')
	assert.equal(summary.totals.passed, 24)
	assert.equal(summary.totals.flaky, undefined)
	assert.equal(summary.results[0].status, 'passed')
	assert.equal(summary.results[0].counts.passed, 1)
	assert.equal(summary.results[0].counts.flaky, 0)
	assert.match(toMarkdown(summary), /^# 🟢 Daily System Health/)
	assert.doesNotMatch(toMarkdown(summary), /flaky/i)
	assert.match(toSlack(summary).blocks[0].text.text, /^🟢 Daily System Health/)
	assert.doesNotMatch(JSON.stringify(toSlack(summary)), /flaky/i)
})

test('aggregate rejects an invalid status rather than treating it as healthy', () => {
	const directory = createDirectory()
	manifest.checks.forEach((check, index) => writeCheck(directory, check, index === 0 ? 'banana' : 'passed'))
	const summary = aggregate(directory)
	assert.equal(summary.status, 'failed')
	assert.equal(summary.results[0].status, 'unknown')
})

test('Slack diagnostic summary uses fixed codes and never raw failure text', () => {
	const directory = createDirectory()
	manifest.checks.forEach(check => writeCheck(directory, check))
	const check = manifest.checks.find(check => check.id === 'live-dev-storefront')
	fs.writeFileSync(path.join(directory, `${check.id}.json`), JSON.stringify({
		id: check.id, status: 'failed', failureSummary: ['SECRET_CANARY'],
		diagnostics: [
			{ category: 'google-maps-referrer-denied', phase: 'address-entry', message: 'SECRET_CANARY' },
			{ category: 'SECRET_CANARY', phase: 'SECRET_CANARY' },
		],
	}))
	const body = JSON.stringify(toSlack(aggregate(directory)))
	assert.match(body, /Live \/ Dev \/ Storefront: google-maps-referrer-denied \(address-entry\)/)
	assert.match(body, /test-error \(test\)/)
	assert.doesNotMatch(body, /SECRET_CANARY/)
})

test('Slack lays out linked failures in two-column fields without duplicate report lists', () => {
	const directory = createDirectory()
	try {
		manifest.checks.forEach((check, index) => writeCheck(directory, check, index < 9 ? 'failed' : 'passed'))
		const summary = aggregate(directory)
		const reportUrl = id => `https://test-reports.s3.us-east-1.amazonaws.com/run-124/${id}/index.html`
		summary.results.forEach(result => {
			result.reportUrl = reportUrl(result.id)
			result.hostedReport = { status: 'complete', url: result.reportUrl }
			result.diagnostics = [{ category: 'timeout', phase: 'test' }]
		})
		// Keep links for failures without diagnostics and for older result metadata.
		summary.results[1].diagnostics = []
		delete summary.results[1].hostedReport
		// A failure with no usable report must remain visible as plain text.
		summary.results[2].reportUrl = null
		summary.results[2].hostedReport = { status: 'incomplete', url: 'javascript:alert(1)' }
		const payload = toSlack(summary)
		const sections = payload.blocks.filter(block => block.fields)
		assert.equal(sections.length, 1)
		assert.equal(sections[0].fields.length, 9)
		const fields = sections[0].fields
		assert.equal(fields[0].text, `<${reportUrl(summary.results[0].id)}|${summary.results[0].label}>: timeout (test)`)
		assert.equal(fields[1].text, `<${reportUrl(summary.results[1].id)}|${summary.results[1].label}>: failed`)
		assert.equal(fields[2].text, `${summary.results[2].label}: timeout (test), hosted report upload incomplete`)
		assert.equal(fields[8].text, `<${reportUrl(summary.results[8].id)}|${summary.results[8].label}>: timeout (test)`)
		assert.equal(payload.blocks.filter(block => block.text?.text === '*Failure categories*').length, 1)
		assert.doesNotMatch(JSON.stringify(payload), /Playwright reports|javascript:|Synthetic failed/)
		assert.ok(!JSON.stringify(payload).includes(reportUrl(summary.results[9].id)))

		// Larger failure sets must retain every link and respect Slack's field limit.
		summary.results.forEach(result => { result.status = 'failed' })
		const expanded = toSlack(summary).blocks
		assert.deepEqual(expanded.filter(block => block.fields).map(block => block.fields.length), [10, 10, 4])
		assert.equal(expanded.filter(block => block.text?.text === '*Failure categories*').length, 1)
		summary.results.forEach(result => { result.status = 'passed' })
		assert.equal(toSlack(summary).blocks.filter(block => block.fields).length, 0)
	} finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('Slack uses standard blocks with manifest-driven status tables and no individual failure names', () => {
	const directory = createDirectory()
	const failedIds = new Set([
		'list-dev-ca',
		'list-dev-mi',
		'list-dev-co',
		'list-dev-nj',
		'list-prod-mi',
		'live-dev-storefront',
		'live-dev-pos-last-10',
		'live-stage-storefront',
		'live-prod-storefront',
		'concierge-dev',
	])
	manifest.checks.forEach(check => writeCheck(directory, check, failedIds.has(check.id) ? 'failed' : 'passed'))
	const summary = aggregate(directory)
	summary.runUrl = 'https://github.com/710labs/seventen-functional-tests/actions/runs/124'
	const payload = toSlack(summary)
	const serialized = JSON.stringify(payload)
	const listHeadingIndex = payload.blocks.findIndex(block => block.text?.text === '*LIST*')
	const liveHeadingIndex = payload.blocks.findIndex(block => block.text?.text === '*LIVE*')
	const liveTableIndex = liveHeadingIndex + 1
	const conciergeStoresHeadingIndex = payload.blocks.findIndex(block => block.text?.text.includes('CONCIERGE STORES'))
	const listTable = payload.blocks[listHeadingIndex + 1].text.text
	const liveTable = payload.blocks[liveHeadingIndex + 1].text.text
	const miscAppsTable = payload.blocks[conciergeStoresHeadingIndex + 1].text.text
	const actions = payload.blocks.find(block => block.type === 'actions')

	assert.doesNotMatch(serialized, /"type":"table"/)
	assert.doesNotMatch(serialized, /"raw_text"/)
	assert.match(listTable, /\| State \| Dev \| Stage \| Prod \|/)
	assert.match(listTable, /\| CA\s+\| ❌\s+\| ✅\s+\| ✅\s+\|/)
	assert.match(listTable, /\| MI\s+\| ❌\s+\| ✅\s+\| ❌\s+\|/)
	assert.match(liveTable, /\| Environment \| Storefront \| POS Verification \| POS Last 10 Orders \| POS Order Generator \|/)
	assert.match(liveTable, /\| Dev\s+\| ❌\s+\| ✅\s+\| ❌\s+\|/)
	assert.match(liveTable, /\| Stage\s+\| ❌\s+\| ✅\s+\| ✅\s+\|/)
	assert.match(liveTable, /\| Prod\s+\| ❌\s+\| —\s+\| —\s+\|/)
	assert.equal(payload.blocks[liveHeadingIndex + 1].type, 'section')
	assert.equal(conciergeStoresHeadingIndex, liveTableIndex + 2)
	assert.match(miscAppsTable, /\| Application \| Environment \| Status \|/)
	assert.match(miscAppsTable, /\| Concierge\s+\| Dev\s+\| ❌\s+\|/)
	assert.match(miscAppsTable, /\| Concierge\s+\| Prod\s+\| ✅\s+\|/)
	assert.match(miscAppsTable, /\| Employee\s+\| Prod\s+\| ✅\s+\|/)
	assert.doesNotMatch(serialized, /Synthetic failed/)
	assert.doesNotMatch(serialized, /details/)
	assert.equal(actions.elements[0].text.text, 'Open GitHub Action')
	assert.equal(actions.elements[0].url, summary.runUrl)
	assert.equal(actions.elements[1].text.text, 'Open First Failed Report')
})
