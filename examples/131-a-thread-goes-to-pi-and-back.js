/** A thread's agent is a pi session in its folder, which `pi --resume` there lists, named after the thread; a pi
 * session there starts a thread again, the folder written as the model picker takes it, `~` included. */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { answered, api, check, done, home, runner, server, until, view } from './lib.js'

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

const brought = await api('POST', '/api/pi-sessions', {
	runner: 'here',
	dir: '~/project',
	session: sessions?.[0]?.id,
})
const copy = brought.json?.id && (await view(brought.json.id))
check(
	copy?.entries.some((entry) => entry.data.body === 'Where does the keeper sleep?'),
	'and starts a thread from it again',
	JSON.stringify(brought.json),
)
check(
	(await api('GET', `/api/threads/${brought.json?.id}/pi-sessions`)).json?.from?.runner === 'here',
	'which says where it came from',
)

done()
