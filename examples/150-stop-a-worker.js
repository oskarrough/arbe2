/** An agent can stop its own request, not the next one, a neighbour's or a shared turn. */
import {
	answers,
	api,
	call,
	check,
	conversationOf,
	createThread,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	settled,
	text,
	until,
	view,
} from './lib.js'

await server({ MODULES: '+bots,-auto-title,-director' })
await scriptedRunner('lead', ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say(last.isError ? 'refused' : 'ok')
	const body = text(last)
	const stop = body.match(/stop (\d+)$/)
	if (stop) return call('stop', { run: Number(stop[1]) })
	if (!/delegate|again \d+/.test(body)) return say('received')
	const child = body.match(/again (\d+)/)
	return call('send', {
		...(child ? { thread: Number(child[1]) } : {}),
		to: 'echo/echo@worker',
		body: 'check the labels',
	})
})
const first = Promise.withResolvers()
const second = Promise.withResolvers()
const shared = Promise.withResolvers()
const offlineRetry = Promise.withResolvers()
const replies = [first, second, shared]
let calls = 0
const runner = await scriptedRunner('worker', async () => {
	const reply = replies[calls++]
	return reply ? reply.promise : say('labels checked')
})
const lead = await createThread('lead')
const model = 'echo/echo@lead'
await api('POST', '/api/bots', { name: 'Ada', to: model })
const ask = async (body, to = model) => {
	await sendEntry(lead, body, to)
	return answers(await settled(lead)).at(-1)?.data.body
}
const steps = async () => (await api('GET', `/api/threads/${child}/steps?all`)).json
await ask('delegate')
const child = (await api('GET', '/api/threads')).json.find((row) => row.parent === lead).id
await until(async () => calls === 1)
const run = (await steps()).find((step) => step.kind === 'started').run
check(
	(await ask(`stop ${run}`, 'Ada')) === 'refused' && (await view(child)).busy,
	'another agent in the same thread cannot stop the work',
)
await ask(`again ${child}`)
const follow = await until(
	async () => (await steps()).find((step) => step.kind === 'started' && step.run !== run)?.run,
)
check(
	(await ask(`stop ${run}`)) === 'refused' && (await view(child)).busy,
	'a stop using the first run cannot catch a newer request',
)
check(
	(await ask(`stop ${follow}`)) === 'ok' &&
		(await steps()).some((step) => step.run === follow && step.kind === 'stopped') &&
		(await steps()).some((step) => step.run === run && step.kind === 'stopped') &&
		(await view(child)).entries.some(
			(entry) => entry.data.stopped && entry.data.author === 'echo@lead',
		),
	'the requester can stop its own turn including its queued follow-up',
)
first.resolve(say('too late'))
await settled(child)
await settled(lead)
await ask(`again ${child}`)
await until(async () => calls === 2)
const retry = (await steps()).findLast((step) => step.kind === 'started').run
check(
	retry !== run && (await ask(`stop ${run}`)) === 'refused' && (await view(child)).busy,
	'a stale stop leaves the retry running',
)
const steer = (
	await api('POST', `/api/threads/${child}/entries`, { body: 'also check the size', steer: true })
).json.entry
await until(async () =>
	(await steps()).some((step) => step.entry === steer && step.kind === 'started'),
)
check(
	(await ask(`stop ${retry}`)) === 'refused' && (await view(child)).busy,
	'a queued request from a person is not withdrawn or stranded',
)
second.resolve(call('threads', {}))
await until(async () => calls === 3)
const person = (await steps()).find((step) => step.entry === steer && step.kind === 'started').run
check(
	(await ask(`stop ${person}`)) === 'refused' &&
		(await ask(`stop ${retry}`)) === 'refused' &&
		(await view(child)).busy,
	'neither the person’s run nor a turn shared with it can be stopped',
)
await ask(`again ${child}`)
const mixed = await until(
	async () => (await steps()).find((step) => step.kind === 'started' && step.run > person)?.run,
)
check(
	(await ask(`stop ${mixed}`)) === 'refused' && (await view(child)).busy,
	'sending last gives no control over a turn already shared with a person',
)
shared.resolve(call('threads', {}))
const result = await settled(child)
check(answers(result).at(-1)?.data.body === 'labels checked', 'the worker finished the shared turn')
await settled(lead)
const disconnect = async (runner) => {
	runner.close()
	await until(async () =>
		(await api('GET', '/api/runners')).json.some((row) => row.name === 'worker' && !row.online),
	)
}
const askOffline = async () => {
	await ask(`again ${child}`)
	const sent = (await conversationOf(await view(lead), 'echo@lead')).entries.findLast(
		(entry) => entry.model?.[0]?.toolName === 'send',
	)
	return sent.model[0].details.run
}
await disconnect(runner)
const offline = await askOffline()
check(
	(await ask(`stop ${offline}`)) === 'ok' && !(await view(child)).busy,
	'the send receipt lets the requester stop a run still waiting for its runner',
)
const resumed = await scriptedRunner('worker', ({ messages }) => {
	if (messages.at(-1).role !== 'toolResult')
		return call('send', { thread: lead, body: 'still checking' })
	calls++
	return offlineRetry.promise
})
await ask(`again ${child}`)
await until(async () => calls === 5)
await settled(lead)
const restarted = (await steps()).findLast((step) => step.kind === 'started').run
await disconnect(resumed)
const waiting = await askOffline()
check(
	waiting !== restarted && (await ask(`stop ${waiting}`)) === 'ok' && (await view(child)).busy,
	'stopping an unstarted follow-up leaves the first run alone',
)
check(
	(await ask(`stop ${restarted}`)) === 'ok' && !(await view(child)).busy,
	'the retry can be stopped even after sending progress',
)
offlineRetry.resolve(say('too late'))
done()
