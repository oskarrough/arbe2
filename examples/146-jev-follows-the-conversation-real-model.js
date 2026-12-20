/** Jev reads a conversation with two visitors; only the answers are scripted. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	api,
	answers,
	check,
	configDir,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	settled,
	shellEnv,
	text,
} from './lib.js'

if (!process.env.REAL || !shellEnv.TYPESAFE_API_KEY) {
	console.log('Needs REAL=1 and TYPESAFE_API_KEY for Jev')
	process.exit(0)
}
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ director: { burst: 0, context: 12 } }),
)
await server({
	MODULES: '+bots,+director,-memory,-auto-title',
	TYPESAFE_API_KEY: shellEnv.TYPESAFE_API_KEY,
})
const model = 'echo/echo@laptop'
await scriptedRunner('laptop', (request) => {
	const bot = [...JSON.stringify(request.messages).matchAll(/You are the bot (\w+)/g)].at(-1)?.[1]
	const asked = text(request.messages.findLast((message) => message.role === 'user'))
	if (bot === 'Arbe' && asked.includes('ask Kit')) return say('@Kit is the hall free?')
	if (bot === 'Arbe' && asked.includes('reserve the garden'))
		return say('I can book the garden for you. Shall I?')
	if (bot === 'Kit') return say('The hall is booked. The garden is available.')
	if (bot === 'Arbe') return say('I recommend the garden because it has a covered terrace.')
	return say('I can help plan the event.')
})
for (const name of ['Arbe', 'Kit', 'Vera']) await api('POST', '/api/bots', { name, to: model })
const { id } = (
	await api('POST', '/api/threads', {
		title: 'Venue',
		body: '@Arbe please ask Kit about the venue.',
		to: model,
	})
).json
let thread = await settled(id)
check(
	thread.agents.filter((agent) => agent.visiting).length === 2,
	'two bots visit a thread with its own agent',
)
async function turn(body, expected, to = undefined) {
	const before = answers(thread).length
	const { json } = await sendEntry(id, body, to)
	thread = await settled(id, { ms: 30000 })
	const replies = answers(thread)
		.slice(before)
		.map((entry) => entry.data.author)
	const asked = thread.entries.find((entry) => entry.id === json.entry)?.data
	check(
		asked &&
			!asked.picked?.startsWith('Pick failed') &&
			(expected
				? replies.toSorted().join() === expected.toSorted().join()
				: replies.every((name) => name === 'echo@laptop')),
		`${body} → ${expected ? expected.join() || 'silence' : 'no invitation'}`,
		JSON.stringify([asked, replies]),
	)
}
await turn('Aha, I see. @Arbe any thoughts on this?', ['Arbe'])
await turn('Why do you recommend a covered terrace?', ['Arbe'])
await turn('Okay. @Kit, what about the hall?', ['Kit'])
await turn('Now, @Kit and @Arbe, can you each give your verdict?', ['Kit', 'Arbe'])
await turn('What does everyone think?', ['Arbe', 'Kit', 'echo@laptop'])
await turn('Thanks, that covers it.', [])
await turn('My notes say “@Arbe, is the hall free?”', [])
await turn('I agree with @Kit.', [])
await turn('As @Kit said, @Arbe, does the park work too?', ['Arbe'])
await turn('Okay. @Arbe what do you think?', ['echo@laptop'], model)
check(
	thread.agents.filter((agent) => agent.visiting).length === 2,
	'neither visitor became a member',
)
await turn('One more thing. @Vera can you check the venue?', null)
check(!thread.agents.some((agent) => agent.name === 'Vera'), 'no first invitation in the middle')
await api('DELETE', '/api/bots/Kit')
await api('POST', '/api/bots', { name: 'Kit', to: model })
await turn('So, @Kit, what do you think?', null)
check(
	thread.agents.filter((agent) => agent.name === 'Kit').length === 1,
	'a new bot does not inherit the forgotten visitor’s invitation',
)
await api('POST', '/api/settings', { director: { context: 1 } })
await turn('Can you help plan the event?', ['echo@laptop'], model)
await turn('What do you all think?', ['echo@laptop'])
await turn('Actually, @Arbe can you explain your suggestion?', ['Arbe'])
await turn('Why?', ['Arbe'])
await turn('What about something else: how do I make pancakes?', ['echo@laptop'])
await turn('@Arbe can you reserve the garden?', ['Arbe'])
await turn('Go ahead.', ['Arbe'])
await turn('The deploy log shows a 502 error.', ['echo@laptop'])
await turn('Join us, Vera.', ['Vera'], 'Vera')
await turn('Before we continue, @Arbe and @Vera, any last requests?', ['Arbe', 'Vera'])
await turn('Great, thank you both!', [])
done()
