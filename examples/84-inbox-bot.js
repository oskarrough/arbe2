/** One home, one window and an owner's Inbox read that leaves every item alone. */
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
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'

await server({ MODULES: '+inbox,+bots,+house,+inbox-bot' })
let read
await scriptedRunner('desk', ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') {
		if (last.toolName === 'inbox' && text(last).startsWith('{')) read = JSON.parse(text(last))
		return say('Done')
	}
	if (text(last) === 'fail')
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'broken' })
	if (text(last) === 'ask') return call('ask_person', { body: 'Which one?' })
	if (text(last).startsWith('House news')) return call('inbox', {})
	if (text(last).startsWith('paint ')) return call('inbox', { html: text(last).slice(6) })
	return say('Ready')
})
const to = 'echo/echo@desk'
const thread = async (body) => {
	const id = await createThread(body)
	await sendEntry(id, body, to)
	await until(async () => (await view(id)).entries.some(({ data }) => data.answer || data.error))
	return id
}
const question = await thread('ask')
const finished = await thread('finished')
const failure = await thread('fail')
const unread = async () =>
	(await api('GET', '/api/threads')).json
		.filter(({ id }) => [question, finished, failure].includes(id))
		.map(({ unread }) => unread)
const before = await unread()
const create = () => api('POST', '/api/inbox-bot', { name: 'Finch', to })
const { home } = (await create()).json
check(home && home === (await create()).json.home, 'one Inbox bot even when started twice')
if (!home) done()
const window = async () => (await api('GET', '/api/inbox-bot')).json
await until(async () => read)
check(!(await view(home)).entries.length, 'watching the house does not post a message')
check(
	read?.questions[0]?.thread === question &&
		read.failures[0]?.thread === failure &&
		read.finished.some((row) => row.thread === finished) &&
		read.lastHour.some((row) => row.thread === finished) &&
		JSON.stringify(await unread()) === JSON.stringify(before),
	'sees questions, failures, Activity and Finished without clearing anything',
	JSON.stringify(read),
)
await sendEntry(home, 'paint first', 'Finch')
await answered(home, 1)
check((await window()).html === 'first', 'a message to the bot can change its window')
await sendEntry(home, 'paint second', 'Finch')
await answered(home, 2)
check((await window()).html === 'second', 'the second painting replaces the first')
await thread('paint other')
check((await window()).html === 'second', 'another agent cannot change the window')
done()
