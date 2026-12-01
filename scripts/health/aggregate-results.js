#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const { manifest, runUrl } = require('./result-utils')
const { sanitizeFailure } = require('../security/failure-diagnostics')
const { safeReportUrl } = require('../hosted-reports/session')
const { buildSlackMessage } = require('../live-order-generator/send-slack.cjs')
const { markdown: orderBatchMarkdown } = require('../live-order-generator/summarize.cjs')
const { INVENTORY_REASON } = require('../security/inventory-status')

const failureStatuses = new Set(['failed', 'missing', 'cancelled', 'blocked', 'unknown'])
const validStatuses = new Set(['passed', 'queued', 'skipped', ...failureStatuses])
const emoji = { skipped: '⏭️', queued: '⏳', passed: '✅', failed: '❌', missing: '❓', cancelled: '⛔', blocked: '🚫', unknown: '❓' }

function walkJson(directory) {
	if (!fs.existsSync(directory)) return []
	return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
		const fullPath = path.join(directory, entry.name)
		return entry.isDirectory() ? walkJson(fullPath) : entry.name.endsWith('.json') ? [fullPath] : []
	})
}

function loadResults(directory) {
	const results = new Map()
	for (const file of walkJson(directory)) {
		try {
			const result = JSON.parse(fs.readFileSync(file, 'utf8'))
			if (result.id) results.set(result.id, result)
		} catch (error) {
			console.warn(`Ignoring invalid result file ${file}: ${error.message}`)
		}
	}
	return results
}

function aggregate(directory) {
	const actual = loadResults(directory)
	const results = manifest.checks.map(check => {
		const rawResult = actual.get(check.id)
		const result =
			rawResult?.status === 'flaky'
				? {
						...rawResult,
						status: 'passed',
						counts: rawResult.counts
							? {
									...rawResult.counts,
									passed: (rawResult.counts.passed || 0) + (rawResult.counts.flaky || 0),
									flaky: 0,
								}
							: rawResult.counts,
						failureSummary: [],
					}
				: rawResult
		return result && validStatuses.has(result.status)
			? { ...result, id: check.id, label: check.label, group: check.group }
			: result
				? {
						...result,
						id: check.id,
						label: check.label,
						group: check.group,
						status: 'unknown',
						failureSummary: [`The check produced an invalid status: ${String(result.status)}`],
					}
			: {
					schemaVersion: 1,
					id: check.id,
					label: check.label,
					group: check.group,
					status: 'missing',
					failureSummary: ['The check did not produce a result artifact.'],
					runUrl: runUrl(),
				}
	})
	const totals = results.reduce(
		(accumulator, result) => {
			accumulator[result.status] = (accumulator[result.status] || 0) + 1
			return accumulator
		},
		{ expected: results.length },
	)
	const hasFailure = results.some(result => failureStatuses.has(result.status))
	const status = hasFailure ? 'failed' : totals.queued ? 'queued' : totals.skipped === results.length ? 'skipped' : 'passed'
	return {
		schemaVersion: 1,
		status,
		generatedAt: new Date().toISOString(),
		runUrl: runUrl(),
		totals,
		results,
	}
}

function markdownCell(value) {
	return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

function toMarkdown(summary) {
	const passed = summary.totals.passed || 0
	const queued = summary.totals.queued || 0
	const skipped = summary.totals.skipped || 0
	const failed = summary.totals.expected - passed - queued - skipped
	const titleEmoji = summary.status === 'passed' ? '🟢' : summary.status === 'skipped' ? '⏭️' : summary.status === 'queued' ? '⏳' : '🔴'
	const lines = [
		`# ${titleEmoji} Daily System Health`,
		'',
		`**${passed}/${summary.totals.expected} passed** · ${failed} failed/missing${skipped ? ` · ${skipped} skipped` : ''}${queued ? ` · ${queued} QueueIt deferred` : ''}`,
		'',
		'| Status | Check | Result |',
		'|---|---|---|',
	]
	for (const result of summary.results) {
		const detail = result.status === 'queued' ? 'QueueIt active — checks deferred' : result.counts?.inventorySkipped
			? `${result.counts.passed} passed; ${result.counts.inventorySkipped} skipped. ${INVENTORY_REASON}`
			: result.failureSummary?.[0] || (result.counts ? `${result.counts.passed} tests passed` : result.status)
		const url = result.reportUrl || result.runUrl
		const renderedDetail = url ? `[${markdownCell(detail)}](${url})` : markdownCell(detail)
		lines.push(`| ${emoji[result.status] || '❓'} | ${markdownCell(result.label)} | ${renderedDetail} |`)
	}
	for (const environment of ['dev', 'stage']) {
		const batch = summary.results.find(result => result.id === `live-${environment}-order-generator`)?.details?.orderBatch
		if (batch) lines.push('', orderBatchMarkdown(batch))
	}
	return `${lines.join('\n')}\n`
}

function toSlack(summary) {
	const passed = summary.totals.passed || 0
	const queued = summary.totals.queued || 0
	const skipped = summary.totals.skipped || 0
	const failed = summary.totals.expected - passed - queued - skipped
	const titleEmoji = summary.status === 'passed' ? '🟢' : summary.status === 'skipped' ? '⏭️' : summary.status === 'queued' ? '⏳' : '🔴'
	const resultsById = new Map(summary.results.map(result => [result.id, result]))
	const status = check => emoji[resultsById.get(check.id)?.status] || '❓'
	const formatMarkdownTable = (headers, rows) => {
		const allRows = [headers, ...rows].map(row => row.map(value => String(value)))
		const [headerRow, ...bodyRows] = allRows
		const widths = headers.map((_, index) => Math.max(...allRows.map(row => row[index].length)))
		const formatRow = row => `| ${row.map((cell, index) => cell.padEnd(widths[index])).join(' | ')} |`
		return ['```', formatRow(headerRow), ...bodyRows.map(formatRow), '```'].join('\n')
	}
	const listChecks = manifest.checks.filter(check => /^List /i.test(check.group) && check.state)
	const listStates = [...new Set(listChecks.map(check => check.state.toUpperCase()))]
	const listEnvironments = [...new Set(listChecks.map(check => check.group.replace(/^List /i, '')))]
	const listRows = listStates.map(state => [
		state,
		...listEnvironments.map(environment => {
			const check = listChecks.find(
				candidate => candidate.state.toUpperCase() === state && candidate.group === `List ${environment}`,
			)
			return check ? status(check) : '—'
		}),
	])
	const liveChecks = manifest.checks.filter(check => /^Live \/ /i.test(check.label))
	const liveEnvironments = [...new Set(liveChecks.map(check => check.label.split(' / ')[1]))]
	const liveDimensions = [...new Set(liveChecks.map(check => check.label.split(' / ').slice(2).join(' / ')))]
	const liveRows = liveEnvironments.map(environment => [
		environment,
		...liveDimensions.map(dimension => {
			const check = liveChecks.find(candidate => {
				const [, candidateEnvironment, ...candidateDimension] = candidate.label.split(' / ')
				return candidateEnvironment === environment && candidateDimension.join(' / ') === dimension
			})
			return check ? status(check) : '—'
		}),
	])
	const conciergeChecks = manifest.checks.filter(
		check => !/^List /i.test(check.group) && !/^Live \/ /i.test(check.label) && check.label.includes(' / '),
	)
	const conciergeRows = conciergeChecks.map(check => {
		const [application, environment] = check.label.split(' / ')
		return [application, environment, status(check)]
	})
	const failedWithReport = summary.results.find(
		result => failureStatuses.has(result.status) && result.reportUrl,
	)
	const actions = []
	if (summary.runUrl) {
		actions.push({
			type: 'button',
			text: { type: 'plain_text', text: 'Open GitHub Action', emoji: true },
			style: 'primary',
			url: summary.runUrl,
		})
	}
	if (failedWithReport) {
		actions.push({
			type: 'button',
			text: { type: 'plain_text', text: 'Open First Failed Report', emoji: true },
			url: failedWithReport.reportUrl,
		})
	}

	const blocks = [
		{
			type: 'header',
			text: { type: 'plain_text', text: `${titleEmoji} Daily System Health — ${passed}/${summary.totals.expected} passed`, emoji: true },
		},
		{
			type: 'context',
			elements: [{ type: 'mrkdwn', text: `${failed} failed/missing${skipped ? ` · ${skipped} skipped` : ''}${queued ? ` · ${queued} QueueIt deferred` : ''}` }],
		},
		{ type: 'divider' },
		{
			type: 'section',
			text: { type: 'mrkdwn', text: '*LIST*' },
		},
		{
			type: 'section',
			text: { type: 'mrkdwn', text: formatMarkdownTable(['State', ...listEnvironments], listRows) },
		},
		{ type: 'divider' },
		{
			type: 'section',
			text: { type: 'mrkdwn', text: '*LIVE*' },
		},
		{
			type: 'section',
			text: { type: 'mrkdwn', text: formatMarkdownTable(['Environment', ...liveDimensions], liveRows) },
		},
		{ type: 'divider' },
		{
			type: 'section',
			text: { type: 'mrkdwn', text: '*CONCIERGE STORES*' },
		},
		{
			type: 'section',
			text: { type: 'mrkdwn', text: formatMarkdownTable(['Application', 'Environment', 'Status'], conciergeRows) },
		},
	]
	for (const environment of ['dev', 'stage']) {
		const batchResult = resultsById.get(`live-${environment}-order-generator`)
		if (!batchResult?.details?.orderBatch) continue
		const batchBlocks = buildSlackMessage(batchResult.details.orderBatch, {
			jobStatus: batchResult.status === 'passed' ? 'success' : 'failure',
		}).blocks.filter(block => block.type !== 'header')
		const insertAt = blocks.findIndex(block => block.text?.text === '*CONCIERGE STORES*') - 1
		blocks.splice(insertAt, 0,
			{ type: 'divider' },
			{ type: 'section', text: { type: 'mrkdwn', text: `*LIVE ${environment.toUpperCase()} POS ORDER BATCH*` } },
			...batchBlocks,
		)
	}
	if (queued) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: '⏳ QueueIt active — checks deferred. Storefront validation will resume on the next run after the queue clears.' }] })
	const inventoryChecks = manifest.checks.filter(check => resultsById.get(check.id)?.counts?.inventorySkipped > 0)
	if (inventoryChecks.length) blocks.push({ type: 'section', text: { type: 'mrkdwn',
		text: `*Skipped — stock unavailable*\n${INVENTORY_REASON}\n` + inventoryChecks.map(check =>
			`${check.label}: ${resultsById.get(check.id).counts.inventorySkipped} skipped`).join('\n'),
	} })
	// Only fixed diagnostic codes enter Slack; never forward failureSummary,
	// which may contain business-result data from non-Playwright checks.
	const diagnosticLines = manifest.checks.flatMap(check => {
		const result = resultsById.get(check.id)
		if (!result || !failureStatuses.has(result.status)) return []
		const codes = [...new Set((result.diagnostics || []).map(value => {
			const safe = sanitizeFailure(value)
			return `${safe.category} (${safe.phase})`
		}))].slice(0, 2)
		if (result.hostedReport?.status === 'incomplete') codes.push('hosted report upload incomplete')
		const url = safeReportUrl(result.hostedReport?.url) || safeReportUrl(result.reportUrl)
		const label = url ? `<${url}|${check.label}>` : check.label
		return [`${label}: ${codes.length ? codes.join(', ') : result.status}`]
	})
	// Slack section fields render in two columns, with at most ten fields per block.
	for (let index = 0; index < diagnosticLines.length; index += 10) {
		blocks.push({
			type: 'section',
			...(index === 0 ? { text: { type: 'mrkdwn', text: '*Failure categories*' } } : {}),
			fields: diagnosticLines.slice(index, index + 10).map(text => ({ type: 'mrkdwn', text })),
		})
	}
	if (actions.length) blocks.push({ type: 'divider' }, { type: 'actions', elements: actions })
	return { blocks, unfurl_links: false, unfurl_media: false }
}

function main() {
	const directory = process.argv[2] || 'health-results'
	const summaryFile = process.argv[3] || 'health-summary.json'
	const markdownFile = process.argv[4] || 'health-summary.md'
	const slackFile = process.argv[5] || 'health-slack.json'
	const summary = aggregate(directory)
	fs.writeFileSync(summaryFile, `${JSON.stringify(summary, null, 2)}\n`)
	fs.writeFileSync(markdownFile, toMarkdown(summary))
	fs.writeFileSync(slackFile, `${JSON.stringify(toSlack(summary), null, 2)}\n`)
	console.log(`Aggregated ${summary.results.length} checks: ${summary.status}`)
}

if (require.main === module) main()

module.exports = { aggregate, loadResults, toMarkdown, toSlack }
