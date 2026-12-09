/** Asking for a model no runner offers fails on the spot and names the closest ones that are there. */
import {
	api,
	answered,
	answers,
	call,
	check,
	done,
	runner,
	say,
	scriptedRunner,
	server,
	text,
} from './lib.js'

await server()
await runner('laptop')
const offered = /echo\/(echo|try)@laptop/

const fuzzy = await api('POST', '/api/threads', { title: 'Terra', body: 'hi', to: 'terra@laptop' })
check(
	fuzzy.status >= 400 &&
		/terra isn't a model laptop can run/.test(JSON.stringify(fuzzy.json)) &&
		offered.test(JSON.stringify(fuzzy.json)),
	'a model the runner has no login for is refused, with the closest it offers',
	JSON.stringify(fuzzy.json),
)
const bare = await api('POST', '/api/threads', { title: 'Terra', body: 'hi', to: 'Terra' })
check(
	bare.status >= 400 &&
		/No runner named Terra/.test(JSON.stringify(bare.json)) &&
		offered.test(JSON.stringify(bare.json)),
	'a name that is no runner, bot or model names models that are there',
	JSON.stringify(bare.json),
)

let sent = false
await scriptedRunner('asker', (request) => {
	const last = request.messages.at(-1)
	if (last?.role === 'toolResult') return say(`${last.isError ? 'failed' : 'sent'}: ${text(last)}`)
	if (sent) return say('')
	sent = true
	return call('send', { body: 'take this', to: 'terra@laptop' })
})
const { id } = (
	await api('POST', '/api/threads', { title: 'Hand it on', body: 'go', to: 'echo/echo@asker' })
).json
const result = answers(await answered(id))[0]?.data.body ?? ''
check(
	result.startsWith('failed:') && offered.test(result),
	"an agent's send to it fails and names what it can send to instead",
	result,
)
done()
