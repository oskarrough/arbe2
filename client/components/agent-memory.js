/** Memory belongs to one visible thread. Disposing it discards every outstanding read. */
import html from '@solidjs/html'
import { createMemo, createSignal, For, Loading, Show } from 'solid-js'
import { api, connected, feedItem } from '../feed.js'
import { threadOf } from '../lists.js'
import { entries } from '../messages.js'
import { server } from '../server.js'
import { cutOf, newestCut, plural } from './run.js'

/**
 * What compaction did to this thread's agent, as a tape of the thread: the part before the newest cut faint, one segment per memory line,
 * the part the agent reads word for word solid.
 */
export function Compaction(props) {
	return html`
		<${Show} when=${() => props.thread} keyed>
			${(thread) => html`
				<${Loading} fallback=${html`<p class="mute">Reading the agent…</p>`}>
					<${CompactionOf} thread=${thread} />
				<//>
			`}
		<//>
	`
}

function CompactionOf(props) {
	const cut = createMemo(() =>
		newestCut((threadOf(props.thread)?.agents ?? []).map((agent) => cutOf(agent.conversation))),
	)
	const messages = () => entries[props.thread] ?? []
	const older = () => (cut() ? messages().filter((entry) => entry.id < cut().at).length : 0)
	const newer = () => messages().length - older()
	return html`
		<div class="tape">
			<div class="reel" aria-hidden="true">
				<${Show} when=${() => cut() && !cut().partial && older()}>
					<span class="old" style=${() => ({ flex: older() })}>
						<${For} each=${() => (cut().memory ? cut().lines : [])}
							>${(line) => html`<span style=${{ flex: line.n }}></span>`}<//
						>
					</span>
				<//>
				<span class="new" style=${() => ({ flex: Math.max(newer(), 1) })}></span>
			</div>
			<small
				>${() =>
					!cut()
						? 'Not compacted yet'
						: `Older ${plural(older(), 'message')} → ${
								// Opening the sheet brings every message, and the whole summary with them
								cut().memory && !cut().partial
									? plural(cut().lines.length, 'memory line')
									: cut().memory
										? 'memory lines'
										: "Pi's summary"
							}, last ${newer()} word for word`}</small
			>
			<${Show} when=${() => server().modules.includes('memory')}>
				<${Backlog} thread=${props.thread} />
			<//>
		</div>
	`
}

/**
 * Memory catching up on the thread: while it writes, a bar that fills as batches land, what's left and, once its pace
 * is known, about how long; idle, nothing.
 */
function Backlog(props) {
	const backlog = feedItem(() => `backlog/${props.thread}`)
	const count = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`
	const eta = () => {
		const { left, perMinute } = backlog()
		if (!perMinute || !left) return ''
		const minutes = left / perMinute
		return minutes < 1
			? ', under a minute'
			: minutes < 90
				? `, about ${Math.round(minutes)} min`
				: `, about ${Math.round(minutes / 60)} h`
	}
	return html`
		<${Show} when=${() => backlog()?.writing}>
			<div
				class="reel writing"
				role="progressbar"
				aria-label="Memory writing"
				aria-valuemin="0"
				aria-valuemax=${() => backlog().done + backlog().left}
				aria-valuenow=${() => backlog().done}
			>
				<span style=${() => ({ flex: backlog().left ? backlog().done : 1 })}></span>
				<span style=${() => ({ flex: backlog().left })}></span>
			</div>
			<small
				>${() =>
					backlog().left
						? `Writing memory: ${count(backlog().left, 'message')} to go${eta()}`
						: 'Writing memory: merging lines'}</small
			>
		<//>
	`
}

export function Memory(props) {
	const [room, setRoom] = createSignal(30)
	return html`
		<${Show}
			when=${() => connected()}
			fallback=${html`<p class="mute">Disconnected from the server.</p>`}
		>
			<${Show}
				when=${() => server().modules.includes('memory')}
				fallback=${html` <p class="mute">Memory is off. Switch it on in Settings.</p> `}
			>
				<${Show} when=${() => props.thread} keyed>
					${(id) => html`
						<${ThreadMemory}
							thread=${id}
							room=${() => room()}
							onRoom=${(value) => setRoom(value)}
						/>
					`}
				<//>
			<//>
		<//>
	`
}

function ThreadMemory(props) {
	// The keyed owner fixes the thread until this entire view is disposed.
	const read = (query) => api(`/api/threads/${props.thread}/memory${query}`)
	const view = feedItem(() => `memory/${props.thread}?room=${props.room}`)
	const Lines = (props) => html`
		<ul>
			<${For} each=${() => props.nodes} keyed=${key}>
				${(line) => html` <${Line} line=${() => line()} /> `}
			<//>
		</ul>
	`
	function Line(props) {
		const [expanded, setExpanded] = createSignal(false)
		const waiting = () => props.line.text.includes('not summarized yet')
		const opened = createMemo(() =>
			expanded() ? read(`?zoom=${props.line.id},${props.line.n}`) : null,
		)
		return html`
			<li
				data-at=${() => key(props.line)}
				class=${() => [props.line.kind, { pending: waiting() }]}
				title=${() =>
					props.line.n > 1
						? `messages ${props.line.id} to ${props.line.id + props.line.n - 1}`
						: `message ${props.line.id}`}
				onClick=${(event) => {
					event.stopPropagation()
					if (props.line.kind !== 'above') setExpanded((on) => !on)
				}}
			>
				<small>${() => key(props.line)}</small>
				<span>${() => props.line.text}</span>

				<${Show} when=${() => props.line.children}>
					<${Lines} nodes=${() => props.line.children} />
				<//>
				<${Show} when=${() => expanded() && props.line.kind !== 'above'}>
					<${Loading} fallback=${html`<span class="opening">Opening…</span>`}>
						<${Show}
							when=${() => opened()?.message !== undefined}
							fallback=${() => html`
								<${Lines}
									nodes=${() => (opened()?.lines ?? []).map((line) => ({ ...line, kind: 'below' }))}
								/>
							`}
						>
							<div class="whole">${() => opened()?.message}</div>
						<//>
					<//>
				<//>
			</li>
		`
	}

	let root
	return html`
		<div class="memory reads" ref=${(el) => (root = el)}>
			<${Show} when=${view} fallback=${html`<p class="mute">Reading memory…</p>`}
				>${(found) => html`
					<${Show}
						when=${() => found().total}
						fallback=${html`<p class="mute">No messages yet.</p>`}
					>
						<label class="room"
							>Room
							<input
								type="range"
								min="0"
								max="100"
								aria-label="Memory room"
								value=${() => props.room}
								onInput=${(event) => props.onRoom(Number(event.currentTarget.value))}
							/>
							<span
								>${() => {
									const { budget } = found()
									return budget < 1024
										? `${budget} B`
										: `${(budget / 1024).toFixed(budget < 10240 ? 1 : 0)} KB`
								}}</span
							>
						</label>
						<div class="bar">
							<${For} each=${() => found().cut} keyed=${key}>
								${(line) => html`
									<span
										title=${() =>
											`${key(line())}: ` +
											(line().n > 1 ? `${line().n} messages in one line` : 'one message')}
										style=${() => {
											const n = line().n
											const shade = 88 - Math.min(1, Math.log2(n) / 5) * 50
											return `flex-grow:${n};background:hsl(215 60% ${shade}%)`
										}}
										onClick=${() => root.querySelector(`[data-at="${key(line())}"]`)?.click()}
									></span>
								`}
							<//>
						</div>
						<p class="mute">
							${() => {
								const { cut, budget, total } = found(),
									n = cut.length
								return (
									`The agent reads the ${n} highlighted line${n === 1 ? '' : 's'}: ` +
									`${sizeOf(cut).toLocaleString()} of ${budget.toLocaleString()} bytes ` +
									`for ${total} messages. ` +
									(n === total
										? "Room for every message's own line."
										: n <= 2
											? 'As squeezed as it gets: it zooms to read more.'
											: 'Old messages share lines; the latest have one each.')
								)
							}}
						</p>
						<${Lines} nodes=${() => found().tree} />
					<//>
				`}<//
			>
		</div>
	`
}

const sizeOf = (lines) =>
	lines.reduce(
		(sum, line) => sum + new TextEncoder().encode(`${key(line)}|${line.text}`).length + 1,
		0,
	)
const key = (line) => `${line.id}+${line.n}`
