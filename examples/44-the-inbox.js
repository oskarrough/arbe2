/** MODULES=+inbox: what needs you waits in one inbox: each question agents ask, until you answer that one or dismiss it, then failed runs and unread answers where you wrote, which are the thread rows' own */
import WebSocket from 'ws'
import {
	createThread,
	sendEntry,
	answered,
	base,
	api,
	call,
	check,
	done,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'

await server({ MODULES: '+inbox,+bots,+insights,+schedule' })
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	if (last.role === 'toolResult')
		return say(
			last.isError || ['ask_person', 'threads'].includes(last.toolName) ? text(last) : 'asked',
		)
	if (text(last) === 'latest unread') return call('threads', { unread: 'owner', last: 1 })
	if (/fail please\s*$/.test(text(last)))
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'boom' })
	const told = text(last).match(/^tell (\d+)(?: to (\S+))?: (.*)$/m)
	if (told)
		return call('send', {
			thread: Number(told[1]),
			body: told[3],
			...(told[2] ? { to: told[2] } : {}),
		})
	const slept = text(last).match(/^sleep (\d+)\s*$/m)?.[1]
	if (slept) return call('bash', { command: `sleep ${slept}` })
	const why = [...text(last).matchAll(/withdraw: ([^\n<]*)/g)].at(-1)?.[1]
	if (why)
		return call(
			'ask_person',
			/^\d+$/.test(why.trim())
				? { withdraw: 'answered elsewhere', question: Number(why) }
				: { withdraw: why.trim() },
		)
	const asked = text(last).match(/ask: ([^\n]*)\s*$/)?.[1]
	return asked ? call('ask_person', { body: asked }) : say(`got: ${text(last)}`)
})
const post = (id, body) => sendEntry(id, body, 'echo/echo@laptop')
/** Questions only: what this example checks first */
const inbox = async () =>
	(await api('GET', '/api/inbox')).json.filter((item) => item.kind === 'question')
const asks = (items) =>
	items.map((item) => `${item.thread}: ${item.question.data.body}`).join(' | ')
/** A person's answer to one question, which names it */
const answer = (id, item, body) =>
	api('POST', `/api/threads/${id}/entries`, {
		body,
		to: 'echo/echo@laptop',
		re: [item.question.id],
	})
/** Once the thread's agent has answered `sent`, a message's post, and works no more: with a question open, it stays waiting */
const settled = (id, sent) =>
	until(async () => {
		const thread = await view(id)
		return thread.entries.some((entry) => entry.data.answer && entry.id > sent.json.entry) &&
			!thread.busy
			? thread
			: null
	})

const db = await createThread('db')
const ship = await createThread('ship')
await post(db, 'ask: SQLite or Postgres?')
await until(async () => (await inbox()).length === 1)
await post(ship, 'ask: ship it today?')
await until(async () => (await inbox()).length === 2)
await post(db, 'ask: which port?')
let items = await until(async () => ((list) => list.length === 3 && list)(await inbox()))
check(
	asks(items) === `${db}: which port? | ${ship}: ship it today? | ${db}: SQLite or Postgres?` &&
		items.every((item) => item.question.data.waitingOnPerson),
	'each question waits in the inbox, the newest first, two from one thread side by side',
	JSON.stringify(items),
)

await settled(db, await post(db, 'remind me tomorrow'))
items = await inbox()
check(
	asks(items) === `${db}: which port? | ${ship}: ship it today? | ${db}: SQLite or Postgres?` &&
		(await view(db)).status === 'waiting',
	'a plain message in the thread answers no question',
	JSON.stringify(items),
)

const sqlite = items.find((item) => item.question.data.body === 'SQLite or Postgres?')
const sent = await answer(db, sqlite, 'SQLite.')
const read = await settled(db, sent)
items = await inbox()
check(
	sent.status === 201 &&
		asks(items) === `${db}: which port? | ${ship}: ship it today?` &&
		read.status === 'waiting',
	'answering one question by name takes out that one alone, and the thread still waits on the other',
	JSON.stringify([sent.json, items, read.status]),
)
check(
	read.entries
		.findLast((entry) => entry.data.answer)
		?.data.body.includes(`[Answering question ${sqlite.question.id}: "SQLite or Postgres?"]`),
	'the agent that asked reads the answer with the question it answers',
	JSON.stringify(read.entries.at(-1)?.data),
)
const port = items.find((item) => item.question.data.body === 'which port?')
const wrong = await api('POST', `/api/threads/${ship}/entries`, {
	body: '8080',
	to: 'echo/echo@laptop',
	re: [port.question.id],
})
check(
	wrong.status >= 400 && (await inbox()).some((item) => item.question.id === port.question.id),
	"a message can't answer another thread's question",
	JSON.stringify(wrong.json),
)
await answer(db, port, '8080')
await answered(db, 5)

// Only the person's own reply closes a question: not another agent posting into the thread, nor a scheduled task's run
// posted in their name. The trail says nothing was answered until they do
await api('POST', '/api/bots', { name: 'lead', to: 'echo/echo@laptop' })
const review = await createThread('review')
await post(review, 'ask: ship friday?')
const asker = await until(async () => (await inbox()).find((item) => item.thread === review))
const leadHome = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'lead').home
const trailOf = async () =>
	(await api('GET', `/api/threads/${review}/steps?all`)).json.filter(
		(step) => step.kind === 'question-answered',
	)
const stillOpen = async () => {
	const item = (await inbox()).find((item) => item.thread === review)
	const row = (await api('GET', '/api/threads')).json.find((one) => one.id === review)
	return (
		item?.question.id === asker?.question.id &&
		row.status === 'waiting' &&
		(await trailOf()).length === 0
	)
}
await api('POST', '/api/schedule', { thread: review, instructions: 'remind me', in: '1s' })
await until(async () => {
	const { entries, busy } = await view(review)
	const fired = entries.find((entry) => entry.data.scheduledTask)
	return !busy && fired && entries.findLast((entry) => entry.data.answer)?.id > fired.id
})
check(
	await stillOpen(),
	"a scheduled reminder posted in the person's name leaves the question open, and the trail doesn't call it answered",
	JSON.stringify([await inbox(), await trailOf()]),
)
// The lead asks here; the thread's agent answers it with post, which copies its answer into this thread too
await sendEntry(leadHome, `tell ${review}: tell ${leadHome}: Worker report.`, 'lead')
await until(async () => {
	const { entries } = await view(review)
	const asked = entries.find((entry) => entry.data.from === leadHome)
	return asked && entries.some((entry) => entry.data.re?.includes(asked.id) && !entry.data.answer)
})
check(
	await stillOpen(),
	"another agent's post, and the asker's answer to it, leave the question open, and the trail doesn't call it answered",
	JSON.stringify([await inbox(), await trailOf()]),
)
await settled(review, await post(review, 'Friday it is.'))
check(
	await stillOpen(),
	"the person's plain message leaves it open too, and the trail doesn't call it answered",
	JSON.stringify([await inbox(), await trailOf()]),
)
await answer(review, asker, 'Friday it is.')
await until(async () => !(await inbox()).some((item) => item.thread === review))
const closedBy = await until(async () => (await trailOf())[0])
check(
	closedBy.entry === asker.question.id &&
		closedBy.by ===
			(await view(review)).entries.find((entry) => entry.data.re?.includes(asker.question.id))?.data
				.author,
	"the person's answer to it closes it, and the trail says it was them",
	JSON.stringify(closedBy),
)

// Once the answer reached it another way, the agent that asked can take its question back, and no other agent can:
// the thread stops waiting and the inbox lets it go, and the trail says who withdrew it and why, never that it was
// answered. The lead relays both attempts, so no person writes in the thread meanwhile
await api('POST', '/api/bots', { name: 'wick', to: 'echo/echo@laptop' })
const elsewhere = await createThread('elsewhere')
const observer = await createThread('Catch up')
await post(observer, 'Watch for closed questions')
await answered(observer)
for (const [event, thread] of [
	['question-withdrawn', elsewhere],
	['question-dismissed', ship],
]) {
	const watch = await api('POST', `/api/threads/${observer}/schedule`, {
		thread: observer,
		instructions: 'Question closed',
		when: { event, thread },
	})
	check(watch.status === 201, `a task can wait for ${event}`, watch.json)
	if (watch.status !== 201) done()
}
await sendEntry(elsewhere, 'ask: tray menu or window?', 'wick')
const wicks = await until(async () => (await inbox()).find((item) => item.thread === elsewhere))
const stepsOf = async (kind) =>
	(await api('GET', `/api/threads/${elsewhere}/steps?all`)).json.filter(
		(step) => step.kind === kind,
	)
await sendEntry(leadHome, `tell ${elsewhere} to echo/echo@laptop: withdraw: not mine`, 'lead')
const refused = await until(async () =>
	(await view(elsewhere)).entries.find(
		(entry) => entry.data.answer && entry.data.body.includes('Only the agent that asked'),
	),
)
const rowOf = async () =>
	(await api('GET', '/api/threads')).json.find((one) => one.id === elsewhere)
check(
	Boolean(refused) &&
		(await inbox()).some((item) => item.question.id === wicks.question.id) &&
		(await rowOf()).status === 'waiting' &&
		(await stepsOf('question-withdrawn')).length === 0,
	'another agent cannot withdraw a question it did not ask',
	JSON.stringify([refused?.data.body, await inbox(), (await rowOf()).status]),
)
await sendEntry(
	leadHome,
	`tell ${elsewhere} to wick: withdraw: answered in the lead's thread`,
	'lead',
)
const withdrawn = await until(async () => (await stepsOf('question-withdrawn'))[0])
const unasked = (await view(elsewhere)).entries.find((entry) => entry.data.withdraws)
check(
	withdrawn.entry === wicks.question.id &&
		withdrawn.by === wicks.question.data.author &&
		withdrawn.held?.length > 0 &&
		withdrawn.why === "answered in the lead's thread" &&
		unasked?.data.withdraws === wicks.question.id &&
		!(await inbox()).some((item) => item.thread === elsewhere) &&
		(await rowOf()).status !== 'waiting' &&
		(await stepsOf('question-answered')).length === 0,
	'the agent that asked withdraws it: out of the inbox, the thread no longer waits, and the trail says withdrawn by it, not answered',
	JSON.stringify([withdrawn, unasked?.data, await inbox(), (await rowOf()).status]),
)

const shipped = (await inbox()).find((item) => item.thread === ship)
const dismissed = await api('POST', `/api/threads/${ship}/inbox`, {
	dismiss: shipped.question.id,
})
items = await inbox()
const row = (await api('GET', '/api/threads')).json.find((one) => one.id === ship)
check(
	dismissed.status === 201 &&
		dismissed.json.dismissed === shipped.question.id &&
		items.length === 0 &&
		row.status !== 'waiting' &&
		row.dismissed.includes(shipped.question.id),
	'dismissing closes the question without answering it',
	JSON.stringify([dismissed.json, items, row.status, row.dismissed]),
)

check(
	await until(async () => {
		const events = (await view(observer)).entries.map((entry) => entry.data.event).filter(Boolean)
		return (
			events.some(
				(event) => event.kind === 'question-dismissed' && event.entry.id === shipped.question.id,
			) &&
			events.some(
				(event) => event.kind === 'question-withdrawn' && event.entry.id === wicks.question.id,
			)
		)
	}),
	'tasks get the original question on dismissal and withdrawal',
)
const quiet = await view(ship)
const notice = quiet.entries.at(-1).data
const next = await settled(ship, await post(ship, 'what changed?'))
check(
	!quiet.busy &&
		notice.dismisses === shipped.question.id &&
		!notice.re &&
		notice.body.includes(shipped.question.data.body) &&
		next.entries.at(-1).data.body.includes(notice.body) &&
		next.entries.filter((entry) => entry.data.answer).length === 2,
	'dismissal leaves one line naming the question for the next turn without asking for an answer',
	JSON.stringify([notice, next.entries.at(-1).data]),
)

await post(ship, 'ask: tomorrow, then?')
items = await until(async () => ((list) => list.length === 1 && list)(await inbox()))
check(
	asks(items) === `${ship}: tomorrow, then?`,
	"the thread's next question shows",
	JSON.stringify(items),
)
await answer(ship, items[0], 'yes')
await answered(ship, 4)

// An answer from the inbox goes to the agent that asked: the item names its conversation
await api('POST', '/api/bots', { name: 'bot1', to: 'echo/echo@laptop' })
const room = await createThread('room')
await sendEntry(room, 'ask: tabs or spaces?', 'bot1')
items = await until(async () =>
	((list) => list.some((item) => item.thread === room) && list)(await inbox()),
)
const bot1 = (await api('GET', `/api/threads/${room}`)).json.agents.find(
	(one) => one.name === 'bot1',
)
check(
	items.find((item) => item.thread === room)?.asker === bot1?.conversation,
	'a question names the conversation of the agent that asked it, whom an answer goes to',
	JSON.stringify([items, bot1]),
)
await answer(
	room,
	items.find((item) => item.thread === room),
	'tabs',
)
await until(async () => !(await inbox()).some((item) => item.thread === room))

// Dismissing one of two questions leaves the other open; dismissing it again hides nothing more
const late = await createThread('late')
await post(late, 'ask: A?')
const first = await until(async () => (await inbox()).find((item) => item.thread === late))
await post(late, 'ask: B?')
await until(async () => (await inbox()).filter((item) => item.thread === late).length === 2)
const once = await api('POST', `/api/threads/${late}/inbox`, { dismiss: first.question.id })
const again = await api('POST', `/api/threads/${late}/inbox`, { dismiss: first.question.id })
check(
	once.json.dismissed === first.question.id &&
		again.json.dismissed === null &&
		asks((await inbox()).filter((item) => item.thread === late)) === `${late}: B?`,
	'dismissing one question leaves the other, and a question no longer open hides nothing',
	JSON.stringify([once.json, again.json, await inbox()]),
)
const second = (await inbox()).find((item) => item.thread === late)
async function closedQuestion(item, outcome, agent = 'echo/echo@laptop') {
	const id = item.question.id
	const after = await settled(item.thread, await sendEntry(item.thread, `withdraw: ${id}`, agent))
	check(
		after.entries.at(-1).data.body.includes(`already ${outcome}`) &&
			after.entries.filter((entry) => entry.data.withdraws === id).length ===
				(outcome === 'withdrawn' ? 1 : 0),
		`taking back a question already ${outcome} reports that outcome without withdrawing it`,
		after.entries.at(-1).data.body,
	)
}

const mixed = await api('POST', `/api/threads/${late}/entries`, {
	body: 'both',
	re: [second.question.id, first.question.id],
})
check(
	mixed.status === 400 &&
		(await inbox()).some((item) => item.question.id === second.question.id) &&
		(await answer(elsewhere, wicks, 'too late')).status === 400,
	'an answer naming a dismissed or withdrawn question is refused in full',
)
await closedQuestion(first, 'dismissed')
await settled(late, await answer(late, second, 'fine'))
await closedQuestion(second, 'answered')
await closedQuestion(wicks, 'withdrawn', 'wick')

// A fork that inherits a question is in the inbox, and answering it there removes it on the inbox feed
const heard = []
const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
socket.onmessage = ({ data }) => heard.push(JSON.parse(String(data)))
await new Promise((resolve) => (socket.onopen = resolve))
socket.send(JSON.stringify({ sub: 'inbox' }))
await until(async () => heard.some((message) => message.view === 'inbox' && message.reset))
const source = await createThread('source')
await post(source, 'ask: fork me?')
const asked = await until(async () => (await inbox()).find((item) => item.thread === source))
const { json: fork } = await api('POST', `/api/threads/${source}/fork`, { at: asked.question.id })
const forked = await until(async () =>
	heard.some(
		(message) =>
			message.view === 'inbox' &&
			message.put?.some((item) => item.key === `question ${fork.id} ${asked.question.id}`),
	),
)
heard.length = 0
await api('POST', `/api/threads/${fork.id}/entries`, { body: 'no', re: [asked.question.id] })
const told = await until(async () =>
	heard.some(
		(message) =>
			message.view === 'inbox' && message.del?.includes(`question ${fork.id} ${asked.question.id}`),
	),
)
check(
	Boolean(forked && told) && !(await inbox()).some((item) => item.thread === fork.id),
	"answering a fork's inherited question takes it out on the inbox feed",
	JSON.stringify([fork, heard, await inbox()]),
)
const sourceRow = async () =>
	(await api('GET', '/api/threads')).json.find((one) => one.id === source)
await until(async () => (await sourceRow()).status === 'waiting')
const taken = await api('POST', `/api/threads/${fork.id}/withdraw`, {
	entry: (await view(fork.id)).entries.find((entry) => entry.data.re)?.id,
})
check(
	(await inbox()).some((item) => item.thread === source) &&
		(await sourceRow()).status === 'waiting' &&
		taken.status >= 400,
	"the source thread's own question stays open, and an answer can't be taken back",
	JSON.stringify([await inbox(), (await sourceRow()).status, taken.json]),
)
socket.close()

// A fork of a fork inherits the question too, and an answer or a dismissal closes it only in the thread it happened
// in: not in forks cut before it, nor in the thread they were forked from. A fork cut after the answer inherits it closed
const forkAt = async (id) =>
	(await api('POST', `/api/threads/${id}/fork`, { at: asked.question.id })).json.id
const middle = await forkAt(source)
const nested = await forkAt(middle)
const dismissing = await forkAt(nested)
const openIn = async () =>
	new Set(
		(await inbox())
			.filter((item) => item.question.id === asked.question.id)
			.map((item) => item.thread),
	)
const inherited = await until(async () =>
	((open) => [source, middle, nested, dismissing].every((id) => open.has(id)) && open)(
		await openIn(),
	),
)
await api('POST', `/api/threads/${dismissing}/inbox`, { dismiss: asked.question.id })
await api('POST', `/api/threads/${middle}/entries`, { body: 'maybe', re: [asked.question.id] })
const sourceAnswer = await answer(source, asked, 'yes')
const closed = await until(async () =>
	((open) => ![source, middle, dismissing].some((id) => open.has(id)) && open)(await openIn()),
)
const cutAfter = await api('POST', `/api/threads/${source}/fork`, { at: sourceAnswer.json.entry })
const nestedRow = (await api('GET', '/api/threads')).json.find((one) => one.id === nested)
check(
	Boolean(inherited) &&
		closed.has(nested) &&
		nestedRow?.status === 'waiting' &&
		!(await openIn()).has(cutAfter.json.id),
	"a fork's fork inherits the question, and its parent's answer, a sibling's dismissal or its source's later answer leave it open there, while a fork cut after the answer has it closed",
	JSON.stringify([
		[...(await openIn())],
		{ middle, nested, dismissing, cutAfter: cutAfter.json },
		nestedRow?.status,
	]),
)

const noticeId = (await view(dismissing)).entries.find((entry) => entry.data.dismisses)?.id
const afterDismissal = (await api('POST', `/api/threads/${dismissing}/fork`, { at: noticeId })).json
	.id
const beforeDismissal = await forkAt(dismissing)
const later = await post(afterDismissal, 'carry on')
const inheritedDismissal = (
	await api('POST', `/api/threads/${afterDismissal}/fork`, { at: later.json.entry })
).json.id
const open = await openIn()
check(
	!open.has(afterDismissal) && open.has(beforeDismissal) && !open.has(inheritedDismissal),
	'a fork inherits a dismissal only if the notice is in the history it shares',
	JSON.stringify([afterDismissal, ...open]),
)
const branches = [
	source,
	middle,
	nested,
	dismissing,
	cutAfter.json.id,
	afterDismissal,
	beforeDismissal,
	inheritedDismissal,
]
const counts = `select id, open_questions from insights_threads where id in (${branches.join()})`
const stats = `select thread_id, outcome from insights_questions where id = ${asked.question.id}`
const house = async (sql) =>
	(await api('GET', `/api/insights?sql=${encodeURIComponent(sql)}`)).json.rows
const dismissals = await house(
	`select thread_id from arbe_dismissed where message_id = ${asked.question.id} order by thread_id`,
)
check(
	JSON.stringify(dismissals) ===
		JSON.stringify([[dismissing], [afterDismissal], [inheritedDismissal]]),
	'SQL lists the threads where a question was dismissed, including forks that inherited the dismissal',
	JSON.stringify(dismissals),
)
const perThread = await house(counts)
const original = await house(stats)
check(
	perThread?.length === branches.length &&
		perThread.every(([id, count]) => count === Number(open.has(id))) &&
		original?.length === 1 &&
		original[0][0] === source &&
		original[0][1] === 'answered',
	'each thread counts its own open questions as the inbox does, but the house counts the question just once',
	JSON.stringify([perThread, original, [...open]]),
)

// A rebuild gives both requests time to arrive before the read tables say which questions are open.
const compete = (key) =>
	api('POST', `/api/threads/${nested}/entries`, { body: key, key, re: [asked.question.id] })
await api('POST', '/api/read', { rebuild: true })
const replies = await Promise.all([compete('yes'), compete('no')])
const winner = replies.find(({ status }) => status === 201)
const recorded = (await view(nested)).entries.filter((entry) =>
	entry.data.re?.includes(asked.question.id),
)
const replayed = recorded.length && (await compete(recorded[0].data.key))
const closures = async (id) =>
	(await api('GET', `/api/threads/${id}/steps?all`)).json.filter(
		(step) => step.entry === asked.question.id && step.kind.startsWith('question-'),
	)
const events = await closures(nested)
check(
	winner &&
		replies.some(({ status }) => status === 400) &&
		recorded.length === 1 &&
		replayed.json.entry === winner.json.entry &&
		recorded[0].id === winner.json.entry &&
		events.length === 1,
	'only one simultaneous answer reaches the thread and trail, and retrying it returns the same receipt',
	JSON.stringify([replies, recorded, events]),
)

const [reply, dismissal] = await Promise.all([
	answer(beforeDismissal, asked, 'yes'),
	api('POST', `/api/threads/${beforeDismissal}/inbox`, { dismiss: asked.question.id }),
])
const raced = await closures(beforeDismissal)
check(
	raced.length === 1 &&
		(reply.status === 201
			? dismissal.json.dismissed === null && raced[0].kind === 'question-answered'
			: reply.status === 400 &&
				dismissal.json.dismissed === asked.question.id &&
				raced[0].kind === 'question-dismissed'),
	'an answer and a dismissal racing in the same fork close the question only once',
	JSON.stringify([reply, dismissal, raced]),
)

// After the questions come the thread list's own `unread` rows: answers or failures you haven't read, only where you wrote.
// The inbox feed lists questions alone.
const rows = async (reader) => (await api('GET', '/api/threads', undefined, reader)).json
const unreadIn = async (ids, reader) =>
	(await rows(reader))
		.filter((row) => ids.includes(row.id) && row.unread)
		.map((row) => `${row.unread.answers[0].failed ? 'failed' : 'answered'} ${row.id}`)
		.sort()
		.join(' | ')
const answeredHere = await createThread('answered')
const failedHere = await createThread('failed')
const askedHere = await createThread('asked')
await post(answeredHere, 'hello')
await answered(answeredHere)
await post(failedHere, 'fail please')
await until(async () => (await view(failedHere)).status === 'error')
await post(askedHere, 'ask: one more?')
const ids = [answeredHere, failedHere, askedHere]
const want = [`answered ${answeredHere}`, `failed ${failedHere}`].sort().join(' | ')
const listed = await until(async () => (await unreadIn(ids)) === want)
const all = await until(async () =>
	((list) => list.some((item) => item.thread === askedHere) && list)(
		(await api('GET', '/api/inbox')).json,
	),
)
const catchUp = await createThread('catch up')
for (const [index, word] of ['already read', 'first', 'second', 'third', 'fourth'].entries()) {
	await post(catchUp, `${word}\nNot part of the opening.`)
	await answered(catchUp, index + 1)
	if (index === 0) await api('POST', `/api/threads/${catchUp}/read`, {})
}
const catchingUp = (await rows()).find((row) => row.id === catchUp).unread
const { entries: catchUpEntries } = await view(catchUp)
const latestThree = catchUpEntries
	.filter((entry) => entry.data.answer)
	.slice(-3)
	.reverse()
check(
	catchingUp?.more === 1 &&
		catchingUp.answers.length === 3 &&
		catchingUp.answers.every((line, index) => line.id === latestThree[index].id) &&
		catchingUp.answers.map((line) => line.opening).join(' | ') ===
			'got: fourth | got: third | got: second',
	'catching up shows the three newest unread openings at their own message ids and counts only unread answers',
	JSON.stringify(catchingUp),
)
const answeredRow = (await rows()).find((row) => row.id === answeredHere)
check(
	Boolean(listed) &&
		answeredRow.unread.answers[0].opening === 'got: hello' &&
		answeredRow.unread.answers[0].author === 'echo@laptop' &&
		answeredRow.unread.answers[0].id ===
			(await view(answeredHere)).entries.findLast((e) => e.data.answer).id &&
		all.every((item) => item.kind === 'question') &&
		all.some((item) => item.thread === askedHere),
	'a row carries its unread answer or failure, who wrote it and how it starts; the inbox lists questions alone, the thread waiting on one shows no answer',
	JSON.stringify([await unreadIn(ids), answeredRow, all]),
)
const friendThread = await createThread('agents among themselves')
await sendEntry(friendThread, 'hi', 'echo/echo@laptop', 'ida')
await answered(friendThread)
check(
	!(await rows()).find((row) => row.id === friendThread)?.unread,
	"a thread you never wrote in isn't yours to read",
	JSON.stringify((await rows()).find((row) => row.id === friendThread)),
)
await api('POST', `/api/threads/${catchUp}/read`, {}, 'ida')
const digest = await createThread('digest')
await post(digest, 'latest unread')
const latest = (await answered(digest)).entries.at(-1).data.body
check(
	latest.includes('got: fourth') && !latest.includes('got: hello'),
	'an agent can ask for the newest thread with an answer the owner hasn’t read',
	latest,
)
await api('POST', '/api/schedule', {
	thread: digest,
	instructions: 'check unread',
	in: '1s',
	script: `const rows = await tools.threads({ unread: 'owner', all: true })
		post(JSON.stringify(rows.filter(row => ${JSON.stringify([...ids, catchUp, friendThread])}.includes(row.id))))`,
})
const found = await until(async () =>
	(await view(digest)).entries.find((entry) => entry.data.found),
)
const activity = JSON.parse(found?.data.found ?? '[]')
check(
	activity.map((row) => row.id).join() === [catchUp, failedHere, answeredHere].join() &&
		activity[0].unread.more === 1 &&
		activity[1].unread.answers[0].failed &&
		activity[2].unread.answers[0].id === answeredRow.unread.answers[0].id &&
		(await unreadIn(ids)) === want,
	'a script sees the owner’s unread answers and failures, not open questions or another person’s answers, without marking anything read',
	JSON.stringify(activity),
)
const heardRead = []
const readSocket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
readSocket.onmessage = ({ data }) => heardRead.push(JSON.parse(String(data)))
await new Promise((resolve) => (readSocket.onopen = resolve))
readSocket.send(JSON.stringify({ sub: 'threads' }))
await until(async () => heardRead.some((message) => message.view === 'threads' && message.reset))
await api('POST', `/api/threads/${answeredHere}/read`, {})
await api('POST', `/api/threads/${failedHere}/read`, {})
const putUnread = (id) =>
	heardRead.some(
		(message) =>
			message.view === 'threads' &&
			message.put?.some((put) => put.key === id && put.row.unread === null),
	)
const cleared = await until(async () => putUnread(answeredHere) && putUnread(failedHere))
check(
	Boolean(cleared) && (await unreadIn(ids)) === '',
	'reading a thread clears its failure or answer on the threads feed',
	JSON.stringify([await unreadIn(ids), heardRead.slice(-4)]),
)
readSocket.close()

// Work starting on a failed thread clears it at once on the threads feed
const retried = await createThread('retried')
await post(retried, 'fail please')
await until(async () => (await unreadIn([retried])) === `failed ${retried}`)
const heardStart = []
const startSocket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
startSocket.onmessage = ({ data }) => heardStart.push(JSON.parse(String(data)))
await new Promise((resolve) => (startSocket.onopen = resolve))
startSocket.send(JSON.stringify({ sub: 'threads' }))
await until(async () => heardStart.some((message) => message.view === 'threads' && message.reset))
await api('POST', `/api/threads/${retried}/entries`, { body: 'sleep 3', to: 'echo/echo@laptop' })
await until(async () => (await view(retried)).busy)
const toldStart = await until(async () =>
	heardStart.some(
		(message) =>
			message.view === 'threads' &&
			message.put?.some((put) => put.key === retried && put.row.unread === null),
	),
)
const stillBusy = (await view(retried)).busy
check(
	Boolean(toldStart) && stillBusy && (await unreadIn([retried])) === '',
	'a failed thread that starts work again is no longer unread while it runs',
	JSON.stringify([heardStart.slice(-4), stillBusy]),
)
startSocket.close()

// An answer to a person's own message says so, as when they answer a question with one of their own from the inbox, so
// the inbox can keep the conversation near the top; an answer to a scheduled task's run doesn't
const asking = await createThread('asks back')
await post(asking, 'ask: ship the module?')
const shipQuestion = await until(async () => (await inbox()).find((item) => item.thread === asking))
const askedBack = await answer(asking, shipQuestion, 'what does it do?')
const answeredBack = await settled(asking, askedBack)
const reminded = await createThread('reminded')
await post(reminded, 'hello')
await answered(reminded)
await api('POST', `/api/threads/${reminded}/read`, {})
await api('POST', '/api/schedule', { thread: reminded, instructions: 'remind me', in: '1s' })
await until(async () => {
	const { entries, busy } = await view(reminded)
	const fired = entries.find((entry) => entry.data.scheduledTask)
	return !busy && fired && entries.findLast((entry) => entry.data.answer)?.id > fired.id
})
const rowOfUnread = async (id) => (await rows()).find((row) => row.id === id)?.unread
const replied = await rowOfUnread(asking)
const remindedRow = await rowOfUnread(reminded)
check(
	replied?.toPerson === true &&
		replied.answers[0].id === answeredBack.entries.findLast((entry) => entry.data.answer).id &&
		remindedRow?.toPerson === false,
	"an unread answer to the person's own message says so; one to a scheduled task's run doesn't",
	JSON.stringify([replied, remindedRow]),
)

// A failure or answer in a thread you never wrote in is its asker's: no red or blue dot for you, on the thread or on its bot, and no inbox item
await api('POST', '/api/bots', { name: 'wren', to: 'echo/echo@laptop' })
const wrenHome = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'wren').home
const child = (await api('POST', '/api/threads', { title: 'wren asked', parent: wrenHome })).json.id
await sendEntry(child, 'fail please', 'echo/echo@laptop', 'ida')
await until(
	async () => !(await view(child)).busy && (await view(child)).entries.some((e) => e.data.error),
)
const childRow = (await api('GET', '/api/threads')).json.find((row) => row.id === child)
const wren = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'wren')
const idaRow = (await api('GET', '/api/threads', undefined, 'ida')).json.find(
	(row) => row.id === child,
)
check(
	childRow.status !== 'error' &&
		wren.status !== 'error' &&
		!childRow.unread &&
		idaRow?.status === 'error',
	'a failure where you never wrote shows red only to who did: not on your thread row, its bot or your inbox',
	JSON.stringify([childRow.status, wren.status, idaRow?.status]),
)

const chat = (await api('POST', '/api/threads', { title: 'wren chatted', parent: wrenHome })).json
	.id
await sendEntry(chat, 'say hi', 'echo/echo@laptop', 'ida')
await until(
	async () => !(await view(chat)).busy && (await view(chat)).entries.some((e) => e.data.answer),
)
const chatRow = (await api('GET', '/api/threads')).json.find((row) => row.id === chat)
const idaChat = (await api('GET', '/api/threads', undefined, 'ida')).json.find(
	(row) => row.id === chat,
)
check(
	chatRow.status === 'idle' && idaChat?.status === 'done',
	'an answer where you never wrote shows blue only to who did',
	JSON.stringify([chatRow.status, idaChat?.status]),
)
// A question holds 400 characters: one more and the agent hears how to shorten it, and nothing reaches the inbox
const cap = await createThread('cap')
const fits = `Which port? ${'8080 or 9090. '.repeat(40)}`.slice(0, 399) + '?'
await settled(cap, await post(cap, `ask: ${fits}`))
const over = await settled(cap, await post(cap, `ask: ${fits}?`))
const capped = (await inbox()).filter((item) => item.thread === cap)
check(
	capped.length === 1 &&
		capped[0].question.data.body === fits &&
		/Not asked: 401 characters/.test(
			over.entries.findLast((entry) => entry.data.answer)?.data.body ?? '',
		),
	'a question of 400 characters is asked, and one of 401 is refused with how to shorten it',
	JSON.stringify([
		capped.map((item) => item.question.data.body.length),
		over.entries.at(-1)?.data.body,
	]),
)
done()
