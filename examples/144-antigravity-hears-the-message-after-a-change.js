/** Antigravity reads the trailing user messages as the new prompt, and checks its boundary again on the next request. */
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider, fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'
import {
	api,
	call,
	check,
	createThread,
	done,
	localRunner,
	say,
	sendEntry,
	server,
	settled,
	text,
} from './lib.js'

await server({ MODULES: '+notes,-auto-title' })
const script = fauxProvider({ provider: 'antigravity', models: [{ id: 'neon' }] })
const requests = []
script.setResponses(
	Array.from({ length: 10 }, () => ({ messages }, options) => {
		requests.push({ messages, session: options.sessionId })
		if (options.cacheRetention === 'none') return say('the first meeting was on Friday')
		if (requests.length === 2)
			return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'disconnected' })
		if (requests.length === 3) return call('notes', { add: ['take an umbrella'] })
		return say('ok')
	}),
)
const models = createModels()
models.setProvider(script.provider)
const model = 'antigravity/neon'
await localRunner('desk', {
	models,
	resolve: () => ({ model: script.getModel() }),
	echo: undefined,
	model,
})
const id = await createThread('trip')
const send = async (body) => {
	await sendEntry(id, body, `${model}@desk`)
	await settled(id)
	return requests.at(-1)
}
const notes = `/api/threads/${id}/notes`
await send('meet on Friday')
await send('book a taxi')
await api('POST', notes, { text: 'meet outside', base: '' })
const tool = await send('check the forecast')
const turn = requests.at(-2)
check(
	turn.messages.at(-1).role === 'user' &&
		text(turn.messages.at(-1)) === 'check the forecast' &&
		turn.messages.at(-2).role !== 'user' &&
		getCurrentSystemPrompt(turn.messages).includes('meet outside'),
	'Antigravity gets the new request and the changed notes, not the failed command',
	turn.messages.map((message) => message.role),
)
check(
	tool.session === turn.session &&
		tool.messages.findLast((message) => message.role !== 'system').role === 'toolResult' &&
		getCurrentSystemPrompt(tool.messages).includes('take an umbrella') &&
		text(tool.messages[turn.messages.length - 1]) === 'check the forecast',
	'the tool result continues the same turn with updated notes and the same prompt boundary',
)
// Leave a full window of recent messages so Pi can cut the earlier exchange.
await send('rain '.repeat(20000))
await api('POST', `/api/threads/${id}/compact`, {})
const summary = requests.at(-1)
await api('POST', notes, { add: ['bring boots'] })
const next = await send('what should I pack?')
check(
	summary.session !== turn.session &&
		next.session !== summary.session &&
		next.session !== turn.session &&
		next.messages.some((message) => text(message).includes('the first meeting was on Friday')) &&
		getCurrentSystemPrompt(next.messages).includes('bring boots') &&
		text(next.messages.at(-1)) === 'what should I pack?',
	'after compaction a fresh conversation gets the summary, the latest notes and the new request',
)
done()
