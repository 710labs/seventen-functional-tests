const { assertBatchId } = require('./batch.cjs')
const { getEnvironment } = require('./targets.cjs')

const orderProfiles = [
	{ sequence: 1, userType: 'rec', label: 'Rec', customerType: 'recreational' },
	{ sequence: 2, userType: 'med', label: 'Med', customerType: 'medical' },
]

const posCodes = { dutchie: 'DUT', blaze: 'BLZ', treez: 'TRZ', meadow: 'MDW' }

function namePrefix(pos, profile) {
	if (!posCodes[pos] || !['rec', 'med'].includes(profile.userType)) throw new Error('Unknown customer profile')
	return `710_${posCodes[pos]}_${profile.label}`
}

function customerName(pos, profile, batchId, environment = getEnvironment()) {
	namePrefix(pos, profile)
	const id = getEnvironment(typeof environment === 'string' ? environment : environment.id).id
	return `710_${id === 'live-dev' ? 'DEV' : 'STG'}_${posCodes[pos]}_${profile.userType === 'med' ? 'M' : 'R'}_${assertBatchId(batchId)}`
}

function isCustomerName(name, pos, profile, batchId, environment = getEnvironment()) {
	if (typeof name !== 'string') return false
	if (/^710_(DEV|STG)_/.test(name)) {
		const prefix = customerName(pos, profile, '000000', environment).slice(0, -6)
		return name.startsWith(prefix) && (batchId !== undefined
			? name === customerName(pos, profile, batchId, environment) : /^[0-9A-Z]{6}$/.test(name.slice(prefix.length)))
	}
	// Preserve evidence written before environment identifiers were introduced.
	if (batchId !== undefined) return name === `${namePrefix(pos, profile)}_${assertBatchId(batchId)}`
	const prefix = `${namePrefix(pos, profile)}_`
	if (name.startsWith(prefix)) {
		const suffix = name.slice(prefix.length)
		return /^[0-9A-Z]{6}$/.test(suffix)
	}
	// Reports must still recognize customer names recorded by earlier runs.
	const compactLegacyPrefix = `710_${posCodes[pos]}_${profile.userType === 'med' ? 'M' : 'R'}_`
	if (name.startsWith(compactLegacyPrefix)) {
		const suffix = name.slice(compactLegacyPrefix.length)
		return /^[0-9A-Z]{1,10}$/.test(suffix) && parseInt(suffix, 36).toString(36).toUpperCase() === suffix
	}
	const posName = pos.charAt(0).toUpperCase() + pos.slice(1)
	const legacyPrefix = `Test_710Labs_${posName}_${profile.label}_`
	return name.startsWith(legacyPrefix) && /^\d{8}_\d{6}_\d{3}$/.test(name.slice(legacyPrefix.length))
}

module.exports = { orderProfiles, customerName, isCustomerName }
