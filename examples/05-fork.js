/** Forking at any entry, before an agent's first answer included */
import {
	createThread,
	sendEntry,
	answered,
	answers,
	api,
	brief,
	check,
	conversationOf,
	done,
	kill,
	owner,
	person,
	runner,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

let srv = await server()
let laptop = await runner('laptop')
const echo = { runner: 'laptop', model: 'echo/echo' }

const a = await createThread('source')
await sendEntry(a, 'hello', echo)
await answered(a)
await sendEntry(a, 'second', undefined, 'ana')
const source = await answered(a, 2)
const firstAnswer = answers(source)[0]

const forked = await api('POST', `/api/threads/${a}/fork`, { at: firstAnswer.id })
check(forked.status === 201, 'fork created', JSON.stringify(forked.json))
const f = forked.json.id
let fv = await view(f)
check(fv.title === 'source (fork)', 'fork gets a title', fv.title)
check(
	fv.conversation?.parent?.conversationId === a && fv.conversation.parent.at === firstAnswer.id,
	'Pi records where the fork came from',
	JSON.stringify(fv.conversation),
)
check(fv.parent === null, 'a fork is not a child thread', fv.parent)
check(
	brief(fv) ===
		brief({ entries: source.entries.slice(0, source.entries.indexOf(firstAnswer) + 1) }),
	'fork has the history up to the entry',
	brief(fv),
)
check(
	fv.entries[0]?.data.author === owner && answers(fv)[0]?.data.author === 'echo:off@laptop',
	'inherited messages keep their authors',
	brief(fv),
)
const [sourceAgent] = source.agents
const [forkAgent] = fv.agents
const forkOwn = await conversationOf(fv, 'echo/echo@laptop')
check(
	forkAgent?.name === 'echo:off@laptop' &&
		forkAgent.to?.model === 'echo/echo' &&
		forkAgent.conversation !== sourceAgent.conversation,
	'the fork has its own conversation for the agent',
	JSON.stringify(fv.agents),
)
check(
	forkOwn.conversation?.parent?.conversationId === sourceAgent.conversation &&
		forkOwn.conversation.parent.at === firstAnswer.data.answer.entry,
	'Pi forked it at the answer the agent had given by then',
	JSON.stringify(forkOwn.conversation),
)
check(
	(await api('GET', '/api/threads')).json.some((t) => t.id === f),
	'fork is in the thread list',
)

await sendEntry(f, 'other way', undefined, 'ben')
fv = await answered(f, 2)
const ben = fv?.entries.find((e) => e.data.author === person('ben'))
check(
	Boolean(ben) && answers(fv).at(-1).data.re?.includes(ben.id),
	'fork answers its own message',
	brief(fv),
)
const inputs = (await conversationOf(fv, 'echo/echo@laptop')).entries
	.filter((e) => e.kind === 'arbe.delivery')
	.map((e) => text(e.model[0]))
check(
	JSON.stringify(inputs) ===
		JSON.stringify([
			'hello',
			`[Every message above without a tag is ${owner}'s.]\n\n<message from="${person('ben')}">\nother way\n</message>`,
		]),
	'the forked agent read hello once, then only ben',
	JSON.stringify(inputs),
)
check(
	brief(await view(a)) === brief(source),
	'source unchanged, no report from the fork',
	brief(await view(a)),
)

const f2 = (
	await api('POST', `/api/threads/${f}/fork`, { at: answers(fv).at(-1).id, title: 'deeper' })
).json.id
const f2v = await view(f2)
check(
	f2v.title === 'deeper' &&
		[owner, person('ben')].every((who) => f2v.entries.some((e) => e.data.author === who)),
	'fork of a fork keeps every author',
	brief(f2v),
)

laptop.kill()
await until(() => api('GET', '/api/runners').then((r) => r.json.every((x) => !x.online)))
await sendEntry(a, 'while away', undefined, 'cy')
await until(async () => (await view(a)).status === 'blocked')
const busy = await view(a)
const f3 = (await api('POST', `/api/threads/${a}/fork`, { at: busy.entries.at(-1).id })).json.id
const f3v = await view(f3)
check(
	!['working', 'blocked'].includes(f3v.status) && f3v.agents.every((x) => x.status === 'idle'),
	'fork of a busy thread inherits no run or queue',
	JSON.stringify({ status: f3v.status, agents: f3v.agents }),
)

// Before an agent's first answer: forked while it streams
const bot = await scriptedRunner(
	'bot',
	(request) =>
		say(
			text(request.messages.findLast((m) => m.role === 'user')).includes('@bot')
				? 'another way'
				: 'still thinking '.repeat(500),
		),
	{ tokensPerSecond: 200 },
)
const q = await createThread('first question')
const ask = (await sendEntry(q, 'try this', { runner: 'bot', model: 'echo/echo' })).json.entry
await until(async () =>
	(await api('GET', '/api/runners')).json.some((r) => r.calls.some((c) => c.op === 'stream')),
)
const asking = await view(q)
const early = await view((await api('POST', `/api/threads/${q}/fork`, { at: ask })).json.id)
const earlyHome = (await api('GET', `/api/conversations/${early.agents[0]?.conversation}`)).json
check(
	early.agents.length === 1 &&
		early.agents[0].name === asking.agents[0]?.name &&
		early.agents[0].conversation !== asking.agents[0]?.conversation &&
		!earlyHome.entries?.some((e) => e.kind === 'arbe.delivery'),
	'forked before its first answer, the agent comes along in a conversation of its own that has seen nothing',
	JSON.stringify([early.agents, earlyHome.entries]),
)
await api('POST', `/api/threads/${q}/stop`, {})

await kill(srv)
srv = await server({ MODULES: '+director' })
laptop = await runner('laptop', { wait: false })
const after = await answered(a, 3, 15000)
check(
	Boolean(after?.entries.some((e) => e.data.author === person('cy'))),
	'after restart the source answers its queued message',
	brief(after),
)
const f3after = await view(f3)
check(
	answers(f3after).length === answers(f3v).length && !f3after.entries.some((e) => e.data.error),
	'the fork is left alone',
	brief(f3after),
)
await sendEntry(f2, '@echo/echo@laptop again', undefined, 'di')
const f2after = await answered(f2, 3)
check(
	Boolean(f2after?.entries.find((e) => e.data.author === person('di'))?.data.to),
	'director routes by agents the fork inherited',
	brief(f2after),
)

check(
	(await view(early.id)).agents[0]?.status === 'idle',
	'the agent forked before its answer stays idle after restart',
)
const routed = await api('POST', `/api/threads/${early.id}/entries`, {
	body: '@echo/echo@bot try another way',
})
const settled = await answered(early.id)
const earlyInputs = (
	await conversationOf(settled ?? (await view(early.id)), 'echo/echo@bot')
).entries
	.filter((e) => e.kind === 'arbe.delivery')
	.map((e) => text(e.model[0]))
check(
	routed.json.to?.[0] === 'echo@bot' &&
		JSON.stringify(earlyInputs) === JSON.stringify(['try this\n\n@echo/echo@bot try another way']),
	'the director reaches it, and its first input carries the inherited question exactly once',
	JSON.stringify([routed.json, earlyInputs]),
)

// A message taken back after the fork point is still in the fork, and its agent reads it there
const t = await createThread('taken back')
await sendEntry(t, 'first', echo)
await answered(t)
const remark = (await sendEntry(t, 'a remark', null)).json.entry
await api('POST', `/api/threads/${t}/withdraw`, { entry: remark })
const kept = (await api('POST', `/api/threads/${t}/fork`, { at: remark })).json.id
await sendEntry(kept, 'and then', echo)
const keptInputs = (await conversationOf(await answered(kept, 2), 'echo/echo@laptop')).entries
	.filter((e) => e.kind === 'arbe.delivery')
	.map((e) => text(e.model[0]))
check(
	keptInputs.at(-1)?.includes('a remark'),
	"a message withdrawn after the fork point reaches the fork's agent",
	JSON.stringify(keptInputs),
)

const bad = await api('POST', `/api/threads/${a}/fork`, { at: 999999 })
check(bad.status >= 400, 'fork at an unknown entry fails', JSON.stringify(bad))

bot.close()
done()
