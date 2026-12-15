/** A bot that posts from one thread into another she's in speaks there as itself, and its message is marked as an agent's, as its answers
 * are: it never counts as a person, and agents read it as an agent's */
import {
	createThread,
	sendEntry,
	answered,
	api,
	call,
	check,
	done,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

await server({ MODULES: '+bots' })
// She joins a room by being asked there, then speaks into it from another
const other = await createThread('other room')
const room = await createThread('room')
const asker = await createThread('asker')
let heard
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say(`tool: ${text(last)}`)
	if (text(last) === 'speak up')
		return call('send', { thread: other, body: 'hello, other room', to: 'nobody' })
	if (text(last) === 'ask the room')
		return call('send', { thread: room, to: 'bot1', body: 'which colour?' })
	if (text(last).includes('what did you hear?')) heard = text(last)
	else if (text(last).includes('which colour?'))
		return call('send', { thread: asker, body: 'green' })
	return say('ok')
})
await api('POST', '/api/bots', { name: 'bot1', to: 'echo/echo@laptop' })
await sendEntry(other, 'hi', 'bot1')
await answered(other)
await sendEntry(room, 'speak up', 'bot1')
await answered(room)
const said = (
	await until(async () =>
		(await view(other)).entries.find((entry) => entry.data.body === 'hello, other room'),
	)
)?.data
check(
	said?.author === 'bot1' && said.posted === true,
	"a bot's post in a thread it's in is marked as hers",
	JSON.stringify(said),
)
const thread = await view(other)
check(
	!thread.people.includes('bot1'),
	'and she is not one of its people',
	JSON.stringify(thread.people),
)

await sendEntry(asker, 'ask the room', 'echo/echo@laptop')
await answered(room, 2)
await sendEntry(room, 'what did you hear?', 'echo/echo@laptop')
await answered(room, 3)
check(
	heard?.includes('<message from="bot1" agent>\ngreen\n</message>') &&
		heard.endsWith('\n\nwhat did you hear?'),
	"another agent reads the answer sent from here as the bot's and the one person's words as typed",
	heard,
)

done()
