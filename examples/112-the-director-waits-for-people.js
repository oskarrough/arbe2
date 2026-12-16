/** Two people in one thread: each gets their own pick, a pick holds while someone types, and one agent with two people asks the director before it answers; a mentions-only thread answers only @mentions. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	createThread,
	answered,
	api,
	check,
	configDir,
	done,
	newest,
	say,
	scriptedRunner,
	server,
	sleep,
	text,
	until,
	view,
	routed,
} from './lib.js'

writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ director: { burst: 0.3 } }))
await server({ MODULES: '+bots,-auto-title,-memory' })
/** Each pick's newest message, as the chooser read it */
const picked = []
await scriptedRunner('laptop', async (request) => {
	const system = text(request.messages.find((m) => m.role === 'system') ?? { content: '' })
	if (system.startsWith('You choose who answers')) {
		const body = newest(text(request.messages.at(-1)))
		picked.push(body)
		const choice = body.includes('lunch') ? 'nobody' : body.includes('you all') ? 'all' : 'Jeroen'
		return say(JSON.stringify({ choice, confidence: 0.9, reason: 'scripted' }))
	}
	return say(system.includes('You are the bot Jeroen') ? 'Jeroen here' : 'agent here')
})
await api('POST', '/api/bots', { name: 'Jeroen', to: 'echo/echo@laptop' })
const post = (id, body, as, to) =>
	api('POST', `/api/threads/${id}/entries`, { body, ...(to === undefined ? {} : { to }) }, as)
const typing = (id, on, as) => api('POST', `/api/threads/${id}/typing`, { typing: on }, as)
const message = async (id, body) =>
	(await view(id)).entries.find((entry) => entry.data.body === body)?.data

const { id } = (await api('POST', '/api/threads', { title: 'two people' })).json
await post(id, 'hello', undefined, ['echo/echo@laptop', 'Jeroen'])
await answered(id, 2)

// Someone else's message never takes over yours
const mine = post(id, 'what does Jeroen think?')
await until(async () => message(id, 'what does Jeroen think?'))
const theirs = await post(id, 'and what about tests?', 'dee')
await routed(id, (await mine).json.entry)
await routed(id, theirs.json.entry)
check(
	picked.includes('what does Jeroen think?') && picked.includes('and what about tests?'),
	'each person’s message gets its own pick',
	JSON.stringify(picked),
)
check(
	(await message(id, 'what does Jeroen think?'))?.to?.[0] === 'Jeroen' &&
		(await message(id, 'and what about tests?'))?.to?.[0] === 'Jeroen',
	'neither question is dropped',
)
await answered(id, 4)

// While someone types, the pick waits; when they stop, it goes on
const said = await typing(id, true, 'dee')
check(said.status === 201, 'a person can say they’re typing', JSON.stringify(said))
const held = post(id, 'is this ready?')
await sleep(1500)
check(
	!picked.includes('is this ready?'),
	'while someone types, the pick waits',
	JSON.stringify(picked),
)
const mention = await post(id, '@Jeroen quick one', 'ann')
check(mention.json.to?.[0] === 'Jeroen', 'an @mention skips the wait')
await typing(id, false, 'dee')
await routed(id, (await held).json.entry)
check(picked.includes('is this ready?'), 'once they stop typing, the pick goes on')

// One agent with two people writing: the director decides whether it's for the agent
const pair = await createThread('one agent')
await post(pair, 'hi', undefined, 'echo/echo@laptop')
await answered(pair)
const before = picked.length
const lunch = await post(pair, 'oskar, lunch at one?', 'dee')
await routed(pair, lunch.json.entry)
check(
	picked.length === before + 1 && !(await message(pair, 'oskar, lunch at one?'))?.to,
	'one agent and two people: a message for the other person gets no answer',
	JSON.stringify(await message(pair, 'oskar, lunch at one?')),
)

// A message to everyone gets every agent's answer, one after another
const all = await post(id, 'what do you all think?')
const everyone = await routed(id, all.json.entry)
check(
	everyone?.to?.length === 2 && everyone.to.includes('Jeroen'),
	'asking everyone picks every agent, each in turn',
	JSON.stringify(everyone),
)
await answered(id, 8)

// Mentions-only: only @mentions and named recipients get an answer; turning it off replays nothing
await api('POST', `/api/threads/${id}/mentions-only`, { mentionsOnly: true })
check(
	(await api('GET', `/api/threads/${id}?last=1`)).json?.mentionsOnly === true,
	'the thread says it answers only when mentioned',
)
const quiet = picked.length
await post(id, 'anyone there?')
const mentioned = await post(id, '@Jeroen you there?')
check(
	picked.length === quiet &&
		!(await message(id, 'anyone there?'))?.to &&
		mentioned.json.to?.[0] === 'Jeroen',
	'mentions-only: a message naming no one gets no pick, an @mention still answers',
)
await api('POST', `/api/threads/${id}/mentions-only`, { mentionsOnly: false })
const configured = await api('POST', '/api/settings', { director: { context: 1 } })
check(configured.json.restarts === false, 'the director’s context can change without restarting')
const back = await post(id, 'back again?')
await routed(id, back.json.entry)
const pickedBack = (
	await api('GET', `/api/threads/${id}/steps?all&message=${back.json.entry}`)
).json.find((step) => step.kind === 'picked')
check(
	pickedBack?.chose?.read?.length === 1,
	'the next pick reads just one previous message',
	JSON.stringify(pickedBack),
)
check(
	picked.length === quiet + 1 && picked.at(-1) === 'back again?',
	'answering without mentions again: the next message gets a pick, and nothing from before is picked again',
	JSON.stringify(picked.slice(quiet)),
)
const steps = (await api('GET', `/api/threads/${id}/steps?all`)).json.filter(
	(step) => step.kind === 'mentions-only',
)
check(
	steps.map((step) => step.mentionsOnly).join() === 'true,false',
	'the trail keeps each switch as a mentions-only step',
	JSON.stringify(steps),
)
done()
