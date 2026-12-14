/**
 * A restart through the API, with a scheduled task waiting, pages' feeds open and the server's own runner going away
 * under it, prints no errors: what reads the store stops before the store closes
 */
import WebSocket from 'ws'
import { api, base, check, createThread, done, home, server, until } from './lib.js'

const srv = await server({ MODULES: '+schedule', HOME: home }, { args: [] })
let said = ''
srv.stderr.on('data', (chunk) => (said += chunk))
const own = await until(async () =>
	(await api('GET', '/api/runners')).json.find((runner) => runner.online),
)

const id = await createThread('mornings')
const made = await api('POST', '/api/schedule', {
	instructions: 'write the brief',
	thread: id,
	times: ['09:00'],
})
check(made.status < 300, 'a task waits for the morning', JSON.stringify(made.json))

/** Eight pages, as a house open on a few devices has, each with its feeds */
const pages = () =>
	Promise.all(
		Array.from({ length: 8 }, async () => {
			const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
			const frames = []
			socket.onmessage = ({ data }) => frames.push(JSON.parse(String(data)))
			await new Promise((resolve) => (socket.onopen = resolve))
			for (const view of ['runners', 'schedule', 'threads', 'bots'])
				socket.send(JSON.stringify({ sub: view }))
			await until(async () => frames.some((frame) => frame.view === 'runners'))
			return socket
		}),
	)

// The store closing and the runner going race, so it restarts a few times
for (let n = 0; n < 4; n++) {
	await pages()
	const restarting = await api('POST', '/api/restart')
	if (!restarting.json.restarts)
		throw new Error(`the server can't restart in place: ${restarting.json}`)
	const printed = srv.printed.length
	await until(async () => /^ +modules /m.test(srv.printed.slice(printed)), 15000)
	await until(async () =>
		(await api('GET', '/api/runners')).json.some(
			(runner) => runner.name === own.name && runner.online,
		),
	)
}
check(
	(await api('GET', `/api/threads/${id}/schedule`)).json.length === 1,
	'the task still waits after the restart',
)
check(said.trim() === '', 'the restart printed no errors', said)
done()
