import { test, expect } from '@playwright/test'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { LiveNonProdCartFlow } from '../../models/always-on/live-nonprod-cart-flow'
import { LiveNonProdCheckoutPage } from '../../models/always-on/live-nonprod-checkout-page'
import { OrderConfirmationPage } from '../../models/always-on/order-confirmation'
import { configureMedicalProfile } from '../../support/live-order-generator/medical-profile'

const { getEnvironment, resultDirectory: resolveResultDirectory, selectTargets, assertEnvironmentUrl, pickupFacilityId } =
	require('../../support/live-order-generator/targets.cjs')
const { orderProfiles, customerName: buildCustomerName } = require('../../support/live-order-generator/profiles.cjs')
const { assertBatchId, readBatch } = require('../../support/live-order-generator/batch.cjs')
const environment = getEnvironment()
const selectedTargets = selectTargets(process.env.LIVE_ORDER_POS || 'all', environment)
const resultDirectory = resolveResultDirectory(environment)
const batchId = process.env.LIVE_ORDER_BATCH_ID

test.beforeAll(async ({}, info) => {
	assertBatchId(batchId)
	expect(readBatch(resultDirectory)?.batchId, 'Batch metadata must match the launcher').toBe(batchId)
	expect(readBatch(resultDirectory)?.environment, 'Batch environment must match the launcher').toBe(environment.id)
	if (info.config.projects.length !== 1 || info.project.repeatEach !== 1 || info.project.retries !== 0) {
		throw new Error('The generator requires one project, one repetition, and no retries')
	}
	if (info.project.use.baseURL !== environment.url) throw new Error('The generator config must match the selected Live environment')
	for (const key of ['ALWAYS_ON_PASSWORD', 'CHECKOUT_PASSWORD', environment.authKey]) {
		if (!process.env[key]?.trim()) throw new Error(`Missing required generator secret: ${key}`)
	}
})

for (const target of selectedTargets) {
	for (const profile of orderProfiles) {
		const { sequence, userType } = profile
		test(`${target.pos} — ${target.store} — ${profile.label} order`, async ({ page }) => {
			const customerName = buildCustomerName(target.pos, profile, batchId, environment)
			const recordFile = path.join(resultDirectory, `${target.pos}-${sequence}.json`)
			mkdirSync(resultDirectory, { recursive: true })
			// Do not overwrite evidence from a prior invocation or partial run.
			if (existsSync(recordFile)) throw new Error('Existing order evidence found; archive it before starting a new run')
			const record = { batchId, environment: environment.id, pos: target.pos, store: target.store, instanceId: target.instanceId, facilityId: target.facilityId,
				userType, customerName, medicalProfileVerified: false,
				sequence, orderId: null as string | null, status: 'started', phase: 'registration',
				externalId: null as string | null, posOrderUrl: null as string | null }
			const save = () => writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n')
			save()
			try {
				// Also stop cross-origin navigation if a Stage link changes unexpectedly.
				await page.route('**/*', async route => {
					if (route.request().isNavigationRequest() && route.request().frame() === page.mainFrame()) {
						try { assertEnvironmentUrl(route.request().url(), environment) } catch { await route.abort(); return }
					}
					await route.continue()
				})
				const storefrontUrl = `${environment.url}/shop/${target.slug}/`
				await page.goto(storefrontUrl)
				await expect(page.getByRole('heading', { name: target.store, exact: true })).toBeVisible()
				await page.goto(`${environment.url}/register/`)
				const registration = page.locator('form.woocommerce-form-register')
				const email = `livegen-${Date.now()}-${randomBytes(3).toString('hex')}@example.com`
				await registration.locator('#reg_firstname').fill(customerName)
				await registration.locator('#reg_lastname').fill(customerName)
				await registration.locator('#reg_email').fill(email)
				await registration.locator('#reg_password').fill(process.env.ALWAYS_ON_PASSWORD!)
				await registration.locator('#reg_postalcode').fill('90232')
				await registration.locator('#reg_dob').fill('1990-01-01')
				// Live populates the cached registration form's nonce asynchronously.
				await expect(registration.locator('[name="woocommerce-register-nonce"]')).toHaveValue(/\S+/)
				await registration.getByRole('button', { name: 'Create account', exact: true }).click()
				await expect(registration).toBeHidden({ timeout: 30000 })
				await expect(page.locator('body')).toHaveClass(/\blogged-in\b/, { timeout: 30000 })
				if (userType === 'med') {
					record.phase = 'medical-profile'
					save()
					await configureMedicalProfile(page, target.medicalState)
					record.medicalProfileVerified = true
					save()
				}
				record.phase = 'cart'
				save()
				await page.goto(storefrontUrl)
				await expect(page.locator('body')).toHaveClass(/\blogged-in\b/)
				if (!record.facilityId) {
					const pickupControls = page.locator(`button.fasd_to_cart[data-instance="${target.instanceId}"][data-facility][data-method="pickup"]`)
					await expect(pickupControls.first(), 'The selected store must advertise its pickup facility before building a cart').toBeAttached()
					const controls = await pickupControls.evaluateAll(elements => elements.map(element => ({
						instanceId: element.getAttribute('data-instance'), facilityId: element.getAttribute('data-facility'), method: element.getAttribute('data-method'),
					})))
					record.facilityId = pickupFacilityId(target, controls)
					save()
				}
				const cart = new LiveNonProdCartFlow(page, {
					startWithEmptyCart: true,
					medicalCardPath: 'Medical-Card.png',
					medicalCardState: target.medicalState,
					medicalProfileVerified: record.medicalProfileVerified,
					target: { storefrontUrl, instanceId: target.instanceId, facilityId: record.facilityId, method: 'pickup' },
				})
				await cart.addProductsUntilCheckout(userType)
				record.phase = 'checkout'
				save()
				const checkout = new LiveNonProdCheckoutPage(page)
				await checkout.verifyCheckoutPageLoads(page)
				// This initial generator uses pickup to avoid delivery coverage and scheduling dependencies.
				await expect(checkout.pickUpLocationTitle).toBeVisible()
				await checkout.firstNameField.fill(customerName)
				await checkout.lastNameField.fill(customerName)
				if (userType === 'med') {
					await checkout.completeMedCheckout(page, '', '', true)
				} else {
					await checkout.completeRecCheckout(page, '', '')
				}
				await expect(checkout.displayedFirstName).toHaveText(customerName)
				await expect(checkout.displayedLastName).toHaveText(customerName)
				assertEnvironmentUrl(page.url(), environment)
				await expect(checkout.orderReviewSection).toBeVisible()
				await checkout.passwordCheckoutField.fill(process.env.CHECKOUT_PASSWORD!)
				await checkout.submitPasswordButton.click()
				await expect(checkout.placeOrderButton).toBeVisible()
				await expect(checkout.placeOrderButton).toBeEnabled()
				record.status = 'submitting'
				record.phase = 'submission'
				save()
				await checkout.placeOrderButton.click()
				const confirmation = new OrderConfirmationPage(page)
				// Capture the ID before any later confirmation or POS assertion can fail.
				await expect(confirmation.orderNumberElement).toBeVisible({ timeout: 60000 })
				record.orderId = await confirmation.getOrderNumber()
				expect(record.orderId).toMatch(/^\d+$/)
				record.status = 'created'
				record.phase = 'verification'
				save()
				// The launcher verifies all captured IDs through the API after Playwright
				// exits, including IDs from a partially failed checkout suite.
			} catch (error) {
				// Keep submitting/created states: a checkout timeout can still have created
				// an order. Never resubmit automatically when the outcome is ambiguous.
				if (record.status === 'started') record.status = 'failed-before-submit'
				save()
				throw error
			}
		})
	}
}
