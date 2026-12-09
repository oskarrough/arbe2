/** Memory, recaps and titles whose set model's runner is offline are written by the model they'd use unset. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	check,
	configDir,
	createThread,
	done,
	keyFor,
	linesOf,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	until,
	view,
} from './lib.js'

writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({
		memory: { model: 'echo/echo@away' },
		recap: { model: 'echo/echo@away' },
		'auto-title': { model: 'echo/echo@away' },
	}),
)
await server({ MODULES: '+memory,+recap' })
await keyFor('away')
await scriptedRunner('desk', ({ messages }) => {
	const system = text(messages[0])
	if (system.startsWith('# Recap')) return say('- [ ] Lock the orchard gate.')
	if (system.startsWith('You are a title generator')) return say('Orchard gate')
	if (text(messages.at(-1)).includes('<input>')) return say('oskar: Keep the orchard gate locked.')
	return say('ok')
})
const id = await createThread('gate')
await sendEntry(id, 'hi', 'echo/echo@desk')
await answered(id)
await api('POST', `/api/threads/${id}/memory`, { on: true })
// Asked to title it again; the answer waits for the title, so it's watched on the thread instead
api('POST', `/api/threads/${id}/auto-title`, {}).catch(() => {})
check(
	await until(async () => (await view(id)).title === 'Orchard gate'),
	'a thread is titled though the title model’s runner is offline',
)
await sendEntry(id, 'Keep the orchard gate locked. '.repeat(40), null)
await api('GET', `/api/threads/${id}/memory`)
check(
	await until(async () =>
		(await linesOf(id)).some((line) => line.text.includes('orchard gate locked')),
	),
	'memory writes its lines',
)
await api('GET', `/api/threads/${id}/recap?open`)
check(
	await until(async () =>
		(await api('GET', `/api/threads/${id}/recap`)).json.page?.includes('Lock the orchard gate'),
	),
	'the recap is written',
)
done()
