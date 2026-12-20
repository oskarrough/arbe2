/**
 * House events: a lead's scheduled task runs when a run fails in any thread under it, with the event beside its
 * instructions, and keeps listening with `count`; never on what its own run did. Waiting anywhere in the house needs a
 * script. `arbe events N --under --json` prints each event in that branch as it happens.
 */
import { spawn } from 'node:child_process'
import { fauxAssistantMessage } from '@earendil-works/pi-ai'
import {
	api,
	answered,
	base,
	call,
	check,
	createThread,
	done,
	kill,
	sendEntry,
	repo,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

const env = { MODULES: '+schedule' }
const house = await server(env)
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	const first = text(request.messages.findLast((m) => m.role === 'user'))
	// The turn that sets a task for `asked` then asks a person itself, which mustn't run it
	if (last.role === 'toolResult' && last.toolName === 'schedule' && /^watch-and-ask/m.test(first))
		return call('ask_person', { body: 'Pick a name\nWhich one?' })
	if (last.role === 'toolResult') return say(last.isError ? `refused: ${text(last)}` : 'set')
	const said = text(last)
	// Run by a thread being made, its run makes one more, which mustn't run it again
	if (/<event kind="created">/.test(said))
		return call('send', { title: 'spawned', body: 'hello', to: 'echo/echo@laptop' })
	if (said.endsWith('ask worker')) return call('send', { title: 'helper', body: 'hello', to })
	if (/^break/m.test(said))
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'the build broke' })
	const watch = said.match(/^watch(?:-and-ask)? (.+)$/m)
	if (watch)
		return call('schedule', { instructions: 'look at the failure', ...JSON.parse(watch[1]) })
	return say(`heard: ${said.slice(0, 400)}`)
})
const to = 'echo/echo@laptop'
const lead = await createThread('lead')
const child = (await api('POST', '/api/threads', { title: 'worker', parent: lead })).json.id

function follow(thread, ...flags) {
	const stream = spawn(
		process.execPath,
		['bin.js', '--server', base, 'events', String(thread), '--json', ...flags],
		{ cwd: repo },
	)
	let printed = ''
	stream.stdout.on('data', (chunk) => (printed += chunk))
	return async () => {
		const lines = await until(async () => {
			const events = printed
				.split('\n')
				.slice(0, -1)
				.map((line) => JSON.parse(line))
			return events.some((event) => event.kind === 'archived') && events
		}, 8000)
		stream.kill()
		return lines
	}
}
const branch = follow(lead, '--under')
const worker = follow(child)
// Subscribed once the feed has answered it; a moment is enough on a scratch house
await new Promise((resolve) => setTimeout(resolve, 1500))
await createThread('outside the branch')

await sendEntry(
	lead,
	`watch ${JSON.stringify({ when: { event: 'failed', under: lead }, count: 2 })}`,
	to,
)
const set = (await answered(lead)).entries.at(-1).data.body
check(set === 'set', 'a lead schedules a task for when a run fails anywhere under it', set)

await sendEntry(lead, `watch ${JSON.stringify({ when: { event: 'failed' } })}`, to)
const refused = (await answered(lead, 2)).entries.at(-1).data.body
check(
	refused.startsWith('refused') && refused.includes('needs a script'),
	'waiting for an event anywhere in the house without a script is refused',
	refused,
)

await sendEntry(child, 'break it', to)
const ran = await until(async () =>
	(await view(lead)).entries.find((entry) => entry.data.scheduledTask && entry.data.event),
)
check(
	ran?.data.event.kind === 'failed' &&
		ran.data.event.thread === child &&
		ran.data.event.text.includes('the build broke'),
	"the task runs in the lead's thread with the failure beside its instructions",
	JSON.stringify(ran?.data),
)
const heard = await until(async () =>
	(await view(lead)).entries.find((entry) => entry.id > ran.id && entry.data.answer),
)
check(
	heard?.data.body.includes('<event kind="failed">') && heard.data.body.includes('the build broke'),
	'its agent reads the event, marked as one',
	heard?.data.body.slice(0, 400),
)

await api('POST', `/api/threads/${child}/archive`, { archived: true })
const [lines, childEvents] = await Promise.all([branch(), worker()])
check(
	childEvents && childEvents.every((event) => event.thread === child),
	'arbe events THREAD follows only that thread',
	JSON.stringify(childEvents),
)
check(
	lines &&
		lines.some((event) => event.kind === 'failed' && event.thread === child) &&
		lines.some((event) => event.kind === 'archived' && event.thread === child) &&
		lines.every((event) => event.thread === lead || event.thread === child),
	'arbe events THREAD --under prints each event in the branch as it happens, one JSON object a line',
	JSON.stringify(lines).slice(0, 600),
)
const failure = lines && lines.find((event) => event.kind === 'failed' && event.thread === child)
check(
	failure?.held?.[0]?.opening === 'break it' &&
		failure.entry?.opening === 'break it' &&
		typeof failure.entry.id === 'number' &&
		'author' in failure.entry,
	'each message an event names comes as {id, author, opening}',
	JSON.stringify(failure),
)
const posts = lines.filter((event) => event.kind === 'message')
const expected = (await view(lead)).entries.filter((entry) => !entry.data.scheduledTask)
check(
	JSON.stringify(posts.filter((event) => event.thread === lead).map((event) => event.entry.id)) ===
		JSON.stringify(expected.map((entry) => entry.id)) &&
		posts.some((event) => event.thread === child && event.entry.opening === 'break it'),
	'the feed has each post once, including answers but not scheduled instructions',
	JSON.stringify(posts),
)

const tasks = (await api('GET', `/api/threads/${lead}/schedule`)).json
check(
	tasks.length === 1 && tasks[0].ran === 1,
	'with count, it keeps listening after its first run',
	JSON.stringify(tasks),
)

// Its own answer is an `answered` under the lead too, and must not run it again
const other = await createThread('second lead')
await sendEntry(
	other,
	`watch ${JSON.stringify({ when: { event: 'answered', under: other }, count: 5 })}`,
	to,
)
await answered(other)
const helper = (await api('POST', '/api/threads', { title: 'helper', parent: other })).json.id
await sendEntry(helper, 'hello', to)
await until(async () =>
	(await view(other)).entries.some((entry) => entry.data.scheduledTask && entry.data.event),
)
await answered(other, 2)
await new Promise((resolve) => setTimeout(resolve, 2000))
const own = (await api('GET', `/api/threads/${other}/schedule`)).json
check(own[0]?.ran === 1, "a task never runs on its own run's answer", JSON.stringify(own))

const heardAnswer = (await view(other)).entries.find(
	(entry) => entry.data.answer && entry.data.body.includes('<event kind="answered">'),
)
check(
	/<event kind="answered">thread \d+: .*answered: .+: heard: hello<\/event>/.test(
		heardAnswer?.data.body ?? '',
	),
	'the agent reads who answered and how the answer opens, not just that it did',
	heardAnswer?.data.body.slice(0, 400),
)

// Two threads archived at once each run the task: neither event falls on a key the other took
const burst = await createThread('burst lead')
await sendEntry(
	burst,
	`watch ${JSON.stringify({ when: { event: 'archived', under: burst }, count: 5 })}`,
	to,
)
await answered(burst)
const kids = []
for (const title of ['one', 'two', 'three'])
	kids.push((await api('POST', '/api/threads', { title, parent: burst })).json.id)
await Promise.all(
	kids.slice(0, 2).map((kid) => api('POST', `/api/threads/${kid}/archive`, { archived: true })),
)
const both = await until(async () => {
	const [task] = (await api('GET', `/api/threads/${burst}/schedule`)).json
	return task?.ran === 2 && task
}, 15000)
check(Boolean(both), 'two events at once each run the task once', JSON.stringify(both))

// Paused, it hears nothing; resumed, it waits for the next one
const [held] = (await api('GET', `/api/threads/${burst}/schedule`)).json
await api('POST', `/api/threads/${burst}/schedule`, {
	edit: held.id,
	when: { event: 'failed', under: burst },
	count: 5,
})
await new Promise((resolve) => setTimeout(resolve, 500))
await api('POST', `/api/threads/${burst}/schedule`, { pause: held.id })
const paused = await until(async () => {
	const [task] = (await api('GET', `/api/threads/${burst}/schedule`)).json
	return task?.paused && task
})
await sendEntry(kids[2], 'break it', to)
const broke = await until(async () =>
	(await view(kids[2])).entries.some((entry) => entry.data.error),
)
await api('POST', `/api/threads/${burst}/schedule`, { resume: held.id })
await new Promise((resolve) => setTimeout(resolve, 2000))
const [after] = (await api('GET', `/api/threads/${burst}/schedule`)).json
check(
	Boolean(paused) && broke && !after?.ran && !after?.paused,
	'an event while it was paused never runs it',
	JSON.stringify({ paused: Boolean(paused), broke, after }),
)

const asker = await createThread('asker')
await sendEntry(
	asker,
	`watch-and-ask ${JSON.stringify({ when: { event: 'asked', under: asker }, count: 3 })}`,
	to,
)
await answered(asker)
await new Promise((resolve) => setTimeout(resolve, 2000))
const quiet = (await api('GET', `/api/threads/${asker}/schedule`)).json
check(
	quiet[0] &&
		!quiet[0].ran &&
		!(await view(asker)).entries.some((entry) => entry.data.scheduledTask),
	'nor on the question the turn that set it went on to ask',
	JSON.stringify(quiet),
)

const anywhere = await api('POST', `/api/threads/${lead}/schedule`, {
	instructions: 'look',
	thread: lead,
	when: { event: 'failed' },
	script: 'post("found one")',
})
const stripped = await api('POST', `/api/threads/${lead}/schedule`, {
	edit: anywhere.json.id,
	script: '',
})
check(
	Boolean(anywhere.json.id) &&
		Boolean(stripped.json.error) &&
		stripped.json.error?.includes('needs a script'),
	"a task waiting anywhere in the house can't lose its script in an edit",
	JSON.stringify({ anywhere: anywhere.json, stripped: stripped.json }),
)

// A script reads the answer's author and first line off the event, without reading the message
const quoter = await createThread('quoter')
await sendEntry(quoter, 'hello', to)
await answered(quoter)
const quoted = await createThread('quoted')
await api('POST', `/api/threads/${quoter}/schedule`, {
	instructions: 'quote it',
	thread: quoter,
	when: { event: 'answered', thread: quoted },
	script: 'post(`${input.event.answer.author} opened with ${input.event.answer.opening}`)',
})
await sendEntry(quoted, 'first line\nsecond line', to)
const quote = await until(async () =>
	(await view(quoter)).entries.find((entry) => entry.data.scheduledTask && entry.data.found),
)
check(
	/opened with heard: first line$/.test(quote?.data.found ?? '') &&
		!quote.data.found.startsWith('undefined') &&
		quote.data.event.text.endsWith('answered'),
	"a script reads the answer's author and opening off the event, and text stays the step's line",
	JSON.stringify(quote?.data),
)

// People and agents, including a reply from another thread. Only the script reads the burst.
const watcher = await createThread('watcher')
await sendEntry(watcher, 'hello', to)
await answered(watcher)
const watched = await createThread('watched')
const watch = await api('POST', `/api/threads/${watcher}/schedule`, {
	instructions: 'quote the reply',
	thread: watcher,
	when: { event: 'message', thread: watched },
	count: 40,
	script: `const { opening, author, id } = input.event.entry
		if (opening.startsWith('heard:')) { post(JSON.stringify({ author, id, seen: input.state })); done() }
		else keep([...(input.state ?? []), id])`,
})
check(Boolean(watch.json.id), 'a task can wait for messages', JSON.stringify(watch.json))
if (watch.json.id) {
	await Promise.all(
		Array.from({ length: 16 }, (_, index) => sendEntry(watched, `note ${index}`, null)),
	)
	await sendEntry(watched, 'ask worker', to)
	const report = await until(
		async () => (await view(watcher)).entries.find((entry) => entry.data.found),
		20000,
	)
	const entries = (await view(watched)).entries
	const reply = entries.find((entry) => entry.data.from)
	const found = JSON.parse(report?.data.found ?? '{}')
	check(
		reply &&
			found.id === reply.id &&
			found.author === reply.data.author &&
			JSON.stringify(found.seen) ===
				JSON.stringify(entries.filter((entry) => entry.id < reply.id).map((entry) => entry.id)),
		'a script sees a burst in order and wakes its agent only for the cross-thread reply',
		JSON.stringify(found),
	)
	const answer = (await answered(watcher, 2))?.entries.at(-1)?.data.body
	check(
		answer?.includes(
			`<event kind="message">${report?.data.event.text}: ${reply?.data.author}: heard:`,
		),
		'a task set by a person tells the agent which post it ran on',
		answer,
	)
}

const self = await createThread('self')
await sendEntry(
	self,
	`watch ${JSON.stringify({ when: { event: 'message', under: self }, count: 4 })}`,
	to,
)
await answered(self)
await sendEntry(self, 'first', null)
await answered(self, 2)
await kill(house)
await server(env)
await sendEntry(self, 'second', null)
await answered(self, 3)
const seen = (await view(self)).entries
	.filter((entry) => entry.data.event)
	.map((entry) => entry.data.event.entry.opening)
check(
	seen.join() === 'first,second',
	'a listener survives restart without replaying posts or reacting to its own answers',
	JSON.stringify(seen),
)

// A script can write to the thread it watches. Its next event is someone else's post.
const source = await createThread('source')
await api('POST', `/api/threads/${watcher}/schedule`, {
	instructions: 'show me the next post',
	thread: watcher,
	when: { event: 'message', thread: source },
	count: 2,
	script: `if (!input.runs) await tools.send({thread: ${source}, body: 'from script', to: 'nobody'})
		else post(input.event.entry.opening)`,
})
await sendEntry(source, 'begin', null)
const sent = await until(async () =>
	(await view(source)).entries.find((entry) => entry.data.body === 'from script'),
)
await sendEntry(source, 'next', null)
const next = await until(async () =>
	(await view(watcher)).entries.find((entry) => entry.data.event?.thread === source),
)
check(
	sent && next?.data.found === 'next',
	'the script’s own send does not run it again',
	JSON.stringify(next?.data),
)

const maker = await createThread('maker')
await sendEntry(
	maker,
	`watch ${JSON.stringify({ when: { event: 'created', under: maker }, count: 4 })}`,
	to,
)
await answered(maker)
await api('POST', '/api/threads', { title: 'by hand', parent: maker })
await until(async () =>
	(await view(maker)).entries.some((entry) => entry.data.scheduledTask && entry.data.event),
)
await new Promise((resolve) => setTimeout(resolve, 3000))
const [makes] = (await api('GET', `/api/threads/${maker}/schedule`)).json
check(
	makes?.ran === 1,
	"a thread its own run's turn made doesn't run it again",
	JSON.stringify(makes),
)

done()
