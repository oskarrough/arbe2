import { once } from 'node:events'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { api, check, configDir, done, runner, server, until } from './lib.js'

const config = path.join(configDir, 'arbe.json')
const original = JSON.stringify({
	modules: ['+talk', '+status', '-memory', '+jump'],
	memory: { compactAt: 50 },
})
const runnerHome = path.join(configDir, 'runner')
const runnerConfig = path.join(runnerHome, 'arbe', 'arbe.json')
const runnerOriginal = JSON.stringify({ modules: ['-status'] })
mkdirSync(path.dirname(runnerConfig), { recursive: true })
writeFileSync(config, original)
writeFileSync(runnerConfig, runnerOriginal)

const house = await server({ MODULES: '-send' })
const info = (await api('GET', '/api/server')).json
check(
	info.modules.includes('terminal-status') &&
		info.off.includes('send') &&
		!info.modules.includes('memory'),
	'the new names keep the saved switches and MODULES still wins',
	info.modules,
)
check(
	JSON.stringify(JSON.parse(readFileSync(config, 'utf8'))) ===
		JSON.stringify({
			modules: ['+send', '+terminal-status', '-memory'],
			memory: { compactAt: 50 },
		}),
	'the house renames the saved switches and drops one for a module now always on',
)
check(
	readFileSync(`${config}.before-module-list`, 'utf8') === original,
	'the house backs up the old settings verbatim',
)

await api('POST', '/api/threads', { title: 'Terminal status' })
const startRunner = async (name, env = {}) => {
	const child = await runner(name, { wait: false, env: { STATUS: '1', ...env } })
	const output = { text: '' }
	child.stdout.on('data', (chunk) => (output.text += chunk))
	await until(async () => output.text.includes(`as ${name}.`))
	return output
}
const enabled = await startRunner('enabled')
const disabled = await startRunner('disabled', { XDG_CONFIG_HOME: runnerHome })
check(
	JSON.parse(readFileSync(runnerConfig, 'utf8')).modules.join() === '-terminal-status' &&
		readFileSync(`${runnerConfig}.before-module-list`, 'utf8') === runnerOriginal,
	'a standalone runner converts and backs up its own settings',
)
await until(async () => enabled.text.includes(']7501;state=idle'))
const stopped = once(house, 'exit')
house.kill('SIGTERM')
await stopped
await until(async () => disabled.text.includes('disconnected from'))
check(!disabled.text.includes(']7501;'), 'terminal status stays off on the standalone runner')

await server({ MODULES: '-send' })
check(
	readdirSync(configDir).filter((name) => name.startsWith('arbe.json.before-module-list'))
		.length === 1,
	'the next startup does not convert or back up the settings again',
)
done()
