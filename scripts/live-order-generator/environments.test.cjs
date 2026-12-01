const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { getEnvironment, environmentTargets, assertEnvironmentUrl, resultDirectory, selectTargets } = require('../../support/live-order-generator/targets.cjs')
const { createBatch, readBatch } = require('../../support/live-order-generator/batch.cjs')
const { customerName, orderProfiles } = require('../../support/live-order-generator/profiles.cjs')
const { configuredPosOrderUrl } = require('../../support/live-order-generator/pos-links.cjs')
const { runGenerator } = require('./run.cjs')
const { verifyOrders, verifyRecord } = require('./verify-orders.cjs')
const { summarize, markdown } = require('./summarize.cjs')
const { buildSlackMessage } = require('./send-slack.cjs')

const dev = getEnvironment('live-dev')
const stage = getEnvironment('live-stage')
const devTargets = environmentTargets(dev)
function setEnv(t, key, value) {
	const before = process.env[key]
	if (value === undefined) delete process.env[key]
	else process.env[key] = value
	t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before })
}
function fixture(t) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-order-batch-'))
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
	const { batchId } = createBatch(directory, dev.id)
	let orderId = 100
	for (const target of devTargets) for (const profile of orderProfiles) {
		fs.writeFileSync(path.join(directory, `${target.pos}-${profile.sequence}.json`), JSON.stringify({
			...target, environment: dev.id, batchId, sequence: profile.sequence, userType: profile.userType,
			customerName: customerName(target.pos, profile, batchId, dev), medicalProfileVerified: profile.userType === 'med',
			orderId: String(orderId++), status: 'created', phase: 'verification',
		}))
	}
	return directory
}
const apiSuccess = target => ({ ok: true, json: async () => ({ outcome: 'success', instanceId: target.instanceId,
	instanceType: target.pos, instanceName: target.store, externalId: `external-${target.pos}` }) })

test('only Dev and Stage can be selected, and each rejects cross-environment or production navigation', () => {
	for (const id of ['live-prod', 'production', '', 'https://live.710labs.com', 'live-dev/../live-stage']) assert.throws(() => getEnvironment(id))
	assert.doesNotThrow(() => assertEnvironmentUrl('https://live-dev.710labs.com/checkout/', dev))
	for (const url of ['https://live-stage.710labs.com', 'https://live.710labs.com', 'http://live-dev.710labs.com',
		'https://live-dev.710labs.com.evil.test', 'https://user:secret@live-dev.710labs.com']) assert.throws(() => assertEnvironmentUrl(url, dev))
	assert.throws(() => assertEnvironmentUrl(dev.url, stage))
	assert.notEqual(resultDirectory(dev, {}), resultDirectory(stage, {}))
})

test('Dev uses the confirmed sandbox mappings and medical states for each store', () => {
	assert.deepEqual(devTargets.map(target => [target.pos, target.slug, target.instanceId, target.facilityId, target.medicalState]), [
		['dutchie', '710-labs-culver-city', '8', '1', 'CA'],
		['blaze', 'march-and-ash-mill-valley', '3', '2', 'CO'],
		['treez', 'tropicanna-santa-ana-prod-live', '17', '5', 'CA'],
		['meadow', '710-labs-los-angeles', '22', '23', 'CA'],
	])
	assert.deepEqual(selectTargets('blaze', dev).map(target => target.instanceId), ['3'])
	assert.deepEqual(selectTargets('blaze', stage).map(target => target.instanceId), ['3'])
	assert.equal(selectTargets('all', dev).length * orderProfiles.length, 8)
})

test('customer names identify Dev versus Stage and a wrong environment cannot satisfy order evidence', () => {
	for (const pos of ['dutchie', 'blaze', 'treez', 'meadow']) for (const profile of orderProfiles) {
		const devName = customerName(pos, profile, 'A7K2Q9', dev)
		const stageName = customerName(pos, profile, 'A7K2Q9', stage)
		assert.match(devName, /^710_DEV_/)
		assert.match(stageName, /^710_STG_/)
		assert.equal(devName.length, 20)
		assert.equal(stageName.length, 20)
		const { isCustomerName } = require('../../support/live-order-generator/profiles.cjs')
		assert.equal(isCustomerName(devName, pos, profile, 'A7K2Q9', dev), true)
		assert.equal(isCustomerName(stageName, pos, profile, 'A7K2Q9', stage), true)
		assert.equal(isCustomerName(devName, pos, profile, 'A7K2Q9', stage), false)
		assert.equal(isCustomerName(stageName, pos, profile, undefined, dev), false)
	}
})

test('Dev launcher persists its environment and passes it to both checkout and API verification', t => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-launcher-'))
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
	let calls = 0
	assert.equal(runGenerator({ directory, environment: dev, spawn(command, args, options) {
		calls++
		assert.equal(command, process.execPath)
		assert.equal(options.env.LIVE_ORDER_ENV, 'live-dev')
		assert.equal(options.env.LIVE_ORDER_RESULT_DIRECTORY, directory)
		assert.equal(readBatch(directory).environment, 'live-dev')
		assert.equal(options.env.LIVE_ORDER_BATCH_ID, readBatch(directory).batchId)
		assert.match(args[0], calls === 1 ? /run-public-playwright\.js$/ : /verify-orders\.cjs$/)
		return { status: 0 }
	} }), 0)
	assert.equal(calls, 2)
})

test('Dev uses only Dev authentication, exact Dev POS IDs, and Dev Woo links', async t => {
	const directory = fixture(t)
	setEnv(t, 'LIVE_DEV_QA_AUTH', 'DEV_AUTH')
	setEnv(t, 'LIVE_STAGE_QA_AUTH', 'STAGE_AUTH')
	const checked = []
	const result = await verifyOrders({ directory, environment: dev, fetchImpl: async (raw, options) => {
		const url = new URL(raw)
		assert.equal(url.origin, dev.url)
		assert.equal(url.searchParams.get('auth'), 'DEV_AUTH')
		assert.equal(options.method, 'GET')
		const id = Number(url.searchParams.get('id'))
		checked.push(id)
		return apiSuccess(devTargets[Math.floor((id - 100) / 2)])
	} })
	assert.equal(checked.length, 8)
	assert.equal(result.status, 'passed')
	assert.equal(result.environment, 'live-dev')
	assert.ok(result.orders.every(order => order.adminUrl.startsWith(`${dev.url}/wp-admin/`)))
	assert.match(markdown(result), /Live Dev order generator/)
	assert.match(buildSlackMessage(result).text, /Live Dev — Order Generator — PASSED/)
	assert.equal(summarize(directory, 'all', stage).status, 'failed')
	assert.doesNotMatch(JSON.stringify(result), /DEV_AUTH|STAGE_AUTH/)
})

test('a different local POS instance cannot verify a Dev order', async () => {
	for (const target of devTargets) {
		const stageTarget = selectTargets(target.pos, stage)[0]
		if (stageTarget.instanceId === target.instanceId) continue
		let time = 0
		const record = { environment: 'live-dev', orderId: '100', status: 'created' }
		const confirmed = await verifyRecord(record, target, { environment: dev, auth: 'DEV_AUTH',
			now: () => time, sleep: async milliseconds => { time += milliseconds }, intervalMs: 5, timeoutMs: 10,
			fetchImpl: async () => apiSuccess(stageTarget) })
		assert.equal(confirmed, false)
		assert.equal(record.status, 'created')
		assert.equal(record.verification.reason, 'POS instance mismatch')
		assert.equal(record.externalId, null)
		assert.equal(record.orderId, '100')
	}
})

test('missing Dev auth never falls back to a configured Stage secret', async t => {
	const directory = fixture(t)
	setEnv(t, 'LIVE_DEV_QA_AUTH', undefined)
	setEnv(t, 'LIVE_STAGE_QA_AUTH', 'STAGE_AUTH')
	const result = await verifyOrders({ directory, environment: dev, fetchImpl: async () => assert.fail('Must not call API without Dev auth') })
	assert.equal(result.status, 'failed')
	assert.ok(result.orders.every(order => order.verification.reason === 'Missing QA authentication'))
})

test('a batch from a different environment is rejected before querying any Woo IDs', async t => {
	const directory = fixture(t)
	const file = path.join(directory, 'batch.json')
	const batch = JSON.parse(fs.readFileSync(file))
	fs.writeFileSync(file, JSON.stringify({ ...batch, environment: 'live-stage' }))
	await assert.rejects(verifyOrders({ directory, environment: dev, auth: 'DEV_AUTH',
		fetchImpl: async () => assert.fail('Must not query mismatched environment') }), /mismatched batch environment/)
	assert.equal(summarize(directory, 'all', dev).status, 'failed')
})

test('Dev POS links use only Dev templates', () => {
	const env = { LIVE_STAGE_BLAZE_ORDER_URL_TEMPLATE: 'https://app.blaze.me/stage/{externalId}',
		LIVE_DEV_BLAZE_ORDER_URL_TEMPLATE: 'https://app.blaze.me/dev/{externalId}' }
	assert.equal(configuredPosOrderUrl('test', 'blaze', env, dev), 'https://app.blaze.me/dev/test')
	assert.equal(configuredPosOrderUrl('test', 'blaze', { LIVE_STAGE_BLAZE_ORDER_URL_TEMPLATE: env.LIVE_STAGE_BLAZE_ORDER_URL_TEMPLATE }, dev), null)
})
