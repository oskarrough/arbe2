/** A pick that fails while the thread agent's runner is offline says so, rather than that the thread has no agent. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	check,
	configDir,
	createThread,
	done,
	routed,
	say,
	scriptedRunner,
	server,
	text,
	until,
} from './lib.js'

writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ director: { timeout: 5, burst: 0.1, model: 'echo/echo@laptop' } }),
)
await server({ MODULES: '+bots,-auto-title,-memory' })
await scriptedRunner('laptop', (request) => {
	const system = text(request.messages.find((m) => m.role === 'system') ?? { content: '' })
	if (system.startsWith('You choose who answers')) throw new Error('chooser unavailable')
	return say('Jeroen here')
})
const away = await scriptedRunner('away', () => say('agent here'))
const post = (id, body, to) =>
	api('POST', `/api/threads/${id}/entries`, { body, ...(to === undefined ? {} : { to }) })
await api('POST', '/api/bots', { name: 'Jeroen', to: 'echo/echo@laptop' })
const id = await createThread('agent away')
await post(id, 'hello', 'echo/echo@away')
await answered(id)
await post(id, 'join us', 'Jeroen')
await answered(id, 2)
away.close()
await until(async () =>
	(await api('GET', '/api/runners')).json.some((row) => row.name === 'away' && !row.online),
)
const failed = await routed(id, (await post(id, 'what now?')).json.entry)
check(
	failed?.picked?.startsWith('Pick failed:') && failed.picked.includes('offline') && !failed.to,
	"a failed pick says the thread agent's runner is offline, and asks no one",
	JSON.stringify(failed),
)
done()
