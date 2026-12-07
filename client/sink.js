/**
 * Sandbox: four ways to sink a bot's back office, each a switch, shown with `?sink` (remembered; `?sink=off` hides it).
 * Scaffolding only; the winners move into thread.js and run.js and this file goes.
 */
import html from '@solidjs/html'
import { render } from '@solidjs/web'
import { createSignal, createStore, For, Show, snapshot } from 'solid-js'
import { Switch } from './dot.js'
import { plural } from './run.js'
import { isPerson, params } from './server.js'
import { STAGES } from './rows.js'

const KEY = 'arbe.sink'
const saved = (() => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '{}')
	} catch {
		return {}
	}
})()
const asked = params.get('sink')
if (asked !== null) saved.panel = asked !== 'off'
const [sink, setSink] = createStore({ panel: false, seams: false, stages: {}, ...saved })
const save = () => localStorage.setItem(KEY, JSON.stringify(snapshot(sink)))
save()
export { sink }
/** Whether a stage runs: its switch if flipped, else its default */
export const stageOn = (stage) => stage.always || (sink.stages[stage.name] ?? stage.on)
const set = (write) => {
	setSink(write)
	queueMicrotask(save)
}

/** The switches, those on by default first; they still run in pipeline order */
const listed = () => [
	...PIPELINE.filter((stage) => !stage.always && stage.on),
	...PIPELINE.filter((stage) => !stage.always && !stage.on),
]

function Panel() {
	return html`
		<details class="sink">
			<summary>Pipeline</summary>
			<ol>
				<${For} each=${listed()}
					>${(stage) => html`
						<li title=${stage.about}>
							<${Switch}
								on=${() => stageOn(stage)}
								onToggle=${(on) =>
									set((all) => {
										all.stages[stage.name] = on
									})}
								>${stage.label}<//
							>
							<small>${stage.about}</small>
						</li>
					`}<//
				>
			</ol>
			<div class="foot">
				<${Switch} on=${() => sink.seams} onToggle=${(on) => set((all) => void (all.seams = on))}
					>Show seams<//
				>
				<button
					type="button"
					class="ghost small"
					onClick=${() => set((all) => void (all.stages = {}))}
				>
					Defaults
				</button>
				<button
					type="button"
					class="ghost small"
					onClick=${() =>
						set(
							(all) =>
								void (all.stages = Object.fromEntries(PIPELINE.map((one) => [one.name, false]))),
						)}
				>
					Raw
				</button>
			</div>
		</details>
	`
}
if (sink.panel)
	queueMicrotask(() => {
		const stage = document.createElement('div')
		document.body.append(stage)
		render(Panel, stage)
	})

/** A line people read: a person's message, an answer to them, a scheduled run firing, memory's lines */
const facing = (row) =>
	row.cut || row.line || (row.entry && ['mine', 'said', 'run', 'stopped'].includes(row.voice))
/** A row that is a side exchange with another thread */
const crossing = (row) =>
	row.ask || row.asked || (row.entry && ['sent', 'received'].includes(row.voice))
/** Its other side's name, the latest one to speak */
const otherOf = (row) => row.answer?.data.author ?? row.otherAuthor

/** The rows between two person-facing lines, each run handed to `shape` */
function stretches(rows, shape) {
	const out = []
	let run = []
	const close = () => {
		if (run.length) out.push(...shape(run))
		run = []
	}
	for (const row of rows) {
		if (facing(row)) {
			close()
			out.push(row)
		} else run.push(row)
	}
	close()
	return out
}

/** Every side thread in a stretch is one row where it first came up, holding its exchanges in order; turns go */
function grouped(run) {
	const groups = new Map()
	for (const row of run)
		if (crossing(row)) {
			if (!groups.has(row.otherThread)) groups.set(row.otherThread, [])
			groups.get(row.otherThread).push(row)
		}
	const out = []
	for (const row of run) {
		if (crossing(row)) {
			const members = groups.get(row.otherThread)
			if (members[0] !== row) continue
			const last = members.at(-1)
			out.push({
				key: `side:${row.key}`,
				group: members,
				at: row.at,
				first: Math.min(...members.map((one) => one.first ?? one.at)),
				time: last.time,
				break: row.break,
				otherThread: row.otherThread,
				otherAuthor: otherOf(last),
				otherLabel: row.otherLabel,
				count: members.reduce(
					(sum, one) =>
						sum + (one.asks?.length ?? (one.incoming?.length || 1)) + (one.answer ? 1 : 0),
					0,
				),
				sentOnly: members.every((one) => one.ask && !one.answer),
			})
		} else if (row.live || row.scheduled || row.noted || row.activity?.some((one) => one.changed))
			out.push(row)
	}
	// Where it first came up: a brief sent before its report lands keeps its place
	return out.sort((one, other) => (one.first ?? one.at) - (other.first ?? other.at))
}

/** The model shows the first time a thread comes up in a stretch, or when it changes */
function named(run) {
	const seen = new Map()
	return run.map((row) => {
		if (!crossing(row) && !row.group) return row
		const who = otherOf(row.group?.at(-1) ?? row)
		const show = seen.get(row.otherThread) !== who
		seen.set(row.otherThread, who)
		return { ...row, arrowWho: show ? who : undefined }
	})
}

/** What a stretch did, as the line it folds to */
function told(run) {
	const flat = run.flatMap((row) => row.group ?? row.activity ?? [row])
	let started = 0,
		followed = 0,
		reports = 0,
		questions = 0,
		schedules = 0,
		notes = 0,
		changes = 0,
		steps = 0,
		from = Infinity,
		to = -Infinity
	for (const row of flat) {
		if (row.turn) {
			steps += row.turn.steps.filter((step) => step.name).length
			if (row.turn.start) from = Math.min(from, row.turn.start)
			if (row.turn.end) to = Math.max(to, row.turn.end)
		}
		for (const ask of row.ask ? (row.asks ?? [row.ask]) : [])
			if (ask.args.thread === undefined) started++
			else followed++
		if (row.answer && row.ask) reports++
		if (row.entry?.voice === 'received') reports++
		if (row.asked) questions++
		if (row.scheduled) schedules++
		if (row.noted) notes++
		if (row.changed) changes++
		if (row.time) {
			from = Math.min(from, row.time)
			to = Math.max(to, row.time)
		}
	}
	const parts = [
		started && `${plural(started, 'thread')} started`,
		followed && plural(followed, 'follow-up'),
		reports && plural(reports, 'report'),
		questions && plural(questions, 'question'),
		schedules && plural(schedules, 'schedule change'),
		notes && plural(notes, 'note'),
		changes && plural(changes, 'self-edit'),
	].filter(Boolean)
	if (!parts.length && steps) parts.push(plural(steps, 'step'))
	const span = to - from
	return [span >= 1000 ? `worked ${lasted(span)}` : 'worked', parts.join(', ')]
		.filter(Boolean)
		.join(' · ')
}
const lasted = (ms) => {
	const minutes = Math.round(ms / 60000)
	if (minutes < 1) return `${Math.round(ms / 1000)}s`
	if (minutes < 60) return `${minutes} min`
	return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`
}

/** Rows that changed something a person can see stay out of a fold, each on its own */
const visible = (row) => row.scheduled || row.noted || row.drew || row.changed

/** A stretch folds to one line once three rows or more are left after what stays out; open while the bot is at it */
function folded(run) {
	const out = []
	const inside = []
	for (const row of run) {
		if (visible(row)) out.push(row)
		else if (row.activity?.some(visible)) {
			const rest = row.activity.filter((one) => !visible(one))
			out.push(...row.activity.filter(visible))
			if (rest.length)
				inside.push(rest.length === 1 && rest[0].turn ? rest[0] : { ...row, activity: rest })
		} else inside.push(row)
	}
	if (inside.length < 3) return run
	const [first, ...rest] = inside
	return [
		{
			key: `gap:${first.key}`,
			gap: [{ ...first, break: undefined }, ...rest],
			at: first.at,
			time: first.time,
			break: run[0].break,
			working: run.some((row) => row.live),
			told: told(inside),
		},
		...out,
	]
}

const quiet = {
	name: 'quiet',
	label: 'No bot name on its own steps',
	about:
		'In a bot’s home, its step and thought lines have no name above them. Its name shows only over what it says.',
	on: false,
	run(rows, ctx) {
		if (!ctx.home) return rows
		let last
		for (const row of rows) {
			if (row.turn || row.live || row.activity) delete row.name
			else if (row.entry) {
				if (row.voice === 'said' && row.speaker && !isPerson(row.speaker))
					row.name = row.speaker !== last ? row.speaker : undefined
				last = ['said', 'mine'].includes(row.voice) ? row.speaker : undefined
			}
		}
		return rows
	},
}
const group = {
	name: 'group',
	label: 'One row per thread',
	about:
		'Between two of your messages, everything exchanged with one other thread becomes one row: its latest message and a count. Open it for all of it.',
	on: false,
	run: (rows) => stretches(rows, grouped),
}
const arrows = {
	name: 'arrows',
	label: 'Arrows for briefs and reports',
	about:
		'A brief reads “→ thread title”, a report “← thread title”, with who answered once, in their colour.',
	on: false,
	run: (rows) =>
		stretches(rows, (run) =>
			named(run).map((row) => (row.otherThread ? { ...row, arrowed: true } : row)),
		),
}
const fold = {
	name: 'fold',
	label: 'Fold work between messages',
	about:
		'Everything between two of your messages folds into one line like “worked 40 min · 3 reports”, if three or more rows are left. Schedule, canvas, notes and self edits stay visible.',
	on: false,
	run: (rows) => stretches(rows, folded),
}

/** Today's stages, then the experiments, in the order they run */
export const PIPELINE = [...STAGES, quiet, group, arrows, fold]

/** A folded stretch: one quiet line, open while the bot is at it; open, its rows as the thread shows them */
export function Gap(props) {
	const [open, setOpen] = createSignal(false)
	return html`
		<li class="turn activity gap same">
			<details
				open=${() => props.row.working}
				onToggle=${(event) => setOpen(event.currentTarget.open)}
			>
				<summary><small>${() => props.row.told}</small></summary>
				<${Show} when=${open}>
					<ol class="activity-log">
						<${For} each=${() => props.row.gap} keyed=${(row) => row.key}>${props.renderRow}<//>
					</ol>
				<//>
			</details>
		</li>
	`
}
