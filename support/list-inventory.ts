import { test, type TestInfo } from '@playwright/test'
const { INVENTORY_REASON, INSUFFICIENT_STOCK_REASON } = require('../scripts/security/inventory-status')

export function skipUnavailableListInventory(info: TestInfo = test.info(), insufficient = false): never {
	const reason = insufficient ? INSUFFICIENT_STOCK_REASON : INVENTORY_REASON
	info.annotations.push({ type: 'inventory-unavailable', description: reason })
	test.skip(true, reason)
	throw new Error('Inventory skip did not stop the test')
}
