import html from '@solidjs/html'
import { createMemo, For, Loading, Show } from 'solid-js'
import { span } from '../clock.js'
import { titleOf } from '../lists.js'
import { api } from '../feed.js'
import { insightsSQL, labels, pageSize, rowLimit, selection } from '../insights.js'
import { current, followThread, hrefOf, openInsights, openThread, page } from '../router.js'
import { draftText } from './composer.js'
import { Icon } from './icons.js'
import { followMessage, messageHref } from './thread.js'
import { dollars, number, Range, Usage, ThreadUsage } from './usage.js'

const measures = {
	runs: 'Runs',
	attention: 'Attention',
	tokens: 'Tokens',
	cost: 'List price',
	usage: 'Usage',
}
const threads = (count) => `${count.toLocaleString()} ${count === 1 ? 'thread' : 'threads'}`
const price = (row) =>
	row.missing ? (row.amount ? `${dollars(row.amount)} + ?` : 'Unpriced') : dollars(row.amount)
function amount(view, row) {
	if (view.measure === 'cost') return price(row)
	if (view.measure === 'tokens') return number.format(row.amount)
	return row.amount.toLocaleString()
}
function unit(state, total) {
	if (state.attention) return total.amount === 1 ? 'question' : 'questions'
	if (!state.runs) return state.measure === 'tokens' ? 'tokens' : 'at list price'
	return total.amount === 1 ? 'run' : 'runs'
}
function ask(state, total) {
	const { start: since, now } = state.period
	const context = [
		since ? `since ${new Date(since).toISOString()}` : 'all time',
		`through ${new Date(now).toISOString()}`,
		state.tree && `thread ${state.tree}${state.only ? ' alone' : ' and its subthreads'}`,
		...state.filters.map((field) =>
			field === 'reason'
				? `same error prefix as run ${state.params.get(field)}`
				: `${labels[field]}: ${state.params.get(field)}`,
		),
		state.runs && 'models and runners by last call per run',
		total.comparable &&
			`compare with ${new Date(state.period.previous).toISOString()} through ${new Date(state.period.until).toISOString()}`,
	].filter(Boolean)
	const text = `What stands out in Insights? Use insights to check: ${amount(state, total)} ${unit(state, total)} across ${threads(total.threads)} (${context.join('; ')}).`
	const thread = current()
	draftText(thread, text)
	openThread(thread)
}
const rate = (failed, finished) =>
	`${((100 * failed) / finished).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`
function failures(row) {
	return `${row.failures.toLocaleString()} failed · ${rate(row.failures, row.finished)}`
}

async function read(view) {
	const sql = insightsSQL(view)
	const { columns, rows } = await api(`/api/insights?${new URLSearchParams({ sql })}`)
	const [total, ...rest] = rows.map((values) =>
		Object.fromEntries(columns.map((name, index) => [name, values[index]])),
	)
	return { total, groups: Map.groupBy(rest, (row) => row.section) }
}

// Only switch measures if we can keep all the filters.
function blocked(view, key) {
	if (key === 'usage') return view.filters.length > 0
	if (view.attention !== (key === 'attention')) return view.filters.some((field) => field !== 'day')
	return key !== 'runs' && view.filters.includes('outcome')
}
export function Insights() {
	const view = createMemo(() => selection(page().selection))
	const result = createMemo(() =>
		view().measure === 'usage' ? null : read(view()).catch((error) => ({ error: error.message })),
	)
	let list
	function change(values) {
		list.scrollTop = 0
		const params = new URLSearchParams(view().params)
		params.delete('focus')
		params.delete('offset')
		for (const [key, value] of Object.entries(values)) {
			if (value === null) params.delete(key)
			else params.set(key, String(value))
		}
		openInsights(params.toString())
	}
	const choose = (field, item) => {
		if (field === 'branch') change(item === view().tree ? { only: 1 } : { tree: item })
		else change({ [field]: item })
	}
	return html`<article class="thread current inbox usage insights">
		<header>
			<h2 class="title"><span class="thread-name">Insights</span></h2>
			<button
				class="ghost round close"
				title="Back to the thread"
				aria-label="Close"
				onClick=${() => openThread(current())}
			>
				<${Icon} name="close" />
			</button>
		</header>
		<ul
			ref=${(element) => {
				list = element
			}}
		>
			<li>
				<nav aria-label="Measure">
					<${For} each=${Object.entries(measures)}
						>${([key, label]) => html`<button class="small ghost" aria-pressed=${() => String(view().measure === key)} disabled=${() => blocked(view(), key)} onClick=${() => change({ measure: key })}>${label}</button>`}<//
					>
					<${Range} range=${() => view().range} onPick=${(range) => change({ range })} />
				</nav>
				<nav aria-label="Filters">
					<${For} each=${() => view().filters}
						>${(field) => html`<button class="small" onClick=${() => change(field === 'outcome' ? { outcome: null, reason: null } : { [field]: null })}>${() => (field === 'reason' ? 'Error ×' : `${labels[field]}: ${view().params.get(field)} ×`)}</button>`}<//
					>
					<${Show} when=${() => view().focus}
						><button class="small ghost" onClick=${() => change({})}>All breakdowns</button><//
					>
				</nav>
			</li>
			<${Show} when=${() => view().measure === 'usage'}>
				<${Show} when=${() => view().tree} fallback=${() => html`<${Usage} range=${() => view().range} />`}>
					<li>${() => scope(view(), titleOf(view().tree), change)}<${ThreadUsage} thread=${() => view().tree} range=${() => view().range} only=${() => view().only}/></li>
				<//>
			<//>
			<${Loading} on=${view} fallback=${html`<li class="mute">Counting…</li>`}>
				${() => {
					const found = result()
					if (!found) return null
					if ('error' in found)
						return html`<li>
							${found.error}
							<button class="small" onClick=${() => openInsights(view().params.toString())}>
								Retry
							</button>
						</li>`
					return breakdowns(view(), found, change, choose)
				}}<//
			>
		</ul>
	</article>`
}

const waited = (ms) =>
	ms == null ? 'Unknown wait' : ms < 60_000 ? '<1m' : span(Math.floor(ms / 60000) * 60000)
const prior = (state, row) => amount(state, { amount: row.prior ?? 0, missing: row.priorMissing })

function comparison(state, total, showRate) {
	if (!state.period.days || state.filters.includes('reply')) return ''
	if (!total.comparable) return 'Not enough history to compare.'
	const day = state.params.get('day')
	const days = state.period.days
	const when = day
		? `Same day ${days} ${days === 1 ? 'day' : 'days'} earlier`
		: days === 1
			? 'Yesterday'
			: `Previous ${days} days`
	const time = new Date(state.period.until).toLocaleTimeString([], {
		hour: '2-digit',
		minute: '2-digit',
	})
	const previousRate =
		showRate && total.priorFinished
			? failures({ failures: total.priorFailures, finished: total.priorFinished })
			: ''
	return [
		`${when}${!day || day === new Date(state.period.now).toISOString().slice(0, 10) ? ` through ${time}` : ''}: ${prior(state, total)} ${unit(state, { amount: total.prior })}`,
		threads(total.priorThreads),
		previousRate,
	]
		.filter(Boolean)
		.join(' · ')
}

/** Each finding is a filter, not an inference about what caused the work. */
function findings(state, total, groups, change, choose) {
	if (state.focus) return null
	const rows = []
	const add = (text, action) =>
		rows.push(
			html`<li>
				<button class="row" onClick=${action}>${text}<${Icon} name="next" /></button>
			</li>`,
		)
	for (const row of groups.get('pattern') ?? []) {
		add(
			`${row.amount} failures in ${threads(row.threads)}: “${row.label.trimEnd()}${row.label.length === 64 ? '…' : ''}”`,
			() => change({ outcome: 'failed', reason: row.item }),
		)
	}
	const open = groups.get('open')?.[0]
	if (open)
		add(`${open.amount} still open across all dates. Oldest: ${waited(open.longest)}.`, () =>
			change({ reply: 'open', range: 'all', day: null }),
		)
	const repeated = groups.get('repeat')?.[0]
	if (repeated && total.comparable)
		add(`${repeated.amount} questions in ${repeated.label} alone, up from ${repeated.prior}`, () =>
			change({ tree: repeated.item, only: 1 }),
		)
	const quiet = groups.get('quiet')?.[0]
	if (quiet && total.comparable)
		add(
			`${quiet.item === state.tree ? 'This thread alone' : quiet.label}: no runs, down from ${quiet.prior}`,
			() => choose('branch', quiet.item),
		)
	if (total.comparable && !state.runs && !state.attention) {
		const spike = groups
			.get('branch')
			?.find(
				(row) =>
					!row.missing &&
					!row.priorMissing &&
					row.prior > 0 &&
					row.amount >= row.prior * 2 &&
					row.amount >= (state.measure === 'cost' ? 10 : 1_000_000),
			)
		if (spike)
			add(
				`${spike.label}: ${amount(state, spike)} ${unit(state, spike)}, up from ${prior(state, spike)}`,
				() => choose('branch', spike.item),
			)
	}
	return rows.length
		? html`<li>
				<h3>Findings</h3>
				<ul class="rows findings">
					${rows}
				</ul>
			</li>`
		: null
}

function breakdowns(state, { total, groups }, change, choose) {
	const hasRows = total.threads || total.priorThreads
	const showRate = state.runs && !state.params.has('outcome')
	const figure = (row, field) =>
		html`<div class="amount">
			${amount(state, row)}${total.comparable && field !== 'reply' ? html`<small>was ${prior(state, row)}</small>` : null}
		</div>`
	const rowOf = (field, row) => {
		const { item, label, detail, moment, message } = row
		if (field === 'recent' || field === 'questions' || field === 'direct') {
			const evidence = [
				state.attention && waited(row.longest),
				moment && new Date(moment).toLocaleString(),
				detail,
			]
				.filter(Boolean)
				.join(' · ')
			return html`<li>
				<a
					class="row"
					href=${message ? messageHref(item, message) : hrefOf(item)}
					onClick=${(event) => (message ? followMessage(event) : followThread(event, item))}
					><div>${label}${evidence ? html`<small>${evidence}</small>` : null}</div>
					${field === 'direct' ? figure(row, field) : null}</a
				>
			</li>`
		}
		const name = field === 'branch' && item === state.tree ? 'This thread alone' : label
		const note = [
			(field === 'reason' || (field === 'branch' && row.threads > 1)) && threads(row.threads),
			showRate &&
				field !== 'outcome' &&
				row.finished > 0 &&
				(row.failures > 0 || row.priorFailures > 0) &&
				failures(row) +
					(row.priorFinished ? ` (was ${rate(row.priorFailures, row.priorFinished)})` : ''),
			state.attention && row.threads > 0 && `Longest wait ${waited(row.longest)}`,
		]
			.filter(Boolean)
			.join(' · ')
		return html`<li>
			<button
				class="row"
				style=${`--share:${(100 * row.amount) / (total.amount || 1)}%`}
				title=${name}
				onClick=${() => choose(field, item)}
			>
				<div><span>${name}</span>${note ? html`<small>${note}</small>` : null}</div>
				${figure(row, field)}
			</button>
		</li>`
	}
	const group = (field) => {
		const limit = rowLimit(state.focus, field)
		const rows = groups.get(field) ?? []
		return html`<section>
			<h3>${labels[field]}</h3>
			${!rows.length ? html`<small class="mute">None in this period.</small>` : null}
			<ul class="rows">
				${rows.slice(0, limit).map((row) => rowOf(field, row))}
			</ul>
			${state.offset ? html`<button class="ghost small" onClick=${() => change({ focus: field, offset: state.offset - pageSize })}>Previous</button>` : null}
			${rows.length > limit ? html`<button class="ghost small" onClick=${() => change({ focus: field, offset: state.focus ? state.offset + pageSize : 0 })}>${state.focus ? 'Next' : 'Show all'}</button>` : null}
		</section>`
	}
	const notes = {
		runs: 'Model, provider and runner reflect the last call in each run.',
		attention: 'Questions by date asked and current status. Wait is time open.',
		cost: 'API list prices, not your bill. ? marks missing prices.',
		tokens: 'Includes cached tokens.',
	}
	return html`<li class="usage-total">
			${scope(state, total.label, change)}
			${
				hasRows
					? html`<strong>${amount(state, total)} ${unit(state, total)}</strong> ·
							${threads(total.threads)}
							${showRate && total.failures ? html`<button class="small ghost" onClick=${() => choose('outcome', 'failed')}>${failures(total)}</button>` : null}
							${showRate && total.finished && !total.failures ? ' · 0 failed' : ''}
							${state.attention && total.threads ? ` · Longest wait ${waited(total.longest)}` : ''}
							<button class="small ghost" onClick=${() => ask(state, total)}>Ask about this</button>
							<small>${total.item ? `Error starts with: ${total.item}` : ''}</small>`
					: 'No matches.'
			}
			<small>${comparison(state, total, showRate)}</small>
			<small>${notes[state.measure]}</small>
		</li>
		${findings(state, total, groups, change, choose)}
		${hasRows ? html`<li><div class="breakdowns">${state.groups.map(group)}</div></li>` : null}`
}

function scope(state, title, change) {
	return state.tree
		? html`<nav>
				<button class="small" onClick=${() => change({ tree: null, only: null })}>
					${title || `Thread ${state.tree}`} ×</button
				><button
					class="small ghost"
					aria-pressed=${String(!state.only)}
					onClick=${() => change({ only: state.only ? null : 1 })}
				>
					Include subthreads
				</button>
			</nav>`
		: null
}
