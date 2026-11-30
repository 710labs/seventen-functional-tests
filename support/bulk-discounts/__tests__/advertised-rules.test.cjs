const { test } = require('node:test')
const assert = require('node:assert/strict')
const { parseAdvertisedTiers, rulesFromAdvertisedOffers, tierQuantities, advertisedJourney } = require('../advertised-rules.cjs')
const { expectedCart } = require('../oracle.cjs')
const { resolvePlan } = require('../scenarios.cjs')
const chip = (min, amount) => ({ threshold: `Buy ${min}+`, amount: `$${amount}`, text: `Buy ${min}+ $${amount} off each` })
const product = (id, categoryId, chips) => ({ productId: id, categoryIds: [categoryId], unitPrice: '20.00',
	...(chips ? { bulkOfferTiers: parseAdvertisedTiers(chips) } : {}) })

test('production derives changing store tiers from the shop and calculates discounts independently', () => {
	const products = [product(1, 323, [chip(4, '2.50'), chip(8, '4')]), product(2, 326)]
	const rules = rulesFromAdvertisedOffers(products)
	assert.deepEqual(rules.bulkRules.filter(rule => rule.enabled).map(rule => rule.categorySlug), ['live-rosin-vapes'])
	for (const [qty, discount] of [[3, 0], [4, 1000], [7, 1750], [8, 3200], [9, 3600], [5, 1250], [8, 3200]]) {
		const result = expectedCart([{ ...products[0], qty, isFreeBogoUnit: false }], 'plain', rules)
		assert.equal(result.bulkTotal, discount)
		assert.equal(result.total, qty * 2000 - discount)
	}
	assert.deepEqual(tierQuantities(rules.bulkRules[0]), [3, 4, 5, 7, 8, 9, 5, 8])
	assert.equal(rules.bulkRules[0].couponKey, undefined)
})

test('exclusive bundle drops without bulk offers produce no active bulk rules', () => {
	const rules = rulesFromAdvertisedOffers([product(1, 999)])
	assert.ok(rules.bulkRules.every(rule => !rule.enabled))
	assert.throws(() => advertisedJourney('J2', rules, []), /no bulk discounts/)
})

test('single-tier and three-tier stores retain all advertised boundaries', () => {
	for (const chips of [[chip(2, '1')], [chip(2, '1'), chip(4, '2'), chip(6, '3')]]) {
		const rules = rulesFromAdvertisedOffers([product(1, 323, chips)])
		const quantities = tierQuantities(rules.bulkRules[0])
		assert.equal(quantities[0], 1)
		for (const tier of rules.bulkRules[0].tiers) assert.ok(quantities.includes(tier.min))
	}
})

test('malformed, percentage, out-of-order and duplicate advertised tiers fail instead of skipping', () => {
	for (const chips of [[], [chip(1, '5')], [chip(3, '0')], [chip(5, '7'), chip(3, '5')],
		[chip(3, '5'), chip(3, '7')], [{ ...chip(3, '5'), amount: '5%' }],
		[{ ...chip(3, '5'), text: 'Buy 3+ $5 total' }]]) assert.throws(() => parseAdvertisedTiers(chips))
})

test('conflicting offers within a cumulative category fail and rule snapshots do not mutate', () => {
	assert.throws(() => rulesFromAdvertisedOffers([product(1, 323, [chip(3, '5')]), product(2, 323, [chip(3, '7')])]), /Conflicting/)
	const products = [product(1, 323, [chip(3, '5')])]
	const snapshot = rulesFromAdvertisedOffers(products)
	products[0].bulkOfferTiers[0].amountPerUnit = '99.00'
	assert.equal(snapshot.bulkRules[0].tiers[0].amountPerUnit, '5.00')
})

test('production journeys use only advertised categories, even when Eighths and Doinks are absent', () => {
	const products = [product(1, 323, [chip(4, '2'), chip(8, '3')]), product(2, 323, [chip(4, '2'), chip(8, '3')])]
	const rules = rulesFromAdvertisedOffers(products)
	for (const [id, quantities] of [['J1', [3, 1]], ['J2', [8]], ['J5', [4]]]) {
		const plan = advertisedJourney(id, rules, products)
		const resolved = resolvePlan(plan, products, rules)
		assert.deepEqual(resolved.requests.map(line => line.qty), quantities)
		assert.ok(resolved.requests.every(line => line.categoryIds.includes(323)))
	}
	assert.throws(() => advertisedJourney('J1', rules, products.slice(0, 1)), /two eligible products/)
})
