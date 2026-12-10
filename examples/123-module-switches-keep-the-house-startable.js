import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { api, check, configDir, done, server } from './lib.js'

writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ modules: ['bots', 'mermaid'] }))
const house = await server({ MODULES: '' })
const save = async (modules, others = {}) => {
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
	const result = await api('POST', '/api/settings', { modules, ...others })
	if (!result.json.restarts) throw new Error(JSON.stringify(result.json))
	await started
	return (await api('GET', '/api/server')).json.modules
}

const switched = await save(
	{ bots: false, notes: true },
	{ sharedInstructions: { own: 'Keep replies short.' } },
)
check(
	(await api('GET', '/api/server')).json.settings.sharedInstructions.own === 'Keep replies short.',
	'a save with a module switch and live settings keeps both through the restart',
)
check(
	switched.join() === 'mermaid,notes',
	'switching modules in a hand-picked list keeps the other choices when the house restarts',
	switched,
)
const none = await save({ mermaid: false, notes: false })
check(!none.length, 'switching off the last modules leaves none on after restart', none)
const one = await save({ bots: true })
check(
	one.join() === 'bots',
	'switching one module on from an empty list leaves the others off',
	one,
)

done()
