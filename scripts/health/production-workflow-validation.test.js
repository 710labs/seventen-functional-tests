const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { validateProductionWorkflow } = require('./production-workflow-validation')
const directory = path.resolve(__dirname, '../../.github/workflows')

test('all eight production workflows obtain cancellation IDs from their actual test jobs', () => {
	const workflows = fs.readdirSync(directory).filter(name => /^seventen-thelist-.*-prod-.*\.yml$/.test(name))
	assert.equal(workflows.length, 8)
	for (const file of workflows) assert.deepEqual(validateProductionWorkflow(fs.readFileSync(path.join(directory, file), 'utf8')), [], file)
})

test('an event name cannot be used as a cleanup dependency or order-ID output source', () => {
	const source = fs.readFileSync(path.join(directory, 'seventen-thelist-ca-prod-build-validation.yml'), 'utf8')
	const broken = source.replace('needs: smoke-test-prod-ca', 'needs: workflow_dispatch')
		.replaceAll('needs.smoke-test-prod-ca.outputs', 'needs.workflow_dispatch.outputs')
	assert.equal(validateProductionWorkflow(broken).length, 2)
})
