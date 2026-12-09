/** A recap is written by Haiku or Luna when the thread agent's runner offers one, not by the agent's own model. */
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
	answered,
	api,
	check,
	createThread,
	done,
	localRunner,
	say,
	sendEntry,
	server,
	text,
	until,
} from './lib.js'

await server({ MODULES: '+recap,-auto-title' })
const recapBy = (who) => (context) =>
	say(text(context.messages[0]).startsWith('# Recap') ? `- [ ] ${who} wrote this.` : 'ok')
const own = fauxProvider({ provider: 'google', models: [{ id: 'thread-model' }] })
own.setResponses(Array.from({ length: 20 }, () => recapBy('The thread model')))
const haiku = fauxProvider({ provider: 'claude-code', models: [{ id: 'claude-haiku-5-5' }] })
haiku.setResponses(Array.from({ length: 20 }, () => recapBy('Haiku')))
const models = createModels()
models.setProvider(own.provider)
models.setProvider(haiku.provider)
await localRunner('desk', {
	models,
	resolve: (pattern) => ({
		model: pattern.includes('haiku') ? haiku.getModel() : own.getModel(),
	}),
	echo: undefined,
	model: 'google/thread-model',
	ops: {
		models: async () => ({ offers: ['google/thread-model', 'claude-code/claude-haiku-5-5'] }),
	},
})
const id = await createThread('a cheap recap')
await sendEntry(id, 'Lock the orchard gate tonight.', {
	runner: 'desk',
	model: 'google/thread-model',
})
await answered(id)
await api('GET', `/api/threads/${id}/recap?open`)
const page = await until(async () => (await api('GET', `/api/threads/${id}/recap`)).json.page)
check(page?.includes('Haiku wrote this'), 'Haiku writes the recap', page)
done()
