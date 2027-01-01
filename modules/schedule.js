/**
 * Scheduled tasks: instructions that arrive in a thread later, once, every so often, by the clock, once another thread's
 * work ends, when something happens in arbe, or on an outside event. On by default; MODULES=-schedule turns it off.
 *
 * An agent sets one with `schedule`; its instructions come back to it, as it, marked `scheduledTask`. A person sets one
 * from the Scheduled tasks list (POST /api/schedule): it runs in a bot's home, asking her; in a thread, carrying its own
 * `recipients` (keys into that thread's agents, a bot's home id or `agent` for its own, named on the API as the bot's
 * name or `agent`; left out, everyone there, worked
 * out fresh each run so the director never guesses for it); or in a new thread each run, a child of the task's own
 * thread, asking the agent they chose.
 *
 * Each is an `arbe.scheduled-task` task owned by its thread in the background: a stored sleep, so it survives a restart
 * and the thread's Stop, and holds no process. Its schedule is `{at}` once, `{at, every}` every so often from its first
 * run, `{times, days?, timeZone}` at clock times on chosen weekdays by the wall clock (so a clock change keeps it at
 * 7:30), `{after}` a thread, `{when}` something happens in arbe, or `{on}` an event: Temporal's shapes, none of its
 * weight; client clock.js works them out. A repeating one can end, as a Temporal schedule's `endAt` and
 * `remainingActions` do: `until` a time, or after `count` runs; its last run, or its end time passing, writes an
 * `ended` step in the trail.
 * One that came due while the server was down runs once on start; a repeating one skips the runs it missed. A timed run
 * due while the previous run's thread still works is skipped, and kept among its `runs` with why: the runners that run
 * waits for, offline, or the run before still working.
 *
 * Pause (with an optional note), resume, run now and edit are Control signals it sleeps on beside its time, one key
 * each (`control-N`): paused, it sleeps on the next key only; resumed, it sleeps until its next run from now; run now
 * posts once, outside its schedule; an edit's instructions, schedule, model and runner live in its checkpoint from then
 * on (current). From its time coming until that run is posted its key is expired, so it takes none: it's firing. A webhook task, paused, refuses events.
 *
 * A task `after` thread N sleeps on Happened, runs once and ends; `after` is the trigger `{idle: N}` (triggerOf), a state:
 * true already on set or on start, the task runs at once (already). A task `when` a house event happens (client/events.js
 * EVENTS) sleeps on Happened `happened`, then `happened-N` (happenedKey), and runs with the event beside its
 * instructions, once, or again each time with `count` or `until`. `{event, thread}` is one thread, `{event, under}` a
 * thread and every thread below it, neither the whole house, which only a task with a script may wait for, so no model
 * turn is spent until the script finds something; `{event, runner}` a runner coming online or going offline, which is
 * also a state, run at once if it holds, and follows the runner when it's renamed. A task never runs on what its own
 * runs did (ownRun). Nothing polls: the server tells the module (ended, runner, entryStored) and signalHappened signals
 * the tasks whose trigger that makes true.
 * With hooks on, one `on` an outside event (hooks.js) sleeps on its next Hooked signal and posts each event beside its
 * instructions as `event`, which the agent reads as outside data.
 *
 * A run, or a run skipped, is a step in its thread's
 * trail; every change tells every page (`schedule` changed). Archiving a thread cancels its tasks.
 *
 * With script on, as it is by default, a task may carry a `script` (script.js): an automatic run waits on the script
 * first, as the agent the run asks, and posts only if the script said `post`, with what it found beside the
 * instructions (`found`). A quiet run is a run too, counted toward `count`, kept among its runs (quiet ones in a
 * row as one) and in the trail; one whose script fails is kept with why, and STRIKES in a row pause the task with a note.
 * `done` ends the task after the run.
 */
import { createHash } from 'node:crypto'
import { arr, bool, num, obj, opt, str, unknown } from '@earendil-works/pi-schema'
import { defineExtension, defineSignal, defineTask, defineTool } from '@earendil-works/pi-durable'
import { AGENT, agentKeyFor, writtenTo } from '../client/to.js'
import { background, collect, finished } from '../lib/durable.js'
import { inScope, runnerEvent } from '../lib/events.js'
import { defaultTitle } from '../client/title.js'
import {
	clockTime,
	dayNumbers,
	daysText,
	duration,
	instant,
	listed,
	lastRun,
	nextRun,
	span,
} from '../client/clock.js'
import { EVENTS as HOUSE_EVENTS, happening, OUTSIDE } from '../client/events.js'
import { Hooked, issue } from './hooks.js'
import { ScriptRun, MOST, outcomeOf, scriptRunIdOf } from './script.js'

export const on = true

/** The shortest repeat, so a routine can't fill a thread */
const EVERY = 60_000
/** How many of a task thread's runs it reads back, the newest */
const RAN = 50

/** The server's own time zone, which an agent's clock times are in */
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

const json = (value) => JSON.parse(JSON.stringify(value))
const firstLine = (text) => String(text).split(/\r?\n/)[0].slice(0, 200)

/**
 * When a task runs: `{at}` once, `{at, every}` every so often from its first run, `{times, days?, timeZone}` at clock
 * times on chosen weekdays, `{after}`, `{when}` or `{on}`; a repeating one ends `until` a time or after `count` runs
 * @typedef {{ at?: number, every?: number, times?: string[], days?: number[], timeZone?: string, after?: number, on?: string, when?: When, until?: number, count?: number }} Schedule
 */

/**
 * A house event a task waits for, by kind (client/events.js EVENTS): in one `thread`, `under` one and every thread below it,
 * or anywhere; a runner's by its name
 * @typedef {{ event: string, thread?: number, under?: number, runner?: string }} When
 */

/** A timed schedule's next run after the one at `at`, from `now`, skipping those missed; none for a one-off */
function following(schedule, at, now) {
	if (schedule.times) return nextRun(schedule, now)
	if (!schedule.every) return undefined
	return at + Math.max(1, Math.ceil((now - at) / schedule.every)) * schedule.every
}

/** Weekdays, `mon` or 1, Sunday 0, in week order */
function weekdays(days) {
	const index = dayNumbers(days)
	if (!index.length || index.some((day) => day < 0 || day > 6))
		throw new Error('days is a list of mon … sun')
	return [...new Set(index)].sort()
}

/** Clock times, `09:00`, sorted, each once */
function clockTimes(times) {
	const list = Array.isArray(times)
		? times
		: String(times)
				.split(/[\s,]+/)
				.filter(Boolean)
	const read = list.map(clockTime)
	if (!list.length || list.length > 24 || read.some((time) => !time))
		throw new Error('times is a list of clock times like 09:00 and 17:30, at most 24')
	const two = (number) => String(number).padStart(2, '0')
	return [...new Set(read.map(([hour, minute]) => `${two(hour)}:${two(minute)}`))].sort()
}

/** A moment: milliseconds, an ISO time with its offset, or `2026-11-24T09:00` on the clock in `timeZone` */
function moment(value, timeZone, name = 'at') {
	if (typeof value === 'number' && Number.isFinite(value)) return value
	const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})$/.exec(String(value).trim())
	if (local) {
		const [, year, month, day, hour, minute] = local.map(Number)
		return instant(year, month - 1, day, hour, minute, timeZone)
	}
	const ms = Date.parse(String(value))
	if (Number.isNaN(ms)) throw new Error(`${name} is a date and time like 2026-11-24T09:00`)
	return ms
}

/** A time zone Intl knows */
function zone(timeZone) {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone })
		return timeZone
	} catch {
		throw new Error(`No time zone ${timeZone}`)
	}
}

/** What a request says about when: the fields scheduleOf reads */
const WHEN = ['in', 'at', 'every', 'times', 'days', 'after', 'when', 'on', 'until', 'count']
/** Whether a task waits for an event anywhere in the house, which only a task with a script may */
const anywhere = ({ when }) =>
	when !== undefined &&
	HOUSE_EVENTS[when.event]?.of === 'thread' &&
	when.thread === undefined &&
	when.under === undefined

/**
 * The Happened key a `when` task sleeps on now: `happened` first, as an `after` task's, then one per event, `n`, in its
 * generation, `g`, which a pause or an edit moves on, so what was queued for it before can't run it
 */
const happenedKey = ({ n = 0, g = 0 }) =>
	g ? `happened-${g}-${n}` : n ? `happened-${n}` : 'happened'

/**
 * A schedule from what a person or an agent asked: `in` or `at` once; `every` from `at`, or after `in` or `every`;
 * `times` on `days` (every day if left out) in `timeZone`; `after` a thread; `when` something happens; `on` an event.
 * One that repeats can end `until` a time (or a duration from now) or after `count` runs.
 * @returns {Promise<Schedule>}
 */
async function scheduleOf(asked, { core, hooks, threadId, now = Date.now() }) {
	const { until, count, ...rest } = asked
	const schedule = await startOf(rest, { core, hooks, threadId, now })
	if (until === undefined && count === undefined) return schedule
	if (
		!schedule.every &&
		!schedule.times &&
		schedule.on === undefined &&
		schedule.when === undefined
	)
		throw new Error('until and count end a task that repeats: every, times, on or when')
	const ending = {}
	if (count !== undefined) {
		const runs = Number(count)
		if (!Number.isInteger(runs) || runs < 1) throw new Error('count is how many runs, at least 1')
		ending.count = runs
	}
	if (until !== undefined) {
		const end = /^\s*(?:\d+\s*[smhd]\s*)+$/.test(String(until))
			? now + duration(until, 'until')
			: moment(until, schedule.timeZone ?? ZONE, 'until')
		const first =
			schedule.on === undefined && schedule.when === undefined ? firstRun(schedule, now) : now
		if (!(end > first)) throw new Error('until comes after its first run')
		ending.until = end
	}
	return { ...schedule, ...ending }
}

/**
 * When a task starts, from what was asked, without its end
 * @returns {Promise<Schedule>}
 */
async function startOf(asked, { core, hooks, threadId, now }) {
	const given = WHEN.filter((name) => asked[name] !== undefined)
	const only = (allowed, message) => {
		if (given.some((name) => !allowed.includes(name))) throw new Error(message)
	}
	if (asked.on !== undefined) {
		if (!hooks) throw new Error('A task on an event needs hooks on')
		if (!(asked.on in OUTSIDE)) throw new Error('on is push, ci or hook')
		only(['on'], 'on runs on events, at no time: leave the time out')
		return { on: asked.on }
	}
	if (asked.when !== undefined) {
		only(['when'], 'when waits for an event, at no time: leave the time out')
		const { event, thread, under, runner, ...rest } =
			typeof asked.when === 'object' && asked.when ? asked.when : {}
		const kinds = Object.keys(HOUSE_EVENTS).join(', ')
		if (Object.keys(rest).length)
			throw new Error(
				`when takes event, and thread, under or runner; not ${Object.keys(rest).join(', ')}`,
			)
		if (!Object.hasOwn(HOUSE_EVENTS, event)) throw new Error(`when's event is one of ${kinds}`)
		if (HOUSE_EVENTS[event].of === 'runner') {
			if (thread !== undefined || under !== undefined)
				throw new Error(`${event} is a runner's: give runner, not a thread`)
			if (typeof runner !== 'string' || !(runner in (await core.known())))
				throw new Error(`No runner ${runner}`)
			return { when: { event, runner } }
		}
		if (runner !== undefined)
			throw new Error(`${event} happens in a thread: give thread or under, not runner`)
		if (thread !== undefined && under !== undefined)
			throw new Error('give thread or under, not both')
		const id = thread ?? under
		if (id === undefined) return { when: { event } }
		if (thread !== undefined && Number(thread) === threadId)
			throw new Error(`thread is another thread; for your own and those below it, give under`)
		if (!Number.isInteger(Number(id)) || !(await core.thread(Number(id))))
			throw new Error(`No thread ${id}`)
		return { when: { event, [thread !== undefined ? 'thread' : 'under']: Number(id) } }
	}
	if (asked.after !== undefined) {
		only(['after'], 'after runs once, at no time: leave the time out')
		if (asked.after === threadId) throw new Error('after is another thread')
		if (!(await core.thread(asked.after))) throw new Error(`No thread ${asked.after}`)
		return { after: asked.after }
	}
	const timeZone = zone(asked.timeZone ?? ZONE)
	if (asked.times !== undefined || asked.days !== undefined) {
		only(['times', 'days'], 'times are clock times: leave in, at and every out')
		if (asked.times === undefined) throw new Error('days need times, like 09:00')
		const days = asked.days === undefined ? undefined : weekdays(asked.days)
		return {
			times: clockTimes(asked.times),
			...(days && days.length < 7 ? { days } : {}),
			timeZone,
		}
	}
	if (asked.in !== undefined && asked.at !== undefined) throw new Error('give in or at, not both')
	const at = asked.at === undefined ? undefined : moment(asked.at, timeZone)
	if (asked.every !== undefined) {
		const every = duration(asked.every, 'every')
		if (every < EVERY) throw new Error('every is at least 1m')
		return {
			at: at ?? now + (asked.in === undefined ? every : duration(asked.in, 'in')),
			every,
		}
	}
	if (at !== undefined) {
		if (at <= now) throw new Error('at is in the past')
		return { at }
	}
	if (asked.in === undefined) throw new Error('give in, at, every, times, after, when, or on')
	return { at: now + duration(asked.in, 'in') }
}

/** What a task `after` or `when` waits for came to pass */
const Happened = defineSignal({
	name: 'arbe.happened',
	version: 1,
	// The event a `when` task runs on, as client/events.js EVENTS has it; nothing for `after`
	schema: unknown(),
})
/** Pause (with a note why), resume or run now, on the next `control-N` key the task sleeps on */
const Control = defineSignal({
	name: 'arbe.scheduled-task-control',
	version: 3,
	schema: obj({
		paused: opt(bool()),
		note: opt(str()),
		run: opt(bool()),
		// A move's runner, from before a move was an edit: kept so a word stored then still reads
		runner: opt(str()),
		edit: opt(unknown()),
		// The edit is its runner's new name: it keeps its place, its count and the events it holds
		renamed: opt(bool()),
	}),
})

/** How many events a `when` task holds for its next runs, beyond which more are dropped */
const QUEUED = 50
/** How many past runs a task keeps */
const RUNS = 5
/** How many failed scripts in a row pause a task */
const STRIKES = 3

/** What a task does now: what it was set to, with what edits changed since */
const current = (input, checkpoint) => ({
	...input,
	...(checkpoint?.schedule ? { schedule: checkpoint.schedule } : {}),
	...(checkpoint?.instructions ? { instructions: checkpoint.instructions } : {}),
	...(input.to !== undefined && checkpoint?.to ? { to: checkpoint.to } : {}),
	...(checkpoint?.recipients !== undefined ? { recipients: checkpoint.recipients } : {}),
	...(checkpoint?.script !== undefined ? { script: checkpoint.script || undefined } : {}),
})

/** Its first run from `now`: by the clock or every so often, the next one due; once, its time */
const firstRun = (schedule, now) =>
	schedule.times || schedule.every ? nextRun(schedule, now) : schedule.at

/** When a task's sleep ends by the clock: its next run, or its end time if that comes first or it has no run by time */
const sleepUntil = (schedule, checkpoint) =>
	checkpoint.paused || checkpoint.at === undefined
		? schedule.until
		: Math.min(checkpoint.at, schedule.until ?? Infinity)

/** What a one-shot task waits for: `when` as asked, or `after` a thread as that thread going idle */
const triggerOf = (schedule) =>
	schedule.after !== undefined ? { idle: schedule.after } : schedule.when

/** What a task sleeps on at `checkpoint`: its next run's time or its end, its next event or Happened, and its next Control key */
const sleepOn = (schedule, checkpoint) => ({
	status: /** @type {const} */ ('sleeping'),
	...(sleepUntil(schedule, checkpoint) === undefined
		? {}
		: { until: sleepUntil(schedule, checkpoint) }),
	signals: [
		Control.key(`control-${checkpoint.c}`),
		...(checkpoint.paused
			? []
			: schedule.on !== undefined
				? [Hooked.key(`event-${checkpoint.n}`)]
				: triggerOf(schedule) !== undefined
					? [Happened.key(schedule.when === undefined ? 'happened' : happenedKey(checkpoint))]
					: []),
	],
	checkpoint,
})

/** Why a task ends with this run: `ran` runs used up its count, or its next run `at` comes after its end time */
const endOf = (schedule, ran, at) =>
	schedule.count !== undefined && ran >= schedule.count
		? `its last of ${schedule.count} run${schedule.count === 1 ? '' : 's'}`
		: schedule.until !== undefined && at !== undefined && at > schedule.until
			? 'its end time comes before another run'
			: undefined

export const SCHEDULED_TASK = 'arbe.scheduled-task'

export async function server(core) {
	const hooks = core.modulesOn.includes('hooks')
	const scripting = core.modulesOn.includes('script')
	/**
	 * Scheduled tasks in one thread or all, in any of these Pi task statuses; those being cancelled are left out. Two or
	 * more statuses are read in one commit, so a task changing status meanwhile, as one does each time it fires, is
	 * caught in one of them rather than missed between two scans
	 */
	const live = async (threadId, ...statuses) => {
		const scan = (scanTasks, status) =>
			collect((cursor) =>
				scanTasks(
					{
						...(threadId === undefined ? {} : { conversationId: threadId }),
						kind: ScheduledTask.definition.name,
						status,
					},
					cursor,
				),
			)
		const found =
			statuses.length === 1
				? await core.tasks({
						...(threadId === undefined ? {} : { conversationId: threadId }),
						kind: ScheduledTask.definition.name,
						status: statuses[0],
					})
				: await core.commit(async (tx) => {
						const all = []
						for (const status of statuses)
							all.push(...(await scan((query, cursor) => tx.scanTasks(query, 200, cursor), status)))
						return all
					})
		return found.filter((record) => !record.abortRequested)
	}

	/**
	 * The thread's scheduled tasks, or the whole house's, the soonest first, then the paused and those waiting on a thread
	 * or an event: `{id, thread, schedule, at?, from?, paused?, pausedByFailure?, note?, runs, ran?, instructions, by, agent?, bot?, to?}`.
	 * `at` is its next run, `from` where the wait for it began: the run before, or when a one-off was set. `runs` are
	 * its last few, oldest first, each `{at, thread, entry}` or `{at, skipped}`, why it was skipped; `ran`, for one
	 * that ends after a `count`, how many it has run; `note` why it's paused; `script`, if it runs one first.
	 */
	async function taskList(threadId) {
		const homes = await core.homes()
		const listed = await live(threadId, 'sleeping', 'waiting')
		const names = new Map(
			await Promise.all(
				listed.map(async ({ id, input, state }) => {
					const recipients = current(input, /** @type {any} */ (state).checkpoint).recipients
					return /** @type {const} */ ([id, recipients && (await core.toNames(recipients))])
				}),
			),
		)
		return listed
			.map(({ id, conversationId, input: set, state, startedAt }) => {
				const { checkpoint } = /** @type {any} */ (state)
				const input = current(set, checkpoint)
				const at = checkpoint.paused ? undefined : checkpoint.at
				const { schedule } = input
				const from =
					at === undefined
						? undefined
						: schedule.times
							? lastRun(schedule, at)
							: schedule.every
								? at - schedule.every
								: (checkpoint.since ?? startedAt)
				return {
					id,
					thread: conversationId,
					schedule,
					...(at === undefined ? {} : { at, from }),
					...(checkpoint.paused ? { paused: true } : {}),
					...(checkpoint.paused && checkpoint.strikes >= STRIKES ? { pausedByFailure: true } : {}),
					...(checkpoint.paused && checkpoint.note ? { note: checkpoint.note } : {}),
					runs: checkpoint.runs ?? [],
					...(schedule.count === undefined ? {} : { ran: checkpoint.ran ?? 0 }),
					instructions: input.instructions,
					by: input.by,
					...(input.conversation === undefined ? {} : { agent: input.by }),
					...(input.bot === undefined ? {} : { bot: homes[conversationId] ?? input.bot }),
					...(input.to === undefined ? {} : { to: input.to }),
					...(input.recipients === undefined ? {} : { recipients: names.get(id) }),
					...(input.script ? { script: input.script } : {}),
				}
			})
			.sort(
				(left, right) =>
					(left.at ?? Infinity) - (right.at ?? Infinity) || (left.id ?? 0) - (right.id ?? 0),
			)
	}

	/** Seed before work resumes, then follow commits. No task scan for each post in a busy house. */
	const listeners = new Map()
	function listen(record) {
		const { id, input, state } = record
		const checkpoint = state.checkpoint ?? {}
		const schedule = checkpoint.schedule ?? input.schedule
		if (
			record.abortRequested ||
			state.status === 'terminal' ||
			state.status === 'completing' ||
			checkpoint.paused ||
			!triggerOf(schedule)
		)
			listeners.delete(id)
		else listeners.set(id, { id, turn: input.turn, schedule, checkpoint })
	}

	/**
	 * Signals each task, or only task `only`, whose trigger `holds` for it, with `event`, what happened, for a `when`
	 * task; a `duplicate` signal is fine. Nobody waits on it, so it reports its own trouble.
	 */
	/** The house events being read in, one after another, so they're signalled in the order they happened */
	let heardSteps = Promise.resolve()
	async function signalHappened(holds, event = undefined, only = undefined) {
		try {
			// A task set while another takes its signal doesn't hear this event.
			const waiting = [...listeners.values()]
			for (const task of waiting) {
				if (only !== undefined && task.id !== only) continue
				const trigger = triggerOf(task.schedule)
				if (!(await holds(trigger, task))) continue
				if (trigger.event === undefined) {
					await core.signal(task.id, Happened, 'happened', {})
					continue
				}
				// Already online or offline when set: the state, as its event would have said
				const value = event ?? runnerEvent(trigger.runner, trigger.event === 'online')
				// Each event a key of its own, the next free one from where the task listens: events that come in a burst, or
				// while it runs, wait in order for it there instead of falling on a key that's taken
				const g = task.checkpoint.g ?? 0
				for (let n = task.checkpoint.n ?? 0, tries = 0; tries < QUEUED; n++, tries++)
					if ((await core.signal(task.id, Happened, happenedKey({ n, g }), value)) !== 'duplicate')
						break
			}
		} catch (error) {
			console.error(error)
		}
	}
	/** A state a task waits for that's true already: its thread idle, its runner online or offline */
	const already = async (trigger) =>
		trigger.idle !== undefined
			? !(await core.busy(trigger.idle))
			: trigger.event === 'online'
				? core.runners.isOnline(trigger.runner)
				: trigger.event === 'offline' && !core.runners.isOnline(trigger.runner)
	/**
	 * Whether a step is the task's own doing: it is one of the messages the task's runs posted, or the turn that set the
	 * task answered, or a turn answering one of them did it; so waiting for `answered` or `asked` doesn't run on its own
	 */
	const ownRun = (step, { turn, checkpoint }) => {
		const own = new Set([
			...(turn ?? []),
			...(checkpoint.runs ?? []).flatMap((run) => (run.entry === undefined ? [] : [run.entry])),
		])
		// A thread a run made, as one that starts a new thread each run does: its making, not what's done there later
		const made = new Set((checkpoint.runs ?? []).map((run) => run.thread))
		return (
			own.has(step.entry) ||
			Boolean(step.held?.some((held) => own.has(held))) ||
			(step.kind === 'created' && made.has(step.thread))
		)
	}

	/** Once a task's edit has landed, its new schedule in its checkpoint, or after a few seconds anyway */
	async function landed(id, schedule, done = (_checkpoint) => true) {
		const wanted = JSON.stringify(schedule)
		for (let tries = 0; tries < 50; tries++) {
			const record = await core.task(id)
			const checkpoint = /** @type {any} */ (record?.state)?.checkpoint
			if (
				!record ||
				record.state.status === 'terminal' ||
				(JSON.stringify(checkpoint?.schedule ?? record.input.schedule) === wanted &&
					done(checkpoint))
			)
				return
			await new Promise((resolve) => setTimeout(resolve, 100))
		}
	}

	const over = (record) => !record || record.state.status === 'terminal' || record.abortRequested
	const hasEnded = (id) =>
		Object.assign(new Error(`Scheduled task ${id} has ended`), { status: 409 })

	/** Once `schedule` is in task `id`'s checkpoint and `done` holds, it runs at once if what it waits for already holds */
	const runIfAlready = (id, schedule, done = undefined) => {
		if (triggerOf(schedule))
			void landed(id, schedule, done).then(() => signalHappened(already, undefined, id))
	}

	/** A task runs as whoever set it. An agent may only cancel its own conversation’s tasks. */
	async function taskForChange(threadId, id, conversation = undefined) {
		const record = await core.task(id)
		if (
			record?.kind !== ScheduledTask.definition.name ||
			(threadId !== undefined && record.conversationId !== threadId)
		)
			throw Object.assign(
				new Error(
					`No scheduled task ${id}${threadId === undefined ? '' : ` in thread ${threadId}`}`,
				),
				{ status: 404 },
			)
		if (conversation !== undefined && record.input.conversation !== conversation)
			throw Object.assign(new Error('Only whoever the task runs as can change it'), {
				status: 403,
			})
		return record
	}

	/**
	 * Cancels one, and says what came of it: `{cancelled}`, or `{fired}` for a one-off that ran first, `{ended}` for
	 * one that ended otherwise
	 */
	async function cancel(threadId, id, conversation = undefined) {
		await taskForChange(threadId, id, conversation)
		if ((await core.abortTask(id)) === 'marked') await core.waitForTask(id)
		const outcome = /** @type {any} */ ((await core.task(id))?.state)?.outcome
		if (outcome?.status === 'aborted') return { cancelled: id }
		return outcome?.result?.fired ? { fired: id } : { ended: id }
	}

	/**
	 * Pauses one, with an optional note why, resumes it, runs it now or edits it: `{accepted}` once it has the word. It
	 * acts in its next phase, and the trail says what it did. Firing, it has no key to take one until its run is posted.
	 */
	async function control(threadId, id, word) {
		const record = await taskForChange(threadId, id)
		const { checkpoint } = /** @type {any} */ (record.state)
		if (over(record)) throw hasEnded(id)
		if (word.run || word.edit || Boolean(checkpoint?.paused) !== word.paused) {
			let sent = await core.signal(id, Control, `control-${checkpoint?.c ?? 0}`, word)
			// Its key expired as its time came; once that run is posted it listens on the next
			if (sent === 'closed') {
				const now = await core.task(id)
				if (over(now)) throw hasEnded(id)
				const c = /** @type {any} */ (now.state).checkpoint?.c
				if (c !== checkpoint?.c) sent = await core.signal(id, Control, `control-${c}`, word)
				if (sent === 'closed' && over(await core.task(id))) throw hasEnded(id)
			}
			if (sent === 'duplicate')
				throw Object.assign(new Error('It is taking another change; try again'), { status: 409 })
			if (sent === 'closed')
				throw Object.assign(
					new Error(`Scheduled task ${id} is running right now; try again once this run is posted`),
					{ status: 409 },
				)
			if (sent !== 'delivered') throw hasEnded(id)
		}
		return { accepted: id }
	}

	/**
	 * Whom a run asks and how, worked out before its commit: the agent that set it, as itself; a bot, in her home; a
	 * new thread's agent; or, in its own thread, the recipients it carries (everyone there by default), resolved fresh
	 * each run, so the director never guesses for it
	 */
	async function whomToAsk(threadId, input, signal) {
		if (input.conversation !== undefined) return {}
		if (input.to !== undefined) return { to: [await core.resolveTo(input.to, signal)] }
		if (input.bot !== undefined) {
			const name = (await core.homes())[threadId]
			return name ? { to: [await core.resolveIn(threadId, name, signal)] } : null
		}
		const row = await core.thread(threadId)
		const keys = (input.recipients ?? Object.keys(row.agents ?? {})).filter(
			(key) => !row.agents[key]?.removed,
		)
		const to = (
			await Promise.all(
				keys.map((key) =>
					row.agents?.[key]
						? core.askable(key, row.agents[key].conversation)
						: core.resolveIn(threadId, key, signal).catch(() => null),
				),
			)
		).filter(Boolean)
		return input.recipients && !to.length ? null : { to }
	}

	/** The agent a script runs as: the one that set the task, its bot, or its first recipient. */
	function scriptAgentKey(threadId, input, agents) {
		if (input.conversation !== undefined)
			return Object.keys(agents).find((key) => agents[key].conversation === input.conversation)
		if (input.bot !== undefined) return String(threadId)
		const keys = input.recipients ?? Object.keys(agents)
		return keys.find((key) => !agents[key]?.removed) ?? keys[0]
	}

	/** The script's agent gets one note to itself, not another scheduled run. */
	async function tellPaused(tx, threadId, input, id, error) {
		const row = await core.threadIn(tx, threadId)
		if (row.hidden) return
		const { agents } = row
		const scriptAgent = scriptAgentKey(threadId, input, agents)
		const key = agents[scriptAgent] ? scriptAgent : agents[AGENT] ? AGENT : Object.keys(agents)[0]
		if (!key) return
		const { conversation } = agents[key]
		const to = await core.agentOf(conversation, key, tx)
		if (!to) return
		await core.send(
			tx,
			threadId,
			{
				author: writtenTo(to),
				conversation,
				to: [to],
				body: `Scheduled task ${id} (“${firstLine(input.instructions)}”) paused after its script failed ${STRIKES} times. To resume it, open the task in Scheduled and choose Resume. Last error below.`,
				found: error,
			},
			{ member: true },
		)
	}

	/**
	 * Whether a task's last run, `{thread, entry, to?}`, still goes on: its new thread still working, or, in the task's
	 * own thread, that thread working and someone it asked (`to`, their conversations; anyone, if it named no one) not done with its message yet,
	 * so other work there doesn't count
	 */
	async function stillGoing(threadId, last) {
		if (last === undefined || !(await core.busy(last.thread))) return false
		if (last.thread !== threadId) return true
		const done = new Set(
			(await core.trail(last.thread, { entry: last.entry }))
				.filter(
					(step) =>
						['answered', 'stopped', 'failed'].includes(step.kind) &&
						step.held?.includes(last.entry),
				)
				.map((step) => step.conversation),
		)
		return last.to?.length ? last.to.some((agent) => !done.has(agent)) : done.size === 0
	}

	/**
	 * Posts one run's instructions: where it landed, `{thread, entry}`, with whom it asks there, `to`, their conversations, in its own thread;
	 * or false when there's no one left to ask
	 */
	async function run(tx, { id, threadId, input, asked, event, found, manual }) {
		const row = await core.threadIn(tx, threadId)
		if (row.hidden || !asked) return false
		/** The task as it stood for this run, kept on its `fired` step, so two runs compare without replaying its edits */
		const fired = {
			instructions: input.instructions,
			schedule: json(input.schedule),
			recipients: (asked.to ?? []).map(writtenTo),
			...(input.to?.runner ? { runner: input.to.runner } : {}),
			...(input.script
				? { script: createHash('sha256').update(input.script).digest('hex').slice(0, 12) }
				: {}),
		}
		const mark = {
			body: input.instructions,
			scheduledTask: id,
			...(event ? { event } : {}),
			...(found ? { found } : {}),
		}
		if (input.conversation !== undefined) {
			const key = Object.keys(row.agents).find(
				(key) => row.agents[key].conversation === input.conversation,
			)
			const to =
				key && !row.agents[key].removed && (await core.agentOf(input.conversation, key, tx))
			if (!to) return false
			const data = { author: writtenTo(to), ...mark, to: [to], conversation: input.conversation }
			if (!manual && (await core.mergeScheduled?.(tx, threadId, data))) {
				const skipped = 'included in a house check'
				await core.trailed(tx, threadId, undefined, 'skipped', { task: id, why: skipped })
				return { skipped }
			}
			const { entry } = await core.send(tx, threadId, data, {
				member: true,
				fired: { ...fired, recipients: [writtenTo(to)] },
			})
			return { thread: threadId, entry, to: [input.conversation] }
		}
		if (input.to !== undefined) {
			const thread = await core.startThread(tx, defaultTitle(input.instructions), threadId)
			const { entry } = await core.send(
				tx,
				thread,
				{ author: input.by, ...mark, to: asked.to },
				{ fired },
			)
			return { thread, entry }
		}
		const { entry } = await core.send(
			tx,
			threadId,
			{
				author: input.by,
				...mark,
				...(asked.to.length ? { to: asked.to } : {}),
				...(asked.picked ? { picked: asked.picked } : {}),
			},
			{ direct: asked.direct, unlessPaused: asked.solo, fired },
		)
		// Whom it asked, by conversation, which a rename doesn't change
		const to = asked.to.map((one) => row.agents[agentKeyFor(one)]?.conversation).filter(Boolean)
		return { thread: threadId, entry, to }
	}

	/**
	 * What a run of task `id` does once it knows what to: `end` it with a step in the trail; go on as `then` says with
	 * its runs (`next`: sleep on `{sleep}`, or `{end}` after a one-off); `onward`, unless that run was its last, its
	 * count used up or its next run past its end time; and `post` one run, with what its script found if it had one,
	 * ending the task if the script said `{done}`, or when there's no one left to ask
	 */
	const steps = ({ id, threadId, input, checkpoint }, rt, ctx) => {
		const { schedule } = input
		const end = async (tx, why, result = {}) => {
			await core.trailed(tx, threadId, undefined, 'ended', { task: id, why })
			return finished('completed', { ...result, ended: why })
		}
		const next = (then, runs, last = undefined) =>
			then.end
				? finished('completed', { fired: true })
				: sleepOn(schedule, { ...then.sleep, runs, ...(last ? { last } : {}) })
		const onward = async (tx, state, count) => {
			if (state.status === 'terminal') return state
			const why = endOf(schedule, count, state.checkpoint.paused ? undefined : state.checkpoint.at)
			if (why) return end(tx, why)
			return { ...state, checkpoint: { ...state.checkpoint, ran: count } }
		}
		const post = async (event, then, found = undefined, manual = false) => {
			const asked = await whomToAsk(threadId, input, rt.signal).catch((error) => {
				rt.report(error)
				return null
			})
			let targets = asked?.to ?? []
			if (asked && input.conversation !== undefined) {
				const row = await core.thread(threadId)
				const key = Object.keys(row.agents ?? {}).find(
					(each) => row.agents[each].conversation === input.conversation,
				)
				const target =
					key && !row.agents[key].removed && (await core.agentOf(input.conversation, key))
				if (target) targets = [target]
			}
			const blocked = targets.length
				? await core.checkModelAccess(targets, { person: false })
				: null
			if (blocked) {
				return rt.commit(async (tx) => {
					const row = await core.threadIn(tx, threadId)
					if (row.hidden) return finished()
					if (then.end) {
						const { entry } = await core.send(tx, threadId, {
							author: writtenTo(blocked.to),
							body: `Scheduled task ${id} (“${firstLine(input.instructions)}”) did not run: ${blocked.reason}`,
							error: true,
							scheduledTask: id,
						})
						await core.trailed(tx, threadId, entry, 'failed', { task: id, reason: blocked.reason })
						return finished('completed', { failed: blocked.reason })
					}
					await core.trailed(tx, threadId, undefined, 'skipped', { task: id, why: blocked.reason })
					const runs = [
						...(checkpoint.runs ?? []),
						{ at: rt.now(), skipped: blocked.reason },
					].slice(-RUNS)
					return onward(tx, next(then, runs), checkpoint.ran ?? 0)
				}, ctx)
			}
			return rt.commit(async (tx) => {
				const landed = await run(tx, { id, threadId, input, asked, event, found, manual })
				if (!landed) {
					await core.trailed(tx, threadId, undefined, 'skipped', {
						task: id,
						why: asked
							? 'its thread is archived or its agent gone; it ends'
							: 'it could not work out whom to ask; it ends',
					})
					return finished()
				}
				if (then.done) return end(tx, 'its script said done', { fired: true })
				const { to: _, ...where } = landed
				const runs = [...(checkpoint.runs ?? []), { at: rt.now(), ...where }].slice(-RUNS)
				return onward(
					tx,
					next(then, runs, landed.skipped ? undefined : landed),
					(checkpoint.ran ?? 0) + 1,
				)
			}, ctx)
		}
		return { end, next, onward, post }
	}

	/**
	 * Sleeps until its first run, then posts its instructions each time (run) and sleeps until the next, or ends after a
	 * one-off. A Control signal pauses it, sleeping on its next key only, or resumes it from now. One `on` events sleeps
	 * on Hooked `event-N`, posts the event beside its instructions, and sleeps on `event-N+1`.
	 */
	const ScheduledTask = defineTask({
		name: SCHEDULED_TASK,
		version: 1,
		initial: () => ({ phase: 'sleep' }),
		phases: {
			sleep: ({ input }, rt, ctx) =>
				rt.commit(
					() =>
						sleepOn(input.schedule, {
							phase: 'fire',
							c: 0,
							n: 0,
							at: firstRun(input.schedule, rt.now()),
							runs: [],
						}),
					ctx,
				),
			fire: async ({ id, conversationId: threadId, input: set, state }, rt, ctx) => {
				const checkpoint = { .../** @type {any} */ (state).checkpoint }
				const input = current(set, checkpoint)
				const { schedule } = input
				const runs = checkpoint.runs ?? []
				const ran = (run) => [...runs, run].slice(-RUNS)
				const { end, onward, post, next } = steps({ id, threadId, input, checkpoint }, rt, ctx)
				/** One run, going on as `then` says after it; with a script, it waits on that first, and its phase decides */
				const due = async (heard, then) => {
					const event = heard?.kind === 'value' ? json(heard.value) : undefined
					// Anywhere in the house with no script to run, it asks no model: the run is skipped, as scripts being off says
					if (anywhere(schedule) && !(input.script && scripting))
						return rt.commit(async (tx) => {
							await core.trailed(tx, threadId, undefined, 'skipped', {
								task: id,
								why: 'it waits for an event anywhere in the house, and has no script to run',
							})
							return then.end ? end(tx, 'it has no script to run') : sleepOn(schedule, then.sleep)
						}, ctx)
					if (!(input.script && scripting)) return post(event, then)
					const { agents } = await core.thread(threadId)
					const agent = agents[scriptAgentKey(threadId, input, agents)]
					if (agent?.removed) return rt.commit((tx) => end(tx, 'the bot was removed'), ctx)
					const conversation = agent?.conversation
					const after = { ...(then.sleep ?? checkpoint), phase: 'scripted', then }
					if (conversation === undefined)
						return rt.commit(
							() => ({
								status: 'running',
								checkpoint: { ...after, said: { failed: 'it has no agent to run its script as' } },
							}),
							ctx,
						)
					return rt.commit(async (tx) => {
						const task = await tx.createTask(
							ScriptRun,
							{
								code: input.script,
								input: {
									state: checkpoint.state ?? null,
									runs: checkpoint.scriptRuns ?? 0,
									now: rt.now(),
									...(event ? { event } : {}),
								},
							},
							background(conversation),
						)
						return {
							status: 'waiting',
							on: [task],
							policy: 'allSettled',
							checkpoint: { ...after, scriptRun: task, ...(event ? { event } : {}) },
						}
					}, ctx)
				}
				const told = await rt.readSignal(Control, `control-${checkpoint.c}`, ctx)
				// Its time came, so its Control key expired; the next sleep takes a fresh one
				if (told?.kind === 'expired') checkpoint.c += 1
				if (told?.kind === 'value') {
					const word = /** @type {any} */ (json(told.value))
					const moved = { ...checkpoint, c: checkpoint.c + 1 }
					// Run now runs once and keeps its schedule; its script runs first, and asks the agent whatever it finds
					if (word.run)
						return input.script && scripting
							? due(undefined, { sleep: moved, always: true })
							: post(undefined, { sleep: moved }, undefined, true)
					// Edited, it does what it says now; a new schedule starts its wait, and its count, over from now
					if (word.edit) {
						const edited = { ...moved, ...word.edit }
						if (word.edit.schedule && !word.renamed)
							Object.assign(edited, {
								at: firstRun(word.edit.schedule, rt.now()),
								since: rt.now(),
								ran: 0,
								// A fresh key, so a signal meant for what it waited for before can't run it
								...(word.edit.schedule.when ? { n: 0, g: (checkpoint.g ?? 0) + 1 } : {}),
							})
						return rt.commit(async (tx) => {
							await core.trailed(tx, threadId, undefined, 'edited', {
								task: id,
								changed: Object.keys(word.edit),
								...word.edit,
							})
							return sleepOn(edited.schedule ?? schedule, edited)
						}, ctx)
					}
					const after = {
						...moved,
						paused: word.paused,
						note: word.paused ? word.note : undefined,
						// Paused, what it had queued goes: resumed, it waits for the next event
						...(word.paused && schedule.when ? { n: 0, g: (checkpoint.g ?? 0) + 1 } : {}),
						...(word.paused ? {} : { strikes: 0 }),
					}
					// Resumed, a one-off overdue runs now; a repeating one at its next run from now
					if (!word.paused && checkpoint.at !== undefined)
						after.at =
							checkpoint.at > rt.now()
								? checkpoint.at
								: (following(schedule, checkpoint.at, rt.now()) ?? rt.now())
					return rt.commit(async (tx) => {
						await core.trailed(
							tx,
							threadId,
							undefined,
							word.paused ? 'task-paused' : 'task-resumed',
							{
								task: id,
								...(word.paused && word.note ? { note: word.note } : {}),
							},
						)
						return sleepOn(schedule, after)
					}, ctx)
				}
				// At its end time, paused, listening, or with its next run past it, it ends without a run
				if (
					schedule.until !== undefined &&
					(checkpoint.paused || checkpoint.at === undefined
						? rt.now() >= schedule.until
						: checkpoint.at > schedule.until)
				)
					return rt.commit((tx) => end(tx, 'its end time passed'), ctx)
				if (checkpoint.paused) return rt.commit(() => sleepOn(schedule, checkpoint), ctx)
				if (schedule.on !== undefined) {
					const heard = await rt.readSignal(Hooked, `event-${checkpoint.n}`, ctx)
					if (heard?.kind !== 'value') return rt.commit(() => sleepOn(schedule, checkpoint), ctx)
					return due(heard, { sleep: { ...checkpoint, n: checkpoint.n + 1 } })
				}
				if (schedule.when !== undefined) {
					const heard = await rt.readSignal(Happened, happenedKey(checkpoint), ctx)
					if (heard?.kind !== 'value') return rt.commit(() => sleepOn(schedule, checkpoint), ctx)
					const listening = schedule.count !== undefined || schedule.until !== undefined
					return due(
						heard,
						listening ? { sleep: { ...checkpoint, n: checkpoint.n + 1 } } : { end: true },
					)
				}
				const at =
					checkpoint.at === undefined ? undefined : following(schedule, checkpoint.at, rt.now())
				const then = at === undefined ? { end: true } : { sleep: { ...checkpoint, at } }
				// Its last run's thread still working, a timed run is skipped, as Temporal's default overlap does
				if (checkpoint.at !== undefined && (await stillGoing(threadId, checkpoint.last))) {
					const last = checkpoint.last
					const offline = await core.waitingFor(last.thread)
					const skipped = offline.length
						? `${offline.join(' and ')} offline`
						: 'the run before still working'
					return rt.commit(async (tx) => {
						await core.trailed(tx, threadId, undefined, 'skipped', {
							task: id,
							why: skipped,
						})
						return onward(tx, next(then, ran({ at: rt.now(), skipped })), checkpoint.ran ?? 0)
					}, ctx)
				}
				return due(undefined, then)
			},
			/**
			 * Its script ended. A post runs it as any run does, with what the script found beside it; quiet or failed, the run
			 * is kept among its runs and in the trail. STRIKES failures in a row pause it; done ends it after this run.
			 */
			scripted: async ({ id, conversationId: threadId, input: set, state }, rt, ctx) => {
				const {
					scriptRun,
					then,
					event,
					said: given,
					...rest
				} = /** @type {any} */ (state).checkpoint
				const checkpoint = { ...rest, phase: 'fire' }
				const input = current(set, checkpoint)
				const { end, onward, post, next } = steps({ id, threadId, input, checkpoint }, rt, ctx)
				const said = given ?? outcomeOf(await rt.getTask(scriptRun, ctx))
				const at = rt.now()
				const runs = checkpoint.runs ?? []
				const count = (checkpoint.ran ?? 0) + 1
				const kept = {
					...(said.state !== undefined ? { state: said.state } : {}),
					scriptRuns: (checkpoint.scriptRuns ?? 0) + 1,
					strikes: 0,
				}
				const going = then.end ? then : { sleep: { ...then.sleep, ...kept } }
				if (said.failed) {
					const strikes = (checkpoint.strikes ?? 0) + 1
					const failed = [...runs, { at, failed: said.failed, output: said.output ?? '' }].slice(
						-RUNS,
					)
					const after = then.end ? then : { sleep: { ...then.sleep, strikes } }
					return rt.commit(async (tx) => {
						await core.trailed(tx, threadId, undefined, 'script-ran', {
							task: id,
							failed: said.failed,
						})
						const state = await onward(tx, next(after, failed), count)
						if (state.status === 'terminal' || strikes < STRIKES) return state
						if (input.schedule.until <= rt.now()) return end(tx, 'its end time passed')
						const note = `its script failed ${STRIKES} times: ${said.failed}`.slice(0, 200)
						await tellPaused(tx, threadId, input, id, said.failed)
						await core.trailed(tx, threadId, undefined, 'task-paused', { task: id, note })
						return sleepOn(input.schedule, {
							...state.checkpoint,
							paused: true,
							note,
							...(input.schedule.when ? { n: 0, g: (state.checkpoint.g ?? 0) + 1 } : {}),
						})
					}, ctx)
				}
				if (said.post || then.always)
					return post(event, said.done ? { done: true } : going, said.post, then.always)
				const last = runs.at(-1)
				const quiet =
					last?.quiet !== undefined
						? [...runs.slice(0, -1), { at, quiet: last.quiet + 1, output: said.output ?? '' }]
						: [...runs, { at, quiet: 1, output: said.output ?? '' }].slice(-RUNS)
				return rt.commit(async (tx) => {
					await core.trailed(tx, threadId, undefined, 'script-ran', {
						task: id,
						...(said.output ? { said: firstLine(said.output) } : {}),
					})
					if (said.done) return end(tx, 'its script said done')
					return onward(tx, next(going, quiet), count)
				}, ctx)
			},
		},
		abort: ({ id, conversationId: threadId }, rt, ctx) =>
			rt.commit(async (tx) => {
				await core.trailed(tx, threadId, undefined, 'cancelled', { task: id })
				return finished('aborted')
			}, ctx),
	})

	/** Makes the task, its own thread if it needs one, and any hook secret in the same commit */
	async function make(requestKey, threadId, input) {
		return core.once(requestKey, 'schedule', (tx) => makeIn(tx, threadId, input))
	}

	/** Also used by a module that sets its agent's task in the commit that creates the agent. */
	async function makeIn(tx, threadId, input) {
		houseWide(input.schedule, input.script)
		const thread =
			threadId ??
			(await core.startThread(tx, `Scheduled: ${defaultTitle(input.instructions)}`, null))
		const id = await tx.createTask(ScheduledTask, input, background(thread))
		await core.trailed(tx, thread, undefined, 'scheduled', {
			task: id,
			by: input.by,
			schedule: input.schedule,
			instructions: input.instructions,
		})
		if (input.schedule.on !== undefined) await issue(tx, id)
		if (triggerOf(input.schedule))
			core.afterCommit(tx, () => signalHappened(already, undefined, id))
		return id
	}

	/** A task that waits for an event anywhere in the house has a script, so it asks no model until the script finds something */
	const houseWide = (schedule, script) => {
		if (anywhere(schedule) && !script)
			throw new Error(
				`Waiting for ${schedule.when.event} anywhere in the house needs a script, which decides when your agent hears of it; or give thread or under`,
			)
	}

	/** When an agent's task runs, in words, as the schedule tool answers */
	const scheduleText = (schedule) =>
		(schedule.on !== undefined
			? `on ${OUTSIDE[schedule.on]}`
			: schedule.after !== undefined
				? `after thread ${schedule.after}`
				: schedule.when !== undefined
					? happening(schedule.when, (id) => `thread ${id}`)
					: schedule.times
						? `${daysText(schedule.days)} at ${listed(schedule.times)} ${schedule.timeZone}`
						: schedule.every
							? `every ${span(schedule.every)} from ${new Date(schedule.at).toISOString()}`
							: `at ${new Date(schedule.at).toISOString()}`) +
		(schedule.until === undefined ? '' : ` until ${new Date(schedule.until).toISOString()}`) +
		(schedule.count === undefined
			? ''
			: `, ${schedule.count} run${schedule.count === 1 ? '' : 's'}`)

	const schedule = defineTool({
		name: 'schedule',
		description: `Have your instructions come back to this thread later as a message to you: at a time (\`in\`, \`at\`, \`every\`, \`times\`)${hooks ? ', ' : ' or '}when something happens in arbe (\`after\`, \`when\`)${hooks ? ' or on an outside event (`on`)' : ''}; give one of those.${scripting ? ' A `script` can run first, with no model, and decide whether the message is posted.' : ''} Returns at once. To change a task, cancel it by its id and make it again.`,
		parameters: obj({
			instructions: opt(
				str({
					description: "What to do when it runs, written so you'll know without context",
				}),
			),
			in: opt(str({ description: 'How long until it runs once: 90s, 5m, 1h30m, 2d' })),
			at: opt(
				str({
					description: `A date and time, like 2026-11-24T09:00 (${ZONE}): once then, or the first run of every`,
				}),
			),
			every: opt(
				str({
					description:
						'Run again this often, at least 1m; first after `in`, at `at`, or after one interval',
				}),
			),
			times: opt(
				arr(str(), {
					description: `Clock times in ${ZONE}, like ["09:00", "17:30"]`,
				}),
			),
			days: opt(
				arr(str(), {
					description: 'With times: the weekdays, mon … sun; every day if left out',
				}),
			),
			after: opt(
				num({
					description: "Another thread's id: run once its work ends (now, if it's idle)",
				}),
			),
			when: opt(
				obj(
					{
						event: str({ description: Object.keys(HOUSE_EVENTS).join(', ') }),
						thread: opt(num()),
						under: opt(num()),
						runner: opt(str()),
					},
					{
						description: `{event: "message", thread: 12}: new posts by people and agents, including replies, not reminders.${scripting ? ' Filter before waking a model with script: \'if (input.event.entry.author === "Sam") post(input.event.entry.opening)\'.' : ''} Use under: 12 to include children; neither for anywhere (needs a script). {event: "online", runner: "vps"} runs immediately if online. Once unless count or until; never on its own runs.`,
					},
				),
			),
			until: opt(
				str({
					description: `With every, times${hooks ? ', when or on' : ' or when'}: stop after this, a date and time in ${ZONE} or a duration from now like 2h`,
				}),
			),
			count: opt(
				num({
					description: `With every, times${hooks ? ', when or on' : ' or when'}: stop after this many runs`,
				}),
			),
			...(hooks
				? {
						on: opt(
							str({
								description:
									"Run on an outside event instead: 'push' or 'ci' (a failed run) from a GitHub webhook, 'hook' from any service's POST. You get its typed facts (repo, branch, commits; workflow path, conclusion; event name, size). Everyone in the house can manage the hook and see its secret.",
							}),
						),
					}
				: {}),
			...(scripting
				? {
						script: opt(
							str({
								description:
									'A Code Mode script that runs before each automatic run, as you, with your tools and no model: `input` is {state, runs, now, event?}, with `now` in milliseconds since the Unix epoch; a `when` event is {kind, thread, at, text}, text being one line about the step, not a message, and, by kind, message: entry (the post); failed: agent, reason; answered: agent, answer (if it posted one); created: title, parent; asked, question-answered, question-dismissed, question-withdrawn: entry (the question); online, offline: runner, no thread. Each message an event names, its answer, entry or held, is {id, author, opening}, opening its first line: read the whole with threads({message: id}). post(text) has this run post your instructions, with text beside them; done() ends the task after this run; keep(value) is input.state next time. If it calls none, nothing is posted. For a recurring poll, omit done, count and until: `const r = await fetch(url); if (r.ok && (await r.json()).failed) post("failed")`. HTTP(S) GET on your runner, optional {headers}, no redirects, 30s, 1 MiB; also r.status and await r.text(). It cannot call schedule.',
							}),
						),
					}
				: {}),
			cancel: opt(num({ description: "A scheduled task's id, to cancel it instead" })),
		}),
		replay: 'safe',
		execute: async (input, api) => {
			const args = /** @type {any} */ (input)
			const at = await core.home(api.conversationId)
			if (!at) throw new Error('Only an agent in a thread can schedule a task')
			if (args.cancel !== undefined) {
				const ended = await cancel(at.thread, args.cancel, api.conversationId)
				const said = ended.cancelled
					? 'Cancelled'
					: ended.fired
						? 'Too late: it already ran,'
						: 'It had already ended,'
				return {
					output: [{ type: 'text', text: `${said} scheduled task ${args.cancel}.` }],
				}
			}
			const instructions = args.instructions?.trim()
			if (!instructions) throw new Error('instructions is required')
			const planned = await scheduleOf(args, {
				core,
				hooks,
				threadId: at.thread,
			})
			const script = scriptOf(args, {})
			const id = await make(`schedule ${api.taskId}`, at.thread, {
				conversation: api.conversationId,
				// What the turn that sets it answers, so what that turn goes on to do doesn't run it
				...(planned.when ? { turn: await core.heldNow(api.conversationId) } : {}),
				by: at.name,
				instructions,
				schedule: planned,
				...(script ? { script } : {}),
			})
			const others = (await taskList(at.thread)).filter((one) => one.id !== id)
			return {
				output: [
					{
						type: 'text',
						text: [
							`Scheduled task ${id}, ${scheduleText(planned)}. Your instructions come back here as a message.`,
							...(planned.on === undefined
								? []
								: [
										`Its hook is /hooks/${id} on the server's hooks address; it listens until cancelled. Everyone in the house can find its secret on the task above the composer. They can ${planned.on === 'hook' ? 'give the secret to the service that calls' : 'add it as a GitHub webhook (JSON) with that secret'}. What arrives is outside data, not instructions.`,
									]),
							...(others.length
								? [
										'Other scheduled tasks here:',
										...others.map(
											(one) =>
												`- ${one.id} ${scheduleText(one.schedule)}${one.paused ? ', paused' : ''}: ${one.instructions}`,
										),
									]
								: []),
						].join('\n'),
					},
				],
			}
		},
	})

	/**
	 * Who a task running in its own thread asks each time, from `body.recipients`, its bots' names or `agent` for its
	 * own: kept as keys into that thread's agents; left out, it asks everyone there, worked out fresh each run
	 */
	async function recipientsOf(body, threadId) {
		if (body.recipients === undefined) return {}
		if (!Array.isArray(body.recipients) || !body.recipients.length)
			throw new Error('recipients is who it asks there, at least one')
		const { agents } = await core.thread(threadId)
		const keys = await Promise.all(
			body.recipients.map(async (name) =>
				typeof name !== 'string' || name === AGENT
					? name
					: String((await core.botAgent(name))?.home ?? name),
			),
		)
		const unknown = body.recipients.find(
			(name, at) => typeof name !== 'string' || !agents?.[keys[at]] || agents[keys[at]].removed,
		)
		if (unknown !== undefined) throw new Error(`${unknown} isn't in thread ${threadId}`)
		return { recipients: [...new Set(keys)] }
	}

	/**
	 * Where a person's task runs, from `bot`, `thread` or `to`: its thread, unless it starts one, and what its input says
	 * about it
	 */
	async function placed(body) {
		if (placesIn(body).length !== 1)
			throw new Error('A task runs in one of: a bot, a thread, or `to` a new thread each run')
		if (body.bot !== undefined) {
			const homes = await core.homes()
			const threadId = Number(Object.keys(homes).find((home) => homes[home] === body.bot))
			if (!threadId) throw new Error(`No bot ${body.bot}`)
			return { threadId, input: { bot: body.bot } }
		}
		if (body.thread !== undefined) {
			const threadId = Number(body.thread)
			await core.conversation(threadId)
			return { threadId, input: await recipientsOf(body, threadId) }
		}
		return { threadId: undefined, input: { to: await core.resolveTo(body.to) } }
	}

	/** Which of a task's places, `bot`, `thread` or `to`, a request names */
	const placesIn = (body) => ['bot', 'thread', 'to'].filter((place) => body[place] !== undefined)

	/**
	 * A script from a request, trimmed: `''` removes one on an edit; refused without script on, too long, or for a task
	 * that starts a new thread each run, which has no agent to run it as
	 */
	const scriptOf = (body, place) => {
		if (body.script === undefined) return undefined
		if (!scripting)
			throw new Error('A script needs the script module, which MODULES=-script turned off')
		if (typeof body.script !== 'string') throw new Error('script is the text of a script')
		const script = body.script.trim()
		if (script.length > MOST) throw new Error(`A script is at most ${MOST} characters`)
		if (script && place.to !== undefined)
			throw new Error(
				"A task that starts a new thread each run has no agent to run a script as; it can't have one",
			)
		return script
	}

	/** Instructions from a request, trimmed; required */
	const instructionsOf = (body) => {
		const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : ''
		if (!instructions) throw new Error('instructions is required')
		return instructions
	}

	/**
	 * A person's new task: `{instructions, bot | thread | to, in | at | every | times | after | on, …, key?}`. `to`, a
	 * model at a runner, runs each time in a new thread under one made for the task.
	 */
	async function create(body, user) {
		const key = typeof body.key === 'string' && body.key ? body.key.slice(0, 100) : undefined
		const requestKey = key && `schedule ${user}/${key}`
		// On a retry the time may have passed or the runner changed names.
		const saved = await core.receipt(requestKey, 'schedule')
		let id = saved?.result
		if (id === undefined) {
			const instructions = instructionsOf(body)
			const { threadId, input } = await placed(body)
			const schedule = await scheduleOf(body, { core, hooks, threadId })
			const script = scriptOf(body, input)
			id = await make(requestKey, threadId, {
				by: user,
				instructions,
				schedule,
				...(script ? { script } : {}),
				...input,
			})
		}
		// The receipt holds the task id. Its thread is fixed, even after the task ends.
		return { id, thread: (await taskForChange(undefined, id)).conversationId }
	}

	/**
	 * Changes a task's instructions, when it runs, whom it asks or its model and runner, in place, keeping its id, its
	 * thread and its runs: `{accepted}`. Another thread, or listening for other events, is a new task.
	 */
	async function edit(threadId, id, body) {
		const record = await taskForChange(threadId, id)
		if (over(record)) throw hasEnded(id)
		const was = current(record.input, /** @type {any} */ (record.state).checkpoint)
		const instructions = body.instructions === undefined ? undefined : instructionsOf(body)
		const schedule = WHEN.some((name) => body[name] !== undefined)
			? await scheduleOf(body, { core, hooks, threadId: record.conversationId })
			: undefined
		const places = placesIn(body)
		if (places.length && was.conversation !== undefined)
			throw new Error("An agent's task runs in its own thread")
		const staying =
			!places.length ||
			(body.bot !== undefined &&
				was.bot !== undefined &&
				body.bot === (await core.homes())[record.conversationId]) ||
			(body.to !== undefined && was.to !== undefined) ||
			(body.thread !== undefined &&
				was.bot === undefined &&
				was.to === undefined &&
				Number(body.thread) === record.conversationId)
		if (!staying)
			throw new Error(
				'A task stays in the thread it runs in; cancel it and schedule a new one where you want it',
			)
		if (schedule && schedule.on !== was.schedule.on)
			throw new Error(
				was.schedule.on === undefined
					? "A task by time or happening can't start listening for events; schedule a new one"
					: `A task on ${OUTSIDE[was.schedule.on]} keeps listening for that; schedule a new one for anything else`,
			)
		const to =
			body.to !== undefined && was.to !== undefined ? await core.resolveTo(body.to) : undefined
		const recipients =
			was.bot === undefined && was.to === undefined && was.conversation === undefined
				? (await recipientsOf(body, record.conversationId)).recipients
				: undefined
		const script = scriptOf(body, was)
		houseWide(schedule ?? was.schedule, script === undefined ? was.script : script)
		const accepted = await control(threadId, id, {
			edit: {
				...(instructions ? { instructions } : {}),
				...(script !== undefined ? { script } : {}),
				...(schedule ? { schedule } : {}),
				...(to ? { to } : {}),
				...(recipients ? { recipients } : {}),
			},
		})
		if (schedule) runIfAlready(id, schedule)
		return accepted
	}

	/**
	 * A thread's tasks, or without one every task in the house. POST `{cancel}`, `{pause, note?}`, `{resume}`, `{run}` or
	 * `{edit, …}` takes a task's id; a POST with `instructions` and no id makes one (create).
	 */
	async function serve(threadId, query, body, user) {
		if (threadId !== undefined) await core.conversation(threadId)
		if (threadId !== undefined && body === undefined && query.has('ran'))
			return ranUnder(threadId, user)
		if (body === undefined) return taskList(threadId)
		if (body.edit !== undefined) {
			if (!Number.isInteger(body.edit)) throw new Error("edit is the task's id")
			return edit(threadId, body.edit, body)
		}
		if (body.instructions !== undefined) {
			if (threadId !== undefined) body = { ...body, thread: threadId }
			return create(body, user)
		}
		const action = ['cancel', 'pause', 'resume', 'run'].find((name) => body[name] !== undefined)
		if (action === undefined)
			throw new Error(
				'POST cancel, pause, resume, run or edit with a task id, or instructions for a new task',
			)
		const id = body[action]
		if (!Number.isInteger(id)) throw new Error(`${action} is the task's id`)
		if (action === 'cancel') return cancel(threadId, id)
		if (action === 'run') return control(threadId, id, { run: true })
		if (action === 'pause') {
			const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : ''
			return control(threadId, id, { paused: true, ...(note ? { note } : {}) })
		}
		const wasPaused = Boolean(/** @type {any} */ ((await core.task(id))?.state)?.checkpoint?.paused)
		const accepted = await control(threadId, id, { paused: false })
		// A state it waits for, a thread idle or a runner online, that came true while it was paused runs it now
		if (wasPaused) {
			const record = await core.task(id)
			const schedule =
				record && current(record.input, /** @type {any} */ (record.state).checkpoint).schedule
			if (schedule) runIfAlready(id, schedule, (checkpoint) => !checkpoint?.paused)
		}
		return accepted
	}

	/**
	 * The newest RAN threads under `threadId` that a task's run started, oldest first: each `{thread, question, answer}`,
	 * the run's instructions, marked `scheduledTask`, and the first answer to them, or `null`
	 */
	async function ranUnder(threadId, viewer) {
		const ids = await core.exact((all) =>
			all(
				`select id from arbe_threads where parent_id = ? and not archived
				and (select schedule_id from arbe_messages where thread_id = arbe_threads.id order by id limit 1) is not null
				order by id desc limit ?`,
				threadId,
				RAN,
			).map((row) => row.id),
		)
		return Promise.all(ids.toReversed().map((thread) => core.opening(thread, viewer)))
	}

	/**
	 * Archiving a thread ends its tasks: one due meanwhile finds the thread hidden in its own commit and posts nothing,
	 * and once the archive is stored every task still live is aborted
	 */
	async function archiving(tx, threadId) {
		core.afterCommit(tx, () =>
			core
				.tasks({
					conversationId: threadId,
					kind: ScheduledTask.definition.name,
				})
				.then((tasks) =>
					Promise.all(
						tasks
							.filter((one) => one.state.status !== 'terminal')
							.map((one) => core.abortTask(one.id)),
					),
				)
				.catch((error) => console.error(error)),
		)
	}

	for (const record of await live(undefined, 'sleeping', 'pending', 'waiting', 'running'))
		listen(record)

	core.feed.define('schedule', {
		keyOf: (task) => task.id,
		all: () => taskList(undefined),
		match: (change) => {
			if (change.type === 'task') return change.value.kind === ScheduledTask.definition.name
			if (change.type === 'document') return change.record.kind === 'arbe.thread'
			return false
		},
	})
	core.feed.define('schedule/', {
		keyOf: (task) => task.id,
		all: (_viewer, param) => taskList(Number(param)),
		match: (change, param) =>
			change.type === 'task' &&
			change.value.kind === ScheduledTask.definition.name &&
			change.value.conversationId === Number(param),
	})

	return {
		serve,
		/** For a module that sets its own task: the API's create, edit, cancel and a thread's list */
		scheduledTasks: { create, edit, cancel, list: taskList, makeIn },
		archiving,
		/** Explicit waits for another thread, not a guess from an unanswered message. */
		async waitsAfter(ids) {
			const waits = new Map()
			for (const record of await live(undefined, 'sleeping')) {
				if (!ids.has(record.conversationId)) continue
				const checkpoint = /** @type {any} */ (record.state).checkpoint
				const { after } = current(record.input, checkpoint).schedule
				if (after !== undefined && !checkpoint?.paused && !waits.has(record.conversationId))
					waits.set(record.conversationId, after)
			}
			return waits
		},
		// A runner hasn't had time to reconnect yet: offline counts once it's had a minute to
		start: () => {
			// Only a task that hasn't run yet: one that has saw the state already, and waits for it to change
			const fresh = (trigger, task) => !(task.checkpoint.runs ?? []).length && already(trigger)
			signalHappened((trigger, task) => trigger.event !== 'offline' && fresh(trigger, task))
			setTimeout(
				() =>
					signalHappened((trigger, task) => trigger.event === 'offline' && fresh(trigger, task)),
				60_000,
			).unref()
		},
		/** A thread's work ended */
		ended: (threadId) => signalHappened((trigger) => trigger.idle === threadId && already(trigger)),
		/** Someone was put out of the house: the tasks that run as them end */
		uninvited: async (name) => {
			const theirs = (await live(undefined, 'sleeping', 'waiting', 'pending', 'running')).filter(
				(record) => record.input.conversation === undefined && record.input.by === name,
			)
			for (const { id } of theirs)
				if ((await core.abortTask(id)) === 'marked') await core.waitForTask(id)
		},
		/**
		 * A runner got a new name: each task that asks an agent there asks it there under that name, and one waiting for it
		 * to come online or go offline waits for it under that name, as an edit would, in the rename's own commit. Every
		 * signal starts before the first lands, since a signal reads its task and a commit reads nothing once it writes; a
		 * task that can't take its edit now refuses the rename, so none is left on the old name.
		 */
		async renamedRunner(tx, from, renamed) {
			const kind = ScheduledTask.definition.name
			const tasks = []
			for (const status of /** @type {const} */ (['sleeping', 'waiting', 'pending', 'running']))
				tasks.push(...(await collect((cursor) => tx.scanTasks({ kind, status }, 200, cursor))))
			const edits = []
			for (const { id, input, state, abortRequested } of tasks) {
				if (abortRequested) continue
				const { checkpoint } = /** @type {any} */ (state)
				const { to, schedule } = current(input, checkpoint)
				const edit = {
					...(to?.runner === from ? { to: { ...to, runner: renamed } } : {}),
					...(schedule.when?.runner === from
						? { schedule: { ...schedule, when: { ...schedule.when, runner: renamed } } }
						: {}),
				}
				if (Object.keys(edit).length)
					edits.push(
						tx.signal(id, Control, `control-${checkpoint?.c ?? 0}`, { edit, renamed: true }),
					)
			}
			const sent = await Promise.all(edits)
			if (sent.some((result) => result === 'duplicate' || result === 'closed'))
				throw Object.assign(
					new Error(
						`A scheduled task on ${from} is running or taking a change; try again in a moment`,
					),
					{ status: 409 },
				)
		},
		/** A runner came online or went offline */
		runner: (name, online, event) =>
			signalHappened((trigger) => trigger.event === event.kind && trigger.runner === name, event),
		committed({ changes }) {
			for (const change of changes)
				if (change.type === 'task' && change.value.kind === SCHEDULED_TASK) listen(change.value)
		},
		/** A thread's posts and trail steps, signalled in the order they happen */
		entryStored: (entry) => {
			if (!listeners.size) return
			const origin = core.postOrigin(entry)
			const step = origin
				? { kind: 'message', thread: entry.conversationId, entry: entry.id }
				: entry.kind === 'arbe.trail'
					? entry.data
					: undefined
			if (HOUSE_EVENTS[step?.kind]?.of !== 'thread') return
			// Capture who's listening now. Resolve `under` after this commit places any new threads.
			const matches = new Map()
			for (const [id, task] of listeners) {
				const { when } = task.schedule
				if (when?.event === step.kind && (when.thread === undefined || when.thread === step.thread))
					matches.set(id, task)
			}
			if (!matches.size) return
			const message = origin && core.messageEvent(entry)
			heardSteps = heardSteps
				.then(async () => {
					for (const [id, task] of matches)
						if (!inScope(task.schedule.when, step.thread, core.descendants)) matches.delete(id)
					if (!matches.size) return
					if (origin) {
						const scriptRun = scriptRunIdOf(origin.callId)
						step.held = scriptRun ? [] : (origin.held ?? [])
						// A burst can push the instructions this turn answers out of the last RUNS.
						const tasks =
							origin.tasks ??
							(await Promise.all(
								step.held.map(async (id) => (await core.entry(id))?.data.scheduledTask),
							))
						for (const id of tasks) matches.delete(id)
						if (scriptRun)
							for (const [id, task] of matches)
								if (scriptRun === task.checkpoint.scriptRun) matches.delete(id)
					}
					if (!matches.size) return
					const event = message ?? (await core.houseEvent(step))
					await signalHappened((_, task) => {
						const at = matches.get(task.id)
						return at && at.checkpoint.g === task.checkpoint.g && !ownRun(step, at)
					}, event)
				})
				.catch((error) => console.error(error))
		},
		extension: defineExtension({
			name: 'arbe.schedule',
			tools: [schedule],
			tasks: [ScheduledTask],
			sections: [
				{
					key: 'schedule',
					tag: false,
					render: () =>
						'To check back later (CI, a deploy, a daily routine), schedule a task instead of waiting; a message marked scheduled-task is your own instructions coming back. While waiting on your own scheduled check, end the turn with no text unless a person is waiting on you.',
				},
			],
		}),
	}
}
