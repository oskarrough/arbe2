/** `arbe house`: the houses on this machine, each its own server, store, settings and keys in a folder of its own */
import { spawn } from 'node:child_process'
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import {
	dataDir,
	houseDir,
	houseName,
	housesDir,
	whereHouse,
	withHouseFolder,
} from '../server/modules.js'
import { errorLine } from '../lib/util.js'

const usage = `arbe house <command>

  A machine can run several houses side by side, each with its own threads, settings, invites and
  runners. The first is the one \`arbe start\` starts; the others have names. Every arbe command
  takes --house <name>, or ARBE_HOUSE, to mean that one: \`arbe start --house team-a -d\` starts it
  in the background, \`arbe link --house team-a\` brings you in, \`arbe stop --house team-a\` stops it.

  create <name>       a new house: its folder, and the two ports it keeps (lowercase, digits, dashes)
  remove (rm) <name>  permanently delete a stopped named house, after confirming
  ls (l, list)        every house here: whether it's up, where, and its folder`

const [verb, typed, name] = process.argv.slice(2)
/** Short names, as jj has them: `arbe h l` is `arbe house ls` */
const command = { l: 'ls', list: 'ls', rm: 'remove' }[typed] ?? typed
const tilde = (dir) => (dir.startsWith(os.homedir()) ? `~${dir.slice(os.homedir().length)}` : dir)

/** Folder, store and where it listens of the house that name means; 'default' is the machine's first */
function house(called = 'default') {
	const env = { ...process.env, ARBE_HOUSE: called }
	if (called === 'default') delete env.ARBE_HOUSE
	const dir = called === 'default' ? defaultDir() : houseDir(called)
	const label = called === 'default' ? "this machine's first house" : called
	return {
		name: called,
		label,
		dir,
		env,
		store: path.join(dir, 'arbe.sqlite'),
	}
}
/** The house ARBE_HOUSE means */
const currentHouse = () => house(process.env.ARBE_HOUSE || undefined)
const defaultDir = () => {
	const was = process.env.ARBE_HOUSE
	delete process.env.ARBE_HOUSE
	try {
		return dataDir()
	} finally {
		if (was !== undefined) process.env.ARBE_HOUSE = was
	}
}
const alive = (pid) => {
	try {
		return Boolean(pid) && process.kill(pid, 0)
	} catch (error) {
		return error.code === 'EPERM'
	}
}
/** The pid serving its store, from the lock the server keeps beside it, or 0 */
const serving = (store) => {
	const pid = Number(existsSync(`${store}.lock`) && readFileSync(`${store}.lock`, 'utf8'))
	return alive(pid) ? pid : 0
}
const free = (port) =>
	new Promise((resolve) => {
		const probe = net.createServer().once('error', () => resolve(false))
		probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
	})
const everyHouse = () => [
	house(),
	...(existsSync(housesDir())
		? readdirSync(housesDir(), { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && houseName.test(entry.name))
				.map((entry) => house(entry.name))
		: []),
]

const houses = {
	async create() {
		if (!name) throw new Error('arbe house create <name>')
		if (!houseName.test(name) || name === 'default')
			throw new Error(`${name} can't be a house's name: lowercase letters, digits and dashes`)
		const dir = houseDir(name)
		if (existsSync(dir)) throw new Error(`there's a house called ${name} already, in ${tilde(dir)}`)
		// Ports by tens from 3100, none another house keeps, so each keeps its own across restarts
		const taken = new Set(
			everyHouse().flatMap(({ store }) =>
				Object.values(whereHouse(store)).filter(Number.isInteger),
			),
		)
		let port = 3100
		while (taken.has(port) || taken.has(port + 1) || !(await free(port)) || !(await free(port + 1)))
			port += 10
		mkdirSync(dir, { recursive: true, mode: 0o700 })
		writeFileSync(path.join(dir, 'ports.json'), JSON.stringify({ port, servePort: port + 1 }))
		console.log(`${name}  http://127.0.0.1:${port}  (serve ${port + 1})
  folder   ${tilde(dir)}
  start    arbe start --house ${name} --no-runner, with -d for the background
  then     arbe link --house ${name} brings you in
  share    give it its own Tailscale machine: https://github.com/oskarrough/arbe2/blob/main/docs/team-house.md`)
	},
	async remove() {
		if (!name || process.argv.length !== 5) throw new Error('arbe house remove <name>')
		if (name === 'default') throw new Error("You can't remove this machine's first house")
		const { dir, store } = house(name)
		const folder = lstatSync(dir, { throwIfNoEntry: false })
		if (!folder?.isDirectory()) throw new Error(`there's no house called ${name} here`)
		const valid = (port) => Number.isInteger(port) && port > 0 && port <= 65535
		const checkRemoval = () => {
			const { port, servePort } = whereHouse(store)
			if (!valid(port) || !valid(servePort) || port === servePort)
				throw new Error(`${name} doesn't have a valid ports.json; nothing removed`)
			if (serving(store))
				throw new Error(`${name} is running; stop it with arbe stop --house ${name}`)
		}
		checkRemoval()
		console.log(`Removing ${name} permanently deletes ${tilde(dir)}, including its threads, settings, owner key, runner keys and log. This can't be undone.
Type ${name} to remove it:`)
		const lines = createInterface({ input: process.stdin })
		try {
			for await (const answer of lines) {
				if (answer !== name) break
				withHouseFolder(dir, () => {
					const current = lstatSync(dir, { throwIfNoEntry: false })
					if (!current?.isDirectory() || current.dev !== folder.dev || current.ino !== folder.ino)
						throw new Error(`${name}'s folder changed; nothing removed`)
					checkRemoval()
					rmSync(dir, { recursive: true })
				})
				return console.log(`${name} removed`)
			}
		} finally {
			lines.close()
		}
		console.log(`${name} not removed`)
	},
	async ls() {
		for (const one of everyHouse()) {
			const { port } = whereHouse(one.store)
			const pid = serving(one.store)
			console.log(
				`${one.name.padEnd(16)} ${(pid ? 'up' : 'down').padEnd(5)} ${(port ? `http://127.0.0.1:${port}` : '').padEnd(23)} ${tilde(one.dir)}`,
			)
		}
	},
}

/** `arbe start -d`: the house ARBE_HOUSE means, started in the background, once it says where it listens */
async function startInBackground() {
	const one = currentHouse()
	const pid = serving(one.store)
	if (pid) throw new Error(`${one.label} is up already, process ${pid}`)
	const flags = process.argv.slice(3).filter((arg) => arg !== '-d' && arg !== '--detach')
	const bin = path.join(import.meta.dirname, '..', 'bin.js')
	const child = spawn(process.execPath, [bin, 'start', ...flags], {
		detached: true,
		stdio: 'ignore',
		env: one.env,
	})
	child.unref()
	// Up once it writes where it listens; a server that stops first left its reason in the log
	const log = tilde(path.join(one.dir, 'arbe.log'))
	const began = Date.now()
	while (Date.now() - began < 30_000) {
		await sleep(200)
		const where = whereHouse(one.store)
		if (where.pid === child.pid)
			return console.log(
				`${one.label} is up at http://127.0.0.1:${where.port}, process ${child.pid}`,
			)
		if (!alive(child.pid)) {
			if (one.name !== 'default')
				for (const port of [where.port, where.servePort])
					if (port && !(await free(port)))
						throw new Error(
							`${one.label} couldn't start: port ${port} from ${tilde(path.join(one.dir, 'ports.json'))} is in use; see ${log}`,
						)
			throw new Error(`${one.label} stopped as it started; see ${log}`)
		}
	}
	throw new Error(`${one.label} hasn't come up in 30s; see ${log}`)
}

/** `arbe stop`: the house ARBE_HOUSE means, as Ctrl-C would stop it; a thread's run is `arbe thread stop` */
async function stop() {
	if (command === '--help' || command === '-h')
		return console.log('arbe stop [--house name]   stop the house, as Ctrl-C would')
	if (command !== undefined)
		throw new Error(
			`arbe stop stops the house and takes nothing more but --house${/^#?\d+$/.test(command) ? `; to stop thread ${command.replace('#', '')}'s run: arbe thread stop ${command.replace('#', '')}` : ''}`,
		)
	const one = currentHouse()
	const pid = serving(one.store)
	if (!pid) return console.log(`${one.label} isn't running`)
	process.kill(pid, 'SIGTERM')
	const began = Date.now()
	while (alive(pid)) {
		if (Date.now() - began > 30_000)
			throw new Error(`${one.label} is still stopping, process ${pid}`)
		await sleep(100)
	}
	console.log(`${one.label} stopped`)
}

const verbs = { start: startInBackground, stop }
const run =
	(Object.hasOwn(verbs, verb) ? verbs[verb] : undefined) ??
	(Object.hasOwn(houses, command) ? houses[command] : undefined)
if (!run) {
	console.log(usage)
	if (command && !['--help', '-h'].includes(command)) process.exitCode = 1
} else
	await run().catch((error) => {
		console.error(errorLine(error))
		process.exitCode = 1
	})
