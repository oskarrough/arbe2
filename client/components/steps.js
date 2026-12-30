/**
 * Steps: what an agent did, beside the conversation, one row a step as it happens: what it was, on what, how long and
 * whether it failed. Opened, its input and output to copy, and the calls a script made. All of the thread's recent
 * turns, or one run's, opened from Insights.
 */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, createStore, For, Show, untrack } from 'solid-js'
import { doing, shortLabel, touched } from '../agent.js'
import { span } from '../clock.js'
import { copyText } from '../copy-text.js'
import { api } from '../feed.js'
import { argsOf, askEntry, askWhole, resultText, thoughtText, wholeOf } from '../full-entry.js'
import { threadOf, titleOf } from '../lists.js'
import { excerpt } from '../markdown.js'
import { messageText } from '../message-text.js'
import { entries } from '../messages.js'
import { openSide, PageTabs, sideSection, SideToggle } from '../side.js'
import { stepsSQL } from '../thread-insights.js'
import { clockOf } from '../time.js'
import { Icon } from './icons.js'
import { report } from './notice.js'
import { Panes } from './panes.js'
import { clock, conversations, plural, tick, turnsIn, turnsOf } from './run.js'
import { readRows } from './thread-insights.js'

/** What a tool's call did, in words, and its icon; any other goes by its own name */
const DID = {
	bash: ['Ran a command', 'terminal'],
	codemode: ['Ran a script', 'code'],
	read: ['Read a file', 'file'],
	write: ['Wrote a file', 'file'],
	edit: ['Edited a file', 'file'],
	send: ['Sent a message', 'feedback'],
	threads: ['Read threads', 'feedback'],
	search: ['Searched messages', 'search'],
	ask_person: ['Asked a person', 'bell'],
	runners: ['Looked up runners', 'computer'],
	insights: ['Queried Insights', 'search'],
	html_render: ['Showed a page', 'file'],
	notes: ['Changed the notes', 'note'],
	schedule: ['Scheduled a task', 'clock'],
	thought: ['Thought', 'more'],
	said: ['Said', 'feedback'],
}
const didOf = (name) => DID[name] ?? [name, 'settings']

const duration = (ms) => (ms < 1000 ? `${Math.max(0, Math.round(ms))}ms` : span(ms))
/** What was run, on one line: past a script's options and a shell's `cd` */
const flat = (text = '') =>
	text
		.replace(/^\s*\/\/ @options[^\n]*\n/, '')
		.replace(/^\s*cd [^\n&;]+(?:&&|;|\n)\s*/, '')
		.replace(/\s+/g, ' ')
		.trim()
/** The line of a failure that says why: the first that names an error, else the last one with words, a shell's exit code */
const whyOf = (text = '') => {
	const lines = text
		.replace(/^Script (?:completed|failed)\nWall time [^\n]*\nOutput:\n/, '')
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => /\w/.test(line) && line !== 'Script error:')
	return (
		lines.find((line) => /\b\w*error\b|not found|no such|denied/i.test(line)) ?? lines.at(-1) ?? ''
	)
}

/** A message as a few plain words, its links by their names */
const words = (text = '') => excerpt(text.replace(/\[([^\]]+)\]\([^)\s]*\)/g, '$1'))
/** An argument as words: what's in it, without the brackets and quotes around it */
const plain = (value) =>
	Array.isArray(value)
		? value.map(plain).join(', ')
		: value && typeof value === 'object'
			? Object.values(value).map(plain).join(' ')
			: String(value).replace(/^- (?:\[.\] )?/, '')

/** What a call was about, on one line */
function gistOf(name, args) {
	// A long one is stored cut, so it no longer parses: its words without the JSON around them
	if (typeof args === 'string')
		return flat(
			args.startsWith('{')
				? args
						.replace(/- \[.\] /g, '')
						.replace(/\\n/g, ' ')
						.replace(/[{}[\]"\\]+:?/g, ' ')
						.replace(/ ,/g, ',')
				: args,
		)
	if (name === 'send')
		return [
			args.thread ? titleOf(Number(args.thread) || args.thread) : args.title,
			words(args.body),
		]
			.filter(Boolean)
			.join(': ')
	const main = touched(args)
	if (typeof main === 'string') return flat(main)
	const rest = Object.entries(args ?? {}).map(([key, value]) => `${key} ${plain(value)}`)
	return flat(rest.join(', '))
}

/** A call's input as someone would paste it: a command or script as itself, anything else as JSON */
function inputOf(args) {
	if (typeof args === 'string') return args
	const { command, code, ...rest } = args ?? {}
	const main = command ?? code
	return typeof main === 'string' && !Object.keys(rest).length
		? main
		: JSON.stringify(args ?? {}, null, 2)
}

function Copied(props) {
	const [copied, setCopied] = createSignal(false)
	const copy = () =>
		copyText(props.text).then(() => {
			setCopied(true)
			setTimeout(() => setCopied(false), 1500)
		}, report)
	return html`<div class="copied">
		<div>
			<small>${() => props.label}</small>
			<button
				type="button"
				class="ghost small"
				aria-label=${() => `Copy ${props.label.toLowerCase()}`}
				onClick=${(_event) => copy()}
			>
				<${Icon} name=${() => (copied() ? 'check' : 'copy')} />
			</button>
		</div>
		<pre>${() => props.text}</pre>
	</div>`
}

/** One row, and what's under it once opened; `body` is read only then */
function Row(props) {
	const [open, setOpen] = createSignal(false)
	const did = () => didOf(props.name)
	return html`<li class=${() => ({ failed: props.failed, running: props.running })}>
		<details onToggle=${(event) => setOpen(event.currentTarget.open)}>
			<summary>
				<${Icon} name=${() => did()[1]} />
				<span class=${() => ({ did: true, told: props.told })}
					>${() => (props.told ? props.gist : did()[0])}</span
				>
				<small class="took"
					>${() =>
						[
							props.failed && 'Failed',
							props.running && 'Running',
							props.ms != null && duration(props.ms),
						]
							.filter(Boolean)
							.join(' · ')}</small
				>
				<${Show} when=${() => !props.told}><small class="gist">${() => props.gist}</small><//>
			</summary>
			<${Show} when=${open}>${() => props.body()}<//>
		</details>
	</li>`
}

const argsIn = (call) => {
	try {
		return JSON.parse(call.args)
	} catch {
		return call.args ?? ''
	}
}
/** A script's calls as it recorded them: arguments as JSON text, no output, an error when it failed */
function Nested(props) {
	const args = () => argsIn(props.call)
	const failed = () => props.call.status === 'error' || !!props.call.error
	return html`<${Row}
		name=${() => props.call.name}
		failed=${failed}
		ms=${() => props.call.durationMs}
		gist=${() => (failed() && whyOf(props.call.error)) || gistOf(props.call.name, args())}
		body=${() => () =>
			html`<div class="held">
				<${Copied} label="Input" text=${() => inputOf(args())} />
				<${Show} when=${() => props.call.error}
					><${Copied} label="Error" text=${() => props.call.error}
				/><//>
			</div>`}
	/>`
}

function Step(props) {
	const step = () => props.step
	const result = () => step().result
	const nested = () => result()?.details?.calls ?? []
	const failures = () => nested().filter((call) => call.status === 'error' || call.error).length
	const text = () => step().text ?? step().said
	// A failure says why at its end, which a long output comes without
	createEffect(
		() => (result()?.error && result().length ? result() : null),
		(cut) => {
			if (cut) untrack(() => askEntry(cut.agent, cut.at))
		},
	)
	const why = () =>
		result()?.error && (!result().length || wholeOf(result().agent, result().at))
			? whyOf(resultText(step()))
			: ''
	/** Why it failed, or what it was about; an exit code alone says too little, so that comes with its command */
	const stepGist = () => {
		// A script around one call is about that call; around a command, its code says it sooner than the shell's setup
		const only =
			step().name === 'codemode' && nested().length === 1 && nested()[0].name !== 'bash'
				? nested()[0]
				: null
		const about = only
			? `${didOf(only.name)[0]}: ${gistOf(only.name, argsIn(only))}`
			: gistOf(step().name, step().args)
		const code = /^\[error\] Command exited with code (\d+)$/.exec(why())?.[1]
		return code ? `Exit ${code}: ${about}` : why() || about
	}
	return html`<${Row}
		name=${() => step().name ?? step().label ?? 'said'}
		told=${() => !step().name}
		failed=${() => !!result()?.error}
		running=${() => props.live && !!step().name && !result()}
		ms=${() => result()?.ms}
		gist=${() => (step().name ? stepGist() : words(text()))}
		body=${() => () => {
			askWhole(step())
			return html`<div class="held">
				<${Show}
					when=${() => step().name}
					fallback=${html`<p>${() => thoughtText(step()) ?? step().said}</p>`}
				>
					<${Copied} label="Input" text=${() => inputOf(argsOf(step()))} />
					<${Show} when=${() => nested().length}>
						<small
							>${() => plural(nested().length, 'call')}${() => (failures() ? `, ${failures()} failed` : '')}</small
						>
						<ol class="step-rows">
							<${For} each=${nested}>${(call) => html`<${Nested} call=${call} />`}<//>
						</ol>
					<//>
					<${Show} when=${() => result()?.text}
						><${Copied} label="Output" text=${() => resultText(step())}
					/><//>
				<//>
			</div>`
		}}
	/>`
}

/** One turn: what it was asked, when and how long, then its steps, and while it runs what it's doing now */
function StepTurn(props) {
	const turn = () => props.turn
	const steps = () => turn().steps.filter((step) => step.label !== 'handed')
	const live = () => {
		const work = doing[props.thread]?.[props.agent]
		return work?.run && work.delivery?.id === turn().delivery ? work : null
	}
	createEffect(
		() => !!live(),
		(on) => (on ? tick() : undefined),
	)
	const ask = () => {
		if (props.ask) return props.ask
		const held = (entries[props.thread] ?? []).findLast((entry) => turn().held.includes(entry.id))
		return held ? { who: held.data.author, text: held.data.body } : null
	}
	const took = () => (live() ? clock() : turn().end) - turn().start
	const now = () =>
		live() && !live().tools?.length ? (messageText(live().message) ? 'Writing' : 'Thinking') : ''
	return html`<section class="step-turn">
		<header>
			<small class="asked"
				>${() =>
					[
						props.name && shortLabel(props.name),
						ask() && `${shortLabel(ask().who)}: ${words(ask().text ?? '') || 'no words'}`,
					]
						.filter(Boolean)
						.join(' · ')}</small
			>
			<small
				>${() => [turn().start && clockOf(turn().start), took() >= 1000 && duration(took())].filter(Boolean).join(' · ')}</small
			>
		</header>
		<ol class="step-rows">
			<${For} each=${steps} keyed=${(step) => step.key}
				>${(step) => html`<${Step} step=${step} live=${() => !!live()} />`}<//
			>
			<${Show} when=${now}
				><li class="running now"><small>${now}…</small></li><//
			>
		</ol>
	</section>`
}

/** Entries of runs older than the page keeps, by `<conversation>/<entry>`, fetched when their run is opened */
const [fetched, setFetched] = createStore({}, { shallow: true })
const asked = new Set()
function fetchEntry(conversation, id) {
	const key = `${conversation}/${id}`
	if (asked.has(key)) return
	asked.add(key)
	api(`/api/conversations/${conversation}?entry=${id}`).then(
		(entry) =>
			setFetched((all) => {
				all[key] = entry
			}),
		(error) => {
			asked.delete(key)
			report(error)
		},
	)
}

/** One run's turns: from the conversation on the page when it reaches that far back, else entry by entry */
function RunSteps(props) {
	const [offset, setOffset] = createSignal(0)
	const { rows, error } = readRows(
		() => stepsSQL(props.thread, props.run, offset()),
		() => `${threadOf(props.thread)?.latest}:${threadOf(props.thread)?.status}`,
	)
	const run = () => rows()[0]
	const kept = () => {
		const list = conversations[run()?.conversation_id]
		return list?.length && list[0].id <= run().first_entry_id ? list : null
	}
	const ids = () =>
		rows()
			.slice(0, 100)
			.map((row) => row.entry_id)
			.filter(Boolean)
	createEffect(
		() => (run() && !kept() ? { conversation: run().conversation_id, ids: ids() } : null),
		(missing) => {
			for (const id of missing?.ids ?? []) fetchEntry(missing.conversation, id)
		},
	)
	const turns = createMemo(() => {
		if (!run()) return []
		const { conversation_id: conversation, first_entry_id: first, next } = run()
		const list =
			kept()?.filter((entry) => entry.id >= first && entry.id < next) ??
			ids()
				.map((id) => fetched[`${conversation}/${id}`])
				.filter(Boolean)
		if (!list.length) return []
		const start = {
			id: first,
			kind: 'arbe.delivery',
			model: [{ timestamp: Date.parse(run().started_at) }],
			data: { held: [] },
		}
		return turnsIn(conversation, list[0].kind === 'arbe.delivery' ? list : [start, ...list])
	})
	const pages = () => !kept() && (offset() > 0 || rows().length > 100)
	return html`<${Show} when=${error}><p class="mute">${error}</p><//>
		<div class="from-run">
			<button
				type="button"
				class="ghost small"
				onClick=${(_event) => openSide(props.thread, 'details', 'insights')}
			>
				‹ Insights
			</button>
			<button
				type="button"
				class="ghost small"
				onClick=${(_event) => openSide(props.thread, 'steps')}
			>
				All steps
			</button>
		</div>
		<${For} each=${turns} keyed=${(turn) => turn.key}
			>${(turn) =>
				html`<${StepTurn}
					thread=${() => props.thread}
					agent=${() => run()?.conversation_id}
					turn=${turn}
					ask=${() => (run() ? { who: run().asker, text: run().ask } : null)}
				/>`}<//
		>
		<${Show} when=${() => run() && !run().entry_id}
			><p class="mute">This run ended without a step.</p><//
		>
		<${Show} when=${pages}
			><div class="from-run">
				<button
					type="button"
					class="ghost small"
					disabled=${() => !offset()}
					onClick=${(_event) => setOffset((at) => at - 100)}
				>
					Previous
				</button>
				<button
					type="button"
					class="ghost small"
					disabled=${() => rows().length <= 100}
					onClick=${(_event) => setOffset((at) => at + 100)}
				>
					Next
				</button>
			</div><//
		>`
}

const SHOWN = 10
/** Every agent's turns with a step, oldest first as in the conversation; the view follows the newest while it's at the end */
function RecentSteps(props) {
	const [shown, setShown] = createSignal(SHOWN)
	const agents = () => threadOf(props.thread)?.agents ?? []
	const all = createMemo(() =>
		agents()
			.flatMap((agent) =>
				turnsOf(agent.conversation).map((turn) => ({
					key: turn.key,
					agent: agent.conversation,
					name: agents().length > 1 ? agent.name : '',
					turn,
				})),
			)
			.filter(
				({ agent, turn }) =>
					turn.steps.some((step) => step.label !== 'handed') ||
					doing[props.thread]?.[agent]?.delivery?.id === turn.delivery,
			)
			.sort((left, right) => left.turn.delivery - right.turn.delivery),
	)
	const turns = createMemo(() => all().slice(-shown()))
	let end
	let following = true
	const scroller = () => end?.closest('.panes > section > div')
	createEffect(
		() => [
			turns().at(-1)?.key,
			turns().at(-1)?.turn.steps.length,
			turns()
				.at(-1)
				?.turn.steps.filter((step) => step.result).length,
		],
		() => {
			const box = scroller()
			if (!box) return
			box.onscroll = () => (following = box.scrollHeight - box.scrollTop - box.clientHeight < 80)
			if (following) requestAnimationFrame(() => (box.scrollTop = box.scrollHeight))
		},
	)
	return html`<${Show} when=${() => all().length > shown()}
			><button
				type="button"
				class="ghost small"
				onClick=${(_event) => {
					following = false
					setShown((count) => count + SHOWN)
				}}
			>
				Show earlier
			</button><//
		>
		<${For} each=${turns} keyed=${(row) => row.key}
			>${(row) =>
				html`<${StepTurn}
					thread=${() => props.thread}
					agent=${() => row().agent}
					name=${() => row().name}
					turn=${() => row().turn}
				/>`}<//
		>
		<${Show} when=${() => !all().length}><p class="mute">No steps yet.</p><//>
		<div ref=${(el) => (end = el)}></div>`
}

export function Steps(props) {
	const run = () => Number(/^run\/(\d+)$/.exec(sideSection(props.id))?.[1]) || null
	return html`<aside class="side steps-pane" aria-label="Steps">
		<${Panes}
			title="Steps"
			head=${html`<${PageTabs} id=${() => props.id} />`}
			closer=${(_) => html`<${SideToggle} id=${() => props.id} />`}
		>
			<${Show} when=${run} keyed fallback=${() => html`<${RecentSteps} thread=${() => props.id} />`}
				>${(id) => html`<${RunSteps} thread=${() => props.id} run=${id} />`}<//
			>
		<//>
	</aside>`
}
