const { test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdtempSync, writeFileSync, readFileSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { spawnSync } = require('node:child_process')
const { trackBulkOrders, orderIdFromUrl } = require('../order-recording.cjs')
const origin = 'https://thelist.710labs.com'

function mockPage() {
	const page = new EventEmitter()
	page.url = () => `${origin}/checkout/`
	const frame = { url: () => `${origin}/checkout/order-received/123/?key=not-retained` }
	page.mainFrame = () => frame
	return { page, frame }
}

test('checkout response records the canonical order ID before navigation or total assertions', async () => {
	const { page } = mockPage()
	const ids = []
	const tracker = trackBulkOrders(page, origin, id => ids.push(id))
	page.emit('response', { url: () => `${origin}/?wc-ajax=checkout`, request: () => ({ method: () => 'POST' }),
		json: async () => ({ result: 'success', redirect: `${origin}/checkout/order-received/123/?key=not-retained` }) })
	assert.deepEqual(await tracker.stop(), ['123'])
	assert.deepEqual(ids, ['123'])
	assert.equal(page.listenerCount('response'), 0)
})

test('main-frame confirmation is a fallback and duplicate observations are recorded once', async () => {
	const { page, frame } = mockPage()
	const ids = []
	const tracker = trackBulkOrders(page, origin, id => ids.push(id))
	page.emit('framenavigated', { url: frame.url }) // A subframe cannot record orders.
	page.emit('framenavigated', frame)
	page.emit('framenavigated', frame)
	await tracker.stop()
	assert.deepEqual(ids, ['123'])
	for (const value of [`https://other.test/checkout/order-received/123`, `${origin}/checkout/order-received/0`, `${origin}/checkout/order-received/not-an-id`]) {
		assert.equal(orderIdFromUrl(value, origin), undefined)
	}
})

test('recording failures are surfaced instead of silently leaving an order out of cleanup', async () => {
	const { page, frame } = mockPage()
	const tracker = trackBulkOrders(page, origin, () => { throw new Error('Disk full') })
	page.emit('framenavigated', frame)
	await assert.rejects(() => tracker.stop(), /Could not record/)
})

test('workflow collector keeps every smoke and bulk order and preserves the legacy first-ID output', () => {
	const directory = mkdtempSync(join(tmpdir(), 'bulk-collector-'))
	try {
		writeFileSync(join(directory, 'order_ids.txt'), '123\n456\n123\n')
		writeFileSync(join(directory, 'order_id.txt'), '789\n')
		const output = join(directory, 'github-output')
		const result = spawnSync(process.execPath, [require.resolve('../../../scripts/health/collect-order-ids.js')], {
			cwd: directory, env: { ...process.env, GITHUB_OUTPUT: output }, encoding: 'utf8',
		})
		assert.equal(result.status, 0)
		assert.equal(readFileSync(output, 'utf8'), 'order_ids_json=["123","456","789"]\norderID=123\n')
		writeFileSync(join(directory, 'order_ids.txt'), '123\nnot-an-id\n')
		assert.notEqual(spawnSync(process.execPath, [require.resolve('../../../scripts/health/collect-order-ids.js')], { cwd: directory }).status, 0)
	} finally { rmSync(directory, { recursive: true, force: true }) }
})
