/**
 * How a thread's stored messages and turns become the rows on screen: `storedRows` lays them out as they are, then
 * each stage in turn reshapes them. A stage is `{ name, label, about, on, run(rows, ctx) }`; `on` is whether it runs
 * by default. A stage that adds rows sorts them in by `at`, stably, so rows that tie keep the order they came in.
 */
import { homeBot, homeOf, threadOf, titleOf } from './lists.js'
import { askedThread, lastingOf } from './components/run.js'
import { breakOf } from './time.js'
import { isReply } from './reply.js'
import { questionName } from './markdown.js'

const byAt = (one, other) => one.at - other.at

/** The answers that came back to a send and show inside its row */
const answersInSends = (rows) =>
	new Set(rows.filter((row) => row.ask && row.answer).map((row) => row.answer.id))

/** Every message and every turn as stored, among the messages on screen, in order */
export function storedRows(ctx) {
	const { messages: all, agents, doing } = ctx
	ctx.turns = agents.flatMap((agent) => {
		const live = doing?.[agent.conversation]
		const turns = ctx.turnsOf(agent.conversation).map((turn) => ({
			key: turn.key,
			agent,
			turn,
			at: turn.after + 0.5,
			time: turn.start,
			live: !!live?.run && live.delivery?.id === turn.delivery,
			name: agent.name,
		}))
		// Asked while its runner is offline, before any delivery
		if (agent.status === 'offline' && !live?.run)
			turns.push({
				key: `${agent.conversation}:waiting`,
				agent,
				at: (all.at(-1)?.id ?? 0) + 0.5,
				live: true,
				name: agent.name,
			})
		return turns
	})
	// Your message sent while an agent works waits for it to pick it up, and until then you can take it back
	const working = agents.some((agent) => doing?.[agent.conversation]?.run)
	const handedUpTo = Math.max(
		-1,
		...agents.flatMap((agent) => [
			...(ctx.turnsOf(agent.conversation).at(-1)?.held ?? []),
			...(doing?.[agent.conversation]?.delivery?.held ?? []),
		]),
	)
	const said = all.map((entry) => ({
		key: entry.sentAt != null ? `local:${entry.sentAt}` : entry.id,
		entry,
		at: entry.id,
		time: ctx.timeOf(entry),
		voice: entry.voice,
		author: entry.data.author,
		name: entry.voice === 'said' ? entry.data.author : undefined,
		to: entry.to,
		otherAuthor: entry.otherAuthor,
		otherHome:
			entry.otherAuthor === undefined
				? undefined
				: (homeOf(entry.data) ?? homeBot(entry.otherThread)?.home),
		incoming: undefined,
		otherThread: entry.otherThread,
		otherLabel: entry.otherLabel,
		clamp: entry.clamp,
		failed: entry.failed,
		picked: entry.picked,
		pickedNobody: entry.pickedNobody,
		forks: ctx.forks.get(`${ctx.id} ${entry.id}`),
		waiting: working && !entry.sending && entry.id > handedUpTo && entry.voice === 'mine',
		answering: undefined,
	}))
	return [...said.filter(ctx.inPage), ...ctx.turns.filter(ctx.inPage)].sort(byAt)
}

/** A message its author took back before an agent picked it up keeps only an empty shell in the log; it leaves no row */
const takenBack = {
	name: 'takenBack',
	label: 'Taken-back message hidden',
	always: true,
	run: (rows) => rows.filter((row) => !row.entry?.data.withdrawn),
}

/** A turn that only answered is its answer */
const answeredTurns = {
	name: 'answered',
	label: 'Turn that only answered hidden',
	always: true,
	run: (rows) =>
		rows.filter(
			(row) => row.live || !row.turn || row.turn.steps.some((step) => step.label !== 'handed'),
		),
}

/** What a turn changed beyond itself, each on its own row after it: an ask, with its answer, or a bot rewriting itself */
const lasting = {
	name: 'lasting',
	label: 'Highlight tool calls that change something',
	about:
		'A tool call that leaves something behind (a send to another thread, an HTML page, a schedule, canvas, notes or bot edit) also gets a row of its own. A send’s row holds the answer that came back, so the answer shows once. The raw call stays in its turn.',
	on: true,
	run(rows, ctx) {
		const added = ctx.turns
			.filter((row) => row.turn)
			.flatMap((row) =>
				lastingOf(row.turn.steps).map((step, index) => {
					const at = row.at + (index + 1) / 1000
					const time = step.result.time
					const otherThread = askedThread(step)
					if (!otherThread)
						return {
							key: `${row.key}:${step.name}:${step.key}`,
							[{
								canvas_act: 'drew',
								html_render: 'rendered',
								place: 'placement',
								notes: 'noted',
								schedule: 'scheduled',
							}[step.name] ?? 'changed']: step,
							agent: row.agent,
							at,
							time,
						}
					const answer = ctx.answerOf(otherThread, step.result.at)
					const otherAuthor =
						answer?.data.author ??
						homeBot(otherThread)?.name ??
						threadOf(otherThread)?.agents?.[0]?.name ??
						step.args.to ??
						''
					const otherHome = answer
						? homeOf(answer.data)
						: (homeBot(otherThread)?.home ?? threadOf(otherThread)?.agents?.[0]?.to?.home)
					// Answered, it sits where the answer came in, so what its agent says next follows it
					return {
						key: `${row.key}:ask:${step.key}`,
						ask: step,
						agent: row.agent,
						answer,
						at: answer ? answer.id : at,
						time,
						voice: 'sent',
						otherAuthor,
						otherHome,
						otherThread,
						otherLabel: titleOf(otherThread),
					}
				}),
			)
			.filter(ctx.inPage)
		return [...rows, ...added].sort(byAt)
	},
}

/** Asks to one thread that one answer settled are one row, at the first ask, holding every ask in order */
const mergeAsks = {
	name: 'merge',
	label: 'Sends one answer settled, one row',
	always: true,
	run(rows) {
		const first = new Map()
		return rows.filter((row) => {
			if (!row.ask || !row.answer) return true
			const kept = first.get(row.answer.id)
			if (!kept) {
				first.set(row.answer.id, row)
				return true
			}
			;(kept.asks ??= [kept.ask]).push(row.ask)
			return false
		})
	},
}

/** An answer with an exchange row does not need a separate message */
const answerInExchange = {
	name: 'answer',
	label: 'Answer inside its send',
	always: true,
	run(rows) {
		const answers = answersInSends(rows)
		return rows.filter((row) => !(row.entry && answers.has(row.entry.id)))
	},
}

/** A reply sent to another thread holds the question it answers, which then has no row of its own */
const replies = {
	name: 'replies',
	label: 'Replies inside their question',
	about:
		'A message sent here from another thread and the reply sent back show as one row, where the reply went.',
	on: true,
	run(rows, ctx) {
		// From every message loaded, so a reply on screen finds its question above the page too
		const inExchange = answersInSends(rows)
		const received = new Map(
			ctx.messages
				.filter(
					(entry) =>
						entry.voice === 'received' &&
						!entry.data.withdrawn &&
						entry.data.withdraws === undefined &&
						!inExchange.has(entry.id),
				)
				.map((entry) => [entry.id, entry]),
		)
		const paired = new Set()
		for (const row of rows) {
			if (row.voice !== 'sent' || !row.entry) continue
			const incoming = []
			for (const id of row.entry.data.re ?? []) {
				const question = received.get(id)
				if (!question || question.otherThread !== row.entry.otherThread || paired.has(id)) continue
				paired.add(id)
				incoming.push(question)
			}
			if (!incoming.length) continue
			row.incoming = incoming
			if (row.otherAuthor !== undefined)
				row.otherHome = homeOf(incoming[0].data) ?? homeBot(row.otherThread)?.home
		}
		return paired.size ? rows.filter((row) => !(row.entry && paired.has(row.entry.id))) : rows
	},
}

/**
 * In a bot's home, a question another thread asked it and its answer, one row: where the question came in, then where
 * the answer went out. In a task's thread, each run's instructions and their answer, in the thread the run started.
 */
const askedHere = {
	name: 'asked',
	label: 'Questions from other threads',
	about:
		'In a bot’s home, each thread that sent the bot something shows as one row: the message and the bot’s answer. A scheduled task’s thread shows each run that way.',
	on: true,
	run(rows, ctx) {
		const added = [
			...ctx.askedHere
				.filter((other) => ctx.questions[other.id])
				.map((other) => {
					const { question, answer } = ctx.questions[other.id]
					return {
						key: `asked:${other.id}`,
						asked: other.id,
						question,
						answer,
						at: answer?.id ?? question.id,
						time: ctx.timeOf(question),
						voice: 'received',
						otherAuthor: question.data.author,
						otherHome: homeOf(question.data),
						otherThread: other.id,
						otherLabel: other.title,
					}
				}),
			...ctx.runs.map(({ thread, question, answer }) => ({
				key: `ran:${thread}`,
				asked: thread,
				ran: true,
				question,
				answer: answer ?? undefined,
				at: answer?.id ?? question.id,
				time: ctx.timeOf(question),
				voice: 'received',
				otherAuthor: answer?.data.author ?? threadOf(thread)?.agents[0]?.name,
				otherHome: homeOf(answer?.data),
				otherThread: thread,
				otherLabel: titleOf(thread),
			})),
		].filter(ctx.inPage)
		return added.length ? [...rows, ...added].sort(byAt) : rows
	},
}

/**
 * An agent's question for a person: open until a person answers it by name or it's dismissed, as the inbox has it;
 * else answered by whoever answered it first, or withdrawn by its asker, whose message says why
 */
const inbox = {
	name: 'inbox',
	label: 'Inbox questions marked',
	about:
		'A question an agent left in your Inbox shows whether it’s open, answered or withdrawn, and your reply says which question it answers.',
	on: true,
	run(rows, ctx) {
		rows = rows.filter((row) => row.entry?.data.withdraws === undefined)
		const answeredBy = new Map()
		const withdrawnFor = new Map()
		for (const entry of ctx.messages)
			if (entry.data.withdraws !== undefined)
				withdrawnFor.set(entry.data.withdraws, entry.data.body)
			else if (isReply(entry.data))
				for (const asked of entry.data.re ?? [])
					if (!answeredBy.has(asked)) answeredBy.set(asked, entry.data.author)
		const dismissed = new Set(ctx.dismissed)
		const asks = new Map()
		const named = new Map()
		for (const entry of ctx.messages) {
			if (entry.data.waitingOnPerson !== true) continue
			named.set(entry.id, questionName(entry.data.body))
			const by = answeredBy.get(entry.id)
			asks.set(
				entry.id,
				withdrawnFor.has(entry.id)
					? { asks: 'withdrawn', withdrawnFor: withdrawnFor.get(entry.id) }
					: by
						? { asks: 'answered', answeredBy: by }
						: { asks: dismissed.has(entry.id) ? 'asked' : 'open' },
			)
		}
		for (const row of rows) {
			if (!row.entry) continue
			const asked = asks.get(row.entry.id)
			if (asked) Object.assign(row, asked)
			// A person's answer names the questions it answers
			if (isReply(row.entry.data))
				row.answering = (row.entry.data.re ?? []).map((id) => named.get(id)).filter(Boolean)
		}
		return rows
	},
}

/** One cut line, the newest compaction's; what the agent reads as lines folds into them, unless opened from it */
const cut = {
	name: 'cut',
	label: 'Memory cut',
	about:
		'Where the agent’s memory was compacted, a line marks it, and everything above folds into the summary the agent reads now.',
	on: true,
	run(rows, ctx) {
		const newest = ctx.cut
		if (!newest) return rows
		const folded = ctx.unfolded ? null : newest
		const kept = folded ? rows.filter((row) => !(row.at < folded.at)) : rows
		const lines = folded ? folded.lines.map((line) => ({ ...line, line: true })) : []
		return [...kept, ...lines, newest].sort(byAt)
	},
}

/** A plain turn keeps its own disclosure. A stretch of housekeeping gets one above its original rows. */
function activityRow(activity) {
	const first = activity[0]
	if (activity.length === 1 && first.turn) return first
	return {
		key: `activity:${first.key}`,
		at: first.at,
		time: first.time,
		agent: activity.every((row) => row.agent === first.agent) ? first.agent : undefined,
		activity,
	}
}

/** Fold adjacent housekeeping without moving it past a message or hiding a running turn */
const housekeeping = {
	name: 'housekeeping',
	label: 'Work in one line',
	about:
		'Steps, thoughts, canvas edits and self edits in a row become one line, like “3 steps, 1 canvas edit · 8s”.',
	on: true,
	run(rows) {
		const out = []
		let activity = []
		for (const row of rows) {
			if (row.drew || row.changed || (row.turn && !row.live)) activity.push(row)
			else {
				if (activity.length) out.push(activityRow(activity))
				activity = []
				out.push(row)
			}
		}
		if (activity.length) out.push(activityRow(activity))
		return out
	},
}

/** Local day and hour breaks between messages */
const breaks = {
	name: 'breaks',
	label: 'Day break',
	always: true,
	run(rows) {
		let before
		for (const row of rows) {
			if (!row.entry) continue
			row.break = breakOf(before?.time, row.time)
			before = row
		}
		return rows
	},
}

/** Who wrote it, said once: a name heads a run by one author, hoisted with its break onto the agent turn right above */
const names = {
	name: 'names',
	label: 'Name when the author changes',
	about:
		'A message’s author shows only when it differs from the one above, or after a day break. With only you and one other, no names at all.',
	on: true,
	run(rows, ctx) {
		// With one voice besides yours, every unnamed row is theirs, so no name is needed at all. A bot alone beside a
		// thread agent that hasn't spoken is still named, so it doesn't read as the agent
		const voices = new Set()
		for (const row of rows) {
			if (row.voice === 'said' && row.author) voices.add(row.author)
			if ((row.turn || row.live) && row.agent?.name) voices.add(row.agent.name)
		}
		const bots = new Set(ctx.agents.filter((agent) => agent.to?.name).map((agent) => agent.name))
		const quiet = ctx.agents.some((agent) => !agent.to?.name)
		const alone = voices.size <= 1 && !(quiet && [...voices].some((voice) => bots.has(voice)))
		let lastAuthor
		for (const [index, row] of rows.entries()) {
			if (row.entry) {
				const named = row.voice === 'said' && row.author
				row.name =
					named && (row.to || (!alone && (row.author !== lastAuthor || row.break)))
						? row.author
						: undefined
				const prev = rows[index - 1]
				if (
					(prev?.turn || prev?.live || prev?.activity) &&
					prev.agent &&
					prev.agent.name === row.author
				) {
					if (row.break) [prev.break, row.break] = [row.break, undefined]
					if (row.name) [prev.name, row.name] = [row.name, undefined]
				}
				lastAuthor = ['sent', 'received', 'run'].includes(row.voice)
					? undefined
					: row.voice === 'mine'
						? lastAuthor
						: row.author
			} else if (row.turn || row.live || row.activity) {
				const next = rows[index + 1]
				if (!(next?.entry && next.author === row.agent?.name)) {
					if (!alone && row.agent?.name && row.agent.name !== lastAuthor) row.name = row.agent.name
					else delete row.name
					if (row.agent?.name) lastAuthor = row.agent.name
				} else delete row.name
			}
		}
		return rows
	},
}

/** Today's view, in the order the stages run */
export const STAGES = [
	takenBack,
	answeredTurns,
	lasting,
	mergeAsks,
	answerInExchange,
	replies,
	askedHere,
	inbox,
	cut,
	housekeeping,
	breaks,
	names,
]

/** Keep previews from tool calls, but only count the conversation for dates and names. */
export const MESSAGE_STAGES = [
	takenBack,
	lasting,
	inbox,
	{
		run: (rows) =>
			rows.filter(
				(row) =>
					row.rendered ||
					row.placement ||
					row.voice === 'mine' ||
					row.voice === 'said' ||
					row.asks ||
					row.failed,
			),
	},
	breaks,
	names,
]

/** The rows through every stage that's on, in order */
export function runStages(rows, ctx, stages, on = (_stage) => true) {
	for (const stage of stages) if (on(stage)) rows = stage.run(rows, ctx)
	return rows
}
