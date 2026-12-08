/** A house has a name, the machine's until someone in it gives it another, taken up at once and seen by everyone */
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { api, check, configDir, done, server } from './lib.js'

const house = await server()
const named = async (as) => (await api('GET', '/api/server', undefined, as)).json.house

check((await named()) === os.hostname(), 'a house starts with its machine’s name', await named())

const renamed = await api('POST', '/api/settings', { house: '  Team   A ' })
check(
	renamed.json.house === 'Team A' && renamed.json.restarts === false && house.exitCode === null,
	'renaming it needs no restart',
	JSON.stringify(renamed),
)
check(
	(await named()) === 'Team A',
	'the new name is there at once, its spaces tidied',
	await named(),
)
check((await named('sam')) === 'Team A', 'and a guest sees it too')
check(
	JSON.parse(readFileSync(path.join(configDir, 'arbe.json'), 'utf8')).house === 'Team A',
	'it’s kept in arbe.json',
)
check(
	(await api('POST', '/api/settings', { house: 'Team B' }, 'sam')).status === 201 &&
		(await named()) === 'Team B',
	'a guest can rename it too',
)
await api('POST', '/api/settings', { house: 'Team A' })
check(
	(await api('POST', '/api/settings', { house: 'x'.repeat(61) })).status >= 400,
	'a name longer than 60 characters is refused',
)
check(
	(await api('POST', '/api/settings', { house: 'Half saved', memory: { compactAt: 1 } })).status >=
		400 && (await named()) === 'Team A',
	'a save refused for another setting leaves the name as it was',
)
await api('POST', '/api/settings', { house: '' })
check((await named()) === os.hostname(), 'an empty name brings back the default', await named())

done()
