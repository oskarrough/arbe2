/**
 * One machine runs several houses side by side, each with its own threads, owner key and port, and every arbe command
 * reaches the one `--house` names: `arbe house new` makes one and starts it, with `-d` in the background, printing the link that opens it, `arbe start --house` starts it again,
 * `arbe stop` stops it, `arbe house ls` says which are up, and `arbe house remove` deletes a stopped named house.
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
	writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { check, command, done, kill, repo, until } from './lib.js'

const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'arbe-houses-')))
/** @type {NodeJS.ProcessEnv} */
const env = { ...process.env, XDG_DATA_HOME: tmp, XDG_CONFIG_HOME: tmp, HOME: tmp }
for (const name of ['PORT', 'DB_PATH', 'ARBE_HOUSE', 'ARBE_DESKTOP_HOUSE', 'HOST', 'MODULES'])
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

const help = await arbe()
check(
	/^ {2}start /m.test(help) && !(await arbe('house', 'ls')).includes(' up '),
	'plain arbe prints its help and starts no house',
	help,
)
const flagsAlone = await arbe('--no-runner').catch((error) => error)
check(
	flagsAlone.code === 1 && flagsAlone.stderr.includes('arbe start --no-runner'),
	'flags alone start nothing, and say which line does',
	flagsAlone.stderr,
)

for (const command of [
	['thread', 'ls'],
	['start', '-d'],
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
// Every suite's houses start from 3100, so with suites running side by side another can take the port picked before
// this one listens: then move it to a random port of its own and start again.
const newHouse = async (name, tries = 0) => {
	const said = await (
		tries
			? arbe('start', '--house', name, '-d', '--no-runner')
			: arbe('house', 'new', name, '-d', '--no-runner')
	).catch((error) => error)
	if (typeof said === 'string') return said
	if (!said.stderr?.includes('is in use') || tries >= 3) throw said
	const spare = 10000 + 2 * Math.floor(Math.random() * 10000)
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
	const said = await newHouse(name)
	started.add(where(name).pid)
	check(
		said.startsWith(`${name}  http://127.0.0.1:${where(name).port}/#key=${key(name).trim()}\n`) &&
			said.includes(`\n  folder   ~/arbe/houses/${name}\n`) &&
			said.includes('Let someone in: arbe invite NAME'),
		`arbe house new ${name} makes it, starts it in the background, and prints the link that opens it as its owner`,
		said,
	)
	const last = said.trim().split('\n').at(-1)
	check(
		name === 'south'
			? last.includes(env.ARBE_SERVER) && last.includes('--house south')
			: last.includes('default') && last.includes('--house north'),
		`starting ${name} names the house the next command reaches`,
		last,
	)
}
check(where('north').port !== where('south').port, 'each house keeps a port of its own')
const twice = await arbe('house', 'new', 'north').catch((error) => error)
check(
	twice.code === 1 && twice.stderr.includes('arbe start --house north'),
	'a name is one house: making it again is refused, with the line that starts it',
	twice.stderr,
)

await arbe('send', '--house', 'north', '--to', 'nobody', '--no-wait', 'about the north')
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
check(initialModules.includes('thread-status'), 'a new house starts with thread status on')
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
await arbe('stop', '--house', 'north')
const after = await arbe('house', 'ls')
const row = (list, name) => list.split('\n').find((line) => line.startsWith(`${name} `)) ?? ''
check(
	/ up /.test(row(before, 'north')) &&
		/ down /.test(row(after, 'north')) &&
		/ up /.test(row(after, 'south')),
	'ls says which are up, and stopping one leaves the other running',
	`${before}\n${after}`,
)
// An older house can have no saved module switches. Starting it again must not opt it in.
writeFileSync(path.join(tmp, 'arbe', 'houses', 'north', 'arbe.json'), '{}')
const again = await arbe(
	'start',
	'-d',
	'--no-runner',
	'--house',
	'north',
	'--address',
	'https://north.tail1.ts.net',
)
started.add(where('north').pid)
check(!again.includes('ARBE_SERVER'), 'no warning when the shell already reaches north')
const restartedModules = (await asOwner('north', '/api/server')).modules
check(!restartedModules.includes('search'), 'an existing house keeps Search off')
check(!restartedModules.includes('thread-status'), 'an existing house keeps thread status off')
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
await arbe('stop', '--house', 'north')

const running = await remove('south', 'south').catch((error) => error)
check(
	running.code === 1 && running.stderr.includes('arbe stop --house south'),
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
await arbe('stop', '--house', 'south')
done()
