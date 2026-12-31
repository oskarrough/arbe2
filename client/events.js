/**
 * The events a scheduled task can wait for, in words, shared by the server and the page.
 *
 * The house's events: what happened in it that anything can react to, a scheduled task, its script, or
 * `arbe events`. Each is a message or a trail step, `{kind, thread, at, entry?, …}`, each message it names as
 * `{id, author, opening}` (core.houseEvent), but for a runner's
 * `online` and `offline`, `{kind, runner, at}`. A kind joins this list only when something real waits for it: tasks
 * and scripts depend on the names. `of` is whose it is, a thread's or a runner's; `does` what that thread or runner
 * did; `short` the word in a timetable's column.
 */
export const EVENTS = {
	failed: { of: 'thread', does: 'fails', short: 'on fail' },
	message: { of: 'thread', does: 'gets a message', short: 'on message' },
	answered: { of: 'thread', does: 'answers', short: 'on answer' },
	created: { of: 'thread', does: 'gets a new thread', short: 'on new' },
	archived: { of: 'thread', does: 'is archived', short: 'on archive' },
	asked: { of: 'thread', does: 'asks a person', short: 'on ask' },
	'question-answered': { of: 'thread', does: 'has a question answered', short: 'on reply' },
	'question-dismissed': { of: 'thread', does: 'has a question dismissed', short: 'on dismissal' },
	'question-withdrawn': { of: 'thread', does: 'has a question withdrawn', short: 'on withdrawal' },
	online: { of: 'runner', does: 'comes online', short: 'online' },
	offline: { of: 'runner', does: 'goes offline', short: 'offline' },
}

/** What a task can run `on` from outside arbe (modules/hooks.js) */
export const OUTSIDE = {
	push: 'each GitHub push',
	ci: 'each failed GitHub CI run',
	hook: 'each call to its hook',
}

/**
 * What a `when` task waits for, in words, with `title` naming a thread: when vps comes online, when Deploy fails, when
 * anything under Deploy answers, when any thread is archived
 */
export const happening = ({ event, thread, under, runner }, title) =>
	`when ${
		runner !== undefined
			? runner
			: thread !== undefined
				? title(thread)
				: under !== undefined
					? `anything under ${title(under)}`
					: 'any thread'
	} ${EVENTS[event]?.does ?? event}`
