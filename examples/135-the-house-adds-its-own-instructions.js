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
const house = await server()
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
const shared = async () => {
	const thread = await createThread('Shared instructions')
	await sendEntry(thread, 'hi', 'echo/echo@laptop')
	await answered(thread)
	const { conversation } = (await api('GET', `/api/threads/${thread}`)).json.agents[0]
	const { sections } = (await api('GET', `/api/conversations/${conversation}/prompt`)).json
	return sections.find(({ key }) => key === 'shared-instructions')?.text
}
check((await shared()) === own, 'agents read only the old custom text after the update')

const save = async (sharedInstructions) => {
	const before = house.printed.length
	const started = new Promise((resolve, reject) => {
		const exited = (code) => reject(new Error(`The house did not restart: ${code}`))
		const read = () => {
			if (!/^ +modules /m.test(house.printed.slice(before))) return
			house.off('exit', exited)
			house.stdout.off('data', read)
			resolve(undefined)
		}
		house.once('exit', exited)
		house.stdout.on('data', read)
	})
	const result = await api('POST', '/api/settings', { sharedInstructions })
	if (!result.json.restarts) throw new Error(JSON.stringify(result.json))
	await started
}

await save({ useDefault: true })
check(
	(await shared()) === [migrated.default, own].join('\n\n'),
	'turning the default on adds it ahead of the house instructions',
)
await save({ useDefault: false, own: '' })
check(!(await shared()), 'turning the default off and clearing the house text leaves neither')

done()
