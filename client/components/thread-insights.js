import html from '@solidjs/html'
import { createEffect, createSignal, createMemo, For, Show } from 'solid-js'
import { api, feedItem, feedView } from '../feed.js'
import { shortLabel, doing } from '../agent.js'
import { messageText } from '../message-text.js'
import { threadOf, inboxQuestions } from '../lists.js'
import { openInsights } from '../router.js'
import { openSide, onPhone } from '../side.js'
import { clockOf, dayLabel } from '../time.js'
import { span } from '../clock.js'
import { runSQL, callsSQL } from '../thread-insights.js'
import { conversations, clock, tick, plural } from './run.js'
import { showMessage, showResult, ThreadLink } from './thread.js'
import { dollars, number } from './usage.js'
import { openDescendants } from './thread-list.js'

const duration = (ms) => (ms == null ? '—' : ms < 1000 ? `${Math.max(0, ms)}ms` : span(ms))
const price = (cost) => (cost > 0 && cost < 0.005 ? '<$0.01' : dollars(cost))
const when = (time) =>
	time ? `${dayLabel(Date.parse(time), Date.now())} ${clockOf(time)}` : 'Waiting'

/** A new entry or a change in spend refreshes the open page, not every streamed word. */
function readRows(sql, revision) {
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
function Calls(props) {
	const [offset, setOffset] = createSignal(0)
	const { rows, error } = readRows(
		() => callsSQL(props.thread, props.run.id, offset()),
		() => props.run.models + props.run.tools,
	)
	return html`<div class="calls">
		<${Show} when=${error}><p>${error}</p><//>
		<${For} each=${() => rows().slice(0, 100)}
			>${(call) =>
				html`<${Show}
					when=${call.tool}
					fallback=${() =>
						html`<div class="pair">
								<span>${call.model}${call.error ? ' · failed' : ''}</span
								><span>${duration(call.ms)} · ${price(call.cost)}</span>
							</div>
							<small
								>${number.format(call.context)} in · ${number.format(call.cache_read)} cached ·
								${number.format(call.output)} out</small
							>`}
				>
					<button class="ghost pair" onClick=${() => showResult(props.thread, call.entry_id)}>
						<span>↳ ${call.tool}${call.error ? ' · failed' : ''}</span
						><span>${duration(call.ms)}</span>
					</button><//
				>`}<//
		>
		<${Pages}
			size=${100}
			offset=${offset}
			move=${(delta) => setOffset((value) => value + delta)}
			more=${() => rows().length > 100}
		/>
		<${Show} when=${() => props.run.answer_id}
			><button class="ghost small" onClick=${() => jump(props.thread, props.run.answer_id)}>
				Show answer
			</button><//
		>
	</div>`
}
function jump(thread, message) {
	showMessage(thread, message)
	if (onPhone()) openSide(thread, null)
}
function Run(props) {
	const run = () => props.run
	const [open, setOpen] = createSignal(false)
	const elapsed = () =>
		run().started_at
			? duration(
					(run().ended_at ? Date.parse(run().ended_at) : clock()) - Date.parse(run().started_at),
				)
			: 'Waiting'
	return html`<details onToggle=${(event) => setOpen(event.currentTarget.open)}>
		<summary>
			<span class="pair"
				><span>${() => shortLabel(run().agent || run().model || 'Agent')}</span
				><span>${elapsed} · ${() => price(run().cost)}</span></span
			>
			<small>${() => when(run().started_at)} · ${() => run().status}</small>
			<small
				>${() => [plural(run().models, 'model call'), plural(run().tools, 'tool call'), run().context && `${number.format(run().context)} last input`].filter(Boolean).join(' · ')}</small
			>
		</summary>
		<${Show} when=${open}><${Calls} thread=${() => props.thread} run=${run} /><//>
	</details>`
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
		<div class="pair">
			<h3>This thread</h3>
			<span>${() => usage() && dollars(usage().total.cost)}</span>
		</div>
		<${Show} when=${() => runs().length}
			><div class="pair">
				<span>${() => plural(runs()[0].total, 'run')}</span
				><span>${() => dollars(runs()[0].spent)}</span>
			</div><//
		>
		<${For} each=${outside}
			>${(row) => html`<div class="pair"><span>${row.status[0].toUpperCase() + row.status.slice(1)}</span><span>${price(row.cost)}</span></div>`}<//
		>
		<${Show} when=${() => rows().length && rest() > 0.000001}
			><div class="pair">Other calls<span>${() => price(rest())}</span></div><//
		>
		<${Show} when=${() => usage()?.withChildren}
			><div class="pair">
				Including children<span>${() => dollars(usage().withChildren.cost)}</span>
			</div><//
		>
		<${Show} when=${slowest}
			><button class="ghost pair" onClick=${() => showResult(id(), slowest().tool_id)}>
				<span>Longest tool call · ${() => slowest().tool}</span
				><span>${() => duration(slowest().ms)}</span>
			</button><//
		>
		<button class="ghost small" onClick=${() => openInsights(`tree=${id()}`)}>
			Explore in Insights ↗
		</button>
		<div class="pair">
			<h3>Runs</h3>
			<select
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
		<${For} each=${runs} keyed=${(row) => row.id}
			>${(run) => html`<${Run} thread=${id} run=${run} />`}<//
		>
		<${Pages}
			size=${10}
			offset=${offset}
			move=${(delta) => setOffset((value) => value + delta)}
			more=${() => runs()[0]?.total > offset() + 10}
		/>
		<${Show} when=${() => threadOf(id())?.agents.length}
			><h3>Context</h3>
			<${For} each=${() => threadOf(id())?.agents ?? []}
				>${(agent) => {
					const latest = createMemo(() =>
						conversations[agent.conversation]?.findLast(
							(entry) => entry.kind === 'pi.compaction' || entry.model?.[0]?.usage?.totalTokens,
						),
					)
					return html`<${Show} when=${latest}
						><div class="pair">
							${() => shortLabel(agent.name)}<span
								>${() =>
									latest().kind === 'pi.compaction'
										? 'Compacted'
										: [latest().model[0].usage.totalTokens, agent.contextWindow]
												.filter(Boolean)
												.map((value) => number.format(value))
												.join(' of ')}</span
							>
						</div><//
					>`
				}}<//
			>
			<button class="ghost small" onClick=${() => openSide(id(), 'details', 'prompt')}>
				What the agent gets
			</button><//
		>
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
	</div>`
}
