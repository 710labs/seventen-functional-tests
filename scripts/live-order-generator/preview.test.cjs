const { test } = require('node:test')
const assert = require('node:assert/strict')
const { preview, storefrontControls } = require('./preview.cjs')
const { selectTargets, getEnvironment, pickupFacilityId } = require('../../support/live-order-generator/targets.cjs')
const stage = getEnvironment('live-stage')
const target = selectTargets('blaze', stage)[0]
const control = (facility = '42') => `<button class='product_type_simple fasd_to_cart' data-instance='3' data-facility='${facility}' data-method='pickup'>Add</button>`

test('Stage preview reads the supplied March and Ash shop and discovers its own pickup facility without credentials or writes', async () => {
	const requests = []
	const results = await preview({ fetchImpl: async (url, options) => {
		requests.push({ url, options })
		return { ok: true, text: async () => `<h1>March and Ash - Mission Valley</h1>${control()}${control()}` }
	} })
	assert.equal(requests[0].url, 'https://live-stage.710labs.com/shop/march-and-ash-mission-valley/')
	assert.equal(requests[0].options.method, 'GET')
	assert.equal(requests[0].options.redirect, 'error')
	assert.equal(requests[0].options.headers, undefined)
	assert.equal(results[0].instanceId, '3')
	assert.equal(results[0].facilityId, '42')
	assert.equal(results[0].medicalState, 'CA')
	assert.deepEqual(results[0].customerNames, ['710_STG_BLZ_R_A7K2Q9', '710_STG_BLZ_M_A7K2Q9'])
	assert.equal(results[0].ordersSubmitted, 0)
})

test('preview rejects sign-in pages, HTTP errors, ambiguous facilities and different instance controls', async () => {
	for (const html of ['<h1>Sign in</h1>', `<h1>${target.store}</h1>`, `<h1>${target.store}</h1>${control('42')}${control('43')}`,
		`<h1>${target.store}</h1>${control().replace("data-instance='3'", "data-instance='4'")}`]) {
		await assert.rejects(preview({ fetchImpl: async () => ({ ok: true, text: async () => html }), renderStorefront: async () => [] }))
	}
	await assert.rejects(preview({ fetchImpl: async () => ({ ok: false, status: 503 }) }), /HTTP 503/)
	await assert.rejects(preview({ fetchImpl: async () => { throw new Error('private transport error') } }), /could not fetch/)
})

test('preview reads metadata after the shop renders its initially empty product skeleton', async () => {
	let rendered = 0
	const result = await preview({
		fetchImpl: async () => ({ ok: true, text: async () => `<h1>${target.store}</h1><ul class="products unrendered"><li class="product-skeleton"></li></ul>` }),
		renderStorefront: async ({ url, target: selected }) => {
			rendered++
			assert.match(url, /march-and-ash-mission-valley/)
			assert.equal(selected.instanceId, '3')
			return [{ instanceId: '3', facilityId: '5', method: 'pickup' }]
		},
	})
	assert.equal(rendered, 1)
	assert.equal(result[0].source, 'rendered-storefront')
	assert.equal(result[0].facilityId, '5')
	assert.equal(result[0].ordersSubmitted, 0)
})

test('pickup discovery ignores delivery controls and embedded script templates, and never assumes Dev facility 2', () => {
	const controls = storefrontControls(`<script>${control('99')}</script><!-- ${control('98')} -->${control('42')}${control('43').replace("'pickup'", "'delivery'")}`)
	assert.equal(pickupFacilityId(target, controls), '42')
	assert.notEqual(pickupFacilityId(target, controls), selectTargets('blaze', getEnvironment('live-dev'))[0].facilityId)
	assert.throws(() => pickupFacilityId({ ...target, facilityId: '2' }, controls), /not advertised/)
})
