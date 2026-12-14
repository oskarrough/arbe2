/**
 * Usage: the tokens agents spent and their cost at list price. The house's as a page in the threads' place, opened from
 * settings: its totals, what the tokens were, each day, then threads, who spent it and models. A thread's in its details.
 */
import html from '@solidjs/html'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { feedItem } from '../feed.js'
import { threadOf, titleOf } from '../lists.js'
import { current, openThread } from '../router.js'
import { server } from '../server.js'
import { shortLabel } from '../agent.js'
import { Limits } from '../../modules/usage/client.js'
import { Icon } from './icons.js'

/** How far back a view counts, from local midnight `days - 1` days ago */
const RANGES = [
	{ key: 'today', label: 'Today', days: 1 },
	{ key: 'week', label: 'Last 7 days', days: 7 },
	{ key: 'fortnight', label: 'Last 14 days', days: 14 },
	{ key: 'month', label: 'Last 30 days', days: 30 },
	{ key: 'quarter', label: 'Last 90 days', days: 90 },
	{ key: 'all', label: 'All time' },
]
const midnight = (back = 0) => new Date().setHours(-24 * back, 0, 0, 0)
const sinceOf = (key) => {
	const { days } = RANGES.find((range) => range.key === key) ?? {}
	return days ? midnight(days - 1) : 0
}
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

const number = new Intl.NumberFormat(undefined, {
	notation: 'compact',
	maximumFractionDigits: 1,
})
const dollars = (value) =>
	`$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const tokensOf = (count) => count.input + count.output + count.cacheRead + count.cacheWrite
const cachedOf = (count) => {
	const prompt = count.input + count.cacheRead + count.cacheWrite
	return prompt ? Math.round((count.cacheRead / prompt) * 100) : 0
}
const percent = (part, whole) => {
	const share = whole ? (part / whole) * 100 : 0
	return share >= 10 || share === 0 ? `${Math.round(share)}%` : `${share.toFixed(1)}%`
}
/** Tokens, the honest number, and what share of the prompt came from cache */
const tokens = (count) => `${number.format(tokensOf(count))} tokens, ${cachedOf(count)}% from cache`
/** The list price, and the part of it that's a real bill */
const cost = (count) =>
	`${dollars(count.cost)}${count.billed >= 0.005 ? `, ${dollars(count.billed)} billed` : ''}`
const calls = (count) => `${count.calls.toLocaleString()} ${count.calls === 1 ? 'call' : 'calls'}`

const LIST_PRICE =
	'List price is what the tokens would cost on an API key; a subscription login bills none of it.'

/** The range picker both views share; each keeps its own pick */
const Range = (props) => html`
	<select
		class="small"
		aria-label="Usage over"
		onChange=${(event) => props.onPick(event.currentTarget.value)}
	>
		<${For} each=${RANGES}
			>${(range) =>
				html`<option value=${range.key} selected=${() => props.range === range.key}>
					${range.label}
				</option>`}<//
		>
	</select>
`

const KINDS = [
	{ key: 'cacheRead', label: 'Cache read' },
	{ key: 'cacheWrite', label: 'Cache write' },
	{ key: 'input', label: 'Input' },
	{ key: 'output', label: 'Output' },
]
/** What the tokens were, as one bar cut in four, each part named with its count and share */
const Mix = (props) => {
	const whole = () => tokensOf(props.count)
	return html`
		<div class="usage-mix">
			<div class="bar" role="img" aria-label=${() => `${tokens(props.count)}`}>
				<${For} each=${KINDS}
					>${(kind) =>
						html`<span
							class=${kind.key}
							style=${() => ({ 'flex-grow': props.count[kind.key] })}
						></span>`}<//
				>
			</div>
			<div class="legend">
				<${For} each=${KINDS}
					>${(kind) =>
						html`<span class=${kind.key}
							>${kind.label} ${() => number.format(props.count[kind.key])}
							<i>${() => percent(props.count[kind.key], whole())}</i></span
						>`}<//
				>
			</div>
		</div>
	`
}

/** A bar for each day of the range, its height the day's cost or tokens, days without calls empty */
const Days = (props) => {
	const bars = createMemo(() => {
		const known = new Map(props.days.map((day) => [day.day, day]))
		const first = props.since || props.days[0]?.day || midnight()
		const out = []
		for (let day = first; day <= midnight(); day = new Date(day).setHours(24))
			out.push({ day, count: known.get(day) })
		return out
	})
	const valueOf = (count) => (count ? (props.measure === 'cost' ? count.cost : tokensOf(count)) : 0)
	const top = () => Math.max(...bars().map((bar) => valueOf(bar.count)), 0) || 1
	const label = (day) =>
		new Date(day).toLocaleDateString(undefined, {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
		})
	return html`
		<div class="usage-days">
			<${For} each=${bars}
				>${(bar) => html`
					<div
						title=${() =>
							`${label(bar.day)}: ${bar.count ? `${cost(bar.count)}, ${tokens(bar.count)}, ${calls(bar.count)}` : 'no calls'}`}
					>
						<span style=${() => ({ height: `${(valueOf(bar.count) / top()) * 100}%` })}></span>
						<small>${new Date(bar.day).getDate()}</small>
					</div>
				`}<//
			>
		</div>
	`
}

/** Who or what spent it: a bot, the threads' own agents, or what modules and compaction did for them */
const BY = {
	agent: "Threads' own agents",
	titles: 'Titles',
	memory: 'Memory',
	director: 'Director',
	recap: 'Recap',
	compaction: 'Compaction',
}
const byName = (by) => BY[by] ?? shortLabel(by)

/** One row per model, with whose it was where several agents share the list */
const ModelRows = (props) => html`
	<${For} each=${() => props.models}
		>${(row) => html`
			<li title=${() => `${row.provider}/${row.model}`}>
				<div>
					<span
						>${() => [row.model, props.agents ? byName(row.agent) : row.provider].join(', ')}</span
					>
					<small>${() => `${calls(row)}, ${tokens(row)}, ${cost(row)}`}</small>
				</div>
			</li>
		`}<//
	>
`

/** The house's usage in the threads' place: totals, the token mix, each day, then threads, who spent it and models */
export function Usage() {
	const [range, setRange] = createSignal('fortnight')
	const [measure, setMeasure] = createSignal('cost')
	const since = () => sinceOf(range())
	const usage = feedItem(() => `usage?since=${since()}&timeZone=${timeZone}`)
	return html`
		<article class="thread current inbox usage" aria-label="Usage">
			<header>
				<h2 class="title">
					<button type="button" class="ghost thread-name">
						<span>Usage</span>
					</button>
				</h2>
				<button
					type="button"
					class="ghost close"
					title="Back to the thread"
					aria-label="Close"
					onClick=${() => openThread(current())}
				>
					<${Icon} name="close" />
				</button>
			</header>
			<ul>
				<${Show} when=${() => server().settings?.usage?.limits}><${Limits} /><//>
				<li class="usage-range">
					<${Range} range=${range} onPick=${setRange} />
				</li>
				<${Show} when=${usage} fallback=${html`<li class="mute">Counting…</li>`}
					>${(found) => html`
						<${Show}
							when=${() => found().total.calls}
							fallback=${html`<li class="mute">No model calls in this time.</li>`}
						>
							<li class="usage-total" title=${LIST_PRICE}>
								<span>${() => `${cost(found().total)} at list price`}</span>
								<small
									>${() =>
										`${number.format(tokensOf(found().total))} tokens, ${calls(found().total)}, ${found().threadCount} ${found().threadCount === 1 ? 'thread' : 'threads'}`}</small
								>
							</li>
							<li><${Mix} count=${() => found().total} /></li>
							<li>
								<nav class="tabs" aria-label="Days by">
									<${For} each=${['cost', 'tokens']}
										>${(key) =>
											html`<button
												type="button"
												class="ghost small"
												aria-pressed=${() => String(measure() === key)}
												onClick=${(_event) => setMeasure(key)}
											>
												${key === 'cost' ? 'Cost' : 'Tokens'}
											</button>`}<//
									>
								</nav>
								<${Days} days=${() => found().days} since=${since} measure=${measure} />
							</li>
							<li>
								<h3>Threads</h3>
								<ul class="rows usage">
									<${For} each=${() => found().threads}
										>${(row) => html`
											<li>
												<button
													type="button"
													class="row"
													onClick=${(_event) => openThread(row.thread)}
												>
													<div>
														<span
															>${() => (threadOf(row.thread) ? titleOf(row.thread) : row.title)}</span
														>
														<small
															>${() =>
																`${percent(row.cost, found().total.cost)}, ${cost(row)}, ${calls(row)}, ${tokens(row)}${row.archived ? ', archived' : ''}`}</small
														>
													</div>
												</button>
											</li>
										`}<//
									>
								</ul>
							</li>
							<li>
								<h3>Spent by</h3>
								<ul class="rows usage">
									<${For} each=${() => found().by}
										>${(row) => html`
											<li>
												<div>
													<span>${() => byName(row.by)}</span>
													<small
														>${() =>
															`${percent(row.cost, found().total.cost)}, ${cost(row)}, ${calls(row)}, ${tokens(row)}`}</small
													>
												</div>
											</li>
										`}<//
									>
								</ul>
							</li>
							<li>
								<h3>Models</h3>
								<ul class="rows usage">
									<${ModelRows} models=${() => found().models} />
								</ul>
							</li>
						<//>
					`}<//
				>
			</ul>
		</article>
	`
}

/** Rows above this share of the cost show; the rest fold into one */
const SHOWN_SHARE = 0.9
const SHOWN_MOST = 4

/** A thread's usage in its details: what it cost, with child threads, and which models drove it */
export function ThreadUsage(props) {
	const [range, setRange] = createSignal('all')
	const [unfoldedIn, setUnfoldedIn] = createSignal()
	const unfolded = () => unfoldedIn() === props.thread
	const usage = feedItem(() =>
		props.thread ? `usage/${props.thread}?since=${sinceOf(range())}` : null,
	)
	const over = () =>
		range() === 'all' ? '' : ` ${RANGES.find((one) => one.key === range())?.label.toLowerCase()}`
	const headline = (found) => found.withChildren ?? found.total
	const spent = (found) => found.total.calls || found.withChildren?.calls
	const models = createMemo(() => [...(usage()?.models ?? [])].sort((a, b) => b.cost - a.cost))
	const agents = () => new Set(models().map((row) => row.agent)).size > 1
	/** How many rows show folded: each while those above it cover less than SHOWN_SHARE, a lone leftover too */
	const shownCount = createMemo(() => {
		const whole = usage()?.total.cost ?? 0
		let covered = 0
		let count = 0
		for (const row of models()) {
			if (count === SHOWN_MOST || (count && covered >= whole * SHOWN_SHARE)) break
			covered += row.cost
			count++
		}
		return models().length - count === 1 ? models().length : count
	})
	const shown = () => (unfolded() ? models() : models().slice(0, shownCount()))
	const rest = () => models().slice(shownCount())
	return html`
		<div class="thread-usage">
			<${Range} range=${range} onPick=${setRange} />
			<${Show} when=${usage} fallback=${html`<p class="mute">Counting…</p>`}
				>${(found) => html`
					<${Show}
						when=${() => spent(found())}
						fallback=${html`<p class="mute">No model calls in this time.</p>`}
					>
						<dl title=${LIST_PRICE}>
							<div class="total">
								<dt>${() => `Total${over()}`}</dt>
								<dd>${() => dollars(headline(found()).cost)}</dd>
							</div>
							<${Show} when=${() => found().withChildren}>
								<div>
									<dt>This thread</dt>
									<dd>${() => dollars(found().total.cost)}</dd>
								</div>
								<div>
									<dt>Child threads</dt>
									<dd>${() => dollars(found().withChildren.cost - found().total.cost)}</dd>
								</div>
							<//>
							<${Show} when=${() => headline(found()).billed >= 0.005}>
								<div>
									<dt>Paid via API key</dt>
									<dd>${() => dollars(headline(found()).billed)}</dd>
								</div>
							<//>
						</dl>
						<${Show} when=${() => models().length > 1}>
							<${Show} when=${() => found().withChildren}><h3>This thread's models</h3><//>
							<ul class="usage-models">
								<${For} each=${shown}
									>${(row) => html`
										<li
											title=${() => `${row.provider}/${row.model}: ${calls(row)}, ${tokens(row)}`}
										>
											<span
												>${() => (agents() ? `${row.model}, ${byName(row.agent)}` : row.model)}</span
											>
											<small>${() => percent(row.cost, found().total.cost)}</small>
											<i
												style=${() => ({
													'--share': found().total.cost ? row.cost / found().total.cost : 0,
												})}
											></i>
											<b>${() => dollars(row.cost)}</b>
										</li>
									`}<//
								>
								<${Show} when=${() => !unfolded() && rest().length}>
									<li>
										<button
											type="button"
											class="ghost small"
											onClick=${(_event) => setUnfoldedIn(props.thread)}
										>
											${() =>
												`${rest().length} more, ${dollars(rest().reduce((sum, row) => sum + row.cost, 0))}`}
										</button>
									</li>
								<//>
							</ul>
						<//>
						<${Show} when=${() => found().total.calls}>
							<small class="foot"
								>${() =>
									[
										calls(found().total),
										models().length === 1 && models()[0].model,
										`${cachedOf(found().total)}% from cache`,
									]
										.filter(Boolean)
										.join(', ')}</small
							>
						<//>
					<//>
				`}<//
			>
		</div>
	`
}

/** What a thread has cost in all, its child threads' too, for Details' Usage row; nothing before its first model call */
export function threadSpent(thread) {
	const usage = feedItem(() => (thread() ? `usage/${thread()}?since=${sinceOf('all')}` : null))
	return () => {
		const found = usage()
		if (!found || !(found.total.calls || found.withChildren?.calls)) return ''
		return dollars((found.withChildren ?? found.total).cost)
	}
}
