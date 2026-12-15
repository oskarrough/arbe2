/** Questions wake an idle bot at once. While it works, closing a question hides even a painting still on its way. */
import {
	answered,
	api,
	call,
	check,
	createThread,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	until,
} from './lib.js'

await server({ MODULES: '+inbox,+bots,+inbox-bot' })
const release = Promise.withResolvers()
const paints = []
const window = async () => (await api('GET', '/api/inbox-bot')).json.html
await scriptedRunner('desk', async ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say('')
	if (text(last) === 'ask') return call('ask_person', { body: 'Which one?' })
	if (!text(last).startsWith('House news')) return say('Ready')
	paints.push(await window())
	if (paints.length === 2) await release.promise
	return call('inbox', { html: paints.length < 3 ? 'Needs you' : 'Current' })
})
const to = 'echo/echo@desk'
const thread = await createThread('Choice')
await sendEntry(thread, 'ask', to)
const question = await until(async () => (await api('GET', '/api/inbox')).json[0]?.question.id)
const { home } = (await api('POST', '/api/inbox-bot', { name: 'Finch', to })).json
await until(async () => (await window()) === 'Needs you')
await sendEntry(home, 'Are you there?', 'Finch')
check(await answered(home), 'the Inbox bot has finished chatting')
const news = await createThread('News')
await sendEntry(news, 'ask', to)
check(await until(async () => paints.length === 2), 'a question wakes the Inbox bot')
if (paints.length !== 2) done()
await api('POST', `/api/threads/${thread}/inbox`, { dismiss: question })
check((await window()) === '', 'dismissal hides the window before the bot finishes')
await sendEntry(news, 'Another update')
await sendEntry(news, 'One more')
release.resolve(undefined)
check(await until(async () => (await window()) === 'Current'), 'the bot catches up when free')
await sendEntry(home, 'Anything else?', 'Finch')
check(
	(await answered(home, 2)) && paints.length === 3 && paints[2] === '',
	'one follow-up for the burst, with no stale painting in between',
	JSON.stringify(paints),
)
done()
