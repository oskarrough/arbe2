/**
 * A runner renamed, as Tailscale renames a machine: everything that asks it follows, the thread agent, the bot, the
 * scheduled task and the composer's pick, and a runner connected at the time keeps working under the new name without
 * a restart, its saved key moving with it. A task waiting for it to come online waits for it under the new name. A name already taken is refused. The server's own runner keeps its new
 * name across a restart.
 */
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { hostname } from 'node:os'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import {
	answered,
	answers,
	api,
	base,
	check,
	configDir,
	createThread,
	done,
	home,
	keyFor,
	kill,
	online,
	sendEntry,
	repo,
	runner,
	server,
	until,
} from './lib.js'

let house = await server({ MODULES: '-auto-title,-memory' })
const machine = await runner('osk1')
const saved = JSON.parse(readFileSync(path.join(configDir, 'key.osk1'), 'utf8'))

const id = await createThread('on osk1')
await sendEntry(id, 'hello', 'echo/echo@osk1')
await answered(id)
await api('POST', '/api/bots', { name: 'wren', to: 'echo/echo@osk1' })
const task = (
	await api('POST', '/api/schedule', {
		instructions: 'the brief',
		to: { runner: 'osk1', model: 'echo/echo' },
		in: '1h',
	})
).json
// Online already, it runs at once, then waits for the runner to come online again
const watch = (
	await api('POST', '/api/schedule', {
		instructions: 'back online',
		to: { runner: 'osk1', model: 'echo/echo' },
		when: { event: 'online', runner: 'osk1' },
		count: 2,
	})
).json
const runsOf = async (task) =>
	(await api('GET', '/api/threads')).json.filter((row) => row.parent === task.thread)
await until(async () => (await runsOf(watch)).length === 1)
await api('POST', `/api/threads/${id}/draft`, {
	key: 'next',
	pick: { agent: { model: 'echo/echo', runner: 'osk1' }, bots: [] },
})

await keyFor('laptop')
const [toRunner, toBot] = [
	await api('POST', '/api/runners/osk1/rename', { name: 'laptop' }),
	await api('POST', '/api/runners/osk1/rename', { name: 'wren' }),
]
check(
	toRunner.status === 409 &&
		toRunner.json.error === 'laptop is already a runner; pick another name' &&
		toBot.status === 400 &&
		toBot.json.error === 'wren is a bot; pick another name',
	'a name another runner or a bot has is refused, and nothing moves',
	JSON.stringify([toRunner, toBot]),
)

const renamed = await promisify(execFile)(
	process.execPath,
	['bin.js', 'runner', 'rename', 'osk1', 'hetzner', '--server', base],
	{ cwd: repo, timeout: 8000 },
)
const listed = (await api('GET', '/api/runners')).json
check(
	renamed.stdout.includes('osk1 is hetzner now') &&
		listed.some((one) => one.name === 'hetzner' && one.online) &&
		!listed.some((one) => one.name === 'osk1') &&
		machine.exitCode === null,
	'`arbe runner rename` renames a connected runner, which stays online under its new name with no restart',
	JSON.stringify([renamed.stdout, listed.map((one) => [one.name, one.online])]),
)

await sendEntry(id, 'still there?')
let thread = await answered(id, 2)
check(
	thread.agents[0]?.to?.runner === 'hetzner' &&
		answers(thread).at(-1)?.data.body === 'echo@hetzner heard: still there?',
	"the thread's agent runs on it under its new name, and the runner itself answers to it",
	JSON.stringify([thread.agents, answers(thread).at(-1)?.data.body]),
)

const asked = await createThread('ask wren')
await sendEntry(asked, 'hi wren', 'wren')
thread = await answered(asked)
const wren = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'wren')
check(
	wren?.to.runner === 'hetzner' && answers(thread)[0]?.data.body === 'echo@hetzner heard: hi wren',
	'a bot that ran there runs there under the new name',
	JSON.stringify([wren?.to, answers(thread)]),
)

const moved = await until(async () => {
	const one = (await api('GET', '/api/schedule')).json.find((each) => each.id === task.id)
	return one?.to?.runner === 'hetzner' && one
})
await api('POST', '/api/schedule', { run: task.id })
const child = await until(async () =>
	(await api('GET', '/api/threads')).json.find((row) => row.parent === task.thread),
)
thread = child && (await answered(child.id))
check(
	Boolean(moved) &&
		thread?.agents[0]?.to?.runner === 'hetzner' &&
		answers(thread)[0]?.data.body.startsWith('echo@hetzner heard:'),
	'a scheduled task that asked it asks it under the new name, and runs there',
	JSON.stringify([moved, thread?.agents, thread && answers(thread)]),
)

const draft = (await api('GET', `/api/threads/${id}/draft`)).json.draft
const kept = JSON.parse(readFileSync(path.join(configDir, 'key.hetzner'), 'utf8'))
check(
	draft?.pick?.agent?.runner === 'hetzner' && kept.key === saved.key && kept.name === 'hetzner',
	'the pick waiting in the composer follows, and the runner keeps its key under its new name',
	JSON.stringify([draft?.pick, kept.name]),
)

// Gone while connected under its new name, it goes offline under that name
const gone = (
	await api('POST', '/api/schedule', {
		instructions: 'hetzner went',
		to: { runner: 'hetzner', model: 'echo/echo' },
		when: { event: 'offline', runner: 'hetzner' },
	})
).json
await kill(machine)
const wentOffline = await until(async () => (await runsOf(gone)).length === 1, 8000)
check(
	Boolean(wentOffline),
	'a runner renamed while connected goes offline under its new name, and a task waiting for that runs',
	JSON.stringify(await runsOf(gone)),
)
await runner('hetzner')

// The server's own runner: renamed, it comes back under that name when the server starts again
async function restartWithOwnRunner(name) {
	await kill(house)
	house = await server({ MODULES: '-auto-title,-memory', HOME: home }, { args: [] })
	// The online line follows the handshake, even when Pi takes a while to start.
	while (!house.printed.includes(`runner   ${name} online`)) await once(house.stdout, 'data')
}
const own = hostname()
await restartWithOwnRunner(own)
await api('POST', `/api/runners/${own}/rename`, { name: 'house' })
await restartWithOwnRunner('house')
await online('hetzner', 15000)
const after = (await api('GET', '/api/runners')).json
check(
	after.some((one) => one.name === 'house' && one.own && one.online) &&
		!after.some((one) => one.name === own) &&
		after.some((one) => one.name === 'hetzner' && one.online),
	"the server's own runner starts again under its new name, and a renamed runner reconnects under its own",
	JSON.stringify(after.map((one) => [one.name, one.own, one.online])),
)
const watched = await until(async () => (await runsOf(watch)).length === 2, 8000)
check(
	Boolean(watched),
	'a task waiting for it to come online runs when it comes back under its new name',
	JSON.stringify(await runsOf(watch)),
)
await sendEntry(id, 'after the restart')
thread = await answered(id, 3)
check(
	answers(thread).at(-1)?.data.body === 'echo@hetzner heard: after the restart',
	'its threads still reach it after the restart',
	answers(thread).at(-1)?.data.body,
)
done()
