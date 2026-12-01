const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { INVENTORY_REASON, isInventorySkipped } = require('./inventory-status')
const { reportingOutcome } = require('./queueit-status')
const { runStatus, sanitizeSummary } = require('./summary')
const root = path.resolve(__dirname, '../..')

test('stock skips cannot conceal previous failures, arbitrary skip reasons, or global errors', () => {
	const stock = { outcome: () => 'skipped', annotations: [{ type: 'inventory-unavailable', description: INVENTORY_REASON }], results: [{ status: 'skipped' }] }
	assert.equal(isInventorySkipped(stock), true)
	assert.equal(runStatus('passed', { passed: 0, failed: 0, skipped: 1, inventorySkipped: 1 }), 'skipped')
	assert.equal(runStatus('passed', { passed: 0, failed: 0, skipped: 1 }), 'failed')
	assert.equal(runStatus('failed', { passed: 0, failed: 0, skipped: 1, inventorySkipped: 1 }), 'failed')
	stock.results.unshift({ status: 'failed' })
	assert.equal(isInventorySkipped(stock), false)
	assert.equal(reportingOutcome(stock), 'unexpected')
	assert.throws(() => sanitizeSummary({ schemaVersion: 1, status: 'skipped', counts: {
		passed: 0, failed: 0, flaky: 0, skipped: 1, inventorySkipped: 1,
	}, tests: [{ id: '0123456789abcdef', status: 'inventorySkipped', durationMs: 0, retries: 0 }] }), /Invalid test summary/)
})

test('List stock skips agree across runner, health and Slack without launching a browser or sending messages', { timeout: 60000 }, () => {
	const directory = fs.mkdtempSync(path.join(root, '.security-fixture-'))
	try {
		const health = path.join(directory, 'health.json'), slack = path.join(directory, 'slack.json')
		const config = path.join(directory, 'config.cjs')
		fs.writeFileSync(config, `
global.fetch = async (_url, options) => { require('fs').writeFileSync(${JSON.stringify(slack)}, options.body); return {ok:true} }
module.exports = { testDir: __dirname, workers:1, retries:1, outputDir:${JSON.stringify(path.join(directory, 'results'))},
reporter:${JSON.stringify(['reporters/security/public-summary-reporter.cjs', 'reporters/health/pw-health-json-reporter.ts', 'reporters/slack/pw-slack-webhook-reporter.ts'].map(file => [path.join(root, file)]))},
use:{trace:'off',video:'off',screenshot:'off'} }
`)
		fs.writeFileSync(path.join(directory, 'stock.spec.ts'), `
import {test,expect} from '@playwright/test'
import {buildListOrderCart} from ${JSON.stringify(path.join(root, 'support/list-order-cart'))}
import {ProductInventoryUnavailableError} from ${JSON.stringify(path.join(root, 'models/shop-page'))}
const mode = process.env.STOCK_MODE
test('stock', async ({}, info) => {
 if (mode === 'error' || (mode === 'failed-then-stock' && info.retry === 0)) throw new Error('SYNTHETIC_PRIVATE_STOCK_ERROR')
 const shop:any = {addProductsUntilCheckoutReady:async()=>{throw new ProductInventoryUnavailableError('SYNTHETIC_PRIVATE_STOCK_ERROR')}}
 await buildListOrderCart(shop,{usageType:'recreational'} as any,'Delivery',{allowWaitlist:true})
 throw new Error('Stock skip must stop checkout')
})
if(mode==='partial') test('passed',async()=>expect(1).toBe(1))
`)
		for (const [mode, expected] of [['stock', 'skipped'], ['partial', 'passed'], ['error', 'failed'], ['failed-then-stock', 'failed']]) {
			const result = spawnSync(process.execPath, ['scripts/run-public-playwright.js', '--config', config], {
				cwd: root, encoding: 'utf8', timeout: 15000,
				env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true', ENV: 'Synthetic List', STOCK_MODE: mode,
					HEALTH_CHECK_ID: 'list-prod-ca', HEALTH_RESULT_FILE: health, SLACK_WEBHOOK_URL: 'https://notification.invalid/' },
			})
			assert.equal(result.status, expected === 'failed' ? 1 : 0, mode + result.stdout + result.stderr)
			const summary = JSON.parse(result.stdout)
			assert.equal(summary.status, expected, mode)
			assert.equal(JSON.parse(fs.readFileSync(health)).status, expected, mode)
			const message = fs.readFileSync(slack, 'utf8')
			if (expected !== 'failed') {
				assert.equal(summary.counts.inventorySkipped, 1)
				assert.ok(message.includes(INVENTORY_REASON))
				assert.match(message, /Skipped.*stock unavailable/)
				assert.doesNotMatch(message, /red_circle.*Failed/)
			} else assert.equal(summary.counts.failed, 1)
			assert.doesNotMatch(result.stdout + fs.readFileSync(health) + message, /SYNTHETIC_PRIVATE_STOCK_ERROR/)
		}
	} finally { fs.rmSync(directory, { recursive: true, force: true }) }
})
