import html from '@solidjs/html'
import { createEffect, createSignal, createMemo, For, Show } from 'solid-js'
import { api, feedItem, feedView } from '../feed.js'
import { shortLabel, doing } from '../agent.js'
import { excerpt } from '../markdown.js'
import { messageText } from '../message-text.js'
import { threadOf, inboxQuestions } from '../lists.js'
import { openInsights } from '../router.js'
import { openSide, onPhone } from '../side.js'
import { clockOf, dayLabel } from '../time.js'
import { span } from '../clock.js'
import { runSQL, callsSQL, contextSQL } from '../thread-insights.js'
import { conversations, clock, tick, plural } from './run.js'
import { showMessage, showResult, ThreadLink } from './thread.js'
import { dollars, number } from './usage.js'
import { openDescendants } from './thread-list.js'

const duration = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.max(0, ms)}ms` : span(ms))
const price = (cost) => (cost > 0 && cost < 0.005 ? '<$0.01' : dollars(cost))
const when = (time) =>
	time ? `${dayLabel(Date.parse(time), Date.now())} ${clockOf(time)}` : 'Waiting'

/** A new entry or a change in spend refreshes the open page, not every streamed word. */
export function readRows(sql, revision) {
	const [rows, setRows] = createSignal([])
	const [error, setError] = createSignal('')
	const query = createMemo(sql)
	const version = createMemo(revision)
	createEffect(
		() => [query(), version()],
		([sql]) => {
			let current = true
			api(`/api/insights?${new URLSearchParams({ sql })}`).then(
				({ columns, rows }) => {
					if (!current) return
					setRows(
						rows.map((values) =>
							Object.fromEntries(columns.map((name, index) => [name, values[index]])),
						),
					)
					setError('')
				},
				(failure) => {
					if (current) setError(failure.message)
				},
			)
			return () => {
				current = false
			}
		},
	)
	return { rows, error }
}
function Pages(props) {
	return html`<${Show} when=${() => props.offset || props.more}
		><div class="pair">
			<button
				class="ghost small"
				disabled=${() => !props.offset}
				onClick=${() => props.move(-props.size)}
			>
				Previous</button
			><button
				class="ghost small"
				disabled=${() => !props.more}
				onClick=${() => props.move(props.size)}
			>
				Next
			</button>
		</div><//
	>`
}
/** A run's calls on one clock: when each started, how long it took, and what waited for what */
function Calls(props) {
	const [offset, setOffset] = createSignal(0)
	const { rows, error } = readRows(
		() => callsSQL(props.thread, props.run.id, offset()),
		() => props.run.models + props.run.tools,
	)
	const calls = createMemo(() =>
		rows()
			.slice(0, 100)
			.map((call) => {
				const at = Date.parse(call.at)
				return { ...call, from: call.tool ? at - (call.ms ?? 0) : at }
			}),
	)
	const first = () => Math.min(...calls().map((call) => call.from))
	const whole = () =>
		Math.max(1, Math.max(...calls().map((call) => call.from + (call.ms ?? 0))) - first())
	const place = (call) => ({
		'--from': (call.from - first()) / whole(),
		'--share': (call.ms ?? 0) / whole(),
	})
	return html`<div class="calls">
		<${Show} when=${error}><p>${error}</p><//>
		<${Show} when=${() => props.run.error}><p class="failed">${() => props.run.error}</p><//>
		<${For} each=${calls}
			>${(call) =>
				html`<${Show}
					when=${call.tool}
					fallback=${() =>
						html`<div class="call">
							<span
								>${shortLabel(call.model)}
								<small
									>${call.error ? 'failed' : `${number.format(call.context)} in, ${number.format(call.output)} out`}</small
								></span
							>
							<i class="track" style=${() => place(call)}></i>
							<span>${duration(call.ms)}</span><span>${price(call.cost)}</span>
						</div>`}
				>
					<button class="ghost call tool" onClick=${() => showResult(props.thread, call.entry_id)}>
						<span>${call.tool} <small class="failed">${call.error ? 'failed' : ''}</small></span>
						<i class="track" style=${() => place(call)}></i>
						<span>${duration(call.ms)}</span><span></span></button
				><//>`}<//
		>
		<${Pages}
			size=${100}
			offset=${offset}
			move=${(delta) => setOffset((value) => value + delta)}
			more=${() => rows().length > 100}
		/>
		<div class="links">
			<${Show} when=${() => props.run.models + props.run.tools > 0}
				><button
					class="ghost small"
					onClick=${() => openSide(props.thread, 'steps', `run/${props.run.id}`)}
				>
					Show steps
				</button><//
			>
			<${Show} when=${() => props.run.ask_id}
				><button class="ghost small" onClick=${() => jump(props.thread, props.run.ask_id)}>
					Show message
				</button><//
			>
			<${Show} when=${() => props.run.answer_id}
				><button class="ghost small" onClick=${() => jump(props.thread, props.run.answer_id)}>
					Show answer
				</button><//
			>
		</div>
	</div>`
}
function jump(thread, message) {
	showMessage(thread, message)
	if (onPhone()) openSide(thread, null)
}
const elapsedOf = (run) =>
	run.started_at
		? (run.ended_at ? Date.parse(run.ended_at) : clock()) - Date.parse(run.started_at)
		: 0
/** Without a single call its time is waiting, not work */
const idle = (run) => run.status !== 'running' && !run.models && !run.tools
const askerOf = (run) =>
	run.ask_kind === 'scheduled'
		? 'Scheduled'
		: (threadOf(run.ask_from)?.title ?? (run.asker ? shortLabel(run.asker) : ''))
const askOf = (run) =>
	excerpt(run.ask ?? '') || (run.images ? plural(run.images, 'picture') : 'No message')
const STATES = {
	running: 'Running',
	waiting: 'Waiting',
	failed: 'Failed',
	stopped: 'Stopped',
	silent: 'No reply',
}
function Meter(props) {
	return html`<span class=${() => `meter ${props.kind}`} style=${() => ({ '--share': props.share })}
		><i class="track"></i><span>${() => props.value}</span></span
	>`
}
function Run(props) {
	const run = () => props.run
	const [open, setOpen] = createSignal(false)
	const time = () => {
		const at = run().started_at
		if (!at) return ''
		const day = dayLabel(Date.parse(at), Date.now())
		return `${day === 'Today' ? '' : day} ${clockOf(at)}`
	}
	return html`<details
		class=${() => ({ run: true, idle: idle(run()), [run().status]: true })}
		onToggle=${(event) => setOpen(event.currentTarget.open)}
	>
		<summary>
			<small>${time}</small>
			<span class="ask"
				><span class="asker">${() => askerOf(run())}</span> ${() => askOf(run())}<${Show}
					when=${() => props.agent}
					><small> → ${() => shortLabel(run().agent ?? '')}</small><//
				></span
			>
			<small class="state">${() => (idle(run()) ? '' : (STATES[run().status] ?? ''))}</small>
			<${Show}
				when=${() => !idle(run())}
				fallback=${() =>
					html`<small class="nothing"
						>${() => STATES[run().status] ?? 'Ended'}${() => (run().ended_at ? ` after ${duration(elapsedOf(run()))}, no calls made` : ` for ${duration(elapsedOf(run()))}`)}</small
					>`}
			>
				<${Meter}
					kind="time"
					share=${() => elapsedOf(run()) / props.longest}
					value=${() => duration(elapsedOf(run()))}
				/>
				<${Meter}
					kind="cost"
					share=${() => run().cost / props.dearest}
					value=${() => price(run().cost)}
				/>
				<span class="count">${() => run().models}</span>
				<span class="count">${() => run().tools}</span>
				<span class="count">${() => (run().context ? number.format(run().context) : '')}</span>
			<//>
		</summary>
		<${Show} when=${open}><${Calls} thread=${() => props.thread} run=${run} /><//>
	</details>`
}
/** One agent's latest calls side by side: how much it read each time, the dimmer part from the provider's cache */
function Context(props) {
	const calls = createMemo(() =>
		props.calls.filter((call) => call.conversation_id === props.agent.conversation),
	)
	const most = () => Math.max(1, ...calls().map((call) => call.context))
	const last = () => calls().at(-1)
	const compacted = () =>
		conversations[props.agent.conversation]?.findLast(
			(entry) => entry.kind === 'pi.compaction' || entry.model?.[0]?.usage?.totalTokens,
		)?.kind === 'pi.compaction'
	return html`<${Show} when=${last}>
		<div class="context">
			<div class="pair">
				<span
					>${() => (props.named ? `${shortLabel(props.agent.name)} · ` : '')}${() => number.format(last().context)}${() => (props.agent.contextWindow ? ` of ${number.format(props.agent.contextWindow)}` : '')}
					tokens${() => (compacted() ? ', compacted since' : '')}</span
				><small
					>${() => `Last ${plural(calls().length, 'model call')}, peak ${number.format(most())}`}</small
				>
			</div>
			<div class="columns" role="img" aria-label="Context per model call">
				<${For} each=${calls}
					>${(call) =>
						html`<i
							title=${`${when(call.at)} · ${number.format(call.context)} tokens, ${Math.round((call.cache_read / call.context) * 100)}% cached`}
							style=${() => ({ '--share': call.context / most(), '--cached': call.cache_read / call.context })}
						></i>`}<//
				>
			</div>
			<small class="legend"
				><span class="cached">From cache</span><span class="fresh">New</span></small
			>
		</div>
	<//>`
}
function Active(props) {
	const thread = () => threadOf(props.id)
	const child = feedView(() =>
		props.child && thread() ? `agents/${props.id}?from=${thread().latest}` : null,
	)

	return html`<${Show} when=${() => props.child}
			><${ThreadLink} id=${() => props.id}>${() => thread()?.title}<//><//
		>
		<${For} each=${() => thread()?.agents.filter((agent) => agent.status === 'working') ?? []}
			>${(agent) => {
				const entries = () =>
					props.child
						? child().filter((row) => row.agent === agent.conversation && row.id)
						: conversations[agent.conversation]
				const live = () =>
					props.child
						? child().find((row) => row.agent === agent.conversation && row.live)?.live
						: doing[props.id]?.[agent.conversation]
				const start = createMemo(() => {
					const tool = live()?.tools?.at(-1)
					if (tool) {
						const request = entries()?.findLast(
							(entry) =>
								entry.kind === 'pi.assistant' &&
								entry.model[0].content.some((block) => block.id === tool.callId),
						)?.model[0]
						if (request?.timestamp && request.durationMs != null)
							return request.timestamp + request.durationMs
					}
					return (
						live()?.message?.timestamp ??
						entries()?.findLast((entry) => entry.kind === 'arbe.delivery')?.model?.[0]?.timestamp
					)
				})
				const step = () =>
					live()
						?.tools?.map((tool) => tool.name)
						.join(', ') ||
					(live()?.run ? (messageText(live().message) ? 'Writing' : 'Thinking') : 'Working')
				return html`<div class="pair">
					<span>${() => shortLabel(agent.name)} · ${step}</span
					><span>${() => (live()?.run && start() ? span(clock() - start()) || '<1s' : '')}</span>
				</div>`
			}}<//
		>`
}
export function ThreadInsights(props) {
	const id = () => props.thread
	const usage = feedItem(() => `insights/${id()}?since=0`)
	const [order, setOrder] = createSignal('recent')
	const [offset, setOffset] = createSignal(0)
	const revision = createMemo(() =>
		[
			usage()?.total.calls,
			threadOf(id())?.latest,
			...(threadOf(id())?.agents ?? []).map(
				(agent) => `${agent.status}:${conversations[agent.conversation]?.at(-1)?.id}`,
			),
		].join(':'),
	)
	const { rows, error } = readRows(() => runSQL(id(), order(), offset()), revision)
	const runs = createMemo(() => rows().filter((row) => row.id))
	const outside = createMemo(() => rows().filter((row) => !row.id && !row.tool_id))
	const slowest = createMemo(() => rows().find((row) => row.tool_id))

	const rest = () =>
		usage()?.total.cost -
		(runs()[0]?.spent ?? 0) -
		outside().reduce((sum, item) => sum + item.cost, 0)
	const parts = createMemo(() =>
		[
			runs().length && { label: 'Runs', cost: runs()[0].spent },
			...outside().map((row) => ({
				label: row.status[0].toUpperCase() + row.status.slice(1),
				cost: row.cost,
			})),
			rows().length && rest() > 0.000001 && { label: 'Other calls', cost: rest() },
		].filter(Boolean),
	)
	const agents = () => threadOf(id())?.agents ?? []
	const { rows: contexts } = readRows(() => contextSQL(id(), agents().length), revision)
	const worked = () => runs().filter((run) => !idle(run))
	const longest = createMemo(() => Math.max(1, ...worked().map(elapsedOf)))
	const dearest = createMemo(() => Math.max(0.000001, ...worked().map((run) => run.cost)))
	const several = createMemo(() => new Set(runs().map((run) => run.agent)).size > 1)
	const children = createMemo(() => openDescendants(id()))
	const active = createMemo(() =>
		[id(), ...children()].filter((thread) =>
			threadOf(thread)?.agents.some((agent) => agent.status === 'working'),
		),
	)
	createEffect(
		createMemo(() => active().length > 0 || runs().some((run) => !run.ended_at)),
		(running) => (running ? tick() : undefined),
	)
	const questions = createMemo(() =>
		inboxQuestions.filter((item) => item.thread === id() || children().includes(item.thread)),
	)
	return html`<div class="thread-insights">
		<${Show} when=${() => active().length}
			><h3>Running now</h3>
			<${For} each=${active}
				>${(thread) => html`<${Active} id=${thread} child=${() => thread !== id()} />`}<//
			><//
		>
		<dl class="stats">
			<div>
				<dt><small>This thread</small></dt>
				<dd>${() => usage() && dollars(usage().total.cost)}</dd>
			</div>
			<${Show} when=${() => usage()?.withChildren}
				><div>
					<dt><small>With child threads</small></dt>
					<dd>${() => dollars(usage().withChildren.cost)}</dd>
				</div><//
			>
			<${Show} when=${() => runs().length}
				><div>
					<dt><small>Runs</small></dt>
					<dd>${() => runs()[0].total.toLocaleString()}</dd>
				</div><//
			>
			<${Show} when=${slowest}
				><div>
					<dt><small>Longest tool call</small></dt>
					<dd>
						<button class="ghost" onClick=${() => showResult(id(), slowest().tool_id)}>
							${() => duration(slowest().ms)} <small>${() => slowest().tool}</small>
						</button>
					</dd>
				</div><//
			>
		</dl>
		<${Show} when=${() => parts().length > 1}>
			<div class="split" aria-hidden="true">
				<${For} each=${parts}>${(part) => html`<i style=${{ 'flex-grow': part.cost }}></i>`}<//>
			</div>
			<small class="legend">
				<${For} each=${parts}
					>${(part) => html`<span>${part.label} <span>${price(part.cost)}</span></span>`}<//
				>
			</small>
		<//>
		<${Show} when=${() => contexts().length}
			><div class="pair head">
				<h3>Context</h3>
				<button class="ghost small" onClick=${() => openSide(id(), 'details', 'prompt')}>
					What the agent gets
				</button>
			</div>
			<${For} each=${agents}
				>${(agent) =>
					html`<${Context}
						agent=${() => agent}
						calls=${contexts}
						named=${() => agents().length > 1}
					/>`}<//
			><//
		>
		<div class="pair head">
			<h3>Runs</h3>
			<select
				class="small"
				aria-label="Order runs"
				onChange=${(event) => {
					setOrder(event.target.value)
					setOffset(0)
				}}
			>
				<option value="recent">Newest</option>
				<option value="cost">Most expensive</option>
				<option value="time">Longest</option>
			</select>
		</div>
		<${Show} when=${error}><p>${error}</p><//>
		<div class="runs">
			<small class="names" aria-hidden="true">
				<span>Started</span><span>Asked</span><span></span><span>Time</span><span>Cost</span
				><span>Model</span><span>Tools</span><span>Context</span>
			</small>
			<${For} each=${runs} keyed=${(row) => row.id}
				>${(run) =>
					html`<${Run}
						thread=${id}
						run=${run}
						longest=${longest}
						dearest=${dearest}
						agent=${several}
					/>`}<//
			>
		</div>
		<${Pages}
			size=${10}
			offset=${offset}
			move=${(delta) => setOffset((value) => value + delta)}
			more=${() => runs()[0]?.total > offset() + 10}
		/>
		<${Show} when=${() => children().length || props.tasks || questions().length}
			><h3>Related work</h3>
			<${For} each=${questions}
				>${(item) => html`<button class="ghost" onClick=${() => jump(item.thread, item.question.id)}>${() => item.question.data.body.split('\n')[0]}</button>`}<//
			>
			<${Show} when=${() => children().length}
				><button class="ghost small" onClick=${() => openSide(id(), 'details', 'threads')}>
					${() => plural(children().length, 'child thread')}
				</button><//
			>
			<${Show} when=${() => props.tasks}
				><button class="ghost small" onClick=${() => openSide(id(), 'details', 'tasks')}>
					${() => plural(props.tasks, 'scheduled task')}
				</button><//
			><//
		>
		<button class="ghost small" onClick=${() => openInsights(`tree=${id()}`)}>
			Explore in Insights ↗
		</button>
	</div>`
}
