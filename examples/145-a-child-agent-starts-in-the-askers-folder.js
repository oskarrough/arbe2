/** A bot hands work to a new agent in its folder, but not across runners or to another bot. */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	call,
	check,
	dir,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	until,
} from './lib.js'

await server({ MODULES: '+bots,+checkouts' })
mkdirSync(path.join(dir, 'site'))
const route = ({ messages }) => {
	const last = messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say(text(last).trim())
	const ask = text(last).match(/ask (\S+)( in main)?/)
	if (ask)
		return call('send', {
			to: ask[1],
			title: ask[0],
			body: 'where are you?',
			...(ask[2] && { checkout: 'main' }),
		})
	return say('here')
}
await scriptedRunner('office', route)
await scriptedRunner('desk', route)
const { home } = (
	await api('POST', '/api/bots', {
		name: 'lead',
		to: { runner: 'office', model: 'echo/echo', dir: 'site' },
	})
).json
await api('POST', '/api/bots', { name: 'wren', to: 'echo/echo@office' })

for (const [ask, expected] of [
	['ask echo/echo@office', 'site'],
	['ask office in main', 'site'],
	['ask echo/echo@desk', undefined],
	['ask wren', undefined],
]) {
	await sendEntry(home, ask, 'lead')
	const child = await until(async () =>
		(await api('GET', '/api/threads')).json.find((row) => row.parent === home && row.title === ask),
	)
	const agent = child && (await answered(child.id)).agents[0]
	check(
		agent && agent.to.dir === expected,
		`${ask} starts in ${expected ?? 'the runner’s folder'}`,
		JSON.stringify(agent?.to),
	)
}
done()
