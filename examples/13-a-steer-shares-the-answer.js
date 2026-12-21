/** A steer joins the answer being written, and another thread's post steers like a person's Enter; a stop withdraws the follow-ups queued behind it, and the next input carries them; a message waiting behind a run that fails still gets its answer; a waiting message its author takes back never reaches the agent, and once read it can't be */
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import {
	createThread,
	sendEntry,
	answered,
	answers,
	api,
	brief,
	call,
	check,
	conversationOf,
	done,
	owner,
	quiet,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

await server()
function holdReply() {
	const held = Promise.withResolvers()
	let started = false
	return {
		wait: () => {
			started = true
			return held.promise
		},
		started: () => until(async () => started),
		release: () => held.resolve(undefined),
	}
}

// The trail records admission even while Pi is still busy with the previous input.
const admitted = (thread, entry) =>
	until(async () =>
		(await api('GET', `/api/threads/${thread}/steps?all&message=${entry}`)).json.some(
			(step) => step.kind === 'started',
		),
	)

const firstReply = holdReply()
let seen = []
const bot = await scriptedRunner(
	'bot',
	async (request) => {
		if (request.messages.some((m) => m.role === 'toolResult')) {
			seen = request.messages
				.filter(
					(message) =>
						Array.isArray(message.content) && message.content.some((part) => part.type === 'image'),
				)
				.map((message) => message.role)
			return say('answered both')
		}
		await firstReply.wait()
		return call('threads', { message: first, picture: 1 })
	},
	{ model: { input: ['text', 'image'] } },
)
const to = { runner: 'bot', model: 'echo/echo' }
const id = await createThread('steer')
const first = (
	await api('POST', `/api/threads/${id}/entries`, {
		body: 'first',
		to,
		steer: true,
		images: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
	})
).json.entry
check(await firstReply.started(), 'the agent is answering the first input')
const second = (
	await api('POST', `/api/threads/${id}/entries`, { body: 'second', to, steer: true })
).json.entry
check(await admitted(id, second), 'the steer is admitted while the first answer is held')
firstReply.release()
const v = (await answered(id)) ?? (await view(id))
const inputs = (await conversationOf(v, 'echo/echo@bot')).entries
	.filter((e) => e.kind === 'arbe.delivery')
	.map((e) => text(e.model[0]))
check(inputs.includes('second'), 'Pi placed the steer', JSON.stringify(inputs))
check(answers(v).length === 1, 'both inputs share one answer')
check(
	seen.join() === 'user,toolResult',
	'the steer keeps both the question’s picture and the tool’s picture',
	seen,
)
check(
	JSON.stringify(answers(v)[0]?.data.re) === JSON.stringify([first, second]),
	'the answer says it answers both',
	JSON.stringify(answers(v)[0]?.data.re),
)
const idle = (
	await api('POST', `/api/threads/${id}/entries`, { body: 'idle again', to, steer: true })
).json.entry
const restarted = await answered(id, 2)
check(
	restarted &&
		answers(restarted).length === 2 &&
		JSON.stringify(answers(restarted)[1]?.data.re) === JSON.stringify([idle]),
	'a steer sent while idle starts its own run',
	JSON.stringify(restarted?.entries.map((entry) => entry.data)),
)
check(seen.join() === 'user,toolResult', 'the next turn still sees both pictures', seen)
bot.close()

/** Another thread's agent posts mid-run: its message joins the answer being written, as a person's Enter does */
const busyReply = holdReply()
const dee = await scriptedRunner('dee', async (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	const t = text(last)
	if (last.role === 'toolResult') return say(t.startsWith('Posted') ? '' : 'dee answered both')
	if (t.includes('tell thread'))
		return call('send', { thread: Number(t.match(/thread (\d+)/)[1]), body: 'news' })
	if (t.includes('work')) {
		await busyReply.wait()
		return call('bash', { command: 'true' })
	}
	return say('dee heard')
})
const toDee = { runner: 'dee', model: 'echo/echo' }
const busy = await createThread('busy')
const teller = await createThread('teller')
const work = (await sendEntry(busy, 'work', toDee)).json.entry
check(await busyReply.started(), 'the busy agent is answering')
await sendEntry(teller, `tell thread ${busy}`, toDee)
const news = await until(
	async () => (await view(busy)).entries.find((e) => e.data.from === teller),
	8000,
	10,
)
check(news && (await admitted(busy, news.id)), "the other thread's post is admitted while busy")
busyReply.release()
const told = (await answered(busy)) ?? (await view(busy))
await quiet()
const deeInputs = (await conversationOf(told, 'echo/echo@dee')).entries.filter(
	(entry) => entry.kind === 'arbe.delivery',
)
check(
	Boolean(news) &&
		deeInputs.some((entry) => entry.data.held.includes(news.id)) &&
		answers(told).length === 1 &&
		JSON.stringify(answers(told)[0].data.re) === JSON.stringify([work]),
	"another thread's post joined the answer being written",
	JSON.stringify(told?.entries.map((entry) => entry.data)),
)
check(
	!(await view(teller)).entries.some((entry) => entry.data.from === busy),
	"and since busy isn't teller's child, the answer stays in busy",
	brief(await view(teller)),
)
dee.close()

const workReply = holdReply()
const steerReply = holdReply()
const cy = await scriptedRunner('cy', async (request) => {
	const t = text(request.messages.findLast((m) => m.role === 'user'))
	if (t.includes('again')) return say('cy heard it all')
	if (request.messages.at(-1).role === 'user' && t === 'work') {
		await workReply.wait()
		return call('bash', { command: 'true' })
	}
	if (t === 'steer now') await steerReply.wait()
	return say('cy answered')
})
const toCy = { runner: 'cy', model: 'echo/echo' }
const gap = await createThread('gap')
const cyInputs = async () =>
	(await conversationOf(await view(gap), 'echo/echo@cy')).entries
		?.filter((e) => e.kind === 'arbe.delivery')
		.map((e) => text(e.model[0])) ?? []
await sendEntry(gap, 'work', toCy)
check(await workReply.started(), 'cy is answering work')
const followUp = (await sendEntry(gap, 'and a follow-up', toCy)).json.entry
const steer = (
	await api('POST', `/api/threads/${gap}/entries`, { body: 'steer now', to: toCy, steer: true })
).json.entry
check(await admitted(gap, followUp), 'the follow-up is queued')
check(await admitted(gap, steer), 'the steer is admitted')
workReply.release()
const steered = await steerReply.started()
const stopped = await api('POST', `/api/threads/${gap}/stop`, {})
steerReply.release()
const before = await cyInputs()
check(
	steered &&
		stopped.json.stopped === gap &&
		before.includes('steer now') &&
		!before.some((t) => t.includes('follow-up')),
	'the steer was placed, the follow-up withdrawn',
	JSON.stringify(before),
)
await sendEntry(gap, 'again', toCy)
await answered(gap, 1)
const last = (await cyInputs()).at(-1)
check(
	last === `and a follow-up\n\n<message from="${owner}">\nstopped\n</message>\n\nagain`,
	'the next input carries the withdrawn follow-up, and who stopped it',
	JSON.stringify(last),
)

cy.close()

/** A message that waits behind a run that fails still gets its answer */
const failingReply = holdReply()
const eve = await scriptedRunner('eve', async (request) => {
	if (request.messages.some((m) => m.role === 'user' && text(m).includes('second')))
		return say('answered second')
	await failingReply.wait()
	return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'the model broke' })
})
const toEve = { runner: 'eve', model: 'echo/echo' }
const failing = await createThread('failed run')
await sendEntry(failing, 'first', toEve)
check(await failingReply.started(), 'eve is answering the first input')
const queued = (await sendEntry(failing, 'second', toEve)).json.entry
check(await admitted(failing, queued), 'the second input is queued before the failure')
failingReply.release()
const failed =
	(await until(async () => {
		const v = await view(failing)
		return v.entries.some((e) => e.data.answer) && v.status !== 'working' ? v : null
	})) ?? (await view(failing))
const posts = failed.entries.filter((e) => e.data.author === 'echo@eve').map((e) => e.data.body)
check(
	posts.some((b) => b.startsWith('gave no answer')),
	'the failed run says so',
	JSON.stringify(posts),
)
check(
	posts.includes('answered second'),
	'the queued message gets its own answer',
	JSON.stringify(posts),
)
check(failed.status !== 'working', 'the agent is not left working', failed.status)
eve.close()

/** A message waiting behind a run, taken back by its author, never reaches the agent and leaves the thread */
const waitingReply = holdReply()
const fay = await scriptedRunner('fay', async (request) => {
	if (text(request.messages.at(-1)) === 'work') await waitingReply.wait()
	return say('fay answered')
})
const toFay = { runner: 'fay', model: 'echo/echo' }
const taking = await createThread('take back')
await sendEntry(taking, 'work', toFay)
check(await waitingReply.started(), 'fay is answering work')
const regret = (await sendEntry(taking, 'regret', toFay)).json.entry
const kept = (await sendEntry(taking, 'kept', toFay)).json.entry
check(await admitted(taking, regret), 'the message to take back is queued')
check(await admitted(taking, kept), 'the message to keep is queued behind it')
const notMine = await api('POST', `/api/threads/${taking}/withdraw`, { entry: regret }, 'bo')
check(notMine.status === 400, "someone else can't take it back", JSON.stringify(notMine.json))
const back = await api('POST', `/api/threads/${taking}/withdraw`, { entry: regret })
check(
	back.json.withdrawn === regret,
	'its author takes it back while it waits',
	JSON.stringify(back.json),
)
waitingReply.release()
const after = (await answered(taking, 2)) ?? (await view(taking))
const fayInputs = (await conversationOf(after, 'echo/echo@fay')).entries
	.filter((e) => e.kind === 'arbe.delivery')
	.map((e) => text(e.model[0]))
check(
	!fayInputs.some((t) => t.includes('regret')) && fayInputs.some((t) => t.includes('kept')),
	'the agent never reads it, and reads what came after',
	JSON.stringify(fayInputs),
)
check(
	!after.entries.some((e) => e.id === regret || e.data.body === 'regret'),
	'the thread no longer shows it',
	brief(after),
)
const late = await api('POST', `/api/threads/${taking}/withdraw`, { entry: kept })
check(late.status === 400, 'once read, it stays', JSON.stringify(late.json))
fay.close()

// A steer joins a scheduled run too. A post the agent makes after the steer still belongs to that run.
const source = await createThread('source')
const watcher = await createThread('watcher')
const writing = holdReply()
const watch = await scriptedRunner('watch', async ({ messages }) => {
	const last = messages.at(-1)
	if (last.role === 'user' && text(last).includes('reflect')) {
		await writing.wait()
		return call('bash', { command: 'true' })
	}
	if (last.role === 'user' && text(last) === 'send now')
		return call('send', { thread: source, body: 'from watcher', to: 'nobody' })
	return say('done')
})
await sendEntry(watcher, 'hello', 'echo/echo@watch')
await answered(watcher)
await api('POST', '/api/schedule', {
	thread: watcher,
	instructions: 'reflect',
	when: { event: 'message', thread: source },
	count: 2,
})
await sendEntry(source, 'first', null)
await writing.started()
const redirect = await api('POST', `/api/threads/${watcher}/entries`, {
	body: 'send now',
	steer: true,
	to: 'echo/echo@watch',
})
await admitted(watcher, redirect.json.entry)
writing.release()
const sentBack = await until(async () =>
	(await view(source)).entries.some((entry) => entry.data.body === 'from watcher'),
)
await sendEntry(source, 'second', null)
const runs = await until(async () => {
	const posts = (await view(watcher)).entries.filter((entry) => entry.data.event)
	return posts.length === 2 && posts.map((entry) => entry.data.event.entry.opening)
})
check(
	sentBack && runs?.join() === 'first,second',
	'a steered turn cannot trigger its own message task',
	JSON.stringify({ sentBack, runs }),
)
watch.close()
done()
