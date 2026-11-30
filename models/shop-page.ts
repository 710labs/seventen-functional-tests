import test, { Browser, expect, Locator, Page, TestInfo } from '@playwright/test'
require('dotenv').config({ path: require('find-config')('.env') })
import { isMedicalUsage, type TestUsageType } from '../utils/usage-types'
import { moneyInCents } from './components/order-pricing'
import { ProductQuantityUnavailableError, type CartPage } from './cart-page'

type GoToCartOptions = {
	requireItems?: boolean
}

type AddProductsToCartOptions = {
	exactItemCount?: boolean
	cartButtonDestination?: string
}

export class ProductInventoryUnavailableError extends Error {}
export class RecreationalInventoryUnavailableError extends ProductInventoryUnavailableError {}

type AddToCartResult = {
	added: boolean
	errorText: string | null
	reservedStockRejected?: true
}

type CartLoadState = {
	hasCartItem: boolean
	hasCheckoutButton: boolean
	hasCartTitle: boolean
	hasEmptyCartText: boolean
	url: string
}

type FulfillmentReadyState = {
	hasAddToCartButton: boolean
	hasWaitlistButton: boolean
	hasFulfillmentNav: boolean
	hasOpenFulfillmentModal: boolean
	url: string
}

export type ShopFulfillment = 'Pickup' | 'Delivery'

export type StorefrontProductCandidate = {
	menuIndex: number
	name: string
	price: number
	sku: string | null
	productId?: number
	medicalOnly: boolean
}

export type CategoryProductCandidate = StorefrontProductCandidate & {
	productId: number
	categoryIds: number[]
	unitPrice: string
	maxQuantity?: number
	hasBulkOffer?: boolean
	bulkOfferTiers?: { min: number; max: number; amountPerUnit: string }[]
}

export type MinimumOrderBannerState = {
	isVisible: boolean
	text: string | null
	remainingAmount: number | null
}

export type StorefrontCheckoutState = {
	isVisible: boolean
	isEnabled: boolean
	isReachable: boolean
	url: string
}

export type MinimumOrderCartBuildStep = {
	banner: MinimumOrderBannerState
	checkoutState: StorefrontCheckoutState
	expectedRemainingAmount: number | null
	productName: string
	quantityAdded: number
	sku: string | null
	subtotal: number
}

export type MinimumOrderCartBuildSummary = {
	configuredMinimum: number
	finalBanner: MinimumOrderBannerState
	finalCheckoutState: StorefrontCheckoutState
	finalSubtotal: number
	fulfillment: ShopFulfillment
	observedUnderMinimum: boolean
	productsAdded: number
	steps: MinimumOrderCartBuildStep[]
}

const minimumOrderNoticeSelector = [
	'.wc-proceed-to-checkout .wcse-checkout-button.wcse-warning-button',
	'.wcse-checkout-button.wcse-warning-button',
	'.woocommerce-error',
	'.woocommerce-message',
	'.woocommerce-info',
	'.wc-block-components-notice-banner',
	'.wpse-snacktoast',
	'[role="alert"]',
].join(', ')

const storefrontAddToCartSelector = [
	'a.add_to_cart_button',
	'button.add_to_cart_button',
	'button.product_type_simple.fasd_to_cart.ajax_groove',
	'button.fasd_to_cart',
	'[data-product_sku].fasd_to_cart',
	'[data-product_sku].add_to_cart_button',
].join(', ')
const storefrontWaitlistButtonSelector = 'button.waitlist-button[data-product_id]'

const stockRejectionMessage = /out of stock|insufficient stock|only\s+\d+\s+left|not enough stock/i
const medicalOnlyProductBadge = '.medOnly, .med-metabadge'
const medicalOnlyProductText = /\bmed(?:ical)?(?:[\s-]+only|\s+card\s+required)\b/i
const defaultDeliveryAddress = '123 Rodeo Dr Beverly Hills'

export class ShopPage {
	readonly baseUrl: string
	readonly page: Page
	readonly browserName: any
	readonly workerInfo: TestInfo
	readonly addProductButtons
	readonly passwordField: Locator
	readonly lostPasswordLink: Locator
	readonly rememberMeCheckBox: Locator
	readonly loginButton: Locator
	readonly createAccountLink: Locator
	readonly cartTitle: Locator
	constructor(page: Page, browserName: any, workerInfo: TestInfo, private readonly fulfillmentOptions: { deliveryAddress?: string } = {}) {
		this.page = page
		this.browserName = browserName
		this.workerInfo = workerInfo
		this.baseUrl = process.env.BASE_URL
		this.cartTitle = this.page.locator('h1.injected-title:has-text("Cart")')
	}

	async randomizeCartItems() {
		return Math.random() * (2 - -2 + -2)
	}

	private parseStorefrontCartItemCount(text: string) {
		const normalizedText = text.replace(/\s+/g, ' ').trim()
		const parenthesizedCount = normalizedText.match(/\((\d+)\)/)

		if (parenthesizedCount) {
			return Number(parenthesizedCount[1])
		}

		const labeledCount = normalizedText.match(/\b(?:cart|bag)\s*:?\s*(\d+)\b/i)

		if (labeledCount) {
			return Number(labeledCount[1])
		}

		const plainCount = normalizedText.match(/^(\d+)\s*(?:items?)?$/i)

		if (plainCount) {
			return Number(plainCount[1])
		}

		return null
	}

	private async getStorefrontCartItemCount() {
		const cartLinks = this.page.locator(
			'a[href*="/cart"], a.cart-contents, .cart-contents, .wpse-cart-count, .cart-count',
		)
		const linkCount = await cartLinks.count().catch(() => 0)

		for (let index = 0; index < linkCount; index += 1) {
			const cartLink = cartLinks.nth(index)
			const isVisible = await cartLink.isVisible().catch(() => false)

			if (!isVisible) {
				continue
			}

			const text = (await cartLink.textContent().catch(() => '')) || ''
			const textCount = this.parseStorefrontCartItemCount(text)

			if (textCount !== null) {
				return textCount
			}

			for (const attribute of ['data-count', 'data-cart-count']) {
				const value = await cartLink.getAttribute(attribute).catch(() => null)
				const parsedValue = Number(value)

				if (value !== null && Number.isFinite(parsedValue)) {
					return parsedValue
				}
			}
		}

		const cartDrawer = this.page.locator('#cartDrawer')

		if (await cartDrawer.isVisible().catch(() => false)) {
			return cartDrawer.locator('.cart_item, .woocommerce-cart-form__cart-item').count()
		}

		return 0
	}

	private getCartPath() {
		if ((process.env.BASE_URL ?? '').includes('thelist.theflowery.co')) {
			return '/reservations/'
		}

		return '/cart/'
	}

	private async getCartLoadState(): Promise<CartLoadState> {
		return {
			hasCartItem: await this.page
				.locator('.cart_item')
				.first()
				.isVisible()
				.catch(() => false),
			hasCheckoutButton: await this.page
				.locator('.checkout-button')
				.first()
				.isVisible()
				.catch(() => false),
			hasCartTitle: await this.page
				.locator('h1:has-text("Cart"), h1.injected-title:has-text("Cart")')
				.first()
				.isVisible()
				.catch(() => false),
			hasEmptyCartText: await this.page
				.getByText(/cart is currently empty/i)
				.first()
				.isVisible()
				.catch(() => false),
			url: this.page.url(),
		}
	}

	private isFlEnvironment() {
		const baseUrl = (process.env.BASE_URL ?? '').toLowerCase()
		const envId = (process.env.ENV_ID ?? '').toLowerCase()
		return baseUrl.includes('thelist.theflowery.co') || /(^|-)fl($|-)/.test(envId)
	}

	private isListDevEnvironment() {
		const baseUrl = (process.env.BASE_URL ?? this.baseUrl ?? '').toLowerCase()
		const envId = (process.env.ENV_ID ?? '').toLowerCase()
		const currentUrl = this.page.url().toLowerCase()

		return (
			baseUrl.includes('thelist-dev.710labs.com') ||
			currentUrl.includes('thelist-dev.710labs.com') ||
			/^dev-(?:ca|mi|co|nj)$/.test(envId)
		)
	}

	private getFulfillmentPath(fulfillment: string) {
		if (fulfillment.toLowerCase() === 'pickup') {
			return '/#pickup'
		}
		return this.isFlEnvironment() ? '/#deliver' : '/#pickup-deliver'
	}

	private async getBodyPreview() {
		const bodyText = await this.page
			.locator('body')
			.innerText({ timeout: 1000 })
			.catch(() => '')

		return bodyText.replace(/\s+/g, ' ').trim().slice(0, 500)
	}

	private async getBodyText() {
		return this.page.evaluate(() => document.body.innerText || '')
	}

	private parseMoney(text: string) {
		const normalized = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/)

		if (!normalized) {
			return null
		}

		return Number.parseFloat(normalized[0])
	}

	private roundMoney(value: number) {
		return Math.round(value * 100) / 100
	}

	private hasMinimumOrderBlockText(text: string) {
		const normalizedText = text.replace(/\s+/g, ' ').toLowerCase()

		return (
			/(?:order|pickup|delivery) minimum (?:is )?not met/.test(normalizedText) ||
			/add\s+\$?\d+(?:\.\d+)?(?:\s+to check out|\s+or\b)/.test(normalizedText)
		)
	}

	private parseMinimumOrderRemainingAmount(text: string) {
		const remainingMatch = text
			.replace(/,/g, '')
			.match(/add\s+\$?\s*(\d+(?:\.\d+)?)(?=\s*(?:to\s+check\s*out|or\b|\.|$))/i)

		if (!remainingMatch) {
			return null
		}

		return Number.parseFloat(remainingMatch[1])
	}

	private async collectVisibleTexts(locator: Locator, limit = 20) {
		const texts: string[] = []
		const count = await locator.count().catch(() => 0)

		for (let index = 0; index < count && texts.length < limit; index += 1) {
			const item = locator.nth(index)
			const isVisible = await item.isVisible().catch(() => false)

			if (!isVisible) {
				continue
			}

			const text = (
				(await item.textContent().catch(() => null)) ||
				(await item.getAttribute('value').catch(() => null)) ||
				''
			)
				.replace(/\s+/g, ' ')
				.trim()

			if (text) {
				texts.push(text)
			}
		}

		return texts
	}

	private async getVisibleFulfillmentOptionTexts() {
		const modalRoot = await this.getVisibleFulfillmentModalRoot()

		if (modalRoot) {
			return this.collectVisibleTexts(
				modalRoot.locator('button, [role="button"], [role="tab"], label, a, input[type="submit"]'),
			)
		}

		return this.collectVisibleTexts(
			this.page.locator(
				[
					'#fulfillmentElement button',
					'#fulfillmentElement [role="button"]',
					'#fulfillmentElement label',
					'.wcseZone[data-revealed="fulfillment"] button',
					'.wcseZone[data-revealed="fulfillment"] [role="button"]',
					'[role="dialog"] button',
					'[role="dialog"] [role="button"]',
				].join(', '),
			),
		)
	}

	private async getVisibleFulfillmentSubmitTexts() {
		const modalRoot = await this.getVisibleFulfillmentModalRoot()

		if (modalRoot) {
			return this.collectVisibleTexts(
				modalRoot.locator(
					'#fulfillerSubmit, button:has-text("Submit"), a:has-text("Submit"), [role="button"]:has-text("Submit"), input[type="submit"]',
				),
			)
		}

		return this.collectVisibleTexts(
			this.page.locator(
				[
					'#fulfillerSubmit',
					'#fulfillmentElement button',
					'#fulfillmentElement a',
					'#fulfillmentElement [role="button"]',
					'.wcseZone[data-revealed="fulfillment"] button',
					'.wcseZone[data-revealed="fulfillment"] a',
					'.wcseZone[data-revealed="fulfillment"] [role="button"]',
					'input[type="submit"]',
				].join(', '),
			),
		)
	}

	private async findFirstVisibleLocator(candidates: Locator[], timeout = 2000) {
		const deadline = Date.now() + timeout

		while (Date.now() < deadline) {
			for (const candidate of candidates) {
				const count = await candidate.count().catch(() => 0)

				for (let index = 0; index < count; index += 1) {
					const item = candidate.nth(index)

					if (await item.isVisible({ timeout: 100 }).catch(() => false)) {
						return item
					}
				}

				if (count === 0 && (await candidate.isVisible({ timeout: 100 }).catch(() => false))) {
					return candidate
				}
			}

			await this.page.waitForTimeout(100)
		}

		return null
	}

	private async getVisibleFulfillmentModalRoot(timeout = 1000) {
		const headingPattern = /how do you want your order/i
		const candidates = [
			this.page
				.locator('.wcseZone[data-revealed="fulfillment"] #fulfillmentElement')
				.filter({ hasText: headingPattern }),
			this.page.locator('#fulfillmentElement').filter({ hasText: headingPattern }),
			this.page.locator('[role="dialog"]').filter({ hasText: headingPattern }),
			this.page
				.locator('.wcseZone[data-revealed="fulfillment"]')
				.filter({ hasText: headingPattern }),
		]

		return this.findFirstVisibleLocator(candidates, timeout)
	}

	private async findFulfillmentOption(
		fulfillment: string,
		timeout = 2000,
		modalOnly = false,
	) {
		const exactFulfillment = new RegExp(`^${fulfillment}$`, 'i')
		const modalRoot = modalOnly ? await this.getVisibleFulfillmentModalRoot(timeout) : null
		const modalCandidates = modalRoot
			? [
					modalRoot.getByRole('button', { name: exactFulfillment }),
					modalRoot.getByRole('tab', { name: exactFulfillment }),
					modalRoot.getByText(fulfillment, { exact: true }),
					modalRoot.locator(`label:has-text("${fulfillment}")`),
					modalRoot
						.locator('button, [role="button"], [role="tab"]')
						.filter({ hasText: exactFulfillment }),
				]
			: [
					this.page
						.locator('.wcseZone[data-revealed="fulfillment"] #fulfillmentElement')
						.getByRole('button', { name: exactFulfillment }),
					this.page
						.locator('.wcseZone[data-revealed="fulfillment"]')
						.getByRole('button', { name: exactFulfillment }),
					this.page
						.locator('[role="dialog"]')
						.filter({ hasText: /how do you want your order/i })
						.getByRole('button', { name: exactFulfillment }),
					this.page.locator('#fulfillmentElement').getByText(fulfillment, { exact: true }),
					this.page.locator('#fulfillmentElement').locator(`label:has-text("${fulfillment}")`),
					this.page
						.locator('#fulfillmentElement')
						.locator('button, [role="button"]')
						.filter({ hasText: exactFulfillment }),
				]
		const pageCandidates = [
			this.page.locator(`label:has-text("${fulfillment}")`),
			this.page.getByRole('button', { name: exactFulfillment }),
			this.page.getByRole('tab', { name: exactFulfillment }),
			this.page.locator(`button:has-text("${fulfillment}")`),
			this.page.locator(`[role="button"]:has-text("${fulfillment}")`),
		]
		const candidates = modalOnly ? modalCandidates : [...modalCandidates, ...pageCandidates]

		return this.findFirstVisibleLocator(candidates, timeout)
	}

	private async isFulfillmentModalOpen() {
		return (await this.getVisibleFulfillmentModalRoot(500)) !== null
	}

	private async findFulfillmentSubmitButton() {
		const modalRoot = await this.getVisibleFulfillmentModalRoot()
		const submitButtonCandidates = modalRoot
			? [
					modalRoot.locator('#fulfillerSubmit'),
					modalRoot.locator('button.wpse-button-primary:has-text("Submit")'),
					modalRoot.locator('button:has-text("Submit")'),
					modalRoot.locator('a.wpse-button-primary:has-text("Submit")'),
					modalRoot.locator('[role="button"]:has-text("Submit")'),
					modalRoot.getByRole('button', { name: /^submit$/i }),
					modalRoot.locator('input[type="submit"][value="Submit"]'),
				]
			: [
					this.page.locator('#fulfillerSubmit'),
					this.page.locator('#fulfillmentElement button.wpse-button-primary:has-text("Submit")'),
					this.page.locator('#fulfillmentElement button:has-text("Submit")'),
					this.page.locator('#fulfillmentElement a.wpse-button-primary:has-text("Submit")'),
					this.page.locator('#fulfillmentElement [role="button"]:has-text("Submit")'),
					this.page.locator('.wcseZone[data-revealed="fulfillment"] button.wpse-button-primary:has-text("Submit")'),
					this.page.locator('.wcseZone[data-revealed="fulfillment"] button:has-text("Submit")'),
					this.page.locator('.wcseZone[data-revealed="fulfillment"] a.wpse-button-primary:has-text("Submit")'),
					this.page.locator('.wcseZone[data-revealed="fulfillment"] [role="button"]:has-text("Submit")'),
					this.page.getByRole('button', { name: /^submit$/i }),
					this.page.locator('button:has-text("Submit")'),
					this.page.locator('[role="button"]:has-text("Submit")'),
					this.page.locator('.wpse-button-primary:has-text("Submit")'),
					this.page.locator('a:has-text("Submit")'),
					this.page.locator('input[type="submit"][value="Submit"]'),
				]

		return this.findFirstVisibleLocator(submitButtonCandidates, 2000)
	}

	private async resolveOpenFulfillmentModal(fulfillment: string) {
		if (!(await this.isFulfillmentModalOpen())) {
			return false
		}

		const fulfillmentOption = await this.findFulfillmentOption(fulfillment, 5000, true)

		if (!fulfillmentOption) {
			throw new Error(
				[
					`Fulfillment modal is open but no visible "${fulfillment}" option was found inside it.`,
					`Current URL: ${this.page.url()}`,
					`Visible fulfillment option texts: ${(await this.getVisibleFulfillmentOptionTexts()).join(' | ') || 'none'}`,
					`Visible submit texts: ${(await this.getVisibleFulfillmentSubmitTexts()).join(' | ') || 'none'}`,
					`Body preview: ${await this.getBodyPreview()}`,
				].join('\n'),
			)
		}

		await fulfillmentOption.click({ force: true })
		await this.page.waitForTimeout(250)

		if (fulfillment.toLowerCase() === 'delivery') {
			await this.fillDeliveryAddressIfPresent()
		}

		if (!(await this.isFulfillmentModalOpen())) {
			await this.page.waitForTimeout(500)
			return true
		}

		const submitButton = await this.findFulfillmentSubmitButton()

		if (submitButton) {
			await submitButton.click({ force: true })
			await this.page.waitForTimeout(500)

			if (fulfillment.toLowerCase() === 'delivery') {
				await this.fillDeliveryAddressIfPresent()
			}

			await expect
				.poll(async () => this.isFulfillmentModalOpen(), {
					message: `Expected fulfillment modal to close after submitting ${fulfillment}`,
					timeout: 10000,
				})
				.toBe(false)
			await this.page.waitForTimeout(500)
			return true
		}

		throw new Error(
			[
				`Fulfillment modal is open for "${fulfillment}" but no visible Submit control was found.`,
				`Current URL: ${this.page.url()}`,
				`Visible fulfillment option texts: ${(await this.getVisibleFulfillmentOptionTexts()).join(' | ') || 'none'}`,
				`Visible submit texts: ${(await this.getVisibleFulfillmentSubmitTexts()).join(' | ') || 'none'}`,
				`Body preview: ${await this.getBodyPreview()}`,
			].join('\n'),
		)
	}

	private async fillDeliveryAddressIfPresent() {
		const deliveryAddressInput = this.page.locator('#fasd_address').first()
		const isAddressVisible = await deliveryAddressInput
			.isVisible({ timeout: 2000 })
			.catch(() => false)

		if (!isAddressVisible) {
			return
		}

		const address = this.fulfillmentOptions.deliveryAddress || process.env.ADMIN_DROP_DELIVERY_ADDRESS || defaultDeliveryAddress
		await deliveryAddressInput.fill(address)

		const hasAutocompleteSuggestion = await this.page
			.locator('.pac-item')
			.first()
			.isVisible({ timeout: 5000 })
			.catch(() => false)

		if (hasAutocompleteSuggestion) {
			await deliveryAddressInput.press('ArrowDown')
		}

		await deliveryAddressInput.press('Enter')

		const deliveryAddressSubmitButton = this.page
			.locator('button.wpse-button-primary.fasd-form-submit')
			.first()
		const hasSubmitButton = await deliveryAddressSubmitButton
			.isVisible({ timeout: 2000 })
			.catch(() => false)

		if (hasSubmitButton) {
			await deliveryAddressSubmitButton.click()
			await this.page.waitForTimeout(500)
		}
	}

	private async getFulfillmentReadyState(): Promise<FulfillmentReadyState> {
		return {
			hasAddToCartButton: await this.page
				.locator(storefrontAddToCartSelector)
				.first()
				.isVisible()
				.catch(() => false),
			hasWaitlistButton: await this.getJoinWaitlistButtons(this.page.locator('li.product'))
				.first()
				.isVisible()
				.catch(() => false),
			hasFulfillmentNav: await this.page
				.locator('button.wcse-nav')
				.first()
				.isVisible()
				.catch(() => false),
			hasOpenFulfillmentModal: await this.isFulfillmentModalOpen(),
			url: this.page.url(),
		}
	}

	private async waitForFulfillmentReady(fulfillment: string) {
		const deadline = Date.now() + 15_000
		let lastState: FulfillmentReadyState | null = null

		while (Date.now() < deadline) {
			lastState = await this.getFulfillmentReadyState()

			if (
				!lastState.hasOpenFulfillmentModal &&
				(lastState.hasFulfillmentNav || lastState.hasAddToCartButton || lastState.hasWaitlistButton)
			) {
				return
			}

			await this.page.waitForTimeout(500)
		}

		throw new Error(
			[
				`Fulfillment did not initialize for "${fulfillment}" within 15000ms.`,
				`Current URL: ${lastState?.url || this.page.url()}`,
				`Fulfillment nav visible: ${lastState?.hasFulfillmentNav ?? false}`,
				`Fulfillment modal open: ${lastState?.hasOpenFulfillmentModal ?? false}`,
				`Add-to-cart button visible: ${lastState?.hasAddToCartButton ?? false}`,
				`Join Waitlist button visible: ${lastState?.hasWaitlistButton ?? false}`,
				`Body preview: ${await this.getBodyPreview()}`,
			].join('\n'),
		)
	}

	private async ensureFulfillmentSelected(fulfillment: string) {
		if (await this.resolveOpenFulfillmentModal(fulfillment)) {
			await this.waitForFulfillmentReady(fulfillment)
			return
		}

		if (process.env.NEXT_VERSION !== 'true') {
			return
		}

		const fulfillmentNav = this.page.locator('button.wcse-nav').first()

		if (
			(await fulfillmentNav.isVisible({ timeout: 2000 }).catch(() => false)) &&
			!(await this.isFulfillmentModalOpen())
		) {
			const currentFulfillment = ((await fulfillmentNav.textContent().catch(() => '')) || '').toLowerCase()

			if (currentFulfillment.includes(fulfillment.toLowerCase())) {
				await this.waitForFulfillmentReady(fulfillment)
				return
			}

			await fulfillmentNav.click()
			await this.page.waitForTimeout(500)

			if (await this.resolveOpenFulfillmentModal(fulfillment)) {
				await this.waitForFulfillmentReady(fulfillment)
				return
			}
		}

		let fulfillmentOption = await this.findFulfillmentOption(fulfillment)

		if (fulfillmentOption) {
			await fulfillmentOption.click({ force: true })

			if (fulfillment.toLowerCase() === 'delivery') {
				await this.fillDeliveryAddressIfPresent()
			}

			if (await this.resolveOpenFulfillmentModal(fulfillment)) {
				await this.waitForFulfillmentReady(fulfillment)
				return
			}

			await this.waitForFulfillmentReady(fulfillment)
			return
		}

		if (!fulfillmentOption) {
			await this.page.goto(this.getFulfillmentPath(fulfillment))
			await this.page.waitForTimeout(1000)

			if (await this.resolveOpenFulfillmentModal(fulfillment)) {
				await this.waitForFulfillmentReady(fulfillment)
				return
			}

			if (
				(await fulfillmentNav.isVisible({ timeout: 2000 }).catch(() => false)) &&
				!(await this.isFulfillmentModalOpen())
			) {
				const currentFulfillment = ((await fulfillmentNav.textContent().catch(() => '')) || '').toLowerCase()

				if (currentFulfillment.includes(fulfillment.toLowerCase())) {
					await this.waitForFulfillmentReady(fulfillment)
					return
				}

				await fulfillmentNav.click()
				await this.page.waitForTimeout(500)

				if (await this.resolveOpenFulfillmentModal(fulfillment)) {
					await this.waitForFulfillmentReady(fulfillment)
					return
				}
			}

			fulfillmentOption = await this.findFulfillmentOption(fulfillment, 10_000)
		}

		if (!fulfillmentOption) {
			throw new Error(
					[
						`Could not find a visible "${fulfillment}" fulfillment option.`,
						`Current URL: ${this.page.url()}`,
						`Fulfillment nav visible: ${await fulfillmentNav.isVisible().catch(() => false)}`,
						`Fulfillment modal open: ${await this.isFulfillmentModalOpen()}`,
						`Visible fulfillment option texts: ${(await this.getVisibleFulfillmentOptionTexts()).join(' | ') || 'none'}`,
						`Visible submit texts: ${(await this.getVisibleFulfillmentSubmitTexts()).join(' | ') || 'none'}`,
						`Add-to-cart button visible: ${await this.page.locator(storefrontAddToCartSelector).first().isVisible().catch(() => false)}`,
						`Body preview: ${await this.getBodyPreview()}`,
					].join('\n'),
			)
		}

		await fulfillmentOption.click({ force: true })

		if (fulfillment.toLowerCase() === 'delivery') {
			await this.fillDeliveryAddressIfPresent()
		}

		await this.resolveOpenFulfillmentModal(fulfillment)

		if (fulfillment.toLowerCase() === 'delivery') {
			await this.fillDeliveryAddressIfPresent()
		}

		await this.waitForFulfillmentReady(fulfillment)
	}

	private getProductCardsForUsage(usage: TestUsageType) {
		let products = this.page.locator('li.product')

		if (!isMedicalUsage(usage)) {
			products = products
				.filter({ hasNot: this.page.locator(medicalOnlyProductBadge) })
				.filter({ hasNotText: medicalOnlyProductText })
		}

		return products
	}

	private getAddableProductCards(usage: TestUsageType = 'recreational') {
		return this.getProductCardsForUsage(usage).filter({ hasNotText: /Sold Out/i })
	}

	private getJoinWaitlistButtons(products: Locator) {
		return products.locator(storefrontWaitlistButtonSelector)
			.and(this.page.getByRole('button', { name: /^join (?:the )?wait\s*list$/i }))
			.filter({ visible: true })
	}

	private async tryJoinProductWaitlist(fulfillment: ShopFulfillment, usage: TestUsageType): Promise<boolean> {
		const products = this.getProductCardsForUsage(usage).filter({ visible: true })
		const joinButtons = this.getJoinWaitlistButtons(products)
		if (!await joinButtons.first().isVisible()) return false

		const cartButtons = this.getAddableProductCards(usage)
			.locator(storefrontAddToCartSelector)
			.filter({ visible: true })
		for (const button of await cartButtons.all()) {
			if (await button.isEnabled()) return false
		}

		const medicalProducts = products.filter({ has: this.page.locator(medicalOnlyProductBadge) })
			.or(products.filter({ hasText: medicalOnlyProductText }))
		const enabled = this.page.locator(':enabled:not([aria-disabled="true"])')
		const medicalButton = this.getJoinWaitlistButtons(medicalProducts).and(enabled).first()
		const enabledButton = joinButtons.and(enabled).first()
		let button = await enabledButton.isVisible() ? enabledButton : joinButtons.first()
		if (isMedicalUsage(usage) && await medicalButton.isVisible()) button = medicalButton

		await test.step('Join and confirm the product waitlist', async () => {
			const productId = await button.getAttribute('data-product_id')
			if (!productId || !/^[1-9]\d*$/.test(productId)) {
				throw new Error('The Join Waitlist button must identify a product')
			}
			await button.click({ timeout: 10000 })

			const modal = this.page.locator('#waitlistElement')
			const submit = modal.locator('#waitlistSubmit')
			await expect(submit).toBeVisible()
			await expect(modal.locator('#waitlist_product_id')).toHaveValue(productId)
			await expect(modal.locator('#waitlist_method')).toHaveValue(fulfillment.toLowerCase())
			await submit.click()

			const confirmation = products.locator(
				`button.waitlist-button.on-waitlist[data-product_id="${productId}"][aria-disabled="true"]`,
			).filter({ hasText: /^\s*on wait\s*list\s*$/i, visible: true })
			const error = modal.locator('#waitlist_error').filter({ hasText: /\S/, visible: true })
			await expect(confirmation.or(error).first(), 'Expected a waitlist confirmation or submission error')
				.toBeVisible({ timeout: 30000 })
			await expect(error, 'Waitlist submission was rejected').toBeHidden()
			await expect(confirmation.first(), 'Expected the selected product to show On waitlist').toBeVisible()
		})
		return true
	}

	private async readProductCandidate(
		products: Locator,
		menuIndex: number,
	): Promise<StorefrontProductCandidate | null> {
		const productCard = products.nth(menuIndex)
		const isVisible = await productCard.isVisible().catch(() => false)

		if (!isVisible) {
			return null
		}

		const addToCartButton = productCard.locator(storefrontAddToCartSelector).first()
		const hasAddButton = await addToCartButton.isVisible().catch(() => false) &&
			await addToCartButton.isEnabled()

		if (!hasAddButton) {
			return null
		}

		// The offer chips contain .amount elements too ($5/$7 off). They are
		// discount amounts, not candidate prices for any shopping flow.
		const priceLocators = productCard.locator(':is(.price, .woocommerce-Price-amount, bdi):not(.svntn-wdr-offers *)')
		const priceCount = await priceLocators.count()
		const parsedPrices: number[] = []

		for (let index = 0; index < priceCount; index += 1) {
			const priceLocator = priceLocators.nth(index)
			const isPriceVisible = await priceLocator.isVisible().catch(() => false)

			if (!isPriceVisible) {
				continue
			}

			const parsedPrice = this.parseMoney((await priceLocator.textContent()) || '')

			if (parsedPrice !== null && parsedPrice > 0) {
				parsedPrices.push(parsedPrice)
			}
		}

		if (parsedPrices.length === 0) {
			return null
		}

		const name = (
			(await productCard
				.locator('.woocommerce-loop-product__title, h2, h3, a')
				.first()
				.textContent()
				.catch(() => '')) || `Product at menu index ${menuIndex}`
		)
			.replace(/\s+/g, ' ')
			.trim()
		const sku = await addToCartButton.getAttribute('data-product_sku').catch(() => null)
		const rawId = await addToCartButton.getAttribute('data-product_id') ||
			await addToCartButton.getAttribute('data-id')

		return {
			menuIndex,
			name,
			price: Math.min(...parsedPrices),
			sku,
			medicalOnly: (await productCard.locator(medicalOnlyProductBadge).count()) > 0 ||
				medicalOnlyProductText.test(await productCard.textContent() || ''),
			...(rawId && /^\d+$/.test(rawId) ? { productId: Number(rawId) } : {}),
		}
	}

	private async acceptCartConflictIfPresent() {
		const conflictModal = this.page.locator('.wpse-drawer[data-module="cart-conflict"]')
		const isVisible = await conflictModal.isVisible({ timeout: 3000 }).catch(() => false)

		if (!isVisible) {
			return
		}

		const startNewCartButton = conflictModal.getByRole('button', { name: /start a new cart/i })
		await expect(startNewCartButton).toBeVisible()
		await startNewCartButton.click()
		await expect(conflictModal).toBeHidden({ timeout: 10000 })
	}

	private async closeCartDrawerIfPresent() {
		const cartDrawer = this.page.locator('#cartDrawer')
		const isVisible = await cartDrawer.isVisible({ timeout: 2000 }).catch(() => false)

		if (!isVisible) {
			return
		}

		const closeButtonSelector =
			'button.wpse-button-mobsaf.wpse-button-close.wpse-closerizer'
		const drawerCloseButton = cartDrawer.locator(closeButtonSelector).first()
		const fallbackCloseButton = this.page.locator(closeButtonSelector).last()
		const closeButton =
			(await drawerCloseButton.count()) > 0 ? drawerCloseButton : fallbackCloseButton

		if ((await closeButton.count()) > 0) {
			await closeButton.evaluate((element: HTMLElement) => element.click())
			await cartDrawer.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
		}

		if (await cartDrawer.isVisible().catch(() => false)) {
			const cartToggle = this.page.locator('a.wpse-cart-openerize').first()

			if ((await cartToggle.count()) > 0) {
				await cartToggle.evaluate((element: HTMLElement) => element.click())
				await cartDrawer.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {})
			}
		}

		if (await cartDrawer.isVisible().catch(() => false)) {
			throw new Error(`Unable to close the storefront cart drawer. Current URL: ${this.page.url()}`)
		}
	}

	private async dismissReservedStockNoticeIfPresent(): Promise<string | null> {
		const stockMessage = this.page
			.locator('.notyf__message li[data-added_by_reserved_stock_pro="1"]:visible')
			.filter({ hasText: stockRejectionMessage })
		const notice = this.page.locator('.notyf__wrapper').filter({ has: stockMessage }).first()

		if (!(await notice.isVisible())) return null

		const errorText = (await notice.locator(stockMessage).first().innerText()).replace(/\s+/g, ' ').trim()
		await notice.locator('button.notyf__dismiss-btn').click({ timeout: 5000 })
		await notice.waitFor({ state: 'hidden', timeout: 5000 })
		return errorText
	}

	private async waitForAddToCartResult(
		productName: string,
		previousCartCount: number,
	): Promise<AddToCartResult> {
		const cartDrawer = this.page.locator('#cartDrawer')
		const cartDrawerProduct = cartDrawer.getByText(productName, { exact: false }).first()
		const notices = this.page.locator(
			'.woocommerce-error, .woocommerce-message, .wc-block-components-notice-banner, .wpse-snacktoast, [role="alert"]',
		)
		const deadline = Date.now() + 10000

		while (Date.now() < deadline) {
			const stockRejection = await this.dismissReservedStockNoticeIfPresent()
			if (stockRejection) {
				return { added: false, errorText: stockRejection, reservedStockRejected: true }
			}

			const noticeCount = await notices.count()

			for (let index = 0; index < noticeCount; index += 1) {
				const notice = notices.nth(index)

				if (!(await notice.isVisible().catch(() => false))) {
					continue
				}

				const text = ((await notice.textContent().catch(() => '')) || '')
					.replace(/\s+/g, ' ')
					.trim()

				if (/cannot add|only\s+\d+\s+left|out of stock|insufficient stock|not available/i.test(text)) {
					return { added: false, errorText: text }
				}
			}

			const currentCartCount = await this.getStorefrontCartItemCount()

			if (
				currentCartCount > previousCartCount ||
				(await cartDrawerProduct.isVisible().catch(() => false))
			) {
				return { added: true, errorText: null }
			}

			await this.page.waitForTimeout(250)
		}

		return {
			added: false,
			errorText: [
				`No add-to-cart confirmation appeared after clicking "${productName}".`,
				`Current URL: ${this.page.url()}`,
				`Previous cart count: ${previousCartCount}`,
				`Current cart count: ${await this.getStorefrontCartItemCount()}`,
				`Cart drawer visible: ${await cartDrawer.isVisible().catch(() => false)}`,
				`Body preview: ${await this.getBodyPreview()}`,
			].join('\n'),
		}
	}

	private getProductCandidateKey(candidate: StorefrontProductCandidate) {
		return candidate.sku || `${candidate.name}:${candidate.menuIndex}`
	}

	private async tryAddStorefrontProduct(
		candidate: StorefrontProductCandidate,
		usage: TestUsageType,
		verifyInCart?: () => Promise<void>,
	): Promise<AddToCartResult> {
		const products = this.getAddableProductCards(usage)
		const productCard = candidate.productId
			? products.filter({ has: this.page.locator(`[data-product_id="${candidate.productId}"], [data-id="${candidate.productId}"]`) }).first()
			: products.nth(candidate.menuIndex)

		if (!(await productCard.isVisible().catch(() => false))) {
			return { added: false, errorText: `Product "${candidate.name}" is no longer visible` }
		}

		const addToCartButton = productCard.locator(storefrontAddToCartSelector).first()

		if (!(await addToCartButton.isVisible().catch(() => false))) {
			return { added: false, errorText: `Product "${candidate.name}" is no longer addable` }
		}

		await this.dismissReservedStockNoticeIfPresent()
		const previousCartCount = await this.getStorefrontCartItemCount()
		await addToCartButton.scrollIntoViewIfNeeded()
		await addToCartButton.click()

		let result: AddToCartResult
		try {
			await this.acceptCartConflictIfPresent()
			result = await this.waitForAddToCartResult(candidate.name, previousCartCount)
		} finally {
			await this.closeCartDrawerIfPresent()
		}
		if (verifyInCart && !result.added && stockRejectionMessage.test(result.errorText || '')) {
			throw new ProductInventoryUnavailableError(result.errorText!)
		}
		if (verifyInCart) {
			// Counter/drawer changes are readiness hints. The exact cart quantity
			// decides success, including when those storefront hints never refresh.
			await verifyInCart()
			return { added: true, errorText: null }
		}
		return result
	}

	async getFulfillmentLabel(): Promise<string> {
		return (await this.page.locator('button.wcse-nav:visible').first().innerText()).replace(/\s+/g, ' ').trim()
	}

	async getFulfillmentTaxLocation(): Promise<{ country: string; state: string }> {
		const fulfillment = this.page.locator('#fulfillmentElement')
		await expect(fulfillment).toHaveCount(1)
		const method = await fulfillment.getAttribute('data-toggle')
		if (method !== 'pickup' && method !== 'delivery') throw new Error('Cannot determine the selected fulfillment method')
		const address = await fulfillment.locator(method === 'pickup'
			? '.wcse-reactive--destination-link' : '.wcse-reactive--origin').first().textContent()
		const state = /\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/.exec(address || '')?.[1]
		if (!state) throw new Error('Cannot determine the tax jurisdiction from the selected fulfillment address')
		return { country: 'US', state }
	}

	async isEmptyAuthenticatedStorefront(): Promise<boolean> {
		return await this.page.getByRole('link', { name: /^my account$/i }).first().isVisible() &&
			await this.page.locator('li.product:visible, .svntn-wdr-offers:visible, button.wcse-nav:visible, #fulfillmentElement:visible').count() === 0 &&
			await this.page.locator('input[name="post_password"]:visible, input[name="password"]:visible, input[name="email"]:visible').count() === 0
	}

	async openStorefrontForFulfillment(fulfillment: ShopFulfillment, { allowEmpty = false } = {}): Promise<boolean> {
		return test.step(`Open storefront for ${fulfillment}`, async () => {
			const response = await this.page.goto('/', { waitUntil: 'domcontentloaded' })
			expect(response?.ok(), 'The storefront document must load successfully').toBeTruthy()
			try {
				await this.ensureFulfillmentSelected(fulfillment)
			} catch (error) {
				if (allowEmpty && await this.isEmptyAuthenticatedStorefront()) return false
				throw error
			}
			try {
				await expect(this.page.locator('li.product').first()).toBeVisible()
			} catch (error) {
				if (allowEmpty && await this.page.locator('button.wcse-nav:visible').count() &&
					await this.page.locator('li.product:visible, .svntn-wdr-offers:visible').count() === 0) return false
				throw error
			}
			return true
		})
	}

	async clearStorefrontCart() {
		await test.step('Clear storefront cart', async () => {
			await this.goToCart()

			for (let pass = 0; pass < 20; pass += 1) {
				// Re-read rows after each cart update; an overlay can outlive a removed row.
				await expect(this.page.locator('.blockUI.blockOverlay:visible')).toHaveCount(0, { timeout: 30000 })
				const dismissNotice = this.page.locator('button.notyf__dismiss-btn:visible').first()
				if (await dismissNotice.isVisible()) await dismissNotice.click()
				const rows = this.page.locator('.cart_item')
				if (await rows.count() === 0) return
				const removeLink = rows.first().locator('.product-remove a, a.remove').first()
				const productId = await removeLink.getAttribute('data-product_id')
				if (!productId || !/^\d+$/.test(productId)) throw new Error('Cart removal requires a product ID')
				const target = rows.filter({ has: this.page.locator(`[data-product_id="${productId}"]`) })
				await removeLink.click()
				await expect(target, `Removed cart product ${productId}`).toHaveCount(0, { timeout: 30000 })
			}

			throw new Error('Unable to clear storefront cart after 20 remove attempts')
		})
	}

	async getAddableStorefrontProducts(
		usage: TestUsageType = 'recreational',
	): Promise<StorefrontProductCandidate[]> {
		return test.step('Inspect addable storefront products', async () => {
			await this.page.waitForSelector('li.product', { timeout: 10000 })
			const products = this.getAddableProductCards(usage)
			const productCount = await products.count()
			const candidates: StorefrontProductCandidate[] = []

			for (let index = 0; index < productCount; index += 1) {
				const candidate = await this.readProductCandidate(products, index)

				if (candidate) {
					candidates.push(candidate)
				}
			}

			return candidates
		})
	}

	async addStorefrontProduct(
		candidate: StorefrontProductCandidate,
		usage: TestUsageType = 'recreational',
		verifyInCart?: () => Promise<void>,
	) {
		await test.step(`Add storefront product "${candidate.name}"`, async () => {
			const result = await this.tryAddStorefrontProduct(candidate, usage, verifyInCart)

			if (!result.added) {
				if (result.reservedStockRejected || /no longer (visible|addable)/i.test(result.errorText || '')) {
					throw new ProductInventoryUnavailableError(result.errorText!)
				}
				throw new Error(result.errorText || `Unable to add "${candidate.name}" to the cart`)
			}
		})
	}

	async getCategoryIdsBySlug(slugs: string[], { allowMissing = false } = {}): Promise<Record<string, number>> {
		return test.step('Resolve product categories by slug in the current environment', async () => {
			const origin = new URL(this.page.url()).origin
			const categories: { id: number; slug: string }[] = []
			let totalPages = 1
			for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
				const response = await this.page.request.get(`${origin}/wp-json/wc/store/v1/products/categories`, {
					params: { per_page: 100, page: pageNumber }, maxRedirects: 0,
				})
				expect(response.ok(), 'Category metadata request must succeed without redirecting').toBeTruthy()
				totalPages = Number(response.headers()['x-wp-totalpages'] || 1)
				expect(Number.isSafeInteger(totalPages) && totalPages >= 0 && totalPages <= 100).toBeTruthy()
				const data = await response.json()
				expect(Array.isArray(data), 'Category metadata must be an array').toBeTruthy()
				expect(data.every(category => typeof category?.slug === 'string' && category.slug.length &&
					Number.isSafeInteger(category.id) && category.id > 0), 'Category metadata must contain valid slugs and IDs').toBeTruthy()
				categories.push(...data)
			}
			return Object.fromEntries(slugs.flatMap(slug => {
				const matches = categories.filter(category => category.slug === slug)
				if (allowMissing && matches.length === 0) return []
				expect(matches, `Exactly one product category must match slug "${slug}"`).toHaveLength(1)
				expect(Number.isSafeInteger(matches[0].id) && matches[0].id > 0).toBeTruthy()
				return [[slug, matches[0].id] as const]
			}))
		})
	}

	async getCategoryProducts(categoryIds: number[], usage: TestUsageType = 'recreational',
		{ readBulkOffers = false, readBulkTiers = false } = {}): Promise<CategoryProductCandidate[]> {
		return test.step('Match storefront inventory to product categories', async () => {
			const candidates = await this.getAddableStorefrontProducts(usage)
			const origin = new URL(this.page.url()).origin
			const catalogue = new Map<number, any>()
			for (const categoryId of categoryIds) {
				if (!Number.isSafeInteger(categoryId) || categoryId <= 0) throw new Error('Invalid category ID')
				let totalPages = 1
				for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
					const response = await this.page.request.get(`${origin}/wp-json/wc/store/v1/products`, {
						params: { category: categoryId, per_page: 100, page: pageNumber }, maxRedirects: 0,
					})
					expect(response.ok(), 'Category catalogue request must succeed without redirecting').toBeTruthy()
					totalPages = Number(response.headers()['x-wp-totalpages'] || 1)
					expect(Number.isSafeInteger(totalPages) && totalPages >= 0 && totalPages <= 100).toBeTruthy()
					const products = await response.json()
					expect(Array.isArray(products), 'Category endpoint must return products').toBeTruthy()
					expect(products.every(product => Number.isSafeInteger(product?.id) && product.id > 0 &&
						Array.isArray(product.categories)), 'Catalogue entries must contain product IDs and categories').toBeTruthy()
					for (const product of products) catalogue.set(product.id, product)
				}
			}
			const products = candidates.flatMap(candidate => {
				const matches = [...catalogue.values()].filter(product => candidate.productId
					? product.id === candidate.productId
					: candidate.sku && product.sku === candidate.sku)
				if (!matches.length) return []
				expect(matches, 'A storefront product must identify exactly one catalogue entry').toHaveLength(1)
				const product = matches[0]
				if (product.is_in_stock === false || product.is_purchasable === false) return []
				const limits = [product.low_stock_remaining, product.add_to_cart?.maximum, product.is_sold_individually ? 1 : undefined]
					.filter(value => value !== null && value !== undefined && value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= 0).map(Number)
				expect(product.prices.currency_code).toBe('USD')
				expect(product.prices.currency_minor_unit).toBe(2)
				expect(product.prices.price).toMatch(/^\d+$/)
				const price = Number(product.prices.price)
				expect(Number.isSafeInteger(price)).toBeTruthy()
				return [{ ...candidate, productId: product.id,
					categoryIds: product.categories.map(category => category.id), unitPrice: (price / 100).toFixed(2),
					...(limits.length ? { maxQuantity: Math.min(...limits) } : {}) }]
			}).sort((a, b) => a.productId - b.productId)
			if (!readBulkOffers && !readBulkTiers) return products
			const cards = this.getAddableProductCards(usage)
			if (readBulkTiers) {
				const matched = new Set(products.map(product => product.menuIndex))
				for (const candidate of candidates.filter(candidate => !matched.has(candidate.menuIndex))) {
					const offers = await this.storefrontProductOffers(cards.nth(candidate.menuIndex))
					if (await offers.locator('visible=true').first().isVisible()) {
						throw new Error(`Advertised bulk product ${candidate.productId || candidate.sku} has no supported category mapping`)
					}
				}
			}
			return Promise.all(products.map(async product => {
				const offers = await this.storefrontProductOffers(cards.nth(product.menuIndex))
				const hasBulkOffer = await offers.locator('visible=true').first().isVisible()
				let bulkOfferTiers: CategoryProductCandidate['bulkOfferTiers']
				if (hasBulkOffer && readBulkTiers) {
					await expect(offers).toHaveCount(1)
					await expect(offers.locator('.svntn-wdr-offers__label')).toHaveText('List member pricing', { ignoreCase: true })
					const chips = await offers.locator('.svntn-wdr-chip').evaluateAll(elements => elements.map(chip => ({
						threshold: chip.querySelector('strong')?.textContent || '',
						amount: chip.querySelector('.amount')?.textContent || '',
						text: chip.textContent || '',
					})))
					bulkOfferTiers = require('../support/bulk-discounts/advertised-rules.cjs').parseAdvertisedTiers(chips)
				}
				return { ...product, hasBulkOffer, ...(bulkOfferTiers ? { bulkOfferTiers } : {}) }
			}))
		})
	}

	async addSelectedProducts(selected: CategoryProductCandidate[], cart: CartPage, usage: TestUsageType = 'recreational') {
		const storefrontUrl = this.page.url()
		await this.goToCart()
		const quantities = new Map<number, number>()
		for (const product of selected) quantities.set(product.productId, await cart.getProductQuantity(product.productId))
		for (const product of selected) {
			await this.page.goto(storefrontUrl, { waitUntil: 'domcontentloaded' })
			const current = (await this.getAddableStorefrontProducts(usage)).find(candidate =>
				candidate.productId === product.productId || (product.sku && candidate.sku === product.sku))
			if (!current) throw new ProductInventoryUnavailableError(`Selected product ${product.productId} is no longer addable`)
			const expectedQuantity = quantities.get(product.productId)! + 1
			await this.addStorefrontProduct(current, usage, async () => {
				await this.goToCart()
				await cart.verifyProductQuantity(product.productId, expectedQuantity)
			})
			quantities.set(product.productId, expectedQuantity)
		}
	}

	async addQuantityCapableProduct(candidates: CategoryProductCandidate[], cart: CartPage,
		requiredQuantity: number, usage: TestUsageType = 'recreational'): Promise<CategoryProductCandidate> {
		if (!Number.isSafeInteger(requiredQuantity) || requiredQuantity < 1) throw new Error('Required quantity must be a positive integer')
		const storefrontUrl = new URL('/', this.page.url()).toString()
		const rejected: string[] = []
		let stockLimited = true
		for (const product of candidates) {
			let reason: string | null = product.maxQuantity !== undefined && product.maxQuantity < requiredQuantity
				? `catalogue permits ${product.maxQuantity} units` : null
			if (!reason) {
				await this.page.goto(storefrontUrl, { waitUntil: 'domcontentloaded' })
				try {
					await this.addSelectedProducts([product], cart, usage)
					const unavailable = await cart.quantityUnavailability(product.productId, requiredQuantity)
					if (!unavailable) return product
					reason = unavailable.reason
					stockLimited &&= unavailable.stockLimited
				} catch (error) {
					// A wrong cart ID, pricing failure, or server error remains a failure.
					if (!(error instanceof ProductInventoryUnavailableError || error instanceof ProductQuantityUnavailableError)) throw error
					stockLimited &&= error instanceof ProductInventoryUnavailableError
					reason = error.message
					await this.goToCart()
				}
				if (await cart.productRow(product.productId).count() === 1) await cart.removeProduct(product.productId)
			}
			const detail = `${product.productId} (${product.name}): ${reason}; need ${requiredQuantity}`
			rejected.push(detail)
			this.workerInfo.annotations.push({ type: 'inventory-candidate-rejected', description: detail })
		}
		const message = `Inventory coverage gap: no product supports ${requiredQuantity} units. ${rejected.join('; ') || 'No eligible candidates.'}`
		if (stockLimited) throw new ProductInventoryUnavailableError(message)
		throw new Error(message)
	}

	private async storefrontProductOffers(card: Locator): Promise<Locator> {
		const cardOffers = card.locator('.svntn-wdr-offers')
		if (await cardOffers.count()) return cardOffers
		const productList = card.locator('xpath=ancestor::ul[1]')
		// The rendered shop wraps ul.products; offers sit beside the wrapper.
		const wrapper = productList.locator('xpath=parent::*[contains(concat(" ", normalize-space(@class), " "), " products-container ")]')
		const categoryList = await wrapper.count() ? wrapper : productList
		// Stay adjacent to this category; never borrow another category's offers.
		return categoryList.locator('xpath=preceding-sibling::*[1][contains(concat(" ", normalize-space(@class), " "), " svntn-wdr-offers ")]')
	}

	async verifyProductPricingOffers(
		product: CategoryProductCandidate,
		tiers: { min: number; amountPerUnit: string | number }[],
		usage: TestUsageType = 'recreational',
	) {
		await test.step(`Verify shop pricing offers for product ${product.productId}`, async () => {
			const current = (await this.getAddableStorefrontProducts(usage)).find(candidate =>
				candidate.productId === product.productId || (product.sku && candidate.sku === product.sku))
			if (!current) throw new ProductInventoryUnavailableError(`Selected product ${product.productId} is no longer addable`)
			const card = this.getAddableProductCards(usage).nth(current.menuIndex)
			const offers = await this.storefrontProductOffers(card)
			await expect(offers).toHaveCount(1)
			await expect(offers).toBeVisible()
			await expect(offers.locator('.svntn-wdr-offers__label')).toHaveText('List member pricing', { ignoreCase: true })
			const chips = offers.locator('.svntn-wdr-chip')
			await expect(chips).toHaveCount(tiers.length)
			for (const [index, tier] of tiers.entries()) {
				const chip = chips.nth(index)
				await expect(chip).toBeVisible()
				await expect(chip.locator('strong')).toHaveText(`Buy ${tier.min}+`)
				expect(moneyInCents(await chip.locator('.amount').innerText(), true),
					`Product ${product.productId}: discount per unit at ${tier.min}+`).toBe(Math.round(Number(tier.amountPerUnit) * 100))
				await expect(chip).toContainText('off each')
			}
		})
	}

	async addProductsUntilMinimumMet(
		configuredMinimum: number,
		fulfillment: ShopFulfillment = 'Delivery',
		usage: TestUsageType = 'recreational',
		maxProducts = 24,
	): Promise<MinimumOrderCartBuildSummary> {
		return test.step('Add products until minimum-order rule is satisfied', async () => {
			await this.page.goto('/')
			await this.page.waitForTimeout(1000)
			await this.ensureFulfillmentSelected(fulfillment)

			const candidates = (await this.getAddableStorefrontProducts(usage)).sort(
				(left, right) => left.price - right.price,
			)

			if (candidates.length === 0) {
				throw new Error('Minimum-order validation found no addable storefront products.')
			}

			const steps: MinimumOrderCartBuildStep[] = []
			let observedUnderMinimum = false

			for (let index = 0; index < maxProducts; index += 1) {
				const candidate = candidates[index] || candidates[candidates.length - 1]

				await this.page.goto('/')
				await this.page.waitForTimeout(1000)
				await this.ensureFulfillmentSelected(fulfillment)
				await this.addStorefrontProduct(candidate, usage)
				await this.goToCart({ requireItems: true })

				const subtotal = this.roundMoney(await this.getCartSubtotalAmount())
				let banner = await this.getMinimumOrderBannerState()
				const checkoutState = await this.getStorefrontCheckoutState()
				const expectedRemainingAmount =
					subtotal < configuredMinimum
						? this.roundMoney(configuredMinimum - subtotal)
						: null

				if (subtotal < configuredMinimum && banner.isVisible && banner.remainingAmount === null) {
					await this.page.waitForTimeout(500)
					banner = await this.getMinimumOrderBannerState()
				}

				const step: MinimumOrderCartBuildStep = {
					banner,
					checkoutState,
					expectedRemainingAmount,
					productName: candidate.name,
					quantityAdded: index + 1,
					sku: candidate.sku,
					subtotal,
				}
				steps.push(step)

				if (subtotal <= configuredMinimum) {
					if (subtotal < configuredMinimum) {
						observedUnderMinimum = true
						expect(
							banner.isVisible,
							`Expected minimum-order banner while subtotal ${subtotal} is below ${configuredMinimum}`,
						).toBe(true)
						expect(
							banner.remainingAmount,
							`Expected to parse the active "Add $X" amount from minimum-order banner text: "${banner.text || ''}"`,
						).not.toBeNull()
						expect(
							banner.remainingAmount,
							`Expected banner remaining amount to equal ${configuredMinimum} - ${subtotal}`,
						).toBeCloseTo(expectedRemainingAmount || 0, 2)
						expect(
							banner.text || '',
							'Expected minimum-order banner text to explain the order minimum block',
						).toMatch(
							/(?:order|pickup|delivery) minimum (?:is )?not met|add\s+\$?\d+(?:\.\d+)?(?:\s+to check out|\s+or\b)/i,
						)
					}
					continue
				}

				expect(
					observedUnderMinimum,
					[
						'Minimum-order validation never observed an under-minimum cart.',
						`First validated subtotal was ${subtotal}, configured minimum was ${configuredMinimum}.`,
						'Use a menu with at least one addable product below the generated minimum.',
					].join(' '),
				).toBe(true)
				expect(
					subtotal,
					`Expected cart subtotal ${subtotal} to be greater than configured minimum ${configuredMinimum}`,
				).toBeGreaterThan(configuredMinimum)
				expect(
					banner.isVisible,
					'Expected minimum-order banner to disappear once subtotal exceeds configured minimum',
				).toBe(false)
				expect(checkoutState.isReachable, 'Expected checkout to be enabled/reachable').toBe(true)

				return {
					configuredMinimum,
					finalBanner: banner,
					finalCheckoutState: checkoutState,
					finalSubtotal: subtotal,
					fulfillment,
					observedUnderMinimum,
					productsAdded: index + 1,
					steps,
				}
			}

			const lastStep = steps[steps.length - 1]
			throw new Error(
				[
					`Unable to exceed minimum ${configuredMinimum} after ${steps.length} add-to-cart attempt(s).`,
					`Last subtotal: ${lastStep?.subtotal ?? 'unknown'}.`,
				].join(' '),
			)
		})
	}

	async getCartSubtotalAmount() {
		return test.step('Read cart subtotal amount', async () => {
			const subtotalSelectors = [
				'.cart-subtotal .woocommerce-Price-amount bdi',
				'.cart-subtotal .amount',
				'.cart-subtotal',
				'[data-testid="cart-subtotal"]',
			]

			for (const selector of subtotalSelectors) {
				const amounts = this.page.locator(selector)
				const count = await amounts.count()

				for (let index = 0; index < count; index += 1) {
					const amount = amounts.nth(index)
					const isVisible = await amount.isVisible().catch(() => false)

					if (!isVisible) {
						continue
					}

					const parsedAmount = this.parseMoney((await amount.textContent()) || '')

					if (parsedAmount !== null) {
						return parsedAmount
					}
				}
			}

			const bodyText = await this.getBodyText()
			const subtotalFromBody = bodyText.match(/Subtotal\s*\$?\s*([\d,]+(?:\.\d+)?)/i)

			if (subtotalFromBody) {
				const parsedAmount = this.parseMoney(subtotalFromBody[1])

				if (parsedAmount !== null) {
					return parsedAmount
				}
			}

			const subtotalAmounts = this.page.locator(
				'.cart_item .product-subtotal .amount, .cart_item .product-subtotal bdi',
			)
			const subtotalCount = await subtotalAmounts.count()
			let subtotal = 0

			for (let index = 0; index < subtotalCount; index += 1) {
				const parsedAmount = this.parseMoney((await subtotalAmounts.nth(index).textContent()) || '')

				if (parsedAmount !== null) {
					subtotal += parsedAmount
				}
			}

			if (subtotal > 0) {
				return subtotal
			}

			throw new Error('Unable to read a cart subtotal amount from the cart page')
		})
	}

	async getMinimumOrderBannerState(): Promise<MinimumOrderBannerState> {
		return test.step('Inspect minimum-order banner', async () => {
			const notices = this.page.locator(minimumOrderNoticeSelector)
			const noticeCount = await notices.count()

			for (let index = 0; index < noticeCount; index += 1) {
				const notice = notices.nth(index)
				const isVisible = await notice.isVisible().catch(() => false)

				if (!isVisible) {
					continue
				}

				const text = (
					(await notice.evaluate(element => {
						const localText = element.textContent || ''
						const parentText = element.parentElement?.textContent || ''
						const grandparentText = element.parentElement?.parentElement?.textContent || ''
						const minimumTextPattern = /(?:order|pickup|delivery)\s+minimum\s+(?:is\s+)?not\s+met/i
						const addAmountPattern = /add\s+\$?\s*\d+(?:\.\d+)?(?:\s+to\s+check\s*out|\s+or\b|\.|$)/i
						const candidates = [localText, parentText, grandparentText]
							.map(candidate => candidate.replace(/\s+/g, ' ').trim())
							.filter(Boolean)
						return (
							candidates.find(candidate => minimumTextPattern.test(candidate) && addAmountPattern.test(candidate)) ||
							candidates.find(candidate => minimumTextPattern.test(candidate)) ||
							candidates.find(candidate => addAmountPattern.test(candidate)) ||
							localText
						)
					})) || ''
				).replace(/\s+/g, ' ').trim()

				if (text && this.hasMinimumOrderBlockText(text)) {
					return {
						isVisible: true,
						text,
						remainingAmount: this.parseMinimumOrderRemainingAmount(text),
					}
				}
			}

			const bodyText = (await this.getBodyText()).replace(/\s+/g, ' ').trim()

			if (this.hasMinimumOrderBlockText(bodyText)) {
				const minimumOrderMatch = bodyText.match(
					/((?:order|pickup|delivery) minimum (?:is )?not met(?:\.|\s)*(?:add\s+\$?\d+(?:\.\d+)?(?:\s+to\s+check\s*out|\s+or\b[^.]*|\.?)?)?|add\s+\$?\d+(?:\.\d+)?(?:\s+to\s+check\s*out|\s+or\b[^.]*|\.?))/i,
				)
				const text = minimumOrderMatch ? minimumOrderMatch[0] : bodyText.slice(0, 300)

				return {
					isVisible: true,
					text,
					remainingAmount: this.parseMinimumOrderRemainingAmount(text),
				}
			}

			return {
				isVisible: false,
				text: null,
				remainingAmount: null,
			}
		})
	}

	async getStorefrontCheckoutState(): Promise<StorefrontCheckoutState> {
		return test.step('Inspect storefront checkout state', async () => {
			const checkoutButton = this.page
				.locator(
					[
						'.checkout-button',
						'a.checkout-button',
						'button:has-text("Checkout")',
						'button:has-text("Continue to checkout")',
						'a:has-text("Continue to checkout")',
					].join(', '),
				)
				.locator('visible=true')
				.first()
			const isVisible = await checkoutButton.isVisible().catch(() => false)
			let isDisabledByDom = false

			if (isVisible) {
				isDisabledByDom = await checkoutButton
					.evaluate(element => {
						const htmlElement = element as HTMLElement

						return (
							element.matches(':disabled') ||
							htmlElement.getAttribute('aria-disabled') === 'true' ||
							htmlElement.hasAttribute('disabled') ||
							htmlElement.classList.contains('disabled') ||
							htmlElement.classList.contains('is-disabled') ||
							htmlElement.classList.contains('wcse-warning-button')
						)
					})
					.catch(() => false)
			}

			const isEnabled = isVisible && !isDisabledByDom && (await checkoutButton.isEnabled().catch(() => false))

			return {
				isVisible,
				isEnabled,
				isReachable: isVisible && isEnabled,
				url: this.page.url(),
			}
		})
	}

	private async waitForCartLoaded(options: GoToCartOptions = {}) {
		const deadline = Date.now() + 30_000
		let lastState: CartLoadState | null = null

		while (Date.now() < deadline) {
			lastState = await this.getCartLoadState()

			if (options.requireItems) {
				if (lastState.hasCartItem || lastState.hasCheckoutButton) {
					return
				}
			} else if (
				lastState.hasCartItem ||
				lastState.hasCheckoutButton ||
				lastState.hasCartTitle ||
				lastState.hasEmptyCartText
			) {
				return
			}

			await this.page.waitForTimeout(500)
		}

		const bodyText = await this.page
			.locator('body')
			.innerText({ timeout: 1000 })
			.catch(() => '')
		const bodyPreview = bodyText.replace(/\s+/g, ' ').trim().slice(0, 500)

		throw new Error(
			[
				'Cart page did not load within 30000ms.',
				`Current URL: ${lastState?.url || this.page.url()}`,
				`Cart item visible: ${lastState?.hasCartItem ?? false}`,
				`Checkout button visible: ${lastState?.hasCheckoutButton ?? false}`,
				`Cart title visible: ${lastState?.hasCartTitle ?? false}`,
				`Empty cart text visible: ${lastState?.hasEmptyCartText ?? false}`,
				`Body preview: ${bodyPreview}`,
			].join('\n'),
		)
	}

	async addProductsToCart(
		itemCount: number,
		mobile = false,
		fulfillment = 'Delivery',
		usage: TestUsageType = 'recreational',
		options: AddProductsToCartOptions = {},
	) {
		await test.step('Navigate to Shop page', async () => {
			await this.page.waitForTimeout(3000)
			await this.page.goto('/')
			await this.page.waitForTimeout(3000)
		})
		await test.step('Select Fulfillment Method', async () => {
			await this.ensureFulfillmentSelected(fulfillment)
		})
		await test.step('Add Products to Cart', async () => {
			const currentItemCount = await this.getStorefrontCartItemCount()
			const targetItemCount = Math.ceil(
				options.exactItemCount
					? Math.max(0, itemCount - currentItemCount)
					: itemCount + (await this.randomizeCartItems()),
			)
			const minimumItemCount = options.exactItemCount
				? targetItemCount
				: Math.max(0, Math.ceil(itemCount))
			await this.page.waitForSelector(storefrontAddToCartSelector)
			const attemptedProducts = new Set<string>()
			let productsAdded = 0
			let attempts = 0
			let inventoryExhausted = false
			const maxAttempts = Math.max(targetItemCount * 4, 12)
			const rejectionReasons: string[] = []

			while (productsAdded < targetItemCount && attempts < maxAttempts) {
				const candidates = await this.getAddableStorefrontProducts(usage)
				const candidate = candidates.find(
					product => !attemptedProducts.has(this.getProductCandidateKey(product)),
				)

				if (!candidate) {
					inventoryExhausted = true
					break
				}

				attempts += 1
				attemptedProducts.add(this.getProductCandidateKey(candidate))

				await test.step(`Add Product #${productsAdded + 1}: ${candidate.name}`, async () => {
					const result = await this.tryAddStorefrontProduct(candidate, usage)

					if (result.added) {
						productsAdded += 1
						return
					}

					rejectionReasons.push(`${candidate.name}: ${result.errorText || 'not added'}`)
					if (result.reservedStockRejected) return

					await this.page.goto('/')
					await this.page.waitForTimeout(750)
					await this.ensureFulfillmentSelected(fulfillment)
				})
			}

			if (productsAdded < targetItemCount) {
				const listDevMinimumWasMet =
					this.isListDevEnvironment() &&
					!options.exactItemCount &&
					inventoryExhausted &&
					productsAdded >= minimumItemCount

				if (listDevMinimumWasMet) {
					console.warn(
						[
							`List Dev inventory was exhausted after confirming ${productsAdded} product(s).`,
							`Continuing because the required minimum of ${minimumItemCount} was met; the randomized stretch target was ${targetItemCount}.`,
							`Unique candidates attempted: ${attemptedProducts.size}.`,
							`Rejected candidates: ${rejectionReasons.length}.`,
						].join(' '),
					)
				} else {
					throw new Error(
						[
							`Added ${productsAdded} of ${targetItemCount} requested product(s) after ${attempts} attempt(s).`,
							`Required minimum: ${minimumItemCount}.`,
							`Unique candidates attempted: ${attemptedProducts.size}.`,
							`Inventory exhausted: ${inventoryExhausted}.`,
							...rejectionReasons.slice(-5),
						].join('\n'),
					)
				}
			}
		})

		if (!options.cartButtonDestination) {
			await this.page.keyboard.press('PageUp')
			await this.page.waitForTimeout(2000)
		}
		await this.openCartWithItems(options.cartButtonDestination)
	}

	private async openCartWithItems(cartButtonDestination?: string) {
		if (!cartButtonDestination) {
			await this.goToCart({ requireItems: true })
			return
		}

		await test.step(`Open cart with the storefront button and verify ${cartButtonDestination}`, async () => {
			const storefrontOrigin = new URL(this.page.url()).origin
			const expectedPath = cartButtonDestination.replace(/\/$/, '')
			await this.page.locator('a.cart-contents:visible').first().click()
			await expect(this.page).toHaveURL(
				url => url.origin === storefrontOrigin && url.pathname.replace(/\/$/, '') === expectedPath,
			)
			await this.waitForCartLoaded({ requireItems: true })
		})
	}

	async addProductsUntilCheckoutReady(
		cart: CartPage,
		initialItemCount: number,
		fulfillment: ShopFulfillment,
		usage: TestUsageType,
		{ cartButtonDestination, allowWaitlist = false }: {
			cartButtonDestination?: string
			allowWaitlist?: boolean
		} = {},
	): Promise<'checkout' | 'waitlist'> {
		const step = allowWaitlist ? 'Prepare checkout or join a product waitlist' : 'Build a checkout-ready cart from the storefront'
		return test.step(step, async () => {
			const attemptedProducts = new Set<string>()
			const addedProductIds = new Set<number>()
			const quantityExhausted = new Set<number>()
			const rejections: string[] = []
			const openShop = async () => {
				if (!await this.openStorefrontForFulfillment(fulfillment, { allowEmpty: true })) {
					throw new ProductInventoryUnavailableError('The authenticated storefront has no product menu')
				}
			}
			const addNextProduct = async ({ preferHigherPrice = false, medicalOnly }: {
				preferHigherPrice?: boolean
				medicalOnly?: boolean
			} = {}) => {
				if (!(await this.page.locator('li.product').count())) return false
				const candidates = await this.getAddableStorefrontProducts(usage)
				if (preferHigherPrice) candidates.sort((left, right) => right.price - left.price)
				for (const candidate of candidates) {
					if (medicalOnly !== undefined && candidate.medicalOnly !== medicalOnly) continue
					const key = candidate.productId ? String(candidate.productId) : this.getProductCandidateKey(candidate)
					if (attemptedProducts.has(key)) continue
					attemptedProducts.add(key)
					const result = await this.tryAddStorefrontProduct(candidate, usage)
					if (result.added) {
						if (candidate.productId) addedProductIds.add(candidate.productId)
						return true
					}
					if (result.errorText && !result.reservedStockRejected && !stockRejectionMessage.test(result.errorText) &&
						!/no longer (visible|addable)|not available/i.test(result.errorText)) throw new Error(result.errorText)
					rejections.push(`${candidate.name}: ${result.errorText || 'not added'}`)
					if (!result.reservedStockRejected) await openShop()
				}
				return false
			}

			await openShop()
			const existingItems = await this.getStorefrontCartItemCount()
			let itemsAdded = 0
			if (isMedicalUsage(usage)) {
				await test.step('Add a medical-only product and a regular product when available', async () => {
					if (await addNextProduct({ medicalOnly: true })) itemsAdded++
					if (await addNextProduct({ medicalOnly: false })) itemsAdded++
				})
			}
			let catalogExhausted = false
			while (existingItems + itemsAdded < initialItemCount) {
				if (!(await addNextProduct())) {
					catalogExhausted = true
					break
				}
				itemsAdded++
			}
			if (existingItems + itemsAdded === 0) {
				if (allowWaitlist && await this.tryJoinProductWaitlist(fulfillment, usage)) return 'waitlist'

				if (!isMedicalUsage(usage) && !attemptedProducts.size) {
					const listedProducts = this.getAddableProductCards('medical').locator('visible=true')
					const regularProducts = this.getAddableProductCards('recreational').locator('visible=true')
					if (await listedProducts.count() && !(await regularProducts.count())) {
						throw new RecreationalInventoryUnavailableError('The storefront has medical-only products and no eligible recreational products.')
					}
				}
				throw new ProductInventoryUnavailableError(
					`No available storefront products could be added. ${rejections.slice(-5).join(' | ')}`,
				)
			}
			await this.openCartWithItems(cartButtonDestination)

			for (;;) {
				let banner: MinimumOrderBannerState
				await expect.poll(async () => {
					banner = await this.getMinimumOrderBannerState()
					return banner.isVisible || (await this.getStorefrontCheckoutState()).isReachable ||
						(await cart.recLimitWarning.first().isVisible() && await cart.conditionalityToggle.isVisible())
				}, { message: 'A populated cart must show the order minimum notice or offer checkout' }).toBe(true)
				if (!banner.isVisible) {
					await expect(this.page.locator('.cart_item:visible').first(), 'The cart must contain a product').toBeVisible()
					return 'checkout'
				}

				const shortfall = banner.remainingAmount || 0
				if (shortfall > 0 && await this.increaseCartQuantity(cart, shortfall, addedProductIds, quantityExhausted, rejections)) continue

				if (!catalogExhausted) {
					await openShop()
					catalogExhausted = !(await addNextProduct({ preferHigherPrice: true }))
					await this.openCartWithItems(cartButtonDestination)
					if (!catalogExhausted) continue
				}
				if (!shortfall && await this.increaseCartQuantity(cart, shortfall, addedProductIds, quantityExhausted, rejections)) continue

				const subtotal = await this.getCartSubtotalAmount()
				throw new Error([
					`Available inventory and quantity limits could not satisfy the order minimum at subtotal $${subtotal.toFixed(2)}.`,
					`Minimum-order message: ${banner.text || 'none detected'}.`,
					...rejections.slice(-5),
				].join('\n'))
			}
		})
	}

	private async increaseCartQuantity(
		cart: CartPage,
		shortfall: number,
		addedProductIds: Set<number>,
		quantityExhausted: Set<number>,
		rejections: string[],
	) {
		const lines = await this.page.locator('.woocommerce-cart-form .cart_item:visible').evaluateAll(rows =>
			rows.map(row => {
				const input = row.querySelector<HTMLInputElement>('input.qty')
				const price = row.querySelector('.product-price')
				return {
					productId: Number(row.querySelector('[data-product_id]')?.getAttribute('data-product_id')),
					price: price?.querySelector('ins')?.textContent || price?.textContent || '',
					maximum: input?.max ? Number(input.max) : Infinity,
					quantity: Number(input?.value),
				}
			}),
		)
		const eligible = lines.flatMap(line => {
			const unitPrice = this.parseMoney(line.price)
			return unitPrice && unitPrice > 0 ? [{ ...line, unitPrice }] : []
		}).sort((left, right) => right.unitPrice - left.unitPrice)

		for (const { productId, unitPrice, quantity, maximum } of eligible) {
			if (!addedProductIds.has(productId) || !Number.isSafeInteger(quantity) ||
				quantity < 1 || quantityExhausted.has(productId)) continue
			const unitsNeeded = shortfall
				? Math.ceil(Math.round(shortfall * 100) / Math.round(unitPrice * 100))
				: 1
			const target = Math.min(quantity + unitsNeeded, Math.floor(maximum))
			if (!Number.isSafeInteger(target) || target <= quantity) continue
			const subtotal = shortfall ? null : await this.getCartSubtotalAmount()
			try {
				await cart.setProductQuantity(productId, target, { verify: false })
			} catch (error) {
				if (!(error instanceof ProductQuantityUnavailableError)) throw error
				quantityExhausted.add(productId)
				rejections.push(error.message)
				continue
			}

			// Read the persisted quantity and minimum from a fresh cart response.
			await this.page.reload({ waitUntil: 'domcontentloaded' })
			await this.waitForCartLoaded()
			const savedQuantity = await cart.getProductQuantity(productId)
			const updated = await this.getMinimumOrderBannerState()
			if (!updated.isVisible) return true
			const madeProgress = subtotal === null
				? updated.remainingAmount !== null && updated.remainingAmount < shortfall
				: (await this.getCartSubtotalAmount()) > subtotal
			if (savedQuantity < target || !madeProgress) {
				quantityExhausted.add(productId)
				rejections.push(`Product ${productId}: quantity ${savedQuantity} after requesting ${target}; ${updated.text}`)
			}
			if (savedQuantity !== quantity) return true
		}
		return false
	}

	async addSameProductToCart(itemCount: number) {
		await test.step('Add Products to Cart', async () => {
			await this.page.waitForSelector('[aria-label*="Add to cart:"]')

			const addToCartButtons = await this.page
				.locator('[aria-label*="Add to cart:"]')
				.elementHandles()

			for (let i = 0; i < itemCount; i++) {
				await addToCartButtons[0].click()
				await this.page.waitForTimeout(750)
			}
			await this.page.keyboard.press('PageUp')
			await this.page.waitForTimeout(2000)
			await this.page.locator(``).first().click({ force: true })
		})
	}
	async addProductListToCart(orderList: string[]) {
		for (let index = 0; index < orderList.length; index++) {
			await test.step(`Add ${orderList[index]} to Cart`, async () => {
				await this.page
					.locator(`[data-product_sku*='${orderList[index]}']`)
					.first()
					.scrollIntoViewIfNeeded()
				await this.page.locator(`[data-product_sku*='${orderList[index]}']`).first().click()
				await this.page.waitForTimeout(2000)
			})
		}
		await this.page.waitForTimeout(5000)
	}
	async goToCart(options: GoToCartOptions = {}) {
		await test.step('Navigate to Cart', async () => {
			await this.page.goto(this.getCartPath())
			await this.waitForCartLoaded(options)
		})
	}

	async addProductsToCartPickup(
		itemCount: number,
		mobile = false,
		fulfillment = 'Pickup',
		usage: TestUsageType = 'recreational',
	) {
		await this.addProductsToCart(itemCount, mobile, fulfillment, usage)
	}
}
