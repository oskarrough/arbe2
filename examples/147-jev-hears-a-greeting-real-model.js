/** A new thread starts with the bots the person greets, not the model their last thread used. Only Jev is real. */
import { api, answers, check, done, say, scriptedRunner, server, settled, shellEnv } from './lib.js'

if (!process.env.REAL || !shellEnv.TYPESAFE_API_KEY) {
	console.log('Needs REAL=1 and TYPESAFE_API_KEY for Jev')
	process.exit(0)
}
await server({
	MODULES: '+bots,+director,-memory,-auto-title',
	TYPESAFE_API_KEY: shellEnv.TYPESAFE_API_KEY,
})
const model = 'echo/echo@laptop'
await scriptedRunner('laptop', () => say('hello'))
const both = ['Arbe', 'Superhot']
for (const name of both) await api('POST', '/api/bots', { name, to: model })
const fallback = ['echo@laptop']
async function start(body, expected, recipients = undefined) {
	const { json } = await api('POST', '/api/threads', {
		title: 'Greeting',
		body,
		...(recipients ?? { fallback: [model] }),
	})
	const thread = await settled(json.id)
	const who = answers(thread).map((entry) => entry.data.author)
	check(
		who.join() === expected.join() &&
			thread.agents.length === expected.length &&
			thread.agents.every((agent) => !agent.visiting),
		`${body} → ${expected.join()}`,
		JSON.stringify([who, thread.agents]),
	)
}
await start('hey @Arbe and @Superhot how is it', both)
await start('@Arbe meet @Superhot', both, { fallback: ['Arbe'] })
await start('Hej @Arbe og @Superhot, hvordan går det?', both)
await start('Aha, I see. @Arbe any thoughts on this?', ['Arbe'])
await start('@Arbe what do you think of @Superhot?', ['Arbe'], { fallback: ['Arbe'] })
await start('Can you ask @Superhot about that?', fallback)
await start('I talked to @Arbe and @Superhot yesterday.', fallback)
await start('Someone wrote “hey @Arbe and @Superhot how is it”', fallback)
await start('„hey @Arbe and @Superhot how is it“', fallback)
await start('»@Arbe meet @Superhot«', fallback)
await start('Say hello to @Arbe from me.', fallback)
await start('Remember when @Arbe met @Superhot?', fallback)
await start('> hey @Arbe and @Superhot how is it', fallback)
await start('Try `@Arbe meet @Superhot`', fallback)
await start('```\nhey @Arbe and @Superhot how is it\n```', fallback)
await start('> hey @Superhot how is it\n\nHi @Arbe, are you there?', ['Arbe'])
await start('hey @Arbe and @Superhot how is it', fallback, { to: [model] })
await api('POST', '/api/settings', { director: { jev: false } })
await start('hey @Arbe and @Superhot how is it', fallback)
await start('@Arbe meet @Superhot', ['Arbe'], { fallback: ['Arbe'] })
done()
