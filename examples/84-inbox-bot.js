/** One home, one window and an owner's Inbox read that leaves every item alone. */
import {
	answered,
	api,
	call,
	check,
	createThread,
	done,
	kill,
	online,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	until,
	view,
} from './lib.js'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'

const modules = { MODULES: '+inbox,+bots,+insights,+inbox-bot' }
const first = await server(modules)
let checks = 0
let read
let watching
let chatting
await scriptedRunner('desk', ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') {
		if (last.toolName === 'inbox' && text(last).startsWith('{')) read = JSON.parse(text(last))
		return say('Done')
	}
	if (text(last) === 'fail')
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'broken' })
	if (text(last) === 'ask') return call('ask_person', { body: 'Which one?' })
	if (text(last).startsWith('House news')) {
		checks++
		watching ??= getCurrentSystemPrompt(messages)
		return call('inbox', {})
	}
	if (text(last) === 'read') return call('inbox', {})
	if (text(last).startsWith('paint ')) {
		chatting = getCurrentSystemPrompt(messages)
		return call('inbox', { html: text(last).slice(6) })
	}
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
		read.history?.finished.some((row) => row.thread === finished) &&
		read.history.lastHour.some((row) => row.thread === finished && Date.parse(row.at)) &&
		JSON.stringify(await unread()) === JSON.stringify(before),
	'sees questions, failures, Activity and Finished without clearing anything',
	JSON.stringify(read),
)
const asked = read.questions[0].message
const custom = 'Keep an eye on the print deadline.'
await api('POST', '/api/bots', { name: 'Finch', instructions: custom })
await sendEntry(home, 'paint choice', 'Finch')
await answered(home, 1)
await api('POST', `/api/threads/${question}/inbox`, { dismiss: asked })
await kill(first)
await server(modules)
await online('desk')
check(
	(await until(async () => !read.questions.length, 45000)) && checks === 2,
	'a restart catches up with the pending dismissal once',
)
check(read.window === 'choice', 'closing a question leaves the window in place for the next check')
await sendEntry(home, 'paint first', 'Finch')
await answered(home, 2)
const open = JSON.stringify({ thread: question, message: asked })
const failed = JSON.stringify({ thread: failure, message: read.failures[0].answers[0].id })
check(
	chatting.includes(custom) &&
		watching.includes(open) &&
		!chatting.includes(open) &&
		watching.includes(failed) &&
		chatting.includes(failed),
	'chat gets current questions and failures alongside the owner’s own instructions',
)
check((await window()).html === 'first', 'a message to the bot can change its window')
await sendEntry(home, 'paint second', 'Finch')
await answered(home, 3)
check((await window()).html === 'second', 'the second painting replaces the first')
await sendEntry(home, 'read', 'Finch')
await answered(home, 4)
check(read.window === 'second', 'the bot sees what the owner sees in its window')
await thread('paint other')
check((await window()).html === 'second', 'another agent cannot change the window')
done()
