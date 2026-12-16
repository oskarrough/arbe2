/** A thread's agent is a pi session in its folder, which `pi --resume` there lists, named after the thread; a pi
 * session there starts a thread again, the folder written as the model picker takes it, `~` included. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { answered, api, base, check, done, home, runner, server, until, view } from './lib.js'

await server({ MODULES: '+pi-sessions' })
await runner('here')
const project = path.join(home, 'project')
mkdirSync(project)

const { id } = (
	await api('POST', '/api/threads', {
		title: 'Lighthouse',
		body: 'Where does the keeper sleep?',
		to: { runner: 'here', model: 'echo/try', dir: '~/project' },
	})
).json
await answered(id)
const listed = (dir) =>
	api('GET', `/api/pi-sessions?${new URLSearchParams({ runner: 'here', dir })}`).then(
		(response) => response.json,
	)
const sessions = await until(async () => {
	const found = await listed(project)
	return found.length ? found : null
})
check(
	sessions?.[0]?.firstMessage.includes('Where does the keeper sleep?'),
	"the thread is a pi session in its agent's folder",
	JSON.stringify(sessions),
)
await api('POST', `/api/threads/${id}/title`, { title: 'Lamp room' })
check(
	await until(async () => (await listed(project))[0]?.name === 'Lamp room'),
	'renaming the thread renames its session',
)
const tilde = await listed('~/project')
check(
	Array.isArray(tilde) && tilde[0]?.id === sessions?.[0]?.id,
	'the same folder written with ~ lists it too',
	JSON.stringify(tilde),
)

const brought = await promisify(execFile)(process.execPath, [
	'bin.js',
	'--server',
	base,
	'import',
	'here',
	sessions[0].id,
	'--dir',
	'~/project',
	'--json',
])
const { thread } = JSON.parse(brought.stdout)
const copy = await view(thread)
check(
	copy?.entries.some((entry) => entry.data.body === 'Where does the keeper sleep?'),
	'and starts a thread from it again',
	brought.stdout,
)
check(
	(await api('GET', `/api/threads/${thread}/pi-sessions`)).json?.from?.runner === 'here',
	'which says where it came from',
)

done()
