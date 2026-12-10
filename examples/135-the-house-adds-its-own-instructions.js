import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	check,
	configDir,
	createThread,
	done,
	sendEntry,
	say,
	scriptedRunner,
	server,
} from './lib.js'

const own = 'Keep the house wording.\n'
const file = path.join(configDir, 'arbe.json')
const original = JSON.stringify({ sharedInstructions: own })
writeFileSync(file, original)
await server({ MODULES: '+director,+memory' })
const settings = async () => (await api('GET', '/api/server')).json.settings.sharedInstructions
const migrated = await settings()
check(
	migrated.useDefault === false && migrated.own === own,
	'a house with its own instructions keeps them and starts with the default off',
	migrated,
)
check(
	readFileSync(`${file}.before-shared-instructions`, 'utf8') === original,
	'the old settings are backed up beside the converted file',
)

await scriptedRunner('laptop', () => say('ok'))
const thread = await createThread('Shared instructions')
let turns = 0
const shared = async () => {
	await sendEntry(thread, `turn ${++turns}`, 'echo/echo@laptop')
	await answered(thread, turns)
	const { conversation } = (await api('GET', `/api/threads/${thread}`)).json.agents[0]
	const { sections } = (await api('GET', `/api/conversations/${conversation}/prompt`)).json
	return sections.find(({ key }) => key === 'shared-instructions')?.text
}
check((await shared()) === own, 'agents read only the old custom text after the update')

const save = async (sharedInstructions) => {
	const result = await api('POST', '/api/settings', { sharedInstructions })
	check(
		result.status === 201 && result.json.restarts === false,
		'shared instructions save without restarting',
		result.json,
	)
}

await save({ useDefault: true })
check(
	(await shared()) === [migrated.default, own].join('\n\n'),
	'turning the default on adds it ahead of the house instructions',
)
await save({ useDefault: false, own: '' })
check(!(await shared()), 'turning the default off and clearing the house text leaves neither')

const live = await api('POST', '/api/settings', {
	memory: { model: 'echo/echo@laptop', compactAt: 20000 },
	director: { model: 'echo/echo@laptop', jev: false, context: 5, timeout: 1, burst: 0 },
})
check(live.json.restarts === false, 'memory and director settings save together without restarting')
const { memory, director } = (await api('GET', '/api/server')).json.settings
check(
	memory.model === 'echo/echo@laptop' && memory.compactAt === 20000,
	'memory shows its new settings',
)
check(
	director.model === 'echo/echo@laptop' &&
		!director.jev &&
		director.context === 5 &&
		director.timeout === 1 &&
		director.burst === 0,
	'the director shows its new settings',
)

done()
