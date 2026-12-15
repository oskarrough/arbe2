/** Discovery is automatic. A promise and its fix land in one check; the bot can arrange its own follow-up for silence. */
import {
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

const modules = { MODULES: '+inbox-bot,+bots,+inbox' }
const first = await server(modules)
const wakes = []
await scriptedRunner('desk', ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say('')
	wakes.push(text(last))
	if (text(last).includes('<script-found>') && !text(last).startsWith('House news'))
		return call('schedule', {
			in: '1s',
			instructions: 'Check whether the promised retest happened.',
		})
	if (text(last).includes('promised retest'))
		return call('schedule', { in: '1h', instructions: 'Check again later.' })
	return say('')
})
const { home } = (await api('POST', '/api/inbox-bot', { name: 'Finch', to: 'echo/echo@desk' })).json
const tasks = async () => (await api('GET', `/api/threads/${home}/schedule`)).json
const discovery = async () => (await tasks()).find((task) => task.script)
const task = await until(async () => wakes.length && discovery())
check(task && wakes.length === 1, 'one first look and a scheduled script', JSON.stringify(wakes))
if (!task) done()
const original = await createThread('Prototype')
const fix = await createThread('Fix visiting bot mentions')
await sendEntry(original, 'love it')
await sendEntry(fix, 'Me too.')
// Bring the automatic run forward. Run now would ask the model even on a quiet run.
const soon = () => api('POST', '/api/schedule', { edit: task.id, in: '1s', every: '5m' })
await soon()
check(
	(await until(async () => (await discovery())?.runs.at(-1)?.quiet)) && wakes.length === 1,
	'two posts of chatter cost no wake',
	JSON.stringify(await tasks()),
)
const link = (
	await sendEntry(
		fix,
		`Fix confirmed bug in ${original}/123: opening @Designer from bot ignored a visiting bot already in the thread.`,
	)
).json.entry
const promise = (
	await sendEntry(
		original,
		'The prototype can go ahead without the mentions fix, but we owe you a retest here once it’s live.',
	)
).json.entry
await sendEntry(fix, 'Landed a48c1947 on main, not deployed.')
await sendEntry(original, 'Thanks')
await soon()
const found = await until(
	async () =>
		wakes.length >= 2 && (await view(home)).entries.find((entry) => entry.data.found)?.data.found,
)
check(
	found?.includes(`${original}/${promise}`) &&
		found.includes(`${fix}/${link}`) &&
		wakes.length === 2,
	'one wake names both threads despite a later acknowledgement',
	JSON.stringify(wakes),
)
check(
	await until(
		async () => wakes.length === 3 && (await tasks()).some((task) => task.agent && !task.script),
	),
	'a check the bot set wakes it in silence',
	JSON.stringify(wakes),
)
const personal = (
	await api('POST', '/api/schedule', {
		thread: home,
		in: '2d',
		instructions: 'Our next appointment',
	})
).json.id
await kill(first)
const disabled = await server({ MODULES: '-inbox-bot' })
await online('desk')
check(
	await until(async () => (await tasks()).length === 1 && (await tasks())[0].id === personal),
	'turning the module off stops discovery and its follow-ups but not a person’s task',
)
await kill(disabled)
const resumed = await server(modules)
await online('desk')
const restored = await until(discovery)
check(
	restored && (await tasks()).length === 2,
	'turning it on gives the existing bot one discovery task',
)
await api('POST', '/api/schedule', { edit: restored.id, in: '1s', every: '5m' })
check(
	(await until(async () => wakes[3], 45000))?.includes(`${original}/${promise}`) &&
		wakes[3].startsWith('House news') &&
		wakes.length === 4,
	'one catch-up after re-enabling the bot includes discovery due during the same burst',
	JSON.stringify(wakes),
)
await api('POST', '/api/schedule', { cancel: restored.id })
await kill(resumed)
await server(modules)
await online('desk')
check(!(await discovery()), 'a cancelled check stays cancelled after restart')
check(await until(async () => wakes.length === 5, 45000), 'a quiet restart still gets a catch-up')
done()
