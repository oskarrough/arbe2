/** The stages that build a thread’s rows, and this browser’s choices. */
import { createStore, snapshot } from 'solid-js'
import { STAGES } from '../rows.js'

const KEY = 'arbe.sink'
const saved = (() => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '{}')
	} catch {
		return {}
	}
})()
const [view, setView] = createStore({
	stages: saved.stages ?? {},
	messagesOnly: saved.messagesOnly ?? {},
})
/** Whether a stage runs: its switch if flipped, else its default */
export const stageOn = (stage) => stage.always || (view.stages[stage.name] ?? stage.on)
export const setStages = (write) => {
	setView(write)
	queueMicrotask(() => localStorage.setItem(KEY, JSON.stringify(snapshot(view))))
}

export const messagesOnly = (thread) => !!view.messagesOnly[thread]
export const setMessagesOnly = (thread, on) =>
	setStages((all) => {
		if (on) all.messagesOnly[thread] = true
		else delete all.messagesOnly[thread]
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

/** Every side thread in a stretch is one row where its latest message landed, holding its exchanges in order; everything else stays */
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
			if (members.at(-1) !== row) continue
			const last = members.at(-1)
			out.push({
				key: `side:${row.key}`,
				group: members,
				at: row.at,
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
		} else out.push(row)
	}
	// Where its latest message landed, so the newest activity is at the bottom
	return out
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

const group = {
	name: 'group',
	label: 'One row per thread',
	about:
		'Between two of your messages, everything exchanged with one other thread becomes one row, where its latest message landed, with a count. Open it for all of it.',
	on: false,
	run: (rows) => stretches(rows, grouped),
}
const arrows = {
	name: 'arrows',
	label: 'Arrows for other threads',
	about:
		'A send to another thread reads “→ its title”, an answer from one “← its title”, with who answered once, in their colour.',
	on: true,
	run: (rows) =>
		stretches(rows, (run) =>
			named(run).map((row) => (row.otherThread ? { ...row, arrowed: true } : row)),
		),
}
/** Today's stages, then the experiments, in the order they run */
export const PIPELINE = [...STAGES, group, arrows]
