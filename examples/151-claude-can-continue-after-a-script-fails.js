/** Claude refuses pictures in a tool error, even when that error is in an earlier turn. */
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
	call,
	check,
	conversationOf,
	createThread,
	done,
	kill,
	localRunner,
	online,
	say,
	sendEntry,
	server,
	settled,
	text,
} from './lib.js'

const house = await server()
const script = fauxProvider({
	provider: 'claude-code',
	models: [{ id: 'test', inputLimits: { images: { maxPerRequest: 1 } } }],
})
const picture = `image('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=')`
const hasPicture = (message) => message.content.some((part) => part.type === 'image')
const valid = ({ messages }) => {
	const [success, failure] = messages.filter((message) => message.role === 'toolResult')
	return (
		hasPicture(success) &&
		failure.isError &&
		!hasPicture(failure) &&
		text(failure).includes('missing frame')
	)
}
let seen = false
script.setResponses([
	call('codemode', { code: picture }),
	call('codemode', { code: `${picture}; throw new Error('missing frame')` }),
	(request) => {
		seen = valid(request)
		return { ...say(''), stopReason: 'error', errorMessage: 'model unavailable' }
	},
	(request) => say(valid(request) ? 'ok' : 'wrong pictures or error'),
])
const models = createModels()
models.setProvider(script.provider)
const model = 'claude-code/test'
await localRunner('desk', {
	models,
	resolve: () => ({ model: script.getModel() }),
	echo: undefined,
	model,
})
const id = await createThread('Two scripts')
const to = `${model}@desk`
await sendEntry(id, 'Compare', to)
const first = await settled(id)
check(
	seen && first.entries.at(-1)?.data.error,
	'Claude gets the error text and the successful picture before disconnecting',
)
await kill(house)
await server()
await online('desk')
await sendEntry(id, 'Continue', to)
const next = await settled(id)
check(next.entries.at(-1)?.data.body === 'ok', 'Claude can replay that error after a restart')
const saved = await conversationOf(next, to)
check(
	saved.entries.some((entry) =>
		entry.model?.some((message) => message.isError && hasPicture(message)),
	),
	'the original error keeps its picture',
)
done()
