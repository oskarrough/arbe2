/** An agent's turns, read from its own conversation: each one line in the thread, opened into every step it took */
import html from '@solidjs/html'
import {
	createEffect,
	createMemo,
	createSignal,
	createStore,
	For,
	onSettled,
	reconcile,
	Show,
	Switch,
	Match,
} from 'solid-js'
import { tintOf } from '../hues.js'
import { excerpt } from '../markdown.js'
import { homeOf, threadOf, titleOf } from '../lists.js'
import { entries } from '../messages.js'
import { Body, Images, MessageMarkdown, Name, ThreadLink } from './thread.js'
import { doing, setDoing, shortLabel, touched } from '../agent.js'
import { messageText } from '../message-text.js'
import { Icon } from './icons.js'
import { CanvasRow } from '../../modules/canvas/client.js'
import { argsOf, askWhole, resultText, thoughtText, wholeOf } from '../full-entry.js'

/**
 * A turn's line. While its agent works, the step it's in now, and below it the last few steps and the words coming in;
 * when the turn ends, its summary. Open, every step in order.
 */
export function Turn(props) {
	const live = () => props.live && doing[props.thread]?.[props.agent.conversation]
	const [open, setOpen] = createSignal(false)
	createEffect(
		() => props.live,
		(on) => (on ? tick() : undefined),
	)
	/** Its steps, the handed one as what it adds to the thread: nothing for the one message above, else a count that opens onto them */
	const steps = createMemo(
		() => {
			const all = props.turn?.steps ?? []
			if (all[0]?.label !== 'handed') return all
			const step = handedStep(all[0], props.thread, entries[props.thread] ?? [])
			return step ? [step, ...all.slice(1)] : all.slice(1)
		},
		// An unrelated message can rebuild the handed step without changing its text.
		{
			equals: (a, b) =>
				a.length === b.length &&
				a.every((step, i) => step === b[i] || (step?.in === b[i]?.in && step?.text === b[i]?.text)),
		},
	)
	const now = () => {
		const running = steps().findLast((step) => step.name && !step.result)
		if (running)
			return running.name === 'send'
				? `asking ${running.args.thread ? titleOf(running.args.thread) : (running.args.title ?? 'a new thread')}`
				: `${running.name}(${(touched(running.args) ?? JSON.stringify(running.args)).split('\n')[0]})`
		if (props.agent.status === 'offline')
			return `waiting for ${props.agent.to?.runner ?? 'its runner'} to come online`
		return messageText(live()?.message) ? 'writing' : 'thinking'
	}
	/** A closed turn's summary, worked out when its steps change; an equal string updates nothing */
	const summed = createMemo(() => (props.live ? '' : summary(props.turn, steps())))
	const line = () => {
		if (!props.live) return summed()
		const start = props.turn?.start
		const calls = steps().filter((step) => step.name).length
		return [
			now(),
			calls && plural(calls, 'step'),
			start && clock() - start >= 1000 && seconds(clock() - start),
		]
			.filter(Boolean)
			.join(', ')
	}
	const said = () => messageText(live()?.message)
	/** The thinking streaming in now, as a thought step; null while the model has shown none */
	const thought = createMemo(() => {
		const text = (live()?.message?.content ?? [])
			.filter((block) => block.type === 'thinking')
			.map((block) => block.thinking ?? '')
			.join('')
		return text.trim() ? { key: 'live:thought', label: 'thought', text } : null
	})
	/** A live turn with no step, thought or words yet has nothing to open, so it offers no chevron */
	const bare = () => !steps().length && !thought() && !said()
	/** A closed turn of one step opens straight to what that step holds, with no row naming it again */
	const single = () => (!props.live && steps().length === 1 ? steps()[0] : null)
	return html`
		<li
			data-turn=${() => props.turn?.delivery}
			class=${() => ({ turn: true, live: !!props.live, same: !props.name })}
		>
			<${Show} when=${() => props.name}
				><${Name} author=${() => props.name} home=${() => props.agent?.to?.home}
			/><//>
			<details
				class=${() => ({ bare: bare() })}
				onToggle=${(event) => setOpen(event.currentTarget.open)}
			>
				<summary onClick=${(event) => bare() && event.preventDefault()}>
					<small><span class="now">${line}</span></small>
				</summary>
				<${Show} when=${() => open() && single()}>
					<${StepDetails} step=${single} />
				<//>
				<${Show} when=${() => open() && !single()}>
					<ol
						class="steps"
						style=${() =>
							`--label: ${Math.max(0, ...[...steps(), thought() ?? {}].map((step) => (step.name ?? step.label ?? '').length))}ch`}
					>
						<${For} each=${steps} keyed=${(step) => step.key}
							>${(step) => html`
								<${Show}
									when=${() => step().name || step().label}
									fallback=${() => html`<li class="said">${() => step().said}</li>`}
								>
									<${Call} step=${() => step()} />
								<//>
							`}<//
						>
						<${Show} when=${thought}><${Call} step=${thought} /><//>
						<${Show} when=${said}
							><li class="said"><${MessageMarkdown} text=${said} live=${true} /></li
						><//>
					</ol>
				<//>
			</details>
		</li>
	`
}

/** Several housekeeping rows folded to one line, with the original steps and diffs inside. */
export function Activity(props) {
	const [open, setOpen] = createSignal(false)
	const line = () => {
		let steps = 0
		let drawings = 0
		let elapsed = 0
		const changed = new Set()
		for (const row of props.rows) {
			if (row.turn) {
				steps += row.turn.steps.filter((step) => step.name).length
				const duration = row.turn.end - row.turn.start
				if (duration > 0) elapsed += duration
			}
			if (row.drew) drawings++
			if (row.changed) for (const key of changedOf(row.changed)) changed.add(key)
		}
		const words =
			[
				steps && plural(steps, 'step'),
				drawings && plural(drawings, 'canvas edit'),
				...Array.from(changed, (key) => `${key} updated`),
			]
				.filter(Boolean)
				.join(', ') || 'thought'
		return elapsed >= 1000 ? `${words} · ${seconds(elapsed)}` : words
	}
	return html`
		<li
			data-activity-turn=${() => props.rows[0]?.turn?.delivery ?? props.rows[0]?.key}
			class=${() => ({ turn: true, activity: true, same: !props.name })}
		>
			<${Show} when=${() => props.name}>
				<${Name} author=${() => props.name} home=${() => props.agent?.to?.home} />
			<//>
			<details onToggle=${(event) => setOpen(event.currentTarget.open)}>
				<summary><small>${line}</small></summary>
				<${Show} when=${open}>
					<ol class="activity-log">
						<${For} each=${() => props.rows} keyed=${(row) => row.key}>
							${(row) => html`
								<${Switch}>
									<${Match} when=${() => row().turn}>
										<${Turn}
											thread=${() => props.thread}
											agent=${() => row().agent}
											turn=${() => row().turn}
											name=${() => (props.agent ? undefined : row().agent?.name)}
										/>
									<//>
									<${Match} when=${() => row().drew}>
										<${CanvasRow}
											thread=${() => props.thread}
											step=${() => row().drew}
											agent=${() => row().agent}
										/>
									<//>
									<${Match} when=${() => row().changed}>
										<${Changed} step=${() => row().changed} agent=${() => row().agent} />
									<//>
								<//>
							`}<//
						>
					</ol>
				<//>
			</details>
		</li>
	`
}

/** One exchange row's two sides: who asked, who answered, and what each said */
function sidesOf(row, thread) {
	if (row.ran) {
		const local = [row.question.data.author, tintOf(homeOf(row.question.data))]
		const remote = [row.otherAuthor, tintOf(row.otherHome)]
		const answer = row.answer?.data
		return {
			sent: true,
			reply: false,
			answer,
			questions: [row.question.data],
			local,
			remote,
			asker: local,
			answerer: remote,
			lastLocal: !answer,
		}
	}
	const sent = !!row.ask
	const reply = !!(row.entry && row.voice === 'sent')
	const answer = reply ? row.entry.data : row.answer?.data
	const local = [
		sent ? row.agent?.name : answer?.author,
		tintOf(sent ? row.agent?.to?.home : (homeOf(answer) ?? thread)),
	]
	const remote = [row.otherAuthor, tintOf(row.otherHome)]
	return {
		sent,
		reply,
		answer,
		questions: sent
			? (row.asks ?? [row.ask]).map((ask) => ask.args)
			: reply
				? (row.incoming ?? []).map((entry) => entry.data)
				: [(row.question ?? row.entry).data],
		local,
		remote,
		asker: sent ? local : remote,
		answerer: sent ? remote : local,
		lastLocal: sent !== !!answer,
	}
}

/**
 * One row per exchange: closed, the latest message; open, both sides with each name above its words. A group holds
 * every exchange with one thread in a stretch, and reads as its latest.
 */
export function Exchange(props) {
	const members = () => props.row.group ?? [props.row]
	const row = () => members().at(-1)
	const side = createMemo(() => sidesOf(row(), props.thread))
	const answer = () => side().answer
	const questions = () => side().questions
	const status = () => threadOf(side().sent ? row().otherThread : props.thread)?.status
	const working = () => !answer() && ['working', 'waiting', 'offline'].includes(status())
	const failed = () => row().failed || (!answer() && status() === 'error')
	const took = () => {
		const start = row().ask ? row().ask.result?.time : Date.parse(questions()[0]?.createdAt)
		const end = answer() && Date.parse(answer().createdAt)
		return start && end && end - start >= 1000 ? seconds(end - start) : ''
	}
	const tooltip = () => {
		const fromHere = side().sent || (side().reply && !row().incoming?.length)
		return [
			`${fromHere ? 'to' : 'from'} ${row().otherAuthor || row().otherLabel} in thread ${row().otherThread}`,
			took() && `answered in ${took()}`,
			failed() && 'failed',
		]
			.filter(Boolean)
			.join(' · ')
	}
	const exchangeMessages = createMemo(() =>
		members().flatMap((member) => {
			const sides = sidesOf(member, props.thread)
			return [
				...sides.questions.map((data) => ({ who: sides.asker, data })),
				...(sides.answer ? [{ who: sides.answerer, data: sides.answer }] : []),
			]
		}),
	)
	const whoLabel = (who, pulse = () => false) =>
		html`<span class=${() => ({ who: true, working: pulse() })} style=${() => who()[1]}
			>${() => shortLabel(who()[0])}</span
		>`
	return html`
		<details>
			<summary title=${tooltip}>
				<span class=${() => ({ byline: true, arrowed: props.row.arrowed })}>
					<${Show}
						when=${() => props.row.arrowed}
						fallback=${html`
							<${Show} when=${() => side().lastLocal}>${whoLabel(() => side().local)}<//>
							<${Show} when=${() => row().otherAuthor}>
								<${Show} when=${() => side().lastLocal}>${' to '}<//>${whoLabel(
									() => side().remote,
									working,
								)}${' · '}
							<//>
						`}
					>
						<span
							class=${() => ({ arrow: true, working: working() })}
							title=${() => (side().lastLocal ? 'sent out' : 'came back')}
							>${() => (side().lastLocal ? '→' : '←')}</span
						><//
					><${ThreadLink} id=${() => row().otherThread}>${() => row().otherLabel}<//>
					<${Show} when=${() => props.row.group && (props.row.sentOnly || props.row.count > 1)}>
						<span class="count">${() => countOf(props.row)}</span>
					<//>
					<${Show} when=${() => props.row.arrowed && props.row.arrowWho}>
						<span class="by" style=${() => side().remote[1]}
							>${() => shortLabel(props.row.arrowWho)}</span
						>
					<//>
				</span>
				<span class="last">${() => excerpt((answer() ?? questions().at(-1)).body ?? '')}</span>
			</summary>
			<div class="talk">
				<${For} each=${exchangeMessages}
					>${(said) => html` ${whoLabel(() => said.who)} <${ExchangeMessage} data=${() => said.data} /> `}<//
				>
			</div>
		</details>
	`
}
const countOf = (group) => (group.sentOnly ? 'sent' : plural(group.count, 'message'))

const ExchangeMessage = (props) =>
	html`<div>
		<${Body} data=${() => props.data} /><${Images} images=${() => props.data.images} />
	</div>`

function Call(props) {
	const result = () => props.step.result
	const [open, setOpen] = createSignal(false)
	/** The step it lit, kept, since a live turn's thought step is gone by the time its row closes */
	let shown = null
	const toggle = (on) => {
		setOpen(on)
		if (!props.step?.held) return
		shown = on ? props.step : null
		light(shown, props.step)
	}
	// Closed with its turn, it lets go of what it lit
	onSettled(() => () => shown && light(null, shown))
	return html`
		<li
			data-result=${() => result()?.at}
			class=${() =>
				props.step.name
					? { call: true, failed: result()?.error, running: !result() }
					: `call told ${props.step.label}`}
		>
			<details onToggle=${(event) => toggle(event.currentTarget.open)}>
				<summary onPointerDown=${() => askWhole(props.step)}>
					<span class="tool">${() => props.step.name ?? props.step.label}</span>
					<span class="in"
						>${() => (props.step.name ? JSON.stringify(props.step.args) : (props.step.in ?? props.step.text ?? ''))}</span
					>
				</summary>
				<${Show} when=${open}><${StepDetails} step=${() => props.step} /><//>
			</details>
		</li>
	`
}

/** What an opened step holds, one fold in: a call's input and result as code, a thought or note as plain grey text */
const StepDetails = (props) => html`
	<div class="whole">
		<${Show}
			when=${() => props.step.name}
			fallback=${html`<p>${() => (askWhole(props.step), thoughtText(props.step) ?? props.step.said)}</p>`}
		>
			<pre>${() => (askWhole(props.step), JSON.stringify(argsOf(props.step), null, 2))}</pre>
			<${Show} when=${() => props.step.result?.text}>
				<pre>${() => resultText(props.step)}</pre>
			<//>
		<//>
	</div>
`

/** The messages an opened handed step lights where they are in the thread */
const [lit, setLit] = createSignal(null)
/** Lights a step's messages, or with `null` puts out what `step` lit */
const light = (on, step) =>
	setLit((now) =>
		on
			? { thread: on.thread, ids: new Set(on.held), step: on.key }
			: now?.step === step.key
				? null
				: now,
	)
export const litIn = (thread, id) => lit()?.thread === thread && !!lit()?.ids.has(id)

/**
 * A turn's handed step as the thread sees it: none when it was handed just the one message above it, else a count of
 * the messages and a reply from each thread that answered, and only the words the thread doesn't show.
 */
function handedStep(step, thread, messages) {
	const byId = new Map(messages.map((entry) => [entry.id, entry]))
	const held = step.held.map((id) => byId.get(id) ?? { id, data: {} })
	const replies = held.filter((entry) => entry.data.from && entry.data.re)
	const said = held.length - replies.length
	/** What a delivery carried that the thread doesn't show: a note that the agent moved, and memory's lines for what didn't fit */
	const unseen = [
		[/^\[You now run as [^\n]*\]/, 'a note'],
		[/<chat>\n[\s\S]*?\n<\/chat>/, 'memory lines'],
	].flatMap(([pattern, word]) => {
		const found = (step.text ?? '').match(pattern)
		return found ? [{ word, text: found[0] }] : []
	})
	if (said === 1 && !replies.length && !unseen.length) return null
	return {
		...step,
		thread,
		in: [
			said && plural(said, 'message'),
			...replies.map((entry) => `a reply from ${titleOf(entry.data.from)}`),
			...unseen.map((part) => part.word),
		]
			.filter(Boolean)
			.join(' + '),
		text: unseen.map((part) => part.text).join('\n\n'),
	}
}

/** What a turn did, in a few words; its asks have their own lines */
function summary(turn, steps) {
	const tools = steps.filter((step) => step.name)
	const edited = [
		...new Set(
			tools
				.filter(
					(step) => ['edit', 'write'].includes(step.name) && step.result && !step.result.error,
				)
				.map((step) => step.args.path?.split('/').pop()),
		),
	].filter(Boolean)
	const commands = tools.filter((step) => step.name === 'bash').length
	const answeredThreads = tools.filter((step) => askedThread(step) && answered(step))
	const parts = [
		edited.length && `edited ${edited.join(', ')}`,
		commands && plural(commands, 'command'),
		answeredThreads.length &&
			`answered ${answeredThreads.map((step) => titleOf(askedThread(step))).join(', ')}`,
		tools.length && plural(tools.length, 'step'),
		turn.end - turn.start >= 1000 && seconds(turn.end - turn.start),
	]
	// A turn with no call only thought, before its answer or instead of one
	return parts.filter(Boolean).join(', ') || 'thought'
}

/** A send result identifies its destination, including in history recorded under the old tool name. */
export const askedThread = (step) => step.result?.details?.thread
const answered = (step) => /^Answered /.test(step.result?.text ?? '')

const seconds = (ms) => {
	const s = Math.max(0, Math.round(ms / 1000))
	return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** One clock for every live turn, ticking only while one is on screen */
const [clock, setClock] = createSignal(Date.now())
let ticking = 0,
	timer
const tick = () => {
	if (!ticking++) timer = setInterval(() => setClock(Date.now()), 1000)
	return () => --ticking || clearInterval(timer)
}

/**
 * Each agent conversation on screen, its entries as Pi keeps them.
 * Entries never change once written, so the store is shallow: a read tracks the conversation, not each entry's fields.
 */
const [conversations, setConversations] = createStore({}, { shallow: true })

export { conversations, clock, tick }

/** Each agent's newest compaction cut, as the socket sends it with the first batch and after each compaction: `null` for none */
const [compactions, setCompactions] = createStore({}, { shallow: true })

/**
 * Takes an `agents/<thread>` frame apart: each agent's live work and cut as they come, and its conversation again only
 * when its entries changed, so a turn streaming its words doesn't rebuild the turns
 */
export function heardAgents(rows, frame, reset) {
	const thread = Number(/^agents\/(\d+)/.exec(frame.view)?.[1])
	const touched = new Set((frame.del ?? []).map((key) => Number(key.split('/')[0])))
	for (const { row } of frame.put ?? []) {
		if ('live' in row)
			setDoing((work) => {
				work[thread] ??= {}
				work[thread][row.agent] ??= {}
				reconcile(row.live, 'callId')(work[thread][row.agent])
			})
		else if ('cut' in row)
			setCompactions((all) => {
				// A narrower view sends its start again; the whole a wider one sent stays
				const had = all[row.agent]
				if (row.cut?.model?.[0]?.length && had?.id === row.cut.id && !had.model?.[0]?.length) return
				all[row.agent] = row.cut
			})
		if (reset || 'id' in row) touched.add(row.agent)
	}
	const lists = new Map([...touched].map((agent) => [agent, []]))
	for (const row of rows.values()) if ('id' in row) lists.get(row.agent)?.push(row)
	setConversations((all) => {
		for (const [agent, list] of lists) all[agent] = list.sort((left, right) => left.id - right.id)
	})
}

/**
 * Where an agent's newest compaction cuts, as the thread's message ids, or `null`: the first message of the first delivery the agent still reads whole.
 * Older compactions are history the agent no longer reads, so they don't show. `memory` is whether the summary is the thread's memory lines, or Pi's own.
 */
export function cutOf(conversation) {
	const entry = compactions[conversation]
	if (!entry) return null
	const { first } = entry
	// Above the messages on screen it comes cut; the whole comes with a wider view, or once asked for, and a failed ask
	// leaves its start
	const fetched = entry.model?.[0]?.length ? wholeOf(conversation, entry.id) : undefined
	const message = /** @type {any} */ (fetched || entry.model?.[0] || {})
	const summary = messageText(message) || ''
	// With memory the summary is its lines, `id+n|text`; otherwise it is Pi's own text
	const lines = [...summary.matchAll(/^(\d+)\+(\d+)\|(.*)$/gm)].map((line) => ({
		key: `${conversation}:${line[1]}+${line[2]}`,
		at: Number(line[1]),
		n: Number(line[2]),
		text: line[3],
	}))
	for (let index = lines.length - 1; index >= 0; index--) {
		const line = lines[index]
		if (!line.text.includes('not summarized yet')) continue
		const next = lines[index + 1]
		if (next?.text.includes('not summarized yet') && line.at + line.n === next.at) {
			line.n += next.n
			lines.splice(index + 1, 1)
		}
		line.text = `messages ${line.at}–${line.at + line.n - 1} not summarized yet`
	}
	return {
		key: `${conversation}:cut:${entry.id}`,
		cut: true,
		id: entry.id,
		at: first - 0.5,
		memory: lines.length > 0,
		/** Its summary is still only its start */
		partial:
			message.length && fetched === undefined ? { agent: conversation, at: entry.id } : undefined,
		lines: lines.length
			? lines
			: [{ key: `${conversation}:summary:${entry.id}`, at: 0, n: first, text: summary }],
	}
}

/** A conversation cut into turns: each begins with a delivery and holds the calls, results and words that follow it */
export const turnsOf = (conversation) => turnsIn(conversation, conversations[conversation] ?? [])
export function turnsIn(conversation, list) {
	const turns = []
	for (const entry of list) {
		const message = entry.model?.[0]
		if (entry.kind === 'arbe.delivery') {
			const held = entry.data?.held ?? []
			turns.push({
				key: `${conversation}:${entry.id}`,
				delivery: entry.id,
				held,
				after: Math.max(0, ...held),
				start: message?.timestamp,
				end: message?.timestamp,
				steps: [
					{
						key: `${entry.id}:handed`,
						label: 'handed',
						text: messageText(message),
						held,
					},
				],
			})
			continue
		}
		const turn = turns.at(-1)
		if (!turn || !message) continue
		turn.end = message.timestamp ?? turn.end
		if (message.role === 'assistant') {
			for (const [at, block] of (message.content ?? []).entries()) {
				// Sent cut, it says where its whole is
				const from = block.length ? { from: { agent: conversation, at: entry.id, block: at } } : {}
				if (block.type === 'toolCall')
					turn.steps.push({
						key: block.id,
						name: block.name,
						args: block.arguments ?? {},
						result: null,
						...from,
					})
				else if (block.type === 'thinking' && block.thinking?.trim())
					turn.steps.push({
						key: `${entry.id}:thought:${turn.steps.length}`,
						label: 'thought',
						text: block.thinking,
						...from,
					})
				// The last words are the answer, which the thread shows itself
				else if (block.type === 'text' && block.text.trim() && message.stopReason === 'toolUse')
					turn.steps.push({ key: `${entry.id}:said`, said: block.text })
			}
		}
		if (message.role === 'toolResult') {
			const step = turn.steps.find((step) => step.key === message.toolCallId)
			if (step)
				step.result = {
					at: entry.id,
					agent: conversation,
					time: message.timestamp,
					ms: message.durationMs,
					text: messageText(message),
					length: message.length,
					error: message.isError,
					details: message.details,
				}
		}
	}
	return turns
}

/**
 * What a conversation says about when thread messages were written, for those from before messages carried their time:
 * `asked`, the message each delivery went out for, by the delivery's time (its newest held; the others it carried along
 * were written earlier), and `said`, each of its entries by its model message's time, which dates the answers copied from them.
 */
export function timesOf(conversation) {
	const asked = new Map()
	const said = new Map()
	for (const entry of conversations[conversation] ?? []) {
		const time = entry.model?.[0]?.timestamp
		if (time === undefined) continue
		said.set(entry.id, time)
		const held = entry.kind === 'arbe.delivery' ? (entry.data?.held ?? []) : []
		if (!held.length) continue
		const upTo = Math.max(...held)
		asked.set(upTo, Math.min(asked.get(upTo) ?? Infinity, time))
	}
	return { asked, said }
}

export const newestCut = (cuts) =>
	cuts.reduce((best, cut) => (cut && (!best || cut.id > best.id) ? cut : best), null)

/**
 * The tool calls that change something lasting beyond the run, by name, each with whether a finished call did: these get
 * a detail row outside the turn. A send that asks another thread; a bot rewriting itself;
 * a batch of canvas actions; a change to the notes; a task scheduled or cancelled.
 */
const LASTING = {
	bot: (step) => step.result.details?.before && changedOf(step).length,
	canvas_act: () => true,
	html_render: (step) => Boolean(step.result.details?.id),
	place: (step) => Boolean(step.result.details?.pin),
	notes: () => true,
	schedule: () => true,
}
/** A turn's finished calls that changed something lasting */
export const lastingOf = (steps) =>
	steps.flatMap((step) => {
		if (!step.result) return []
		// A later script error doesn't undo pages already shown.
		if (step.name === 'codemode')
			return (step.result.details?.pages ?? []).map((details, index) => ({
				name: details.pin ? 'place' : 'html_render',
				key: `${step.key}:${details.id ?? 'pin'}:${index}`,
				result: { at: step.result.at, time: step.result.time, details },
			}))
		if (step.result.error) return []
		return (askedThread(step) ? !answered(step) : LASTING[step.name]?.(step)) ? [step] : []
	})

/** What a bot call changed of its bot, as the words its row names; an edit or a restore names its document in `after` */
const changedOf = (step) =>
	['instructions', 'learned', 'model'].filter(
		(key) =>
			step.args[key] !== undefined ||
			step.result.details.after?.[key] !== undefined ||
			(key === 'instructions' && step.args.append !== undefined),
	)
/** What a bot call left in place of `key`: an `append` adds its line to the instructions before */
const afterOf = (step, key) =>
	step.result.details.after?.[key] ??
	step.args[key] ??
	[step.result.details.before.instructions, step.args.append.trim()].filter(Boolean).join('\n')
/** A changed document as its row says it */
const changedWords = (step) =>
	changedOf(step)
		.map((key) => (key === 'learned' ? 'what they learned' : `their ${key}`))
		.join(' and ')

/** jsdiff, loaded the first time a change is opened */
let jsdiff
/** Keep the change's own line and the next nonblank one; the rest folds into ⋯. */
function contextOf(lines) {
	for (let index = 1; index < lines.length; index++) if (lines[index].trim()) return index + 1
	return lines.length
}

/**
 * Old against new as one run of words: removed, added and the same, with the same text far from any change folded. A
 * fold keeps its exact text, so opening it reads as the whole.
 */
function wordDiff(diffWords, before, after) {
	const parts = diffWords(before, after)
	return parts.flatMap((part, index) => {
		if (part.added) return [{ kind: 'added', text: part.value }]
		if (part.removed) return [{ kind: 'removed', text: part.value }]
		const lines = part.value.split('\n')
		const first = index === 0
		const last = index === parts.length - 1
		if (first && last) return [{ kind: 'same', text: part.value }]
		const head = first ? 0 : contextOf(lines)
		const tail = last ? 0 : contextOf(lines.toReversed())
		if (lines.length - head - tail < 2) return [{ kind: 'same', text: part.value }]
		return [
			head && { kind: 'same', text: `${lines.slice(0, head).join('\n')}\n` },
			{ kind: 'fold', text: lines.slice(head, lines.length - tail).join('\n') },
			tail && { kind: 'same', text: `\n${lines.slice(lines.length - tail).join('\n')}` },
		].filter(Boolean)
	})
}

/** Unchanged text out of sight, as ⋯ until clicked */
export function Fold(props) {
	const [open, setOpen] = createSignal(false)
	return html`
		<${Show}
			when=${open}
			fallback=${() => html`
				<button
					type="button"
					class="ghost fold"
					title="Show the unchanged text"
					onClick=${() => setOpen(true)}
				>
					⋯
				</button>
			`}
			>${() => props.text}<//
		>
	`
}

/**
 * A bot rewriting itself, on its own row, one line: its name, what it updated; opened, each one as a word diff of old
 * against new.
 */
function Changed(props) {
	const [diffWords, setDiffWords] = createSignal()
	const [failed, setFailed] = createSignal()
	const changes = () =>
		changedOf(props.step).map((key) => ({
			key,
			before: props.step.result.details.before[key] ?? '',
			after: afterOf(props.step, key),
		}))
	const opened = (event) => {
		if (!event.currentTarget.open || diffWords()) return
		;(jsdiff ??= import('diff').catch((error) => {
			jsdiff = undefined
			throw error
		})).then(
			(module) => setDiffWords(() => module.diffWords),
			(error) => setFailed(`Couldn't load the diff: ${error.message}`),
		)
	}
	return html`
		<${PlainStep}
			said=${() => `${props.agent.name} updated ${changedWords(props.step)}`}
			onToggle=${opened}
		>
			<div class="whole">
				<${Show} when=${failed}>${() => html`<p class="failed">${failed}</p>`}<//>
				<${For} each=${changes} keyed=${(change) => change.key}
					>${(change) => html`
						<div class="change">
							<span class="key">${() => change().key}</span>
							<${Show} when=${diffWords}
								>${() => html`
									<div class="diff">
										<${For} each=${() => wordDiff(diffWords(), change().before, change().after)}
											>${(segment) =>
												segment.kind === 'fold'
													? html`<${Fold} text=${segment.text} />`
													: segment.kind === 'same'
														? segment.text
														: html`<span class=${segment.kind}>${segment.text}</span>`}<//
										>
									</div>
								`}<//
							>
						</div>
					`}<//
				>
			</div>
		<//>
	`
}

/** A lasting change told as one plain sentence on its own row, read as a step, after its `icon` if it has one; opened, what's under it. `entry`, when it is a message of its own, lets search and Jump land on it */
export const PlainStep = (props) => html`
	<li class="elsewhere" data-entry=${() => props.entry}>
		<ol class="steps">
			<li class="call changed plain">
				<details onToggle=${(event) => props.onToggle?.(event)}>
					<summary>
						<${Show} when=${() => props.icon}><${Icon} name=${() => props.icon} /><//
						><span class="in">${() => props.said}</span
						><span class="label">${() => props.label ?? props.said}</span>
					</summary>
					${() => props.children}
				</details>
			</li>
		</ol>
	</li>
`

/** Each send's answer, looked up by the thread it asked */
export function answersIn(messages) {
	const byThread = new Map()
	for (const entry of messages) {
		const thread = entry.data.from
		if (!thread || !entry.data.re) continue
		if (!byThread.has(thread)) byThread.set(thread, [])
		byThread.get(thread).push(entry)
	}
	return (thread, after) => byThread.get(thread)?.find((entry) => entry.id > after)
}
