/**
 * One machine runs several houses side by side, each with its own threads, owner key and port, and every arbe command
 * reaches the one `--house` names: `arbe house new` makes one and starts it, with `-d` in the background, printing the link that opens it, `arbe server start --house` starts it again,
 * `arbe server stop` stops it, `arbe house ls` says which are up, and `arbe house remove` deletes a stopped named house.
 * Plain `arbe` starts nothing: it prints its help.
 */
import { execFile } from 'node:child_process'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { check, command, done, kill, repo, until } from './lib.js'

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'arbe-houses-')))
/** @type {NodeJS.ProcessEnv} */
const env = { ...process.env, XDG_DATA_HOME: tmp, XDG_CONFIG_HOME: tmp, HOME: tmp }
for (const name of [
	'PORT',
	'SERVE_PORT',
	'DB_PATH',
	'ARBE_HOUSE',
	'ARBE_DESKTOP_HOUSE',
	'HOST',
	'MODULES',
])
	delete env[name]
const started = new Set()
process.on('exit', () => {
	for (const pid of started)
		try {
			process.kill(pid, 'SIGKILL')
		} catch {}
	rmSync(tmp, { recursive: true, force: true })
})

const runArbe = async (args, answer = undefined) => {
	const run = promisify(execFile)(process.execPath, [path.join(repo, 'bin.js'), ...args], {
		cwd: tmp,
		env,
		timeout: 40_000,
	})
	if (answer !== undefined)
		run.child.stdin?.end(`${answer}
`)
	return (await run).stdout
}
const arbe = (...args) => runArbe(args)
const remove = (name, answer = undefined) => runArbe(['house', 'remove', name], answer)
const where = (name) =>
	JSON.parse(readFileSync(path.join(tmp, 'arbe', 'houses', name, 'ports.json'), 'utf8'))

await arbe()
const copy = JSON.parse(await arbe('--version', '--json'))
check(
	copy.version && copy.what && copy.release === null,
	'a script can identify this copy of arbe without a house',
)
check(!(await arbe('house', 'ls')).includes(' up '), 'plain arbe starts no house')
const flagsAlone = await arbe('--no-runner').catch((error) => error)
check(
	flagsAlone.code === 1 && flagsAlone.stderr.includes('arbe server run --no-runner'),
	'flags alone start nothing, and say which line does',
	flagsAlone.stderr,
)

for (const command of [
	['thread', 'ls'],
	['server', 'start'],
]) {
	const missing = await arbe(...command, '--house', 'north').catch((error) => error)
	check(
		missing.code === 1 &&
			missing.stderr.includes('no house north; make it with `arbe house new north`') &&
			!existsSync(path.join(tmp, 'arbe', 'houses', 'north')),
		`arbe ${command[0]} on a house nobody made makes nothing, and names the line that does`,
		missing.stderr,
	)
}
const key = (name) => readFileSync(path.join(tmp, 'arbe', 'houses', name, 'owner.key'), 'utf8')
// Start with an old first house and an old named one, as they would be on disk before the update.
const firstPorts = path.join(tmp, 'arbe', 'ports.json')
const old = path.join(tmp, 'arbe', 'houses', 'old')
mkdirSync(old, { recursive: true })
writeFileSync(firstPorts, JSON.stringify({ port: 3000, servePort: 3001 }))
writeFileSync(path.join(old, 'ports.json'), JSON.stringify({ port: 3100, servePort: 3101 }))
await arbe('server', 'start', '--no-runner')
const firstPair = JSON.parse(readFileSync(firstPorts, 'utf8'))
started.add(firstPair.pid)
check(
	firstPair.port >= 23000 &&
		firstPair.port % 10 === 0 &&
		firstPair.servePort === firstPair.port + 1,
	'the first house moves off 3000 onto its own pair',
)
const retired = await arbe('stop').catch((error) => error)
check(
	retired.code === 1 && (await arbe('house', 'ls')).includes(' up '),
	'bare stop cannot stop a server',
)
await arbe('server', 'stop')
for (const args of [
	['start', '-d'],
	['server', 'start', '-d'],
	['server', 'run', '--detach'],
]) {
	const refused = await arbe(...args, '--no-runner').catch((error) => error)
	check(
		refused.code === 1 && !(await arbe('house', 'ls')).includes(' up '),
		`arbe ${args.join(' ')} starts nothing`,
	)
}
await arbe('--house', 'old', 'server', 'start', '--no-runner')
started.add(where('old').pid)
const moved = where('old')
check(
	moved.port >= 23010 &&
		moved.port % 10 === 0 &&
		moved.servePort === moved.port + 1 &&
		moved.port !== firstPair.port,
	'a named house moves off 3100 without taking a stopped house’s ports',
)
await arbe('server', 'stop', '--house', 'old')
check(
	JSON.parse(readFileSync(firstPorts + '.bak', 'utf8')).port === 3000 &&
		JSON.parse(readFileSync(path.join(old, 'ports.json.bak'), 'utf8')).port === 3100,
	'both old pairs are backed up',
)
await arbe('server', 'start', '--no-runner')
const resumed = JSON.parse(readFileSync(firstPorts, 'utf8'))
started.add(resumed.pid)
check(
	resumed.port === firstPair.port && resumed.servePort === firstPair.servePort,
	'the first house keeps its new ports too',
)
await arbe('server', 'stop')

// Every suite's houses start from 23010, so with suites running side by side another can take the port picked before
// this one listens: then move it to a random port of its own and start again.
const newHouse = async (name, tries = 0) => {
	const json = name === 'south' && !tries
	const said = await (
		tries
			? arbe('server', 'start', '--house', name, '--no-runner')
			: arbe('house', 'new', name, json ? '--json' : '-d', '--no-runner')
	).catch((error) => error)
	if (typeof said === 'string') return { said, json }
	if (!said.stderr?.includes('is in use') || tries >= 3) throw said
	const spare = 24000 + 10 * Math.floor(Math.random() * 700)
	writeFileSync(
		path.join(tmp, 'arbe', 'houses', name, 'ports.json'),
		JSON.stringify({ port: spare, servePort: spare + 1 }),
	)
	return newHouse(name, tries + 1)
}

for (const name of ['north', 'south']) {
	if (name === 'south') {
		env.PORT = String(where('north').port)
		env.SERVE_PORT = String(where('north').servePort)
		env.ARBE_SERVER = `http://127.0.0.1:${env.PORT}`
	}
	const { said, json } = await newHouse(name)
	started.add(where(name).pid)
	if (json) {
		const row = JSON.parse(said)
		check(
			row.name === name && row.up && row.link === `http://127.0.0.1:${where(name).port}`,
			'house new --json returns a running house without exposing the owner key',
		)
	} else
		check(
			said.startsWith(`${name}  http://127.0.0.1:${where(name).port}/#key=${key(name).trim()}\n`) &&
				said.includes(`~/arbe/houses/${name}/arbe.log`),
			`arbe house new ${name} makes it, starts it in the background, and prints the link that opens it as its owner`,
			said,
		)
	const log = readFileSync(path.join(tmp, 'arbe', 'houses', name, 'arbe.log'), 'utf8')
	check(!log.includes(key(name).trim()), `the owner key for ${name} stays out of the server log`)
}
check(
	new Set([firstPair.port, moved.port, where('north').port, where('south').port]).size === 4 &&
		where('north').port >= 23010 &&
		where('south').port >= 23010,
	'each new house skips the pairs of running and stopped houses',
)
const twice = await arbe('house', 'new', 'north').catch((error) => error)
check(
	twice.code === 1 && twice.stderr.includes('arbe server start --house north'),
	'a name is one house: making it again is refused, with the line that starts it',
	twice.stderr,
)

await arbe('new', '--house', 'north', '--to', 'nobody', '--no-wait', 'about the north')
env.DB_PATH = path.join(tmp, 'arbe', 'houses', 'north', 'arbe.sqlite')
env.ARBE_AGENT_OF = env.ARBE_SERVER
const north = await arbe('thread', 'ls', '--house', 'north')
const south = await arbe('thread', 'ls', '--house', 'south')
check(
	north.includes('about the north') && !south.includes('about the north'),
	"a thread in one house isn't in the other",
	`${north}\n${south}`,
)
check(key('north') !== key('south'), 'each house has its own owner key')
const link = await arbe('invite', '--house', 'south')
check(
	link.startsWith(JSON.parse(await arbe('invite', '--house', 'south', '--json')).link),
	'a script gets the same owner link',
)
check(
	link.includes(`http://127.0.0.1:${where('south').port}/#key=${key('south').trim()}`),
	"the owner link is the named house's own",
	link,
)

const asOwner = async (name, route, body) =>
	(
		await fetch(`http://127.0.0.1:${where(name).port}${route}`, {
			method: body ? 'POST' : 'GET',
			headers: { authorization: `Bearer ${key(name).trim()}`, 'content-type': 'application/json' },
			body: body && JSON.stringify(body),
		})
	).json()
const initialModules = (await asOwner('north', '/api/server')).modules
check(initialModules.includes('search'), 'a new house starts with Search on')
// Save north's address in south's runner settings, then name south again without --server.
for (const target of ['north', 'south']) {
	const server = target === 'north' ? ['--server', env.ARBE_SERVER] : []
	const child = command(
		process.execPath,
		[path.join(repo, 'bin.js'), 'runner', '--house', 'south', '--name', 'twin', ...server],
		{
			cwd: tmp,
			env: { ...env, ARBE_KEY: (await asOwner(target, '/api/runners', { name: 'twin' })).key },
		},
	)
	check(
		await until(async () =>
			(await asOwner(target, '/api/runners')).some((row) => row.name === 'twin' && row.online),
		),
		`the runner connects to ${target}`,
	)
	await kill(child)
}
const invited = await asOwner('south', '/api/invites', { name: 'sam' })
check(
	invited.serve ===
		`tailscale serve --bg --https=${where('south').servePort} ${where('south').servePort}`,
	"a named house's Serve line gives it an https port of its own, leaving the first house's address alone",
	invited.serve,
)
check(
	(await asOwner('south', '/api/server')).house === 'south',
	'a house says its name, for its tab',
)

const before = await arbe('house', 'ls')
delete env.ARBE_AGENT_OF
await arbe('server', 'stop', '--house', 'north')
const after = await arbe('house', 'ls')
const row = (list, name) => list.split('\n').find((line) => line.startsWith(`${name} `)) ?? ''
check(
	/ up /.test(row(before, 'north')) &&
		/ down /.test(row(after, 'north')) &&
		/ up /.test(row(after, 'south')),
	'ls says which are up, and stopping one leaves the other running',
	`${before}\n${after}`,
)
// A stale lock from before boot whose pid now belongs to another process must not look up, get that process killed, or block start.
const bystander = command(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'])
const northLock = path.join(tmp, 'arbe', 'houses', 'north', 'arbe.sqlite.lock')
const beforeBoot = new Date(Date.now() - os.uptime() * 1000 - 60_000)
try {
	writeFileSync(northLock, String(bystander.pid))
	utimesSync(northLock, beforeBoot, beforeBoot)
	const stale = await arbe('house', 'ls')
	check(
		/ down /.test(row(stale, 'north')),
		'a stale lock with a reused pid still shows the house as down',
		stale,
	)
	const stopped = await arbe('server', 'stop', '--house', 'north')
	let bystanderAlive = true
	try {
		process.kill(bystander.pid, 0)
	} catch {
		bystanderAlive = false
	}
	check(
		stopped.includes("isn't running") && bystanderAlive,
		'server stop never signals an unrelated process from a stale lock',
		`${stopped} (alive=${bystanderAlive})`,
	)
	// An older house can have no saved module switches. Starting it again must not opt it in.
	writeFileSync(path.join(tmp, 'arbe', 'houses', 'north', 'arbe.json'), '{}')
	const again = await arbe(
		'server',
		'start',
		'--no-runner',
		'--house',
		'north',
		'--address',
		'https://north.tail1.ts.net',
	)
	started.add(where('north').pid)
	check(where('north').port === Number(env.PORT), 'a restart keeps the same port')
	const restartedModules = (await asOwner('north', '/api/server')).modules
	check(!restartedModules.includes('search'), 'an existing house keeps Search off')
	check(
		(await arbe('thread', 'ls', '--house', 'north')).includes('about the north'),
		'a house started again has its threads, on the port it kept',
	)
	check(
		again.startsWith(`north  https://north.tail1.ts.net/#key=${key('north').trim()}\n`) &&
			(await asOwner('north', '/api/link', {})).link.startsWith('https://north.tail1.ts.net/#key='),
		'an address given to start is the one its links use from then on',
		again,
	)
} finally {
	await kill(bystander)
}
await arbe('server', 'stop', '--house', 'north')

const running = await remove('south', 'south').catch((error) => error)
check(
	running.code === 1 && running.stderr.includes('arbe server stop --house south'),
	'a running house cannot be removed',
	running.stderr,
)
const first = await remove('default', 'default').catch((error) => error)
check(
	first.code === 1 && first.stderr.includes('first house'),
	'the first house cannot be removed',
	first.stderr,
)
const otherFolder = path.join(tmp, 'arbe', 'houses', 'backup')
mkdirSync(otherFolder)
const unknown = await remove('backup', 'backup').catch((error) => error)
check(unknown.code === 1 && existsSync(otherFolder), 'removal leaves unrelated folders alone')
const declined = await remove('north', 'no')
check(
	declined.includes('owner key') && key('north').trim(),
	'removal names what it deletes and leaves the house alone without confirmation',
	declined,
)
await remove('north', 'north')
const remaining = await arbe('house', 'ls')
check(
	!row(remaining, 'north') &&
		!existsSync(path.join(tmp, 'arbe', 'houses', 'north')) &&
		/ up /.test(row(remaining, 'south')),
	'confirming removes the whole named house and leaves the other running',
	remaining,
)
await arbe('server', 'stop', '--house', 'south')
done()
