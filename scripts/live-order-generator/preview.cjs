const { getEnvironment, selectTargets, assertEnvironmentUrl, pickupFacilityId } = require('../../support/live-order-generator/targets.cjs')
const { customerName, orderProfiles } = require('../../support/live-order-generator/profiles.cjs')

// Parse only the public storefront's add-control metadata. Never execute embedded
// JavaScript, print HTML, load credentials, create customers, or submit orders.
function storefrontControls(html) {
	const markup = html.replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, '')
	return [...markup.matchAll(/<button\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)].flatMap(match => {
		const attributes = Object.fromEntries([...match[1].matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
			.map(attribute => [attribute[1].toLowerCase(), attribute[2] ?? attribute[3] ?? attribute[4]]))
		if (!(attributes.class || '').split(/\s+/).includes('fasd_to_cart')) return []
		return [{ instanceId: attributes['data-instance'], facilityId: attributes['data-facility'], method: attributes['data-method'] }]
	})
}

async function preview({ environment = getEnvironment('live-stage'), selection = 'blaze', fetchImpl = fetch } = {}) {
	const results = []
	for (const target of selectTargets(selection, environment)) {
		const url = assertEnvironmentUrl(`${environment.url}/shop/${target.slug}/`, environment)
		let response
		try { response = await fetchImpl(url.href, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20000) }) }
		catch { throw new Error('Storefront preview could not fetch the configured public shop') }
		if (!response.ok) throw new Error(`Storefront preview returned HTTP ${response.status}`)
		const html = await response.text()
		if (html.length > 5_000_000) throw new Error('Storefront preview response is too large')
		const headings = [...html.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)]
			.map(match => match[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim())
		if (!headings.includes(target.store)) throw new Error('Preview did not find the expected store heading; the shop may require sign-in')
		const controls = storefrontControls(html)
		results.push({ environment: environment.id, store: target.store, storefront: url.href, pos: target.pos,
			instanceId: target.instanceId, facilityId: pickupFacilityId(target, controls), medicalState: target.medicalState,
			customerNames: orderProfiles.map(profile => customerName(target.pos, profile, 'A7K2Q9', environment)),
			ordersSubmitted: 0 })
	}
	return results
}

if (require.main === module) {
	preview({ environment: getEnvironment(process.env.LIVE_ORDER_ENV || 'live-stage'), selection: process.env.LIVE_ORDER_POS || 'blaze' })
		.then(results => console.log(JSON.stringify({ status: 'previewed', results }, null, 2)))
		.catch(error => { console.error(error.message); process.exitCode = 1 })
}

module.exports = { preview, storefrontControls }
