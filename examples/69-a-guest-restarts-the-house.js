/** Everyone can restart the house, even where Node can't replace the current process. */
import { api, check, done, server, until } from './lib.js'

// Native Windows Node exposes execve, but calling it reports that it isn't available.
const noExec = `process.execve=()=>{throw Object.assign(new Error('execve unavailable'),{code:'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM'})}`
await server({ NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(noExec)}` })
const { json: thread } = await api('POST', '/api/threads', { title: 'After restart' }, 'ana')
let boot = thread.boot
for (const person of ['ana', undefined]) {
	const restarted = await api('POST', '/api/restart', undefined, person)
	check(restarted.status === 201 && restarted.json.restarts, 'Restart asks the house to come back')
	const back = await until(async () => {
		const { json } = await api('POST', `/api/threads/${thread.id}/read`, {}, 'ana')
		return json.boot && json.boot !== boot && json.boot
	}, 12000)
	check(
		Boolean(back),
		`the same house and guest's invite come back after ${person ? 'a guest' : 'the owner'} restarts`,
	)
	if (!back) break
	boot = back
}
done()
