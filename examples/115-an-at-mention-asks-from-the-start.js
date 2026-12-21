/** An @mention asks only when the @s open the message: those bots answer once without joining, and a reply with no @
 * goes back to them. An @ further in only refers to a bot; the message goes where it would have without it. A bot's
 * answer follows the same rule: it hands over only to the bots its opening @s name, and one not in the thread visits. Opening @s are the whole list even
 * beside a `to`, as a pick sends; in a new thread the model picked for it becomes its agent without being asked. */
import {
	answered,
	answers,
	api,
	call,
	check,
	createThread,
	done,
	say,
	scriptedRunner,
	server,
	text,
	view,
} from './lib.js'

await server({ MODULES: '+bots,-auto-title,-memory' })
const visits = []
await scriptedRunner(
	'laptop',
	async (request) => {
		const bot = [...JSON.stringify(request.messages).matchAll(/You are the bot (\w+)/g)].at(-1)?.[1]
		const input = request.messages.findLast((message) => message.role === 'user')
		const asked = text(input ?? { content: '' })
		if (asked.includes('the sketch')) {
			const last = request.messages.at(-1)
			if (last.role === 'toolResult')
				return say(text(last).includes('note 1.') ? 'found it' : 'missing')
			const pictures = Array.isArray(input.content)
				? input.content.filter((part) => part.type === 'image').map((part) => part.data)
				: []
			visits.push({ asked, pictures })
			const read = asked.match(/read #(\d+)/)
			if (read) return call('threads', { message: Number(read[1]) })
		}
		if (bot === 'Lens' && asked.includes('Lens, refer to Sal'))
			return say("I'll ask @Sal about it later")
		if (bot === 'Lens' && asked.includes('Lens, hand over')) return say('@Sal your turn')
		const next = { Lens: 'Sal', Sal: 'Mo', Mo: 'Kit', Kit: 'Lens' }[bot]
		if (next && asked.includes('ping')) return say(`@${next} ping`)
		if (bot === 'Lens' && asked.includes('introduce Sal'))
			return say('@Sal hello! What are you working on?')
		return say(bot ?? 'agent')
	},
	{ model: { input: ['text', 'image'] } },
)
const lens = (await api('POST', '/api/bots', { name: 'Lens', to: 'echo/echo@laptop' })).json
await api('POST', '/api/bots', { name: 'Sal', to: 'echo/echo@laptop' })
await api('POST', '/api/bots', { name: 'Mo', to: 'echo/echo@laptop' })
await api('POST', '/api/bots', { name: 'Kit', to: 'echo/echo@laptop' })
const { id } = (await api('POST', '/api/threads', { title: 'a solo chat' })).json
const post = (body, to) =>
	api('POST', `/api/threads/${id}/entries`, { body, ...(to === undefined ? {} : { to }) })
const asked = async (body) =>
	(await view(id)).entries.findLast((entry) => entry.data.body === body)?.data.to?.join()
const bots = async () =>
	(await view(id)).agents.filter((agent) => agent.to?.name && !agent.visiting).map((a) => a.name)

await post('hello', 'echo/echo@laptop')
await answered(id)

await post('please ask @Lens about this')
let thread = await answered(id, 2)
check(
	(await asked('please ask @Lens about this')) === 'echo@laptop' &&
		answers(thread).at(-1)?.data.author === 'echo@laptop' &&
		!thread.agents.some((agent) => agent.name === 'Lens'),
	'an @ in the middle asks nobody: the message goes to whom it would have without it',
	JSON.stringify([await asked('please ask @Lens about this'), thread.agents]),
)

await post('@Lens @Sal what do you think?')
thread = await answered(id, 4)
check(
	(await asked('@Lens @Sal what do you think?')) === 'Lens,Sal' &&
		answers(thread)
			.slice(2)
			.map((entry) => entry.data.author)
			.sort()
			.join() === 'Lens,Sal',
	'@s that open a message ask those bots',
	JSON.stringify([await asked('@Lens @Sal what do you think?'), answers(thread).slice(2)]),
)
check(
	(await bots()).length === 0 && thread.agents.filter((agent) => agent.visiting).length === 2,
	'and they answer without joining: the thread has no bots as members',
	JSON.stringify(thread.agents),
)

await post('and why?')
thread = await answered(id, 6)
check(
	(await asked('and why?')) === 'Lens,Sal' && (await bots()).length === 0,
	'a reply with no @ goes back to them, and they still only visit',
	JSON.stringify([await asked('and why?'), thread.agents]),
)

await post('@Lens, hand over')
thread = await answered(id, 7)
const handover = answers(thread)
	.slice(6)
	.map((entry) => entry.data.author)
check(
	handover.join() === 'Lens,Sal' && thread.agents.filter((agent) => agent.visiting).length === 2,
	'a visiting bot can hand over to another visitor without either joining',
	JSON.stringify([handover, thread.agents]),
)

const beforeJoining = answers(thread).length
await post('join us, Lens', 'Lens')
thread = await answered(id, beforeJoining + 1)
check(
	(await bots()).join() === 'Lens',
	'asking a bot on purpose, as the picker does, makes it a member',
	JSON.stringify(thread.agents),
)

await post('join us, Sal', 'Sal')
await answered(id, beforeJoining + 2)
await post('Lens, refer to Sal', 'Lens')
await answered(id, beforeJoining + 3)
await post('Lens, hand over', 'Lens')
thread = await answered(id, beforeJoining + 5)
check(
	answers(thread)
		.slice(beforeJoining + 2)
		.map((entry) => entry.data.author)
		.join() === 'Lens,Lens,Sal',
	"a bot's answer hands over only to the bots its opening @s name; an @ further in asks no one",
	JSON.stringify(
		answers(thread)
			.slice(beforeJoining + 2)
			.map((entry) => [entry.data.author, entry.data.body]),
	),
)
const pair = (await api('POST', '/api/threads', { title: 'pair', body: 'hi', to: ['Lens', 'Sal'] }))
	.json.id
await answered(pair, 2)
await api('POST', `/api/threads/${pair}/entries`, { body: 'one more', to: 'Lens' })
const previous = await answered(pair, 3)
const removed = await api('POST', `/api/threads/${pair}/remove-bot`, { home: lens.home })
const after = await view(pair)
check(
	removed.json.home === lens.home &&
		!after.agents.some((agent) => agent.name === 'Lens') &&
		answers(after).at(-1)?.id === answers(previous).at(-1)?.id &&
		(await api('GET', `/api/threads/${pair}?agent=Lens`)).json.entries?.length,
	'removing a bot leaves its messages and work in the thread',
)
await api('POST', `/api/threads/${pair}/entries`, { body: 'anyone there?' })
thread = await answered(pair, 4)
check(
	!thread.agents.some((agent) => agent.name === 'Lens') &&
		answers(thread).at(-1).data.author === 'Sal',
	'a follow-up never asks the bot just removed, even when it answered last',
)
await api('POST', `/api/threads/${pair}/entries`, { body: '@Lens welcome back' })
thread = await answered(pair, 5)
check(
	thread.agents.find((agent) => agent.name === 'Lens')?.visiting,
	'an explicit invitation brings it back as a visitor, not a member',
)

const { id: solo } = (await api('POST', '/api/threads', { title: 'another solo chat' })).json
await api('POST', `/api/threads/${solo}/entries`, { body: 'hi', to: 'echo/echo@laptop' })
await answered(solo)
await api('POST', `/api/threads/${solo}/entries`, {
	body: '@Lens what now?',
	to: 'echo/echo@laptop',
})
thread = await answered(solo, 2)
check(
	thread.entries.findLast((entry) => entry.data.body === '@Lens what now?')?.data.to?.join() ===
		'Lens' &&
		answers(thread)
			.map((entry) => entry.data.author)
			.join() === 'echo@laptop,Lens',
	'opening @s ask only those bots even when the message names a model in `to`, as a pick in the composer does',
	JSON.stringify(answers(thread).map((entry) => [entry.data.author, entry.data.to])),
)

const fresh = (
	await api('POST', '/api/threads', {
		title: 'a new plan',
		body: '@Lens @Sal plan this',
		to: 'echo/echo@laptop',
	})
).json.id
thread = await answered(fresh, 2)
const own = () => thread.agents.find((agent) => agent.to?.model === 'echo/echo' && !agent.visiting)
check(
	answers(thread)
		.map((entry) => entry.data.author)
		.sort()
		.join() === 'Lens,Sal' && Boolean(own()),
	"in a new thread too, the opening @s are whom it asks; the model picked for it becomes the thread's agent, unasked",
	JSON.stringify([answers(thread), thread.agents]),
)
const seated = own()?.conversation
await api('POST', `/api/threads/${fresh}/entries`, { body: 'go ahead', to: 'echo/echo@laptop' })
thread = await answered(fresh, 3)
check(
	answers(thread).at(-1)?.data.author === 'echo@laptop' && own()?.conversation === seated,
	'and asking it later asks that agent',
	JSON.stringify([answers(thread), thread.agents]),
)

const meet = (
	await api('POST', '/api/threads', {
		title: 'meet Sal',
		body: '@Lens introduce Sal',
		to: 'echo/echo@laptop',
	})
).json.id
thread = await answered(meet, 2)
check(
	answers(thread)
		.map((entry) => entry.data.author)
		.join() === 'Lens,Sal' &&
		thread.agents.filter((agent) => agent.name && agent.visiting).length === 2,
	"a visiting bot's answer that opens with the @ of a bot outside the thread asks it, and it visits too",
	JSON.stringify([
		answers(thread).map((entry) => [entry.data.author, entry.data.to]),
		thread.agents,
	]),
)

await api('POST', `/api/threads/${meet}/entries`, { body: 'join us, Mo', to: 'Mo' })
thread = await answered(meet, 3)
await api('POST', `/api/threads/${meet}/entries`, { body: '@Kit @Mo who first?' })
thread = await answered(meet, 5)
check(
	answers(thread)
		.slice(3)
		.map((entry) => entry.data.author)
		.join() === 'Kit,Mo',
	'opening @s ask in the order they name, a visitor before a member',
	JSON.stringify(answers(thread).map((entry) => entry.data.author)),
)

const sketch = await createThread('Sketches')
const draw = async (body, data, to = undefined) =>
	(
		await api('POST', `/api/threads/${sketch}/entries`, {
			body,
			to,
			images: [{ type: 'image', mimeType: 'image/png', data }],
		})
	).json.entry
const notes = []
for (let index = 1; index <= 12; index++) notes.push(await draw(`note ${index}.`, 'b2xk', null))
await draw(`@Lens @Sal check the sketch and read #${notes[0]}`, 'bmV3')
thread = await answered(sketch, 2)
check(
	visits.length === 2 &&
		visits.every(
			({ asked, pictures }) =>
				[...asked.matchAll(/note (\d+)\./g)].map((match) => match[1]).join() ===
					'3,4,5,6,7,8,9,10,11,12' && pictures.join() === 'bmV3',
		),
	'both visitors get the ten preceding messages as text and the invitation with its picture',
	JSON.stringify(visits),
)
check(
	answers(thread).every((entry) => entry.data.body === 'found it'),
	'a visitor can read an older message on demand',
)
await draw('what about the sketch now?', 'bm93')
await answered(sketch, 4)
check(
	visits.length === 4 &&
		visits
			.slice(2)
			.every(({ asked, pictures }) => !asked.includes('note ') && pictures.join() === 'bm93'),
	'a follow-up reaches both visitors with its picture and no more of the backlog',
)
const takeBack = (entry) => api('POST', `/api/threads/${sketch}/withdraw`, { entry })
check(
	(await takeBack(notes[1])).json.withdrawn === notes[1],
	'a message no visitor saw can still be taken back',
)
check((await takeBack(notes[2])).status === 400, 'a message given to visitors stays put')
await draw('join us for the sketch', 'bGFzdA==', 'Mo')
await answered(sketch, 5)
check(visits.at(-1).asked.includes('note 1.'), 'a member still gets the earlier conversation')

const ping = (
	await api('POST', '/api/threads', {
		title: 'pass it on',
		body: '@Lens ping',
		to: 'echo/echo@laptop',
	})
).json.id
const replies = answers(await answered(ping))
check(
	replies.length === 20 && !replies.at(-1).data.to,
	'by default bots stop handing over after 20 answers in a row',
	replies.length,
)
const limit = (botReplyLimit) => api('POST', '/api/settings', { director: { botReplyLimit } })
for (const invalid of [0, 1.5, true])
	check((await limit(invalid)).status === 400, `the bot reply limit rejects ${invalid}`)
check((await limit(3)).json.restarts === false, 'the bot reply limit changes without restarting')
const ring = (
	await api('POST', '/api/threads', { title: 'a ring', body: '@Lens ping', to: 'echo/echo@laptop' })
).json.id
thread = await answered(ring, 3)
const pinged = answers(thread)
check(
	pinged.map((entry) => entry.data.author).join() === 'Lens,Sal,Mo' &&
		!pinged.at(-1).data.to &&
		!thread.agents.some((agent) => agent.name === 'Kit'),
	'at the new limit of three, an opening @ asks no one, not even a bot outside the thread',
	JSON.stringify([pinged.map((entry) => [entry.data.author, entry.data.to]), thread.agents]),
)
await limit(1)
await api('POST', `/api/threads/${ring}/entries`, { body: '@Lens ping' })
const again = answers(await answered(ring, 4))
check(
	again.length === 4 && !again.at(-1).data.to,
	'with a limit of one, a person gets an answer but it asks no one',
)
done()
