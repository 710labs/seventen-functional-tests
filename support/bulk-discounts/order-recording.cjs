const { appendFileSync } = require('node:fs')

function orderIdFromUrl(value, origin) {
	try {
		const url = new URL(value, origin)
		if (url.origin !== origin) return undefined
		return /\/order-received\/([1-9]\d*)\/?$/.exec(url.pathname)?.[1]
	} catch { return undefined }
}

// Register before clicking Place order. A later assertion/click/navigation failure
// must not prevent cleanup of an order whose checkout response we already received.
function trackBulkOrders(page, origin, record = id => appendFileSync('order_ids.txt', `${id}\n`, 'utf8')) {
	const ids = new Set()
	const pending = new Set()
	const errors = []
	function capture(value) {
		const id = orderIdFromUrl(value, origin)
		if (!id || ids.has(id)) return
		try { record(id); ids.add(id) } catch (error) { errors.push(error) }
	}
	function onFrame(frame) {
		if (frame === page.mainFrame()) capture(frame.url())
	}
	function onResponse(response) {
		const url = new URL(response.url())
		if (url.origin !== origin || response.request().method() !== 'POST' ||
			url.searchParams.get('wc-ajax') !== 'checkout') return
		const task = (async () => {
			try {
				const body = await response.json()
				if (body.result === 'success' && typeof body.redirect === 'string') capture(body.redirect)
			} catch { /* Navigation capture remains available if the checkout response is not JSON. */ }
		})()
		pending.add(task)
		task.finally(() => pending.delete(task))
	}
	page.on('framenavigated', onFrame)
	page.on('response', onResponse)
	return {
		async flush() {
			await Promise.all([...pending])
			capture(page.url())
			if (errors.length) throw new Error('Could not record bulk order IDs for cleanup', { cause: errors[0] })
			return [...ids]
		},
		async stop() {
			page.off('framenavigated', onFrame)
			page.off('response', onResponse)
			return this.flush()
		},
	}
}

module.exports = { orderIdFromUrl, trackBulkOrders }
