const reference = require('./rules.json')
const { cents, validateRules } = require('./oracle.cjs')
const { ScenarioInventoryUnavailableError } = require('./scenarios.cjs')

// Read shop offers once, then calculate expected cart/checkout amounts independently.
// Never derive expected discounts from the cart's own coupon amounts or totals.
function parseAdvertisedTiers(chips) {
	if (!Array.isArray(chips) || !chips.length) throw new Error('An advertised bulk offer must contain tiers')
	const tiers = chips.map(chip => {
		const threshold = /^Buy\s+([1-9]\d*)\+$/i.exec(chip.threshold.trim())
		const amount = /^\$\s*(\d+(?:\.\d{1,2})?)$/.exec(chip.amount.trim())
		if (!threshold || !amount || !/\boff each\s*$/i.test(chip.text.trim())) {
			throw new Error('Unsupported advertised bulk tier: expected Buy N+ and $X off each')
		}
		const min = Number(threshold[1])
		if (!Number.isSafeInteger(min) || min < 2 || cents(amount[1]) === 0) throw new Error('Invalid advertised bulk threshold or amount')
		return { min, max: Number.MAX_SAFE_INTEGER, amountPerUnit: (cents(amount[1]) / 100).toFixed(2) }
	})
	for (let index = 0; index < tiers.length; index++) {
		if (index && tiers[index].min <= tiers[index - 1].min) throw new Error('Advertised bulk tiers must be ordered and unique')
		if (index + 1 < tiers.length) tiers[index].max = tiers[index + 1].min - 1
	}
	return tiers
}

function rulesFromAdvertisedOffers(products, base = reference) {
	const rules = structuredClone(base)
	rules.taxes = [] // Replaced with this production site's configured rates before verification.
	rules.bogo.productId = 0 // Dev's fixed BOGO fixture ID has no meaning on a production site.
	rules.bulkRules = rules.bulkRules.map(rule => {
		const offers = products.filter(product => product.categoryIds.includes(rule.categoryId) && product.bulkOfferTiers)
		const tiers = offers[0]?.bulkOfferTiers
		if (offers.some(product => JSON.stringify(product.bulkOfferTiers) !== JSON.stringify(tiers))) {
			throw new Error(`Conflicting shop offers within bulk category ${rule.categorySlug}`)
		}
		delete rule.couponKey // Coupon identifiers vary by site; exact labels/amounts are still checked.
		return { ...rule, enabled: !!tiers, ...(tiers ? { tiers: structuredClone(tiers) } : {}) }
	})
	validateRules(rules)
	return rules
}

function tierQuantities(rule) {
	const first = rule.tiers[0]
	const last = rule.tiers.at(-1)
	return [first.min - 1, ...rule.tiers.flatMap((tier, index) => [tier.min, Math.min(tier.max, tier.min + 1),
		...(index + 1 < rule.tiers.length ? [tier.max] : [])]),
		Math.min(first.max, first.min + 1), last.min]
		.filter((qty, index, quantities) => index === 0 || qty !== quantities[index - 1])
}

function advertisedJourney(id, rules, products) {
	const active = rules.bulkRules.filter(rule => rule.enabled)
	if (!active.length) throw new ScenarioInventoryUnavailableError('The selected shop advertises no bulk discounts')
	const line = (rule, qty, skuIndex = 0) => ({ categoryId: rule.categoryId, qty, skuIndex })
	if (id === 'J1') {
		const rule = active.find(rule => products.filter(product => product.categoryIds.includes(rule.categoryId)).length >= 2)
		if (!rule) throw new ScenarioInventoryUnavailableError('Cross-SKU bulk coverage needs two eligible products in one advertised category')
		return { id, user: 'plain', lines: [line(rule, rule.tiers[0].min - 1), line(rule, 1, 1)] }
	}
	if (id === 'J2') return { id, user: 'plain', lines: active.flatMap(rule => {
		const quantity = rule.tiers.at(-1).min
		// Preserve distinct Eighth SKUs where that category is advertised.
		return rule.categorySlug === 'eighths' ? [line(rule, quantity - 1), line(rule, 1, 1)] : [line(rule, quantity)]
	}) }
	if (id === 'J5') return { id, user: 'plain', lines: [line(active[0], active[0].tiers[0].min)] }
	throw new Error('Unknown advertised bulk journey')
}

module.exports = { parseAdvertisedTiers, rulesFromAdvertisedOffers, tierQuantities, advertisedJourney }
