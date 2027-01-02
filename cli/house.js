/** `arbe house`: the houses on this machine, each its own server, store, settings and keys in a folder of its own */
import { spawn } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { text } from 'node:stream/consumers'
import { setTimeout as sleep } from 'node:timers/promises'
import {
	dataDir,
	houseDir,
	houseName,
	housesDir,
	lockHolder,
	ownerKeyHere,
	processAlive,
	whereHouse,
	withHouseFolder,
} from '../server/modules.js'
import { errorLine } from '../lib/util.js'
import { helpFor } from './help.js'

const [group, typed, name] = process.argv.slice(2)
/** Short names, as jj has them: `arbe h l` is `arbe house ls` */
const command = group === 'house' ? ({ l: 'ls', list: 'ls', rm: 'remove' }[typed] ?? typed) : typed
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
/** Whether the house answers at its saved loopback port for its own store. */
async function answering(one) {
	const { port } = whereHouse(one.store)
	const key = ownerKeyHere(one.store)
	if (!port || !key) return null
	try {
		// Unlike fetch, aborting a ClientRequest also closes a still-connecting socket.
		const response = await new Promise((resolve, reject) => {
			http
				.get(
					`http://127.0.0.1:${port}/api/server`,
					{
						agent: false,
						headers: { authorization: `Bearer ${key}` },
						signal: AbortSignal.timeout(1500),
					},
					resolve,
				)
				.on('error', reject)
		})
		if (response.statusCode !== 200) {
			response.destroy()
			return null
		}
		const info = JSON.parse(await text(response))
		return path.resolve(String(info.file ?? '')) === path.resolve(one.store) ? info : null
	} catch {
		return null
	}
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

/** The same local address for a new house and a listed one, without the owner key. */
async function houseRow(one) {
	const { port } = whereHouse(one.store)
	const live = lockHolder(one.store) ? await answering(one) : null
	const shownPort = live?.port ?? port
	return {
		name: one.name,
		up: Boolean(live),
		link: shownPort ? `http://127.0.0.1:${shownPort}` : '',
		dir: one.dir,
	}
}

const houses = {
	async remove() {
		if (!name || process.argv.length !== 5) throw new Error('arbe house remove <name>')
		if (name === 'default') throw new Error("You can't remove this machine's first house")
		const one = house(name)
		const { dir, store } = one
		const folder = lstatSync(dir, { throwIfNoEntry: false })
		if (!folder?.isDirectory()) throw new Error(`there's no house called ${name} here`)
		const valid = (port) => Number.isInteger(port) && port > 0 && port <= 65535
		const checkRemoval = () => {
			const { port, servePort } = whereHouse(store)
			if (!valid(port) || !valid(servePort) || port === servePort)
				throw new Error(`${name} doesn't have a valid ports.json; nothing removed`)
			if (lockHolder(store))
				throw new Error(`${name} is running; stop it with arbe server stop --house ${name}`)
		}
		if (await answering(one))
			throw new Error(`${name} is running; stop it with arbe server stop --house ${name}`)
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
		const json = process.argv.includes('--json')
		const quiet = process.argv.includes('-q') || process.argv.includes('--quiet')
		const list = everyHouse()
		if (quiet) {
			for (const one of list) console.log(one.name)
			return
		}
		const rows = await Promise.all(list.map(houseRow))
		for (const row of rows) {
			console.log(
				json
					? JSON.stringify(row)
					: `${row.name.padEnd(16)} ${(row.up ? 'up' : 'down').padEnd(5)} ${row.link.padEnd(23)} ${tilde(row.dir)}`,
			)
		}
	},
}

/** `arbe server start`: the house ARBE_HOUSE means, started in the background; what it says as it starts, from its log */
async function startInBackground() {
	const one = currentHouse()
	if (await answering(one)) throw new Error(`${one.label} is up already`)
	const pid = lockHolder(one.store)
	if (pid) throw new Error(`${one.label} is up already, process ${pid}`)
	const flags = process.argv.slice(4).filter((arg) => arg !== '--json')
	const bin = path.join(import.meta.dirname, '..', 'bin.js')
	const logFile = path.join(one.dir, 'arbe.log')
	const from = existsSync(logFile) ? statSync(logFile).size : 0
	const child = spawn(process.execPath, [bin, 'server', 'run', ...flags], {
		detached: true,
		stdio: 'ignore',
		env: one.env,
	})
	child.unref()
	const log = tilde(logFile)
	const began = Date.now()
	while (Date.now() - began < 60_000) {
		await sleep(200)
		// Each line the server prints, after its time
		const said = existsSync(logFile)
			? readFileSync(logFile)
					.subarray(from)
					.toString()
					.split('\n')
					.map((line) => line.replace(/^\S+ /, ''))
			: []
		const end = said.indexOf(`ready, process ${child.pid}`)
		if (end >= 0) {
			const start = said.findIndex(
				(line, index) =>
					/^(?:\S+  )?https?:\/\//.test(line) && said[index + 1]?.startsWith('  folder '),
			)
			for (const line of said.slice(0, start))
				if (line.startsWith('no module named ')) console.warn(line)
			if (process.argv.includes('--json')) return console.log(JSON.stringify(await houseRow(one)))
			const key = ownerKeyHere()
			if (start >= 0 && key) said[start] += `#key=${key}`
			console.log(said.slice(Math.max(start, 0), end).join('\n'))
			return
		}
		if (!processAlive(child.pid)) {
			const failure = said.find((line) => /^Module .+ failed to load:/.test(line))
			if (failure) throw new Error(failure)
			const where = whereHouse(one.store)
			if (one.name !== 'default' || (!process.env.PORT && !process.env.SERVE_PORT))
				for (const port of [where.port, where.servePort])
					if (port && !(await free(port)))
						throw new Error(
							`${one.label} couldn't start: port ${port} from ${tilde(path.join(one.dir, 'ports.json'))} is in use; see ${log}`,
						)
			throw new Error(`${one.label} stopped as it started; see ${log}`)
		}
	}
	throw new Error(`${one.label} hasn't come up in a minute; see ${log}`)
}

/** `arbe server stop`: the house ARBE_HOUSE means, as Ctrl-C would stop it */
async function stop() {
	if (name !== undefined)
		throw new Error(
			`arbe server stop takes only --house NAME${/^#?\d+$/.test(name) ? `; to stop a thread: arbe thread stop ${name.replace('#', '')}` : ''}`,
		)
	const one = currentHouse()
	const live = await answering(one)
	if (!live) return console.log(`${one.label} isn't running`)
	const response = await fetch(`http://127.0.0.1:${live.port}/api/stop`, {
		method: 'POST',
		headers: { authorization: `Bearer ${ownerKeyHere(one.store)}` },
		signal: AbortSignal.timeout(5000),
	})
	if (!response.ok) {
		const body = await response.json().catch(() => ({}))
		throw new Error(body.error || `couldn't stop ${one.label} (${response.status})`)
	}
	const { pid } = await response.json()
	const began = Date.now()
	while (processAlive(pid)) {
		if (Date.now() - began > 30_000)
			throw new Error(`${one.label} is still stopping, process ${pid}`)
		await sleep(100)
	}
	console.log(`${one.label} stopped`)
}

const verbs = group === 'server' ? { start: startInBackground, stop } : houses
const run = Object.hasOwn(verbs, command) ? verbs[command] : undefined
if (!run) {
	console.log(helpFor([group]))
	if (command && !['--help', '-h'].includes(command)) process.exitCode = 1
} else
	await run().catch((error) => {
		console.error(errorLine(error))
		process.exitCode = 1
	})
