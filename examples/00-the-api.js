/** The README's walk through the API, request by request, so the README stays true */
import { answered, answers, api, base, check, done, owner, runner, server, until } from './lib.js'

await server()
await runner('laptop')

check(
	Boolean((await api('GET', '/api/server')).json.me),
	'the server says who it takes you for: on its own machine, its owner',
)

check(
	(await api('GET', '/api/threads/999')).status === 404,
	'a thread that does not exist is not found',
)

const {
	json: { id },
} = await api('POST', '/api/threads', { title: 'hello' })
check(id > 0, 'creating a thread gives its id')

const heard = []
const events = []
const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
socket.onmessage = ({ data }) => {
	const message = JSON.parse(data)
	if (message.view === `thread/${id}`) heard.push(message)
	if (message.view === 'events') events.push(message)
}
socket.onopen = () => {
	socket.send(JSON.stringify({ sub: `thread/${id}` }))
	socket.send(JSON.stringify({ sub: 'events' }))
}
await until(async () => heard.length && events.length)

const sent = await api('POST', `/api/threads/${id}/entries`, {
	body: 'hello',
	to: 'echo/one@laptop',
})
check(sent.status === 201 && sent.json.entry > 0, 'sending to a thread gives the message id')
const first = await answered(id)
check(
	first?.people.join() === owner && answers(first)[0]?.data.author === 'one:off@laptop',
	'asking a model on a runner gets its answer, and the thread knows who is in it',
	JSON.stringify(first?.entries.map((entry) => entry.data)),
)
check(
	Boolean(
		await until(async () =>
			heard.some((frame) => frame.put?.some((item) => item.row.data?.answer)),
		),
	),
	'a subscribed feed hears the answer land',
)

const agent = first.agents[0].conversation
await api('POST', `/api/threads/${id}/entries`, { body: 'and now?', to: 'echo/two@laptop' })
const second = await answered(id, 2)
check(
	second?.agents.length === 1 &&
		second.agents[0].conversation === agent &&
		answers(second)[1]?.data.author === 'two:off@laptop',
	'another model is the same agent, switched in place',
	JSON.stringify(second?.agents),
)

const row = async (thread) =>
	(await api('GET', '/api/threads')).json.find((one) => one.id === thread)
const newest = second.entries.at(-1).id
check(
	(await row(id)).latest === newest,
	'a thread row says when it last moved, as the id of its newest message',
	JSON.stringify([(await row(id)).latest, newest]),
)

const at = first.entries[0].id
const fork = await api('POST', `/api/threads/${id}/fork`, { at })
const forked = (await api('GET', `/api/threads/${fork.json.id}`)).json
check(
	forked.entries.length === 1 && forked.entries[0].data.body === 'hello',
	'a fork starts a new thread from a message',
	JSON.stringify(forked.entries?.map((entry) => entry.data.body)),
)

const fresh = await api('POST', `/api/threads/${fork.json.id}/entries`, {
	body: 'just here',
	to: null,
})
const posts = await until(async () => {
	const messages = events
		.flatMap((frame) => frame.put.map(({ row }) => row))
		.filter((event) => event.kind === 'message')
	return messages.some((event) => event.entry.id === fresh.json.entry) && messages
})
check(
	posts &&
		posts.map((event) => event.entry.id).join() ===
			[...second.entries.map((entry) => entry.id), fresh.json.entry].join() &&
		posts.at(-1).thread === fork.json.id &&
		posts.at(-1).entry.opening === 'just here',
	'the events feed sees only new posts, not the history a fork inherits',
	JSON.stringify(posts),
)

check((await api('POST', `/api/threads/${id}/stop`, {})).status < 300, 'stop answers')

socket.close()
const matches = (await api('GET', `/api/threads/${id}?query=HELLO&last=1`)).json
check(
	matches.entries.length === 1 && matches.entries[0].data.body.toLowerCase().includes('hello'),
	'query ignores case and filters before taking the newest entries',
)
const work = (await api('GET', `/api/threads/${id}?agent=agent&query=and+now`)).json
check(
	work.thread === id &&
		work.agent &&
		work.entries.some((one) => one.role === 'user' && one.text.includes('and now')),
	'an agent read finds what it was handed, even after a model switch',
)
await api('POST', `/api/threads/${fork.json.id}/archive`, { archived: true })
for (let n = 0; n < 21; n++) await api('POST', '/api/threads', { title: `other ${n}` })
await api('POST', `/api/threads/${id}/entries`, { body: 'newest', to: null })
const recent = (await api('GET', '/api/threads')).json
const more = (await api('GET', '/api/threads?last=21')).json
const every = (await api('GET', '/api/threads?all')).json
check(
	recent.length === 20 &&
		recent[0].id === id &&
		more.length === 21 &&
		every.some((one) => one.id === fork.json.id && one.archived),
	'the list puts the newest activity first, last widens it, all includes archived threads',
)
done()
