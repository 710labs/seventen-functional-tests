const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildResult } = require('./write-order-generator-result')
const { summarize } = require('../live-order-generator/summarize.cjs')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

test('order generator health passes only when both the complete batch and workflow pass', () => {
	const batch = { status: 'passed', orders: Array.from({ length: 8 }, () => ({ status: 'verified' })) }
	assert.equal(buildResult(batch).status, 'passed')
	assert.equal(buildResult(batch).counts.passed, 8)
	for (const jobStatus of ['failure', 'cancelled', 'skipped']) {
		const result = buildResult(batch, jobStatus)
		assert.equal(result.status, 'failed')
		assert.equal(result.failureSummary.length, 1)
	}
	assert.equal(buildResult({ ...batch, status: 'failed' }).status, 'failed')
})

test('missing setup and partially created batches stay failed with all eight slots visible', () => {
	const batch = summarize('/nonexistent-live-order-generator-test-directory')
	const result = buildResult(batch, 'failure')
	assert.equal(result.status, 'failed')
	assert.equal(result.counts.failed, 8)
	assert.equal(result.details.orderBatch.orders.length, 8)
	const partial = { ...batch, orders: batch.orders.map((order, index) => ({ ...order,
		status: index === 0 ? 'verified' : index === 1 ? 'created' : order.status })) }
	const partialResult = buildResult(partial)
	assert.equal(partialResult.status, 'failed')
	assert.equal(partialResult.counts.passed, 1)
	assert.equal(partialResult.counts.failed, 7)
})

test('missing Dev evidence still produces a failed Dev health artifact', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-generator-health-'))
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
	const child = spawnSync(process.execPath, [path.join(__dirname, 'write-order-generator-result.js')], {
		env: { ...process.env, LIVE_ORDER_ENV: 'live-dev',
			HEALTH_RESULTS_DIR: directory, LIVE_ORDER_RESULT_DIRECTORY: path.join(directory, 'orders') }, encoding: 'utf8',
	})
	assert.equal(child.status, 1)
	const output = fs.readFileSync(path.join(directory, 'live-dev-order-generator.json'), 'utf8')
	const result = JSON.parse(output)
	assert.equal(result.id, 'live-dev-order-generator')
	assert.equal(result.status, 'failed')
	assert.equal(result.counts.failed, 8)
	assert.equal(result.details.orderBatch.environment, 'live-dev')
	assert.equal(result.details.orderBatch.orders.length, 8)
})
