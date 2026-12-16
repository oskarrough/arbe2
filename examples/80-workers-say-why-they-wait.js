/** One branch lists its workers' reasons, even when their reports aren't unread. */
import WebSocket from 'ws'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
	api,
	base,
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

await server({ MODULES: '+thread-status,+inbox,+schedule,-auto-title' })
const lead = await createThread('Ship the kit')
const rows = async () => (await api('GET', `/api/threads/${lead}/thread-status`)).json
const empty = await rows()
check(
	Array.isArray(empty) && !empty.length,
	'the branch starts with no workers',
	JSON.stringify(empty),
)
if (!Array.isArray(empty)) done()
const branch = `thread-status/${lead}`
const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
const shown = new Map()
let ready = false
socket.onmessage = ({ data }) => {
	const frame = JSON.parse(String(data))
	if (frame.view !== branch) return
	if (frame.reset) shown.clear()
	for (const { key, row } of frame.put) shown.set(key, row.reason)
	for (const key of frame.del) shown.delete(key)
	ready = true
}
socket.onopen = () => socket.send(JSON.stringify({ sub: branch }))
check(await until(async () => ready), 'the page can follow the same branch live')

const child = async (title, parent = lead) =>
	(await api('POST', '/api/threads', { title, parent })).json.id
const running = await child('Run the tests')
const waiting = await child('Review the results', running)
const report = await child('Check the copy')
const question = await child('Check the draft')
const failure = await child('Build the preview')
const offline = await child('Check Windows')
const archived = await child('Earlier attempt')
const quiet = await child('No note to leave')
const runner = await scriptedRunner('desk', ({ messages }) => {
	const last = messages.at(-1)
	if (last.role === 'toolResult') return say('I can continue later.')
	const body = text(last)
	if (body.includes('work')) return call('bash', { command: 'sleep 120' })
	if (body.includes('approval'))
		return call('ask_person', { body: 'Ship the release notes?\nThey are ready.' })
	if (body.includes('preview'))
		return { ...say(''), stopReason: 'error', errorMessage: 'No space left\nStack trace' }
	if (body.includes('Leave nothing')) return say('')
	if (body.includes('listing')) return call('threads', { under: lead })
	return say('The wording is ready.\nOne typo fixed.')
})
const remote = await scriptedRunner('laptop', () => say('Not yet.'))
const desk = 'echo/echo@desk'
await sendEntry(report, 'Check the copy', desk)
const silent = await sendEntry(quiet, 'Leave nothing', desk)
await until(async () =>
	(await api('GET', `/api/threads/${quiet}/trail?entry=${silent.json.entry}`)).json.some(
		(step) => step.kind === 'answered',
	),
)
await sendEntry(question, 'Get approval', desk)
await sendEntry(failure, 'Build the preview', desk)
await sendEntry(waiting, 'Get set', desk)
await sendEntry(running, 'Do the work', desk)
await api('POST', `/api/threads/${archived}/archive`, { archived: true })
await until(async () =>
	(await rows()).some((row) => row.id === running && row.reason.kind === 'working'),
)
await api('POST', '/api/schedule', {
	thread: waiting,
	instructions: 'Review their report.',
	after: running,
})
await until(async () =>
	(await api('GET', '/api/runners')).json.some((row) => row.name === 'laptop' && row.online),
)
await sendEntry(offline, 'Learn this model', 'echo/echo@laptop')
await until(async () => (await view(offline)).entries.some((entry) => entry.data.answer))
remote.close()
await until(async () =>
	(await api('GET', '/api/runners')).json.some((row) => row.name === 'laptop' && !row.online),
)
await sendEntry(offline, 'Check Windows', 'echo/echo@laptop')
await until(async () => (await view(report)).entries.some((entry) => entry.data.answer))
await api('POST', `/api/threads/${report}/read`, {})
const states = await until(async () => {
	const listed = new Map((await rows()).map((row) => [row.id, row.reason]))
	return (
		listed.size === 7 &&
		listed.get(question)?.kind === 'question' &&
		listed.get(waiting)?.kind === 'thread' &&
		listed.get(offline)?.kind === 'offline' &&
		listed.get(failure)?.kind === 'failed' &&
		listed.get(report)?.kind === 'done' &&
		listed
	)
})
check(states?.get(quiet)?.kind === 'idle', 'a silent turn leaves no report to link')
check(states?.get(running)?.since > 0, 'a working thread says since when')
check(states?.get(waiting)?.thread === running, 'the nested worker names what it waits for')
check(states?.get(offline)?.runner === 'laptop', 'offline names the runner')
for (const [id, firstLine] of [
	[question, 'Ship the release notes?'],
	[report, 'The wording is ready.'],
]) {
	const reason = states?.get(id)
	const message =
		reason?.address &&
		(await api('GET', `/api/messages/${reason.address.split('/').at(-1)}?thread=${id}`)).json.entry
	check(
		reason?.text === firstLine && message?.data.body.startsWith(firstLine),
		'the first line opens its message',
	)
}
check(
	states?.get(failure)?.text?.includes('No space left') &&
		!states.get(failure).text.includes('Stack trace'),
	'a failure says why in one line',
)
const list = async (...flags) =>
	(
		await promisify(execFile)(process.execPath, [
			'bin.js',
			'--server',
			base,
			'thread',
			'ls',
			'--under',
			String(lead),
			...flags,
		])
	).stdout
const listed = (await list('--json'))
	.trim()
	.split('\n')
	.map((line) => JSON.parse(line))
check(
	listed.find((row) => row.id === report)?.reason.address === states?.get(report)?.address &&
		(await list('-q')).trim() === listed.map((row) => row.id).join('\n'),
	'a script can list worker reasons or just their thread numbers',
)
const cli = await list()
check(
	cli.includes(states?.get(report)?.address) && !cli.includes('Earlier attempt'),
	'the CLI shows the same branch and report address',
)
await sendEntry(lead, 'Get the listing', desk)
const tool = await until(async () => {
	const page = await view(lead)
	if (!page.entries.some((entry) => entry.data.answer)) return false
	const conversation = (await api('GET', `/api/conversations/${page.agents[0].conversation}`)).json
	return conversation.entries
		.flatMap((entry) => entry.model ?? [])
		.find((message) => message.role === 'toolResult' && message.toolName === 'threads')
})
check(
	tool &&
		text(tool).includes(states?.get(report)?.address) &&
		!text(tool).includes('Earlier attempt'),
	'the agent reads the same branch and report address',
)
check(
	await until(
		async () => shown.get(question)?.kind === 'question' && shown.get(waiting)?.kind === 'thread',
	),
	'the page gets the new worker reasons without reopening',
)
await api('POST', `/api/threads/${question}/inbox`, {
	dismiss: Number(states?.get(question)?.address.split('/').at(-1)),
})
check(
	await until(async () => shown.get(question)?.kind === 'done'),
	'dismissing the question updates the branch',
)
await api('POST', `/api/threads/${running}/archive`, { archived: true })
check(
	await until(async () => !shown.has(running) && shown.has(waiting)),
	'an archived parent leaves, but its open child stays',
)
socket.close()

runner.close()
done()
