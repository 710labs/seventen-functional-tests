const path = require('node:path')
const STAGE_URL = 'https://live-stage.710labs.com'
const DEV_URL = 'https://live-dev.710labs.com'
const ORDERS_PER_POS = 2
const targets = [
	{ pos: 'dutchie', store: '710 Labs - MI Sandbox', slug: 'test-facility', instanceId: '10', facilityId: '13', medicalState: 'MI' },
	{ pos: 'blaze', store: 'March and Ash - Mission Valley', slug: 'march-and-ash-mission-valley', instanceId: '3', facilityId: null, medicalState: 'CA' },
	{ pos: 'treez', store: 'Sticky Thumb - South SF', slug: 'sticky-thumb-south-sf', instanceId: '15', facilityId: '10', medicalState: 'CA' },
	{ pos: 'meadow', store: 'The Artist Tree - Beverly Hills', slug: 'the-artist-tree-beverly-hills', instanceId: '19', facilityId: '6', medicalState: 'CA' },
]
// Live Dev has its own store and POS database. These sandbox connections were
// confirmed separately; facility IDs come from the stores' pickup controls.
const devTargets = [
	{ pos: 'dutchie', store: '710 Labs - Culver City', slug: '710-labs-culver-city', instanceId: '8', facilityId: '1', medicalState: 'CA' },
	{ pos: 'blaze', store: 'March and Ash - Mission Valley', slug: 'march-and-ash-mill-valley', instanceId: '3', facilityId: '2', medicalState: 'CO' },
	{ pos: 'treez', store: 'Tropicanna - Santa Ana (Treez v3)', slug: 'tropicanna-santa-ana-prod-live', instanceId: '17', facilityId: '5', medicalState: 'CA' },
	{ pos: 'meadow', store: '710 Labs - Los Angeles', slug: '710-labs-los-angeles', instanceId: '22', facilityId: '23', medicalState: 'CA' },
]

function getEnvironment(id = process.env.LIVE_ORDER_ENV || 'live-stage') {
	if (!['live-dev', 'live-stage'].includes(id)) throw new Error('Order generation requires live-dev or live-stage')
	const name = id === 'live-dev' ? 'Dev' : 'Stage'
	return { id, label: `Live ${name}`, url: id === 'live-dev' ? DEV_URL : STAGE_URL,
		authKey: `LIVE_${name.toUpperCase()}_QA_AUTH`, variablePrefix: `LIVE_${name.toUpperCase()}` }
}

function resultDirectory(environment = getEnvironment(), env = process.env) {
	return path.resolve(env.LIVE_ORDER_RESULT_DIRECTORY || `output/live-order-generator/${environment.id}`)
}

function environmentTargets(environment = getEnvironment()) {
	return getEnvironment(environment.id).id === 'live-dev' ? devTargets : targets
}

function selectTargets(selection = 'all', environment = getEnvironment()) {
	const available = environmentTargets(environment)
	const selected = selection === 'all' ? available : available.filter(target => target.pos === selection)
	if (!selected.length) throw new Error('Unknown Live POS selection')
	return selected
}

// Stage's March and Ash connection was supplied by the user; its pickup facility
// is resolved from that storefront, never copied from the independent Dev DB.
function pickupFacilityId(target, controls) {
	const facilities = [...new Set(controls.filter(control => control.instanceId === target.instanceId && control.method === 'pickup')
		.map(control => control.facilityId).filter(id => typeof id === 'string' && /^[1-9]\d*$/.test(id)))]
	if (target.facilityId) {
		if (!facilities.includes(target.facilityId)) throw new Error('Configured pickup facility is not advertised by the target storefront')
		return target.facilityId
	}
	if (facilities.length !== 1) throw new Error('Target storefront must advertise one unambiguous pickup facility')
	return facilities[0]
}

function assertStageUrl(raw) {
	return assertEnvironmentUrl(raw, getEnvironment('live-stage'))
}

function assertEnvironmentUrl(raw, environment = getEnvironment()) {
	const url = new URL(raw)
	if (url.origin !== environment.url || url.username || url.password) {
		throw new Error(`Order generator is restricted to ${environment.url}`)
	}
	return url
}

// Use instance identity as well as type: an external ID on a different sandbox
// does not prove that the intended store received the order.
function transmissionProblem(body, target) {
	if (!body || body.outcome !== 'success') return 'POS transmission is not successful yet'
	if (String(body.instanceId ?? body.instanceID ?? '') !== target.instanceId) return 'POS instance mismatch'
	const type = String(body.instanceType || '').trim().toLowerCase()
	if (!new RegExp(`^${target.pos}(?:$|[^a-z])`).test(type)) return 'POS type mismatch'
	if (!String(body.instanceName || '').trim()) return 'Missing POS instance name'
	if (!String(body.externalId ?? body.externalID ?? '').trim()) return 'Missing POS external order ID'
	return null
}

module.exports = { STAGE_URL, DEV_URL, ORDERS_PER_POS, targets, getEnvironment, resultDirectory,
	environmentTargets, selectTargets, pickupFacilityId, assertStageUrl, assertEnvironmentUrl, transmissionProblem }
