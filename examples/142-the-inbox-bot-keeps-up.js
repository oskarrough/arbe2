/** Messages gather for thirty seconds from the first signal. A question closing during a check blocks its stale update without blanking the window. */
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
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
	view,
} from './lib.js'

await server({ MODULES: '+inbox,+bots,+inbox-bot' })
const release = Promise.withResolvers()
const paints = []
const checks = []
const window = async () => (await api('GET', '/api/inbox-bot')).json.html
await scriptedRunner('desk', async ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say('')
	if (text(last) === 'fail')
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'broken' })
	if (text(last) === 'delegate')
		return call('send', { title: 'Print setup', body: 'Prepare printer', to })
	if (text(last) === 'ask') return call('ask_person', { body: 'Which one?' })
	if (!text(last).startsWith('House news')) return say('Ready')
	paints.push(await window())
	checks.push({ at: Date.now(), input: text(last) })
	if (paints.length === 2) await release.promise
	return call('inbox', { html: ['Meeting at noon', 'Stale', 'Current'][paints.length - 1] })
})
const to = 'echo/echo@desk'
const thread = await createThread('Choice')
await sendEntry(thread, 'ask', to)
const question = await until(async () => (await api('GET', '/api/inbox')).json[0]?.question.id)
const { home } = (await api('POST', '/api/inbox-bot', { name: 'Finch', to })).json
await until(async () => (await window()) === 'Meeting at noon')
await sendEntry(home, 'Are you there?', 'Finch')
check(await answered(home), 'the Inbox bot has finished chatting')
const first = await createThread('First reply')
const began = Date.now()
await sendEntry(first, 'Look into this', to)
const reply = (await answered(first)).entries.find(({ data }) => data.answer).id
await sendEntry(first, 'delegate')
const child = await until(async () =>
	(await api('GET', '/api/threads')).json.find((row) => row.parent === first),
)
check(
	(await answered(child.id)) && (await answered(first, 2)),
	'a child reported back and the parent answered again',
)
const broken = await createThread('Failure')
await sendEntry(broken, 'fail', to)
const failure = await until(async () => (await view(broken)).entries.find(({ data }) => data.error))
const tracked = await createThread('Print deadline')
const settled = await createThread('Paid')
await api('POST', `/api/threads/${home}/notes`, {
	add: [`- [ ] Wait for [printer](/?thread=${tracked})`, `- [x] [Invoice](/?thread=${settled})`],
})
const changed = (await sendEntry(tracked, 'Ready for collection')).json.entry
await sendEntry(settled, 'Receipt arrived')
const news = await createThread('News')
await sendEntry(news, 'ask', to)
const asked = await until(async () =>
	(await view(news)).entries.find(({ data }) => data.waitingOnPerson),
)
check(asked && paints.length === 1, 'a question reaches Inbox before the bot wakes')
const burst = await until(async () => checks[1], 45000)
const addresses = burst?.input.match(/\d+\/\d+/g) ?? []
check(
	burst?.at - began >= 30000 &&
		addresses.length === 4 &&
		addresses.includes(`${first}/${reply}`) &&
		addresses.includes(`${broken}/${failure.id}`) &&
		addresses.includes(`${tracked}/${changed}`) &&
		addresses.includes(`${news}/${asked.id}`),
	'one check for the first reply, failure, open wait and question; not chat or the child',
	JSON.stringify(burst),
)
if (paints.length !== 2) done()
await api('POST', `/api/threads/${thread}/inbox`, { dismiss: question })
check((await window()) === 'Meeting at noon', 'the meeting stays visible while the bot works')
await sendEntry(news, 'Another update')
await sendEntry(news, 'One more')
release.resolve(undefined)
check(
	await until(async () => (await window()) === 'Current', 45000),
	'the bot catches up when free',
)
await sendEntry(home, 'Anything else?', 'Finch')
check(
	(await answered(home, 2)) && paints.length === 3 && paints[2] === 'Meeting at noon',
	'one follow-up for the burst, with no stale painting in between',
	JSON.stringify(paints),
)
done()
