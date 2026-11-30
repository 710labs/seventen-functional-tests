const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createBatch } = require('../../support/live-order-generator/batch.cjs')
const { getEnvironment, resultDirectory, selectTargets } = require('../../support/live-order-generator/targets.cjs')

function runGenerator({ environment = getEnvironment(), directory = resultDirectory(environment), args = [], spawn = spawnSync } = {}) {
	selectTargets(process.env.LIVE_ORDER_POS || 'all', environment)
	const batch = createBatch(directory, environment.id)
	console.log(`${environment.label} order batch: ${batch.batchId}`)
	const options = { stdio: 'inherit', env: { ...process.env, LIVE_ORDER_BATCH_ID: batch.batchId,
		LIVE_ORDER_ENV: environment.id, LIVE_ORDER_RESULT_DIRECTORY: directory } }
	const child = spawn(process.execPath, [
		path.resolve(__dirname, '../run-public-playwright.js'),
		`--config=${path.resolve(__dirname, '../../configs/live-order-generator.config.ts')}`,
		...args,
	], options)
	// Always check captured IDs, including when a later Playwright checkout failed.
	const verification = spawn(process.execPath, [path.resolve(__dirname, 'verify-orders.cjs')], options)
	const exitStatus = result => result.status === 0 && !result.signal && !result.error ? 0 : result.status || 1
	return exitStatus(child) || exitStatus(verification)
}

if (require.main === module) {
	require('dotenv').config()
	try { process.exitCode = runGenerator({ args: process.argv.slice(2) }) }
	catch {
		console.error('Unable to initialize a fresh Live order batch. Check the environment and sandbox target configuration, and archive any existing batch evidence before retrying.')
		process.exitCode = 1
	}
}

module.exports = { runGenerator }
