const INVENTORY_REASON = 'There were no products in stock on the page for this customer.'
const INSUFFICIENT_STOCK_REASON = 'There were not enough products in stock on the page for this test.'
const inventoryReasons = new Set([INVENTORY_REASON, INSUFFICIENT_STOCK_REASON])

function isInventorySkipped(test) {
	return test.outcome() === 'skipped' &&
		test.annotations?.some(annotation => annotation.type === 'inventory-unavailable' && inventoryReasons.has(annotation.description)) &&
		!(test.results || []).some(result => ['failed', 'timedOut', 'interrupted'].includes(result.status))
}

module.exports = { INVENTORY_REASON, INSUFFICIENT_STOCK_REASON, isInventorySkipped }
