/** Scratch arbe with runner `bot` (`echo/try`), bots `bot1`–`bot3`, director on, and one answered thread.
 * `node scripts/try.js exec -- <command> [args…]` runs one check with ARBE_SERVER and ARBE_THREAD_URL, then stops.
 * `node scripts/try.js --detach` starts in the background and prints its address, log and stop command.
 * `node scripts/try.js` runs in the foreground until Ctrl-C. Server and runner lines go to `server.log`. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { constants } from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [command, name, ...args] = process.argv.slice(2)
const houses = path.resolve('.work/try')
const { HOME, TMPDIR, TMP, TEMP } = process.env
const usage = `Usage:
  node scripts/try.js exec -- <command> [args…]   Run a check with ARBE_SERVER and ARBE_THREAD_URL; stop when it ends.
  node scripts/try.js --detach                  Start in the background and print the stop command.
  node scripts/try.js                           Start in the foreground; stop with Ctrl-C.`

const fail = (text) => (console.error(text), process.exit(1))
const alive = (pid) => {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return error.code === 'EPERM'
	}
}

if (command === 'stop' || command === '--run') {
	if (!/^house-[a-zA-Z0-9]{6}$/.test(name ?? '')) fail(usage)
	const pidFile = path.join(houses, name, 'try.pid')
	if (command === 'stop') {
		const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0
		if (!Number.isSafeInteger(pid) || pid <= 0 || !alive(pid)) {
			rmSync(pidFile, { force: true })
			console.log(`scratch house ${name} is not running`)
			process.exit(0)
		}
		process.kill(pid, 'SIGTERM')
		for (let tries = 0; alive(pid) && tries < 400; tries++) await sleep(25)
		if (alive(pid)) fail(`It's still running after 10 seconds: pid ${pid}`)
		console.log('stopped')
		process.exit(0)
	}
	writeFileSync(pidFile, String(process.pid))
	process.on('exit', () => rmSync(pidFile, { force: true }))
} else if (command === '--detach') {
	mkdirSync(houses, { recursive: true })
	const folder = mkdtempSync(path.join(houses, 'house-'))
	const output = path.join(folder, 'try.out')
	const log = path.join(folder, 'server.log')
	// Write to a file (not a pipe) so the detached child never hits EPIPE after this parent exits.
	const out = openSync(output, 'w')
	const child = spawn(process.execPath, [process.argv[1], '--run', path.basename(folder)], {
		detached: true,
		stdio: ['ignore', out, out],
	})
	closeSync(out)
	let ended = false
	child.on('exit', () => (ended = true))
	for (let tries = 0; tries < 2400; tries++) {
		const printed = readFileSync(output, 'utf8')
		if (/^stop: /m.test(printed)) {
			child.unref()
			console.log(printed)
			process.exit(0)
		}
		if (ended) fail(`${printed}\nIt stopped before it was up; its log is ${log}`)
		await sleep(25)
	}
	child.kill('SIGTERM')
	fail(`It wasn't up after a minute; its log is ${log}`)
} else if (command === 'exec') {
	if (name !== '--' || !args[0]) fail(usage)
	// Strip inherited house/credential env before importing examples/lib.js (which reads TMPDIR on load).
	for (const key of Object.keys(process.env))
		if (!/^(PATH|LANG|LC_\w+|TERM|COLORTERM|NO_COLOR)$/.test(key)) delete process.env[key]
	mkdirSync(houses, { recursive: true })
	process.env.TMPDIR = houses
} else if (command === '--help' || command === '-h') {
	console.log(usage)
	process.exit(0)
} else if (command !== undefined) fail(usage)

const [lib, { personas }] = await Promise.all([import('../examples/lib.js'), import('./echo.js')])
const { api, logTo, runner, server, shellEnv } = lib
const folder =
	command === 'exec' ? lib.tmp : command === '--run' ? path.join(houses, name) : process.cwd()
const log = path.join(folder, 'server.log')
const script = path.relative(process.cwd(), process.argv[1]).replaceAll("'", String.raw`'\''`)
const stop = command === '--run' ? `node '${script}' stop ${name}` : `kill ${process.pid}`

if (command === 'exec')
	Object.assign(process.env, {
		HOME: lib.home,
		XDG_CONFIG_HOME: lib.tmp,
		XDG_DATA_HOME: lib.tmp,
		XDG_CACHE_HOME: lib.tmp,
		XDG_STATE_HOME: lib.tmp,
		TMPDIR: lib.tmp,
		DB_PATH: lib.db,
		PI_CODING_AGENT_DIR: path.join(lib.home, '.pi', 'agent'),
	})

for (const key of Object.keys(process.env))
	if (/_API_KEY$|_TOKEN(_FILE)?$|^(ANTHROPIC|AWS|AZURE|GOOGLE|GCLOUD)_/.test(key))
		delete process.env[key]

const modules = ['+bots,+director', shellEnv.MODULES].filter(Boolean).join(',')
logTo(log)
await server({ MODULES: modules, DIRECTOR_MODEL: 'echo/try@bot' })
await runner('bot', {
	dir: command === 'exec' ? lib.dir : process.cwd(),
	env: { MODULES: modules },
})

const [, { json: thread }] = await Promise.all([
	Promise.all(
		Object.entries(personas).map(([bot, persona]) =>
			api('POST', '/api/bots', {
				name: bot,
				to: 'echo/try@bot',
				instructions: `You are ${persona}.`,
			}),
		),
	),
	api('POST', '/api/threads', { title: 'try me' }),
])
await api('POST', `/api/threads/${thread.id}/entries`, {
	body: 'look around',
	to: { runner: 'bot', model: 'echo/try' },
})

const threadUrl = `${lib.base}/?thread=${thread.id}`
if (command === 'exec') {
	if (!(await lib.answered(thread.id, 1, 30_000))) fail('The scratch thread did not answer.')
	const [file, ...argv] = args
	const child = lib.command(file, argv, {
		stdio: 'inherit',
		env: {
			...process.env,
			HOME,
			TMPDIR,
			TMP,
			TEMP,
			ARBE_SERVER: lib.base,
			ARBE_THREAD_URL: threadUrl,
		},
	})
	const [code, signal] = await once(child, 'exit').catch((error) => {
		console.error(error.message)
		process.exit(error.code === 'ENOENT' ? 127 : 126)
	})
	process.exit(code ?? 128 + constants.signals[signal])
}

console.log(`arbe at ${threadUrl}
serve http://127.0.0.1:${lib.servePort} (people come in with an invite’s key)${lib.hookPort ? `\nhooks http://127.0.0.1:${lib.hookPort}/hooks/<task id> (outside events, with hooks on)` : ''}
the bot works in ${process.cwd()}; send to echo/try@bot, "send" or "slow" in a message for more
bots: ${Object.keys(personas).join(', ')}; from a terminal: export ARBE_SERVER=${lib.base}; node bin.js send --to bot1 hi
log: ${log}
stop: ${stop}`)
