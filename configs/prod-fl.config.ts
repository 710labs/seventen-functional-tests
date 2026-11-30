const { hostedVideoMode } = require('../scripts/hosted-reports/session')
import { PlaywrightTestConfig, defineConfig, devices } from '@playwright/test'
require('dotenv').config({ path: require('find-config')('.env') })
import { TestOptions } from '../options'
import { buildStorageStateWithListBypass } from '../support/qa/recaptcha-bypass'

/* https://playwright.dev/docs/test-configuration */
export default defineConfig<TestOptions>({
	metadata: { bulkDiscounts: true, bulkProduction: true, bulkState: 'FL' },
	testDir: './../tests',
	testIgnore: ['**/admin-drop-tests/**'],
	timeout: 10 * 60000,
	expect: {
		timeout: 10 * 1000,
	},
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	workers: process.env.CI ? 12 : undefined,
	reporter: [
		['../reporters/security/public-summary-reporter.cjs'],
		['../reporters/slack/pw-slack-webhook-reporter.ts'],
		['../reporters/health/pw-health-json-reporter.ts'],
	],
	use: {
		acceptDownloads: true,
		actionTimeout: 30 * 1000,
		baseURL: process.env.BASE_URL,
		storageState: buildStorageStateWithListBypass(process.env.BASE_URL),
		launchOptions: {
			slowMo: 200,
		},
		trace: 'off',
		video: hostedVideoMode(),
		screenshot: 'off',
		orders: [
			[
				'1263018', //Gak Smoothie (https://thelist-stage.710labs.com/product/gak-smoovie-5-4/)
				'1271376', //Guava (https://thelist-stage.710labs.com/product/guava/)
				'1261669', //Bad Apple #7 (https://thelist-stage.710labs.com/product/bad-apple-7/)
			],
			[
				'1263018', //Gak Smoothie (https://thelist-stage.710labs.com/product/gak-smoovie-5-4/)
				'1271376', //Guava (https://thelist-stage.710labs.com/product/guava/)
				'1261669', //Bad Apple #7 (https://thelist-stage.710labs.com/product/bad-apple-7/)
			],
			[
				'1263018', //Gak Smoothie (https://thelist-stage.710labs.com/product/gak-smoovie-5-4/)
				'1271376', //Guava (https://thelist-stage.710labs.com/product/guava/)
				'1261669', //Bad Apple #7 (https://thelist-stage.710labs.com/product/bad-apple-7/)
			],
			[
				'1263018', //Gak Smoothie (https://thelist-stage.710labs.com/product/gak-smoovie-5-4/)
				'1271376', //Guava (https://thelist-stage.710labs.com/product/guava/)
				'1261669', //Bad Apple #7 (https://thelist-stage.710labs.com/product/bad-apple-7/)
			],
			[
				'1263018', //Gak Smoothie (https://thelist-stage.710labs.com/product/gak-smoovie-5-4/)
				'1271376', //Guava (https://thelist-stage.710labs.com/product/guava/)
				'1261669', //Bad Apple #7 (https://thelist-stage.710labs.com/product/bad-apple-7/)
			],
		],
	},
	projects: [
		{
			name: 'Desktop Chrome',
			use: {
				...devices['Desktop Chrome'],
			},
		},
		{
			name: 'Mobile Chrome',
			use: {
				...devices['Pixel 5'],
			},
		},
		// {
		//   name: 'mobile-safari',
		//   use: {
		//     ...devices['iPhone 12'],
		//   },
		// },
	],
	outputDir: '../test-results/',
})
