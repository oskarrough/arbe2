/** `curl -fsSL <server>/connect-runner | sh` installs a runner from the server and starts it */
import { cpSync, mkdirSync, readFileSync, readdirSync, appendFileSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import {
	sendEntry,
	createThread,
	answered,
	api,
	base,
	check,
	command,
	db,
	dir,
	done,
	keyFor,
	kill,
	online,
	repo,
	runner,
	server,
	servePort,
	start,
	until,
} from './lib.js'

const tmp = path.dirname(db)
const HOME = path.join(tmp, 'installed-home')
mkdirSync(HOME)
const installed = path.join(HOME, '.local', 'share', 'arbe', 'runner')
const runnerOf = async (name) =>
	(await api('GET', '/api/runners')).json.find((r) => r.name === name)
const ask = async (id, n) => {
	await sendEntry(id, `hello ${n}`, { runner: 'fresh', model: 'echo/echo' })
	return (await answered(id, n, 20000))?.entries.at(-1).data.body ?? ''
}

/** @type {import('node:child_process').ChildProcess} */
let srv = await server()
const port = new URL(base).port
const key = await keyFor('fresh')
const curl = command(
	'sh',
	['-c', `curl -fsSL ${base}/connect-runner | sh -s -- --dir ${dir} --name fresh`],
	{ env: { ...process.env, HOME, XDG_CONFIG_HOME: '', XDG_DATA_HOME: '', ARBE_KEY: key } },
)
let printed = ''
curl.stdout.on('data', (chunk) => (printed += chunk))
check(
	await until(async () => (await runnerOf('fresh'))?.online, 60000),
	'the curl line installs a runner and connects it',
)
const { house } = (await api('GET', '/api/server')).json
check(
	await until(async () => printed.includes(`Connected to ${house} as fresh.`)),
	'and says so, naming the house and the runner',
)
const before = readFileSync(path.join(installed, 'version'), 'utf8')
check(!(await runnerOf('fresh')).outdated, "it runs the server's own runner")
check(
	readdirSync(path.join(HOME, '.config', 'arbe')).some(
		(file) => readFileSync(path.join(HOME, '.config', 'arbe', file), 'utf8') === key,
	),
	'and keeps its key in ~/.config/arbe, for starts without curl',
)
const id = await createThread('installed')
check((await ask(id, 1)).includes('echo@fresh heard'), 'an agent on it answers')

/** A deploy: the server again, from a copy whose runner differs by one line */
const deployed = path.join(tmp, 'deployed')
mkdirSync(deployed)
for (const f of readdirSync(repo).filter((f) => /\.(js|json)$/.test(f)))
	cpSync(path.join(repo, f), path.join(deployed, f))
for (const d of ['server', 'runner', 'cli', 'lib', 'client', 'modules', 'scripts'])
	cpSync(path.join(repo, d), path.join(deployed, d), { recursive: true })
symlinkSync(path.join(repo, 'node_modules'), path.join(deployed, 'node_modules'))
appendFileSync(path.join(deployed, 'runner', 'protocol.js'), '// deployed\n')
srv.kill('SIGTERM')
await new Promise((r) => srv.on('exit', r))
srv = command(process.execPath, ['bin.js', 'server', 'run'], {
	cwd: deployed,
	// Its own ports again: left to itself, Serve's would take the first free one after PORT, which another example may
	// take before it listens
	env: {
		...process.env,
		PORT: port,
		SERVE_PORT: String(servePort),
		HOST: '127.0.0.1',
		DB_PATH: db,
		XDG_CONFIG_HOME: tmp,
	},
})

const updated = await until(async () => {
	const r = await runnerOf('fresh')
	return (
		r?.online &&
		!r.outdated &&
		readFileSync(path.join(installed, 'runner', 'protocol.js'), 'utf8').includes('// deployed')
	)
}, 60000)
check(updated, 'after the deploy the runner fetches the new one, restarts and reconnects')
check(
	readFileSync(path.join(installed, 'version'), 'utf8') !== before,
	'its version is the deployed one',
)
check((await ask(id, 2)).includes('echo@fresh heard'), 'and it answers again, in the same thread')

await runner('checkout')
await until(async () => (await runnerOf('checkout'))?.online)
const checkout = await runnerOf('checkout')
check(checkout?.outdated && checkout.online, 'a runner from a checkout is outdated, and stays up')
const stoppable = start('runner/runner-updater.js', [base, '--name', 'stoppable', '--dir', dir], {
	HOME,
	ARBE_HOME: installed,
	ARBE_KEY: await keyFor('stoppable'),
})
check(await online('stoppable'), 'an updater starts its runner')
await kill(stoppable)
check(
	await until(async () => !(await runnerOf('stoppable'))?.online),
	'stopping the updater stops its runner child too',
)
done()
