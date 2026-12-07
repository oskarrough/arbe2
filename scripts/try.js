/** A scratch arbe to click through: its own store and port, a real runner `bot` with a scripted echo model, and one thread it has already answered.
 * The bots and director modules are on, with three bots, bot1, bot2 and bot3, that answer at once, each naming itself, its
 * persona and what it was shown last, so who answered and what they saw read off the reply. Send to one by name (`--to bot1`).
 * The director picks too: in a thread of bots, a message naming no one goes to whoever's persona it mentions (review,
 * engineer, design), else nobody.
 * `node scripts/try.js --detach` starts it in the background and prints its address and its own stop command.
 * In the foreground, `node scripts/try.js` stops on Ctrl-C. Every server it starts goes with it.
 * The bot's model, echo/try, thinks, writes, reads, edits and runs a command in its folder, then answers in markdown.
 * A message with "send" in it makes it send a message to a new thread too, or to a bot it names; "slow" makes the command take five seconds, to watch live work, and passes on to the thread it posts to.
 * With inbox on, a message starting "ask " makes it ask you the rest with `ask_person`.
 * The server and runner write stamped lines to server.log, in each detached house's own folder, or here in the foreground. */
import { spawn } from 'node:child_process'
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
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const [command, name] = process.argv.slice(2)
const houses = path.resolve('.work/try')
const usage = 'Run with --detach to start a scratch house, then use the stop command it prints.'
const fail = (text) => {
	console.error(text)
	process.exit(1)
}
const alive = (pid) => {
	try {
		return process.kill(pid, 0)
	} catch {
		return false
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
		for (let tries = 0; alive(pid) && tries < 100; tries++) await sleep(100)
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
	const out = openSync(output, 'w')
	const child = spawn(process.execPath, [process.argv[1], '--run', path.basename(folder)], {
		detached: true,
		stdio: ['ignore', out, out],
	})
	closeSync(out)
	let ended = false
	child.on('exit', () => (ended = true))
	for (let tries = 0; tries < 600; tries++) {
		const printed = readFileSync(output, 'utf8')
		if (/^stop: /m.test(printed)) {
			child.unref()
			console.log(printed)
			process.exit(0)
		}
		if (ended) fail(`${printed}\nIt stopped before it was up; its log is ${log}`)
		await sleep(100)
	}
	child.kill('SIGTERM')
	fail(`It wasn't up after a minute; its log is ${log}`)
} else if (command !== undefined) fail(usage)

const folder = command === '--run' ? path.join(houses, name) : process.cwd()
const log = path.join(folder, 'server.log')
const script = path.relative(process.cwd(), process.argv[1]).replaceAll("'", String.raw`'\''`)
const stop = command === '--run' ? `node '${script}' stop ${name}` : `kill ${process.pid}`

// Its ports are set once the server starts, so they're read from the module then, not copied now
const lib = await import('../examples/lib.js')
const { api, logTo, runner, server, shellEnv } = lib
const { personas } = await import('./echo.js')

// No scratch run reaches a paid model: the provider keys in your shell stay out of the server and runner it starts
for (const name of Object.keys(process.env))
	if (/_API_KEY$|_TOKEN(_FILE)?$|^(ANTHROPIC|AWS|AZURE|GOOGLE|GCLOUD)_/.test(name))
		delete process.env[name]

// MODULES=+web-search layers changes on top of this script's own modules.
const modules = ['+bots,+director', shellEnv.MODULES].filter(Boolean).join(',')
logTo(log)
await server({ MODULES: modules, DIRECTOR_MODEL: 'echo/try@bot' })
await runner('bot', {
	dir: process.cwd(),
	env: { MODULES: modules },
})

for (const name of Object.keys(personas))
	await api('POST', '/api/bots', {
		name,
		to: 'echo/try@bot',
		instructions: `You are ${personas[name]}.`,
	})
const { json: thread } = await api('POST', '/api/threads', { title: 'try me' })
await api('POST', `/api/threads/${thread.id}/entries`, {
	body: 'look around',
	to: { runner: 'bot', model: 'echo/try' },
})

console.log(`arbe at ${lib.base}/?thread=${thread.id}
serve http://127.0.0.1:${lib.servePort} (people come in with an invite’s key)${lib.hookPort ? `\nhooks http://127.0.0.1:${lib.hookPort}/hooks/<task id> (outside events, with hooks on)` : ''}
the bot works in ${process.cwd()}; send to echo/try@bot, "send" or "slow" in a message for more
bots: ${Object.keys(personas).join(', ')}; from a terminal: export ARBE_SERVER=${lib.base}; node bin.js send --to bot1 hi
log: ${log}
stop: ${stop}`)
