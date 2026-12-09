/** A memory or recap model set without `@runner` runs on the thread agent's runner, rather than stopping the house. */
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
	answered,
	api,
	check,
	createThread,
	done,
	linesOf,
	localRunner,
	say,
	sendEntry,
	server,
	text,
	until,
} from './lib.js'

await server({ MODULES: '+memory,+recap,-auto-title', MEMORY_MODEL: 'google/side-model' })
check(true, 'the house starts with a memory model that names no runner')
const script = fauxProvider({
	provider: 'google',
	models: [{ id: 'thread-model' }, { id: 'side-model' }],
})
script.setResponses(
	Array.from({ length: 20 }, () => (context, _options, _state, model) => {
		const side = model.id === 'side-model'
		const first = text(context.messages[0])
		if (first.startsWith('# Recap'))
			return say(`- [ ] ${side ? 'side' : 'thread'} model wrote this.`)
		if (text(context.messages.at(-1)).includes('<input>'))
			return say(`oskar: Keep the gate locked, says the ${side ? 'side' : 'thread'} model.`)
		return say('ok')
	}),
)
const models = createModels()
models.setProvider(script.provider)
await localRunner('desk', {
	models,
	resolve: (pattern) => ({ model: script.getModel(pattern.split('/').pop()) }),
	echo: undefined,
	model: 'google/thread-model',
})
const id = await createThread('a model without its runner')
await api('POST', `/api/threads/${id}/memory`, { on: true })
await sendEntry(id, 'hi', { runner: 'desk', model: 'google/thread-model' })
await answered(id)
await sendEntry(id, 'Keep the orchard gate locked. '.repeat(40), null)
await api('GET', `/api/threads/${id}/memory`)
const line = await until(async () =>
	(await linesOf(id)).find((line) => line.text.includes('gate locked')),
)
check(
	line?.text.includes('side model'),
	"memory writes with that model on the agent's runner",
	line?.text,
)
await api('GET', `/api/threads/${id}/recap?open`)
const page = await until(async () => (await api('GET', `/api/threads/${id}/recap`)).json.page)
check(page?.includes('side model'), "the recap is written with it on the agent's runner too", page)
done()
