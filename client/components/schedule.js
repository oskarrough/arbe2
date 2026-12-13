/**
 * Scheduled tasks: instructions that arrive in a thread later. The next one as a faint line at the end of its chat; a
 * thread's as a timetable in its details, one line each with a ring that fills as its run nears; every task in the
 * house from the list's foot, grouped by thread, with a form for a new one; the row a schedule call leaves in the chat,
 * and a run's own line.
 */
import { requestKey } from '../request-key.js'
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { Icon } from './icons.js'
import { Busy, busy } from '../busy.js'
import { api, feedView } from '../feed.js'
import { bots, homeBot, runners, threadOf, threadRows, titleOf } from '../lists.js'
import { hrefOf, openThread } from '../router.js'
import { server } from '../server.js'
import { Popover } from './popover.js'
import { Panes } from './panes.js'
import { modelWord, shortLabel, thinkingWord } from '../agent.js'
import { ModelPicker } from './model-picker.js'
import { PlainStep } from './run.js'
import { ahead } from '../time.js'
import { report } from './notice.js'
import { copyText } from '../copy-text.js'
import { showMessage } from './thread.js'
import { runnersWith } from './runner.js'
import {
	DAYS as DAY_KEYS,
	DAY_NAMES,
	dayNumbers,
	daysText,
	listed,
	runsAfter,
	span,
} from '../clock.js'
import { EVENTS, happening as happeningIn, OUTSIDE } from '../events.js'

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone
const NEWLINE = String.fromCharCode(10)
const firstLine = (text) => (text ?? '').split(/\r?\n/)[0]

/** A clock for the countdowns and rings, a second at a time */
const [now, setNow] = createSignal(Date.now())
setInterval(() => setNow(Date.now()), 1000)

/** in 42s in its last minute, in 8m within the hour, in 17h within two days, then as other times ahead read */
const countdown = (at) => {
	const left = at - now()
	if (left <= 0) return 'now'
	if (left < 60_000) return `in ${Math.ceil(left / 1000)}s`
	if (left < 3_600_000) return `in ${Math.ceil(left / 60_000)}m`
	if (left < 48 * 3_600_000) return `in ${Math.round(left / 3_600_000)}h`
	return ahead(at)
}

/** The house events the form offers, as the server's schedule.js `when` takes them; an agent can wait for the rest */
const HAPPENINGS = Object.fromEntries(
	['online', 'offline', 'failed', 'answered'].map((event) => {
		const { of, does } = EVENTS[event]
		return [event, { runner: of === 'runner', label: `When a ${of} ${does}` }]
	}),
)
/** An event the form can't set as it is, an agent's: anywhere in the house, or one it doesn't offer; kept on edit */
const keptWhen = (when) =>
	!(when.event in HAPPENINGS) ||
	(when.thread === undefined && when.under === undefined && when.runner === undefined)

/** when vps comes online, when Deploy fails, when anything under Deploy answers */
const happening = (when) => happeningIn(when, titleOf)

/** How it ends, if it does: until 18:00, 3 runs */
const endOf = (schedule) =>
	[
		schedule.until === undefined ? '' : `until ${runLabel(schedule.until, schedule.timeZone)}`,
		schedule.count === undefined ? '' : `${schedule.count} run${schedule.count === 1 ? '' : 's'}`,
	]
		.filter(Boolean)
		.join(', ')

/** How a schedule repeats, or what it waits for, and when it ends */
const repeatOf = (schedule) => [startOf(schedule), endOf(schedule)].filter(Boolean).join(', ')
const startOf = (schedule) => {
	if (schedule.on !== undefined) return `on ${OUTSIDE[schedule.on]}`
	if (schedule.after !== undefined) return `once ${titleOf(schedule.after)} is done`
	if (schedule.when !== undefined) return happening(schedule.when)
	if (schedule.every) return `every ${span(schedule.every)}`
	if (!schedule.times) return 'once'
	const zone = schedule.timeZone === HERE ? '' : ` ${schedule.timeZone}`
	return `${daysText(schedule.days)} at ${listed(schedule.times)}${zone}`
}

/** When it runs next and how it repeats: in 8m, daily at 09:00; paused, why, then how it repeats */
const whenOf = (task) =>
	task.paused
		? `paused${task.note ? ` (${task.note})` : ''}, ${repeatOf(task.schedule)}`
		: [
				task.at === undefined ? '' : countdown(task.at),
				repeatOf(task.schedule),
				task.script ? 'runs a script first' : '',
			]
				.filter(Boolean)
				.join(', ')

/**
 * How far along the wait for its next run is, as a ring in the text's ink: full at its time, until the run lands and
 * a new wait starts it over. A task with no time to wait for shows it empty.
 */
function Ring(props) {
	const R = 8
	const LENGTH = 2 * Math.PI * R
	const part = () => {
		if (props.running) return 0.25
		const { at, from } = props.task
		if (at === undefined || from === undefined || at <= from) return 0
		return Math.min(1, Math.max(0, (now() - from) / (at - from)))
	}
	return html`
		<svg
			class=${() => ({ icon: true, ring: true, running: props.running })}
			viewBox="0 0 24 24"
			aria-hidden="true"
		>
			<circle cx="12" cy="12" r=${R} class="track" />
			<circle
				cx="12"
				cy="12"
				r=${R}
				class="done"
				stroke-dasharray=${LENGTH}
				stroke-dashoffset=${() => LENGTH * (1 - part())}
			/>
		</svg>
	`
}

/** The soonest first, paused ones last */
const taskSort = (left, right) =>
	Number(Boolean(left.paused)) - Number(Boolean(right.paused)) ||
	(left.at ?? Infinity) - (right.at ?? Infinity) ||
	(left.id ?? 0) - (right.id ?? 0)

/**
 * A task that starts a new thread on a runner that's offline: a button for every online runner that has its model,
 * which its runs ask from now on
 */
function OfflineRunner(props) {
	const to = () => props.task.to
	const offline = () => to() && !runners.find((runner) => runner.name === to().runner)?.online
	return html`
		<${Show} when=${offline}>
			<small>
				${() =>
					`${to().runner} is offline.${runnersWith(to().model).length ? ' Run on' : ' No runner online has its model.'}`}
				<${For} each=${() => runnersWith(to().model)}
					>${(runner) => {
						const moving = busy(() =>
							api('/api/schedule', {
								edit: props.task.id,
								to: { ...to(), runner: runner.name },
							}),
						)
						return html`
							<button
								type="button"
								class="ghost small"
								title=${() => `Its runs start on ${runner.name} from now on, in ${runner.dir}`}
								disabled=${() => moving.state() === 'busy'}
								onClick=${(event) => {
									event.stopPropagation()
									moving()
								}}
							>
								<${Busy} state=${moving.state}>${() => runner.name}<//>
							</button>
						`
					}}<//
				>
			</small>
		<//>
	`
}

/**
 * Whether a task is running: out of its list while its script runs or it posts (`running`, from `withRunning`), or
 * its thread's agent working on what its last run posted, with nothing newer there yet
 */
const runningOf = (task) => {
	if (task.running) return true
	const last = task.runs?.at(-1)
	if (last?.entry === undefined) return false
	const thread = threadOf(last.thread)
	return thread?.status === 'working' && (thread.latest ?? 0) <= last.entry
}

/** How its last run ended, in words: answered, its script quiet or failed, skipped and why */
const endedOf = (run) => {
	if (!run) return ''
	if (run.skipped) return `Skipped at ${runLabel(run.at)}: ${run.skipped}`
	if (run.quiet)
		return `Ran ${runLabel(run.at)}, its script posted nothing${run.quiet > 1 ? `, ${run.quiet} times running` : ''}`
	if (run.failed) return `Script failed at ${runLabel(run.at)}: ${run.failed}`
	const thread = threadOf(run.thread)
	if (!thread || (thread.latest ?? 0) <= run.entry) return `Ran ${runLabel(run.at)}`
	return `Ran ${runLabel(run.at)}, ${thread.status === 'error' ? 'failed' : 'answered'}`
}

/**
 * Its last run as it stands: running now, turning as a busy button does; else how it ended. One that posted opens its
 * message, the answer under it; one whose script posted nothing or failed shows what the script printed.
 */
function LastRun(props) {
	const [printed, setPrinted] = createSignal(false)
	const last = () => props.task.runs?.at(-1)
	const running = () => runningOf(props.task)
	/** The run its line opens: none while the task is out of its list, whose new run isn't listed yet */
	const opens = () => (props.task.running ? undefined : last())
	const words = () => (running() ? 'Running now' : endedOf(last()))
	return html`
		<${Show} when=${() => running() || last()}>
			<small class="last-run">
				<${Show}
					when=${() => opens()?.entry !== undefined}
					fallback=${html`<${Show}
						when=${() => !running() && (last()?.quiet || last()?.failed)}
						fallback=${html`<span class="busy-line"
							><${Show} when=${running}><${Icon} name="again" /><//>${words}</span
						>`}
					>
						<button
							type="button"
							class=${() => ({ ran: true, failed: Boolean(last()?.failed) })}
							aria-pressed=${() => String(printed())}
							onClick=${(event) => {
								event.stopPropagation()
								setPrinted((was) => !was)
							}}
						>
							${words}
						</button>
					<//>`}
				>
					<a
						class="thread-link busy-line"
						href=${() => hrefOf(opens().thread)}
						onClick=${(event) => {
							event.preventDefault()
							event.stopPropagation()
							props.onOpen?.()
							showMessage(opens().thread, opens().entry)
						}}
						><${Show} when=${running}><${Icon} name="again" /><//>${words}</a
					>
				<//>
			</small>
			<${Show} when=${() => printed() && !running() && (last()?.quiet || last()?.failed)}>
				<pre class="script-output">${() => last()?.output || 'It printed nothing.'}</pre>
			<//>
		<//>
	`
}

/**
 * Run now, pause or resume, and ×. Pause asks why first, in a line you can leave empty; the strip and list fetch again
 * on the change.
 */
function Controls(props) {
	const [asking, setAsking] = createSignal(false)
	const stop = (event) => event.stopPropagation()
	const run = busy(() => {
		setPressed((was) => new Set([...was, props.task.id]))
		return api(props.path, { run: props.task.id })
	})
	const resume = busy(() => api(props.path, { resume: props.task.id }))
	const cancel = busy(() => api(props.path, { cancel: props.task.id }))
	const pause = busy((note) => {
		setAsking(false)
		return api(props.path, {
			pause: props.task.id,
			...(note.trim() ? { note: note.trim() } : {}),
		})
	})
	return html`
		<${Show}
			when=${asking}
			fallback=${html`
				<button
					type="button"
					class="ghost small"
					title="Run it once now"
					disabled=${() => run.state() === 'busy'}
					onClick=${(event) => {
						stop(event)
						run()
					}}
				>
					<${Busy} state=${run.state}>run now<//>
				</button>
				<button
					type="button"
					class="ghost small"
					aria-label=${() => (props.task.paused ? 'Resume this task' : 'Pause this task')}
					title=${() => (props.task.paused ? 'Resume this task' : 'Pause this task')}
					disabled=${() => resume.state() === 'busy'}
					onClick=${(event) => {
						stop(event)
						if (props.task.paused) resume()
						else setAsking(true)
					}}
				>
					<${Busy} state=${resume.state}>${() => (props.task.paused ? 'resume' : 'pause')}<//>
				</button>
				<button
					type="button"
					class="ghost small"
					aria-label="Cancel this task"
					title="Cancel this task"
					disabled=${() => cancel.state() === 'busy'}
					onClick=${(event) => {
						stop(event)
						cancel()
					}}
				>
					<${Busy} state=${cancel.state}><${Icon} name="close" /><//>
				</button>
			`}
		>
			<form
				class="pause-note"
				onClick=${stop}
				onKeyDown=${(event) => {
					stop(event)
					if (event.key === 'Escape') setAsking(false)
				}}
				onSubmit=${(event) => {
					event.preventDefault()
					pause(new FormData(event.currentTarget).get('note')?.toString() ?? '')
				}}
			>
				<input
					name="note"
					aria-label="Why pause it"
					placeholder="Why? (optional)"
					ref=${(el) => queueMicrotask(() => el.focus())}
				/>
				<button type="submit" class="ghost small" disabled=${() => pause.state() === 'busy'}>
					<${Busy} state=${pause.state}>pause<//>
				</button>
			</form>
		<//>
	`
}

/** When it runs next, for a timetable's column: in 12m within the hour, then 09:00 or Tue 09:00; paused, or what it waits for */
const nextOf = (task) => {
	if (task.pausedByFailure) return 'script failed'
	if (task.paused) return 'paused'
	const { schedule } = task
	if (task.at === undefined) {
		if (schedule.on !== undefined) return `on ${schedule.on}`
		if (schedule.after !== undefined) return 'after'
		if (schedule.when !== undefined) return EVENTS[schedule.when.event]?.short ?? 'waiting'
		return 'waiting'
	}
	return task.at - now() < 3_600_000 ? countdown(task.at) : runLabel(task.at)
}

/** Who answers its runs: the ones it asks, else its bot or agent, else the thread's own; empty when none is known */
const whoOf = (task) =>
	(task.recipients?.length
		? task.recipients
		: [task.bot ?? task.agent ?? agentsOf(task.thread)[0]?.name]
	)
		.filter(Boolean)
		.map(shortLabel)
		.join(', ')

/** What an opened task says first: when it runs next, or on what if it waits for something, and who it asks */
const planOf = (task) => {
	if (task.paused) return `P${whenOf(task).slice(1)}`
	const who = whoOf(task)
	return `${task.at === undefined ? 'Runs' : 'Next'} ${whenOf(task)}${who ? `, asking ${who}` : ''}`
}

/** A hook task's path and secret, each copied on a press; the secret is fetched only then, so it never shows */
function HookCopy(props) {
	const [copied, setCopied] = createSignal('')
	const copy = (which) =>
		api(`/api/threads/${props.task.thread}/hooks?task=${props.task.id}`)
			.then((hook) => copyText(hook[which]))
			.then(() => {
				setCopied(which)
				setTimeout(() => setCopied(''), 2000)
			}, report)
	return html`<div class="hook">
		<button
			type="button"
			class="ghost small"
			title=${() => `/hooks/${props.task.id}`}
			onClick=${(_e) => copy('path')}
		>
			${() => (copied() === 'path' ? 'copied' : 'copy hook path')}
		</button>
		<button type="button" class="ghost small" onClick=${(_e) => copy('secret')}>
			${() => (copied() === 'secret' ? 'copied' : 'copy secret')}
		</button>
	</div>`
}

/**
 * A task as one line of a timetable: its ring, when it runs next, the first words of its instructions. Clicked, it
 * opens in place: the whole instructions, how it repeats, its last run, and edit, run now, pause and ×.
 */
function TaskLine(props) {
	const open = () => opened().has(props.task.id)
	const toggle = () => {
		const opening = !open()
		const id = props.task.id
		setOpened((was) => new Set(opening ? [...was, id] : [...was].filter((one) => one !== id)))
	}
	return html`
		<li
			class=${() => ({ 'task-line': true, open: open(), paused: props.task.paused, failed: props.task.pausedByFailure })}
		>
			<button
				type="button"
				class="row"
				aria-expanded=${() => String(open())}
				title=${() => whenOf(props.task)}
				onClick=${(_e) => toggle()}
			>
				<${Show} when=${() => props.task.from ?? `none ${props.task.paused}`} keyed
					>${() =>
						html`<${Ring} task=${() => props.task} running=${() => runningOf(props.task)} />`}<//
				>
				<span class="when">${() => nextOf(props.task)}</span>
				<span class="words"
					>${() => (open() ? props.task.instructions : firstLine(props.task.instructions))}</span
				>
			</button>
			<${Show} when=${open}>
				<div class="opened">
					<small>${() => planOf(props.task)}</small>
					<${LastRun} task=${() => props.task} onOpen=${(_e) => props.onOpen?.()} />
					<${OfflineRunner} task=${() => props.task} />
					<${Show} when=${() => props.task.schedule.on !== undefined}>
						<${HookCopy} task=${() => props.task} />
					<//>
					<div class="controls">
						<button type="button" class="ghost small" onClick=${(_e) => props.onEdit()}>
							edit
						</button>
						<${Controls} task=${() => props.task} path=${() => props.path} />
					</div>
				</div>
			<//>
		</li>
	`
}

/** The tasks open in a timetable, by id, so a row stays open while its task leaves the list to run and comes back */
const [opened, setOpened] = createSignal(new Set())
/** Tasks run now from this page and not yet seen leaving their list */
const [pressed, setPressed] = createSignal(new Set())

/**
 * A list's tasks, and those away running: a task leaves its list while its script runs and it posts, so one that
 * leaves when due, or after run now, stays as last listed, marked `running`, until it's back. One that never comes
 * back, its last run done or cancelled meanwhile, goes a few seconds after its thread moves on, or after ten minutes.
 */
function withRunning(rows) {
	let before = new Map()
	const [held, setHeld] = createSignal(new Map())
	createEffect(rows, (list) => {
		const here = new Map(list.map((task) => [task.id, task]))
		const at = Date.now()
		const next = new Map([...untrack(held)].filter(([id]) => !here.has(id)))
		const left = [...before.values()].filter(
			(task) =>
				!here.has(task.id) &&
				(untrack(pressed).has(task.id) || (task.at !== undefined && task.at <= at + 5000)),
		)
		for (const task of left)
			next.set(task.id, {
				task: { ...task, running: true },
				since: at,
				latest: threadOf(task.thread)?.latest ?? 0,
				moved: undefined,
			})
		if (left.length)
			setPressed((was) => new Set([...was].filter((id) => !left.some((task) => task.id === id))))
		before = here
		if (next.size || untrack(held).size) setHeld(next)
	})
	return createMemo(() => {
		if (!held().size) return rows()
		const time = now()
		const away = [...held().values()].filter((one) => {
			if ((threadOf(one.task.thread)?.latest ?? 0) > one.latest) one.moved ??= time
			return time - (one.moved ?? one.since) < (one.moved ? 5000 : 600_000)
		})
		return [...rows(), ...away.map((one) => one.task)].sort(taskSort)
	})
}

const threadTasks = (props) =>
	withRunning(
		feedView(() => (props.thread ? `schedule/${props.thread}` : null), {
			sort: taskSort,
		}),
	)

/** A thread's tasks as a timetable in its details, the soonest first, then a + that opens the form for it */
export function ThreadTasks(props) {
	const tasks = threadTasks(props)
	return html`
		<ul class="rows tasks">
			<${For} each=${tasks} keyed=${(task) => task.id}
				>${(task) =>
					html`<${TaskLine}
						task=${() => task()}
						path=${() => `/api/threads/${props.thread}/schedule`}
						onEdit=${(_e) => openTaskForm(props.thread, task())}
					/>`}<//
			>
		</ul>
	`
}
/** Asked to open the form from somewhere else, with its starting fields */
const [asked, setAsked] = createSignal(null)
/** Opens the New task form, for `thread` if given, else for the bot last used; given a task, its own form to edit */
export const openTaskForm = (thread, task = undefined) => setAsked(formFor(thread, task))

/** A group shows this many tasks until its +N opens the rest */
const FOLDED = 3

let showList
/** Opens every task in the house, from Jump */
export const openScheduled = () => showList?.()

/**
 * Every task in the house, in a popover from the list's foot, as one timetable per thread: the thread whose next run
 * comes first on top, each folded to its next three and a +N. New task opens the form over it. Fetched when it
 * opens and, while open, on each change.
 */
export function ScheduledTaskList() {
	let panel
	const [open, setOpen] = createSignal(false)
	const [form, setForm] = createSignal(null)
	const [unfolded, setUnfolded] = createSignal(new Set())
	const tasks = withRunning(
		feedView(() => (open() ? 'schedule' : null), {
			sort: taskSort,
		}),
	)
	/** The tasks by thread, in the order of each thread's soonest */
	const groups = createMemo(() => {
		const byThread = new Map()
		for (const task of tasks()) {
			if (!byThread.has(task.thread)) byThread.set(task.thread, [])
			byThread.get(task.thread).push(task)
		}
		return [...byThread].map(([thread, list]) => ({ thread, tasks: list }))
	})
	showList = () => {
		if (!panel.matches(':popover-open')) panel.showPopover()
	}
	// The thread's details or the jump list ask for the form
	createEffect(asked, (wish) => {
		if (!wish) return
		setAsked(null)
		setForm(wish)
		if (!panel.matches(':popover-open')) panel.showPopover()
	})
	return html`
		<${Popover}
			class="schedule-list"
			button=${() =>
				html`<button
					class="ghost small"
					type="button"
					aria-label="Scheduled tasks"
					title="Scheduled tasks"
				>
					<${Icon} name="clock" />
				</button>`}
			ref=${(el) => (panel = el)}
			onToggle=${(event) => {
				const opening = event.newState === 'open'
				if (!opening) setForm(null)
				setOpen(opening)
			}}
		>
			<${Panes}
				title="Scheduled tasks"
				actions=${html`<button
					type="button"
					class="small"
					onClick=${(_event) => setForm(formFor(undefined))}
				>
					New task
				</button>`}
				open=${() => Boolean(form())}
				detailTitle=${() => (form()?.task ? 'Edit task' : 'New task')}
				detail=${html`<${Show} when=${form} keyed
					>${(asked) =>
						html`<${TaskForm}
							form=${asked}
							onDone=${(_event) => setForm(null)}
							onOpen=${(_event) => panel.hidePopover()}
						/>`}<//
				>`}
				onBack=${(_event) => setForm(null)}
				onClose=${(_event) => panel.hidePopover()}
			>
				<${Show} when=${open}>
					<${For} each=${groups} keyed=${(group) => group.thread}
						>${(group) => {
							const whole = () => unfolded().has(group().thread)
							const shown = () => (whole() ? group().tasks : group().tasks.slice(0, FOLDED))
							const more = () => group().tasks.length - shown().length
							return html`
								<h3 class="task-group">
									<a
										class="thread-link"
										href=${() => hrefOf(group().thread)}
										onClick=${(event) => {
											event.preventDefault()
											panel.hidePopover()
											openThread(group().thread)
										}}
										>${() => titleOf(group().thread)}</a
									>
								</h3>
								<ul class="rows tasks">
									<${For} each=${shown} keyed=${(task) => task.id}
										>${(task) =>
											html`<${TaskLine}
												task=${() => task()}
												path="/api/schedule"
												onEdit=${(_e) => setForm(formFor(task().thread, task()))}
												onOpen=${(_e) => panel.hidePopover()}
											/>`}<//
									>
									<${Show} when=${() => more() > 0}>
										<li class="more">
											<button
												type="button"
												class="row"
												aria-label=${() => `${more()} more in ${titleOf(group().thread)}`}
												onClick=${(_e) => setUnfolded((was) => new Set([...was, group().thread]))}
											>
												${() => `+${more()}`}
											</button>
										</li>
									<//>
								</ul>
							`
						}}<//
					>
					<${Show} when=${() => tasks().length === 0}><p class="mute">Nothing scheduled.</p><//>
				<//>
			<//>
		<//>
	`
}
/** The bot used last, whose home a task from the list runs in unless you choose otherwise */
const lastBot = () =>
	[...bots].sort((a, b) => String(b.answeredAt ?? '').localeCompare(String(a.answeredAt ?? '')))[0]

/** A datetime-local field's value for `ms`, on this device's clock */
const localField = (ms) => {
	const date = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000)
	return date.toISOString().slice(0, 16)
}

/** Tomorrow at 09:00 here */
const tomorrowAtNine = () => {
	const date = new Date()
	date.setDate(date.getDate() + 1)
	date.setHours(9, 0, 0, 0)
	return date.getTime()
}

const destinationOf = (place) => {
	const [kind, name] = place.split(/ (.*)/)
	return {
		bot: kind === 'bot' ? name : undefined,
		thread: kind === 'thread' ? Number(name) : undefined,
	}
}

/** Every so often, in the form's units */
const UNIT_SIZES = { m: 60_000, h: 3_600_000, d: 86_400_000 }
const everyIn = (ms) => {
	for (const unit of ['d', 'h', 'm'])
		if (ms % UNIT_SIZES[unit] === 0) return { count: ms / UNIT_SIZES[unit], unit }
	return { count: Math.round(ms / 60_000), unit: 'm' }
}

/** A run on the timeline: Tue 09:00, the weekday dropped for today */
const runLabel = (ms, timeZone = HERE) => {
	const clock = new Date(ms).toLocaleTimeString([], {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23',
		timeZone,
	})
	const day = (at) =>
		new Date(at).toLocaleDateString('en-GB', {
			weekday: 'short',
			day: 'numeric',
			month: 'numeric',
			timeZone,
		})
	return day(ms) === day(Date.now()) ? clock : `${day(ms).split(' ')[0]} ${clock}`
}

/** Night, when a run is more likely a slip than a wish */
const atNight = (ms, timeZone = HERE) => {
	const hour = Number(
		new Date(ms).toLocaleTimeString('en-GB', {
			hour: '2-digit',
			hourCycle: 'h23',
			timeZone,
		}),
	)
	return hour < 6 || hour >= 23
}

const agentsOf = (thread) => threadOf(thread)?.agents ?? []
/** The key a run asks it by: a bot's name, or `agent` for the thread's own */
const keyOf = (agent) => agent.to?.name ?? 'agent'

/** Defaults come from the house when the form opens, not as the lists change while you edit. */
const formFor = (thread, task = undefined) => {
	const bot = task ? task.bot : (thread === undefined ? lastBot() : homeBot(thread))?.name
	const place =
		bot !== undefined
			? `bot ${bot}`
			: task
				? task.to
					? 'new'
					: `thread ${task.thread}`
				: thread === undefined
					? 'new'
					: `thread ${thread}`
	const when = task?.schedule.when
	return {
		thread,
		task,
		place,
		who: task?.recipients ?? agentsOf(destinationOf(place).thread).map(keyOf),
		runner: when?.runner ?? runners.find((one) => !one.online)?.name ?? runners[0]?.name,
		watched: when?.thread ?? when?.under ?? thread ?? threadRows().open[0]?.id,
	}
}

/**
 * A task's form, new or to edit: its instructions, where it runs (a bot's home, a thread, or a new thread each run with
 * the model you pick), and when, in plain fields: once at a date and time, every so often from an optional start, or at
 * clock times on chosen weekdays. Under them its schedule itself: the last runs, each opening what it posted, and the
 * next five as they'd come, redrawn as you type, then the thread it runs in. From a thread, it runs there; from the
 * list, with the bot used last.
 */
function TaskForm(props) {
	let pickPanel
	const initial = props.form
	const { task } = initial
	const hooks = () => server().modules.includes('hooks')
	const scripts = () => server().modules.includes('script') || Boolean(task?.script)
	/** The quiet or failed run whose script output shows under the timeline */
	const [shown, setShown] = createSignal(null)
	const agentTask = task?.agent !== undefined
	const [place, setPlace] = createSignal(initial.place)
	const [who, setWho] = createSignal(initial.who)
	const labelOf = (agent) => agent.to?.name ?? shortLabel(agent.name)
	const destination = createMemo(() => destinationOf(place()))
	const threadAgents = () => agentsOf(destination().thread)
	const schedule = task?.schedule ?? {}
	const zone = schedule.timeZone ?? HERE
	const [kind, setKind] = createSignal(
		schedule.on !== undefined
			? 'on'
			: schedule.after !== undefined
				? 'after'
				: schedule.when !== undefined
					? keptWhen(schedule.when)
						? 'kept'
						: schedule.when.event
					: schedule.every
						? 'every'
						: schedule.times || !task
							? 'days'
							: 'once',
	)
	const [once, setOnce] = createSignal(
		localField(schedule.at !== undefined && !schedule.every ? schedule.at : tomorrowAtNine()),
	)
	const every = everyIn(schedule.every ?? 3_600_000)
	const [count, setCount] = createSignal(String(every.count))
	const [unit, setUnit] = createSignal(every.unit)
	const [start, setStart] = createSignal(schedule.every ? localField(schedule.at) : '')
	const [days, setDays] = createSignal(schedule.days ?? [0, 1, 2, 3, 4, 5, 6])
	const [times, setTimes] = createSignal(schedule.times ?? ['09:00'])
	const [runner, setRunner] = createSignal(initial.runner)
	const [watched, setWatched] = createSignal(initial.watched)
	/** Whether it waits for an event anywhere in the house, which the form keeps as it is rather than offer a thread */
	const houseWide = () => kind() === 'kept'
	/** Whether it waits for a house event, which runs once unless it ends later */
	const waitsForEvent = () => kind() in HAPPENINGS || kind() === 'kept'
	/** Whether it repeats, so it can end: never, `until` a time, or after `count` runs */
	const repeats = () => ['every', 'days', 'on', ...Object.keys(HAPPENINGS), 'kept'].includes(kind())
	const [ends, setEnds] = createSignal(
		schedule.count !== undefined ? 'count' : schedule.until !== undefined ? 'until' : 'never',
	)
	const [until, setUntil] = createSignal(localField(schedule.until ?? Date.now() + 2 * 3_600_000))
	const [runs, setRuns] = createSignal(String(schedule.count ?? 10))
	const [to, setTo] = createSignal(task?.to ?? null)
	const [saving, setSaving] = createSignal(false)
	const online = () => runners.filter((runner) => runner.online)
	const chosen = () => to() ?? { runner: online()[0]?.name, model: online()[0]?.model }
	/** A few threads to pick from: this one, then the open ones most recently active */
	const threads = () => {
		const rows = threadRows().open.filter((row) => !homeBot(row.id))
		const mine = task && !task.bot && !task.to ? task.thread : initial.thread
		const here = rows.find((row) => row.id === mine)
		return [...(here ? [here] : []), ...rows.filter((row) => row !== here).slice(0, 30)]
	}
	// Both the preview and the request read the same fields. The request writes an interval with its unit.
	const timing = () => {
		if (kind() === 'once') return { at: new Date(once()).getTime() }
		if (kind() === 'every')
			return {
				every: Number(count()) * UNIT_SIZES[unit()],
				...(start() ? { at: new Date(start()).getTime() } : {}),
			}
		return { times: times().filter(Boolean), days: days(), timeZone: zone }
	}
	const endAt = () => new Date(until()).getTime()
	const runCount = () => Number(runs())
	const when = () => {
		const mode = kind()
		const limits =
			ends() === 'until'
				? { until: new Date(endAt()).toISOString() }
				: ends() === 'count'
					? { count: runCount() }
					: {}
		// The event it waits for keeps its scope, under a thread or one thread, as the task had it
		const scope = schedule.when?.under !== undefined ? 'under' : 'thread'
		if (houseWide()) return { when: schedule.when, ...limits }
		if (mode in HAPPENINGS)
			return {
				when: HAPPENINGS[mode].runner
					? { event: mode, runner: runner() }
					: { event: mode, [scope]: Number(watched()) },
				...limits,
			}
		if (mode === 'after') return { after: schedule.after }
		if (mode === 'once') return timing()
		return {
			...(mode === 'on' ? { on: schedule.on ?? 'hook' } : timing()),
			...(mode === 'every' && { every: `${Number(count())}${unit()}` }),
			...limits,
		}
	}
	// What the fields said when the form opened: an edit sends when only if it changed, since the fields can't hold
	// every schedule exactly (90s shows as 2m) and a new when starts the wait and the count over
	const asSet = task && JSON.stringify(untrack(when))
	const retimed = () => !task || JSON.stringify(when()) !== asSet
	const next = createMemo(() => {
		if (!['once', 'every', 'days'].includes(kind())) return []
		const kept = !retimed()
		const schedule = kept ? { ...task.schedule } : timing()
		if (schedule.times && (!schedule.times.length || !schedule.days.length)) return []
		if ('every' in schedule) {
			if (!(schedule.every >= 60_000)) return []
			schedule.at ??= now() + schedule.every
		}
		if (Number.isNaN(schedule.at)) return []
		const end = kept ? (schedule.until ?? Infinity) : ends() === 'until' ? endAt() : Infinity
		const left = kept
			? schedule.count === undefined
				? 5
				: schedule.count - (task.ran ?? 0)
			: ends() === 'count'
				? runCount()
				: 5
		return runsAfter(schedule, now(), Math.max(0, Math.min(5, left))).filter((at) => at <= end)
	})
	const placeLink = createMemo(() => {
		const { bot: name, thread } = destination()
		if (name !== undefined) {
			const bot = bots.find((one) => one.name === name)
			return bot && { thread: bot.home, label: `${name}'s home` }
		}
		if (thread !== undefined) return null
		return task?.to
			? {
					thread: task.thread,
					label: `a new thread each run, under ${titleOf(task.thread)}`,
				}
			: { label: 'a new thread each run' }
	})
	const submit = async (event) => {
		event.preventDefault()
		if (saving()) return
		const fields = new FormData(event.currentTarget)
		const { bot, thread } = destination()
		const instructions = String(fields.get('instructions') ?? '')
		const script = String(fields.get('script') ?? '')
		const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
		// An edit sends only what changed; where it runs stays
		const body = task
			? {
					edit: task.id,
					...(instructions !== task.instructions && { instructions }),
					...(!same(who(), initial.who) && { recipients: who() }),
					...(task.to && !same(chosen(), task.to) && { to: chosen() }),
					...(retimed() && when()),
					...(scripts() && script !== (task.script ?? '') && { script }),
				}
			: {
					key: requestKey(),
					instructions,
					...(bot !== undefined
						? { bot }
						: thread !== undefined
							? { thread, recipients: who() }
							: { to: chosen() }),
					...when(),
					...(scripts() && script && { script }),
				}
		setSaving(true)
		try {
			await api('/api/schedule', body)
			props.onDone()
		} catch (error) {
			report(error)
		} finally {
			setSaving(false)
		}
	}
	const toggleDay = (day) =>
		setDays((list) =>
			list.includes(day) ? list.filter((one) => one !== day) : [...list, day].sort(),
		)
	return html`
		<form class="bot task-form" onSubmit=${submit}>
			<h3>Instructions</h3>
			<textarea
				class="instructions"
				name="instructions"
				rows="4"
				required
				aria-label="Instructions"
				placeholder="What to do each time it runs"
				value=${task?.instructions ?? ''}
			></textarea>
			<h3>When</h3>
			<select
				aria-label="When"
				disabled=${schedule.on !== undefined}
				value=${kind}
				onChange=${(event) => setKind(event.currentTarget.value)}
			>
				<option value="once">Once</option>
				<option value="every">Every so often</option>
				<option value="days">At times of day</option>
				<${Show} when=${() => schedule.after !== undefined}>
					<option value="after">${() => `Once ${titleOf(schedule.after)} is done`}</option>
				<//>
				<${Show} when=${() => (task ? schedule.on !== undefined : hooks())}>
					<option value="on">${`On ${OUTSIDE[schedule.on ?? 'hook']}`}</option>
				<//>
				<${Show} when=${() => schedule.when && keptWhen(schedule.when)}>
					<option value="kept">${() => happening(schedule.when)}</option>
				<//>
				<optgroup label="When something happens">
					<${For} each=${Object.keys(HAPPENINGS)}
						>${(name) => html`<option value=${name}>${HAPPENINGS[name].label}</option>`}<//
					>
				</optgroup>
			</select>
			<${Show} when=${() => HAPPENINGS[kind()]?.runner}>
				<div class="when">
					<span>when</span>
					<select
						aria-label="Runner"
						value=${runner}
						onChange=${(event) => setRunner(event.currentTarget.value)}
					>
						<${For} each=${() => runners}
							>${(one) => html`<option value=${() => one.name}>${() => one.name}</option>`}<//
						>
					</select>
					<span>${() => (kind() === 'online' ? 'comes online' : 'goes offline')}</span>
				</div>
			<//>
			<${Show} when=${() => (kind() === 'failed' || kind() === 'answered') && !houseWide()}>
				<div class="when">
					<span>${schedule.when?.under !== undefined ? 'when anything under' : 'when'}</span>
					<select
						aria-label="Thread"
						value=${watched}
						onChange=${(event) => setWatched(Number(event.currentTarget.value))}
					>
						<${For} each=${threads} keyed=${(row) => row.id}
							>${(row) =>
								html`<option value=${() => row().id}>${() => titleOf(row().id)}</option>`}<//
						>
					</select>
					<span>${() => (kind() === 'failed' ? 'fails' : 'answers')}</span>
				</div>
			<//>
			<${Show} when=${() => kind() === 'once'}>
				<div class="when">
					<input
						type="datetime-local"
						aria-label="Date and time"
						required
						value=${once}
						onInput=${(event) => setOnce(event.currentTarget.value)}
					/>
				</div>
			<//>
			<${Show} when=${() => kind() === 'every'}>
				<div class="when">
					<span>every</span>
					<input
						type="number"
						class="count"
						min="1"
						required
						aria-label="How many"
						value=${count}
						onInput=${(event) => setCount(event.currentTarget.value)}
					/>
					<select
						aria-label="Unit"
						value=${unit}
						onChange=${(event) => setUnit(event.currentTarget.value)}
					>
						<option value="m">minutes</option>
						<option value="h">hours</option>
						<option value="d">days</option>
					</select>
				</div>
				<div class="when">
					<span>from</span>
					<input
						type="datetime-local"
						aria-label="Starting"
						value=${start}
						onInput=${(event) => setStart(event.currentTarget.value)}
					/>
					<${Show} when=${() => !start()}><small>now</small><//>
				</div>
			<//>
			<${Show} when=${() => kind() === 'days'}>
				<div class="when days" role="group" aria-label="Days">
					<${For} each=${[1, 2, 3, 4, 5, 6, 0]}
						>${(day) =>
							html`<button
								type="button"
								class="ghost small"
								aria-pressed=${() => String(days().includes(day))}
								aria-label=${DAY_NAMES[day].slice(0, -1)}
								onClick=${(_event) => toggleDay(day)}
							>
								${DAY_KEYS[day].slice(0, 2).replace(/^./, (first) => first.toUpperCase())}
							</button>`}<//
					>
				</div>
				<div class="when times">
					<${For} each=${() => times().map((_, index) => index)}
						>${(index) =>
							html`<span class="time"
								><input
									type="time"
									required
									aria-label="Time"
									value=${() => times()[index]}
									onInput=${(event) =>
										setTimes((list) =>
											list.map((one, at) => (at === index ? event.currentTarget.value : one)),
										)} /><${Show} when=${() => times().length > 1}
									><button
										type="button"
										class="ghost small"
										aria-label="Remove this time"
										onClick=${(_event) => setTimes((list) => list.filter((_, at) => at !== index))}
									>
										<${Icon} name="close" /></button><//
							></span>`}<//
					>
					<button
						type="button"
						class="ghost small"
						aria-label="Add a time"
						onClick=${(_event) => setTimes((list) => [...list, '17:00'])}
					>
						<${Icon} name="plus" />
					</button>
					<${Show} when=${() => zone !== HERE}><small>${zone}</small><//>
				</div>
			<//>
			<${Show} when=${repeats}>
				<div class="when">
					<span>ends</span>
					<select
						aria-label="Ends"
						value=${ends}
						onChange=${(event) => setEnds(event.currentTarget.value)}
					>
						<option value="never">${() => (waitsForEvent() ? 'after one run' : 'never')}</option>
						<option value="until">at</option>
						<option value="count">after</option>
					</select>
					<${Show} when=${() => ends() === 'until'}>
						<input
							type="datetime-local"
							aria-label="Ends at"
							required
							value=${until}
							onInput=${(event) => setUntil(event.currentTarget.value)}
						/>
					<//>
					<${Show} when=${() => ends() === 'count'}>
						<input
							type="number"
							class="count"
							min="1"
							required
							aria-label="Runs"
							value=${runs}
							onInput=${(event) => setRuns(event.currentTarget.value)}
						/>
						<span>${() => (Number(runs()) === 1 ? 'run' : 'runs')}</span>
					<//>
				</div>
			<//>
			<${Show} when=${() => task?.runs?.length || next().length}>
				<p class="timeline" aria-label="Runs">
					<${For} each=${() => task?.runs ?? []}
						>${(run) =>
							run.skipped
								? html`<s class="ran">${`${runLabel(run.at, zone)} skipped: ${run.skipped}`}</s>`
								: run.quiet || run.failed
									? html`<button
											type="button"
											class=${{ ran: true, quiet: Boolean(run.quiet), failed: Boolean(run.failed) }}
											aria-pressed=${() => String(shown() === run)}
											title=${run.failed ? `Its script failed: ${run.failed}` : 'Its script ran and posted nothing'}
											onClick=${(_event) => setShown((was) => (was === run ? null : run))}
										>
											${`${runLabel(run.at, zone)} ${run.failed ? 'failed' : `quiet${run.quiet > 1 ? ` ×${run.quiet}` : ''}`}`}
										</button>`
									: html`<a
											class="ran"
											href=${hrefOf(run.thread)}
											onClick=${(event) => {
												event.preventDefault()
												props.onOpen?.()
												showMessage(run.thread, run.entry)
											}}
											>${runLabel(run.at, zone)}</a
										>`}<//
					>
					<${Show} when=${() => task?.runs?.length && next().length}
						><span class="now" aria-label="now">|</span><//
					>
					<${For} each=${next}
						>${(at) =>
							html`<span class=${() => ({ next: true, night: atNight(at, zone) })}
								>${() => runLabel(at, zone)}</span
							>`}<//
					>
				</p>
			<//>
			<${Show} when=${shown}>
				<pre class="script-output">
${() =>
	[shown().failed, shown().output || 'It printed nothing.'].filter(Boolean).join(NEWLINE)}</pre>
			<//>
			<${Show} when=${scripts}>
				<details class="script" open=${Boolean(task?.script)}>
					<summary>Script first</summary>
					<textarea
						class="code"
						name="script"
						rows="6"
						spellcheck="false"
						aria-label="Script"
						disabled=${() => place() === 'new' && !agentTask}
						placeholder="Runs before each automatic run, with no model. post(text) posts the instructions, done() ends the task, keep(value) is input.state next time; nothing, and nothing is posted."
						value=${task?.script ?? ''}
					></textarea>
					<small class="mute"
						>${() =>
							place() === 'new' && !agentTask
								? 'A task that starts a new thread each run has no agent to run a script as.'
								: 'It runs as the agent the run asks, on its runner, with its tools.'}</small
					>
				</details>
			<//>
			<h3>Runs in</h3>
			<${Show}
				when=${() => !agentTask}
				fallback=${html`<p class="mute runs-in">
					${`As ${shortLabel(task?.agent ?? '')}'s own message, in `}<a
						class="thread-link"
						href=${hrefOf(task?.thread)}
						onClick=${(event) => {
							event.preventDefault()
							props.onOpen?.()
							openThread(task.thread)
						}}
						>${() => titleOf(task?.thread)}</a
					>
				</p>`}
			>
				<select
					aria-label="Runs in"
					disabled=${Boolean(task)}
					value=${place}
					onChange=${(event) => {
						setPlace(event.currentTarget.value)
						setWho(agentsOf(destinationOf(event.currentTarget.value).thread).map(keyOf))
					}}
				>
					<${Show} when=${() => bots.length}>
						<optgroup label="A bot, in her home">
							<${For} each=${() => bots}
								>${(bot) =>
									html`<option value=${() => `bot ${bot.name}`}>${() => bot.name}</option>`}<//
							>
						</optgroup>
					<//>
					<optgroup label="A thread">
						<${For} each=${threads} keyed=${(row) => row.id}
							>${(row) =>
								html`<option value=${() => `thread ${row().id}`}>
									${() => titleOf(row().id)}
								</option>`}<//
						>
					</optgroup>
					<option value="new">A new thread each run</option>
				</select>
				<${Show} when=${placeLink}
					><p class="mute runs-in">
						<${Show}
							when=${() => placeLink()?.thread !== undefined}
							fallback=${() => placeLink()?.label}
						>
							<a
								class="thread-link"
								href=${() => hrefOf(placeLink().thread)}
								onClick=${(event) => {
									event.preventDefault()
									props.onOpen?.()
									openThread(placeLink().thread)
								}}
								>${() => placeLink().label}</a
							>
						<//>
					</p><//
				>
			<//>
			<${Show} when=${() => threadAgents().length > 1}>
				<h3>To</h3>
				<div class="when recipients" role="group" aria-label="Who it asks">
					<${For} each=${threadAgents}
						>${(agent) =>
							html`<button
								type="button"
								class="ghost small"
								aria-pressed=${() => String(who().includes(keyOf(agent)))}
								onClick=${(_event) =>
									setWho((list) =>
										list.includes(keyOf(agent))
											? list.filter((key) => key !== keyOf(agent))
											: [...list, keyOf(agent)],
									)}
							>
								${() => labelOf(agent)}
							</button>`}<//
					>
				</div>
			<//>
			<${Show} when=${() => place() === 'new' && !agentTask}>
				<h3>Model</h3>
				<${Popover}
					class="model-picker"
					button=${() =>
						html`<button type="button" class="bot-model" aria-haspopup="true">
							${() =>
								chosen().model
									? `${modelWord(chosen().runner, chosen().model)}${chosen().thinking ? `:${thinkingWord(chosen().thinking)}` : ''}@${chosen().runner}`
									: 'Pick a model'}
						</button>`}
					ref=${(el) => (pickPanel = el)}
				>
					<${ModelPicker}
						getTo=${(runner) =>
							chosen().runner === runner.name
								? chosen()
								: { runner: runner.name, model: runner.model }}
						selectedRunner=${() => chosen().runner}
						onChoose=${(next) => {
							setTo(next)
							pickPanel.hidePopover()
						}}
						onConfigure=${(next) => setTo(next)}
						onClose=${(_e) => pickPanel.hidePopover()}
					/>
				<//>
			<//>
			<div class="actions">
				<button type="submit" disabled=${saving} aria-busy=${() => (saving() ? 'true' : undefined)}>
					<${Busy} state=${() => (saving() ? 'busy' : '')}>${task ? 'Save' : 'Schedule'}<//>
				</button>
			</div>
		</form>
	`
}

/** A schedule call's own row in the chat, one plain sentence of what will happen and when, "Arbe will come back once
 * “Deploy” is done"; opened, the note it left itself */
export function ScheduledTaskSet(props) {
	const who = () => shortLabel(props.agent.name)
	const said = () => {
		const { args, result } = props.step
		if (args.cancel !== undefined) {
			const task = `scheduled task ${args.cancel}`
			const text = result?.text ?? ''
			if (/^Too late/.test(text)) return `${who()} tried to cancel ${task}, but it had already run`
			if (/already ended/.test(text))
				return `${who()} tried to cancel ${task}, but it had already ended`
			return `${who()} cancelled ${task}`
		}
		const settled = resolvedOf(result?.text)
		const ends = [
			args.until === undefined ? '' : `until ${settled.until ? dated(settled.until) : args.until}`,
			args.count === undefined
				? ''
				: `stopping after ${args.count === 1 ? 'its first' : args.count} ${args.script ? 'script run' : 'run'}${args.count > 1 ? 's' : ''}`,
		]
		const when = [calledWhen(args, settled), ...ends].filter(Boolean).join(', ')
		return args.script
			? `${who()} will run a script ${when}, and come back only if it finds something`
			: `${who()} will come back ${when}`
	}
	const instructions = () => props.step.args.instructions
	return html`
		<${PlainStep} icon="clock" said=${said}>
			<${Show} when=${instructions}
				><div class="whole"><p>${instructions}</p></div><//
			>
		<//>
	`
}

/** The instants and zone the server settled a schedule call on, read from what the tool answered: `at` the start, `until`
 * the end, `zone` a clock schedule's */
const resolvedOf = (text = '') => {
	const first = text.split(/\r?\n/)[0]
	const iso = (word) => new RegExp(`\\b${word} (\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z)`).exec(first)?.[1]
	return {
		at: iso('at') ?? iso('from'),
		until: iso('until'),
		zone: /at [\d:]+(?: and [\d:]+)* (\S+?)(?:,|\.| until)/.exec(first)?.[1],
	}
}

/** Thu 3 Dec, 09:00 on this page's clock, with the year when it isn't this one */
const dated = (iso) => {
	const at = new Date(iso)
	const day = at.toLocaleDateString('en-GB', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		...(at.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
	})
	return `${day}, ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`
}

/** Days as the schedule tool takes them, mon or 1 or Monday, in a list or a string: Sunday 0, each once, in week order */
const weekdaysOf = (days) => [...new Set(dayNumbers(days))].sort()

/** When a schedule call's task runs, in plain words: in 5m, on Mondays and Fridays at 09:00, every 2h starting Thu 3 Dec, 09:00 */
const calledWhen = (args, settled) => {
	if (args.on !== undefined) return `on ${OUTSIDE[args.on] ?? args.on}`
	if (args.after !== undefined) return `once “${titleOf(args.after)}” is done`
	if (args.when !== undefined) return happening(args.when)
	if (args.times) {
		const days = args.days === undefined ? [] : weekdaysOf(args.days)
		const zone = settled.zone && settled.zone !== HERE ? ` ${settled.zone} time` : ''
		return `${daysText(days)} at ${listed([args.times].flat())}${zone}`
	}
	const start = settled.at ? dated(settled.at) : args.at
	if (args.every)
		return `every ${args.every}${start && (args.at || args.in) ? `, starting ${args.in && !settled.at ? `in ${args.in}` : start}` : ''}`
	return args.at || !settled.at ? (start ? `on ${start}` : `in ${args.in}`) : `in ${args.in}`
}

/** A scheduled task's run, back in the thread: one quiet folded line, read as the note it is, to the agent from itself
 * or from whoever set it; opened, the whole instructions, what an outside event brought and what its script found */
export const ScheduledRun = (props) => {
	const author = () => props.data.author
	const own = () => props.data.conversation !== undefined
	const label = () =>
		own() ? `${shortLabel(author())}'s note to self` : `scheduled by ${shortLabel(author())}`
	return html`
		<${PlainStep}
			icon="clock"
			said=${() => `${label()}: ${firstLine(props.data.body)}`}
			label=${label}
			entry=${() => props.entry}
		>
			<div class="whole">
				<p>${() => props.data.body}</p>
				<${Show} when=${() => props.data.event?.kind}>
					<p class="outside">${() => props.data.event.text}</p>
				<//>
				<${Show} when=${() => props.data.event && !props.data.event.kind}>
					<p class="outside">
						${() =>
							[
								`from ${props.data.event.from}, outside arbe:`,
								...Object.entries(props.data.event.facts ?? {}).map(
									([name, value]) => `${name}: ${value}`,
								),
								...(props.data.event.said === undefined ? [] : [props.data.event.said]),
							].join(NEWLINE)}
					</p>
				<//>
				<${Show} when=${() => props.data.found}>
					<p class="outside">${() => `its script found:${NEWLINE}${props.data.found}`}</p>
				<//>
			</div>
		<//>
	`
}
