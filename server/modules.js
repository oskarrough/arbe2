import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	symlinkSync,
} from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * A machine from before arbe was called ade, moved over once, by the server, a runner or the CLI, whichever starts
 * first: `~/.config/ade` and `~/.local/share/ade` become arbe's, ade.json arbe.json, the store arbe.sqlite and its log
 * arbe.log. Each old folder stays behind as a link to the new one, so a runner launched with the old paths, its updater
 * and an older arbe desktop still find their keys. Nothing moves while a server still serves the old store. Answers
 * the moves, newest last, for a release that stops before it comes up to put back (`moveBack`).
 */
export function moveFromAde() {
	/** @type {[string, string][]} */
	const moved = []
	const move = (from, to) => {
		if (!existsSync(from) || existsSync(to)) return
		renameSync(from, to)
		moved.push([from, to])
	}
	const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config')
	const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share')
	const lock = path.join(data, 'ade', 'ade.sqlite.lock')
	const holder = Number(existsSync(lock) && readFileSync(lock, 'utf8'))
	if (holder && holder !== process.pid && alive(holder)) return moved
	for (const base of [config, data]) {
		const old = path.join(base, 'ade')
		const now = path.join(base, 'arbe')
		if (!existsSync(old) || lstatSync(old).isSymbolicLink()) continue
		// A folder something made before this ran, the CLI's say, takes the old one's files beside its own
		if (existsSync(now)) {
			for (const name of readdirSync(old)) move(path.join(old, name), path.join(now, name))
			if (readdirSync(old).length) continue
			rmdirSync(old)
		} else move(old, now)
		symlinkSync('arbe', old)
	}
	move(path.join(config, 'arbe', 'ade.json'), path.join(config, 'arbe', 'arbe.json'))
	for (const suffix of ['.sqlite', '.sqlite-wal', '.sqlite-shm', '.log'])
		move(path.join(data, 'arbe', `ade${suffix}`), path.join(data, 'arbe', `arbe${suffix}`))
	const stale = path.join(data, 'arbe', 'ade.sqlite.lock')
	rmSync(stale, { force: true })
	return moved
}

/** Puts back the files `moveFromAde` renamed inside the folders; the folders stay arbe's, their links in place */
export function moveBack(moved) {
	for (const [from, to] of moved.toReversed())
		if (path.basename(from).startsWith('ade.') && existsSync(to) && !existsSync(from))
			renameSync(to, from)
}

const alive = (pid) => {
	try {
		return process.kill(pid, 0)
	} catch (error) {
		return error.code === 'EPERM'
	}
}

/** arbe.json, .env and runner keys: $XDG_CONFIG_HOME/arbe, or the folder of the house ARBE_HOUSE names */
export function configDir() {
	return (
		houseDir() ||
		path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'arbe')
	)
}

/** Where this machine's houses other than its first live, a folder each */
export const housesDir = () =>
	path.join(
		process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
		'arbe',
		'houses',
	)

/** A house's name: lowercase letters, digits and dashes, so it's its folder and its tailnet name too */
export const houseName = /^[a-z0-9][a-z0-9-]{0,40}$/

/** The folder of the house ARBE_HOUSE names, which holds its store, settings and keys; '' for the machine's first */
export function houseDir(name = process.env.ARBE_HOUSE) {
	if (!name || name === 'default') return ''
	if (!houseName.test(name))
		throw new Error(`${name} isn't a house name: lowercase letters, digits and dashes`)
	return path.join(housesDir(), name)
}

/** Start and remove take turns changing a named house's folder, even when remove deletes the store's lock. */
export function withHouseFolder(dir, action) {
	if (!dir) return action()
	const lock = `${dir}.lock`
	try {
		mkdirSync(lock, { mode: 0o700 })
	} catch (error) {
		if (error.code !== 'EEXIST') throw error
		throw new Error(
			`Another start or removal holds ${lock}. If it crashed, remove that empty lock directory and try again.`,
			{ cause: error },
		)
	}
	try {
		return action()
	} finally {
		rmdirSync(lock)
	}
}

let selectedHouse = false
/** A house named on the command line wins over a saved runner address or another house's shell. */
export function selectHouse(name) {
	if (!name) throw new Error('--house needs a name: arbe house ls lists them')
	process.env.ARBE_HOUSE = name
	selectedHouse = true
	for (const variable of [
		'ARBE_SERVER',
		'PORT',
		'SERVE_PORT',
		'HOOK_PORT',
		'HOST',
		'DB_PATH',
		'ARBE_DESKTOP_HOUSE',
	])
		delete process.env[variable]
}

/** A named house always owns its store, even in a shell pointing DB_PATH at another house's. */
export function houseStore() {
	const dir = houseDir()
	return dir
		? path.join(dir, 'arbe.sqlite')
		: process.env.DB_PATH || path.join(dataDir(), 'arbe.sqlite')
}

/** Where the house beside this store last listened, which it writes each start: `{port, servePort, pid}` */
export function whereHouse(store = undefined) {
	const file = path.join(path.dirname(store ?? houseStore()), 'ports.json')
	let ports
	try {
		ports = JSON.parse(readFileSync(file, 'utf8'))
	} catch {}
	if (!store && houseDir() && !(ports?.port > 0 && ports.servePort > 0))
		throw new Error(`Missing ports for ${process.env.ARBE_HOUSE} in ${file}`)
	return ports ?? {}
}

/** Docker's bridge on this machine, where its boxes reach it, if Docker runs here; Node lists it only while a box runs */
export function dockerBridge() {
	try {
		const [link] = JSON.parse(
			execFileSync('ip', ['-j', '-4', 'addr', 'show', 'docker0'], {
				encoding: 'utf8',
				stdio: 'pipe',
			}),
		)
		return link?.addr_info?.[0]?.local
	} catch {
		return undefined
	}
}

/** The house's address on this machine: where it last listened, or 3000 */
export const houseUrl = (host = '127.0.0.1') => `http://${host}:${whereHouse().port || 3000}`

/** The named house's local address, when a command dials another address instead. */
export function insteadOfHouse(server) {
	if (!process.env.ARBE_HOUSE) return ''
	const here = houseUrl()
	return [here, here.replace('127.0.0.1', 'localhost')].includes(new URL(server).origin) ? '' : here
}

/** The house a command dials. A named house replaces the server a runner remembers, not an explicit address. */
export function serverFor(flag, remembered = '', host = '127.0.0.1') {
	const saved = !selectedHouse && remembered
	const server = flag || saved || process.env.ARBE_SERVER
	if (!server) return houseUrl(host)
	const instead = insteadOfHouse(server)
	if (instead)
		console.error(
			`${flag ? '--server' : saved ? 'The saved runner address' : 'ARBE_SERVER'} selects ${new URL(server).origin} instead of ${process.env.ARBE_HOUSE} at ${instead}`,
		)
	return server
}

/** arbe.json's folder's .env, loaded into process.env at start-up if it exists; a shell var wins. Returns its path once loaded, otherwise nothing. */
export function loadEnvFile() {
	const file = path.join(configDir(), '.env')
	if (!existsSync(file)) return undefined
	process.loadEnvFile(file)
	return file
}

export const localServer = (server) =>
	/^https?:\/\/(localhost|127\.[\d.]+|\[::1\])(:\d+)?(\/|$)/.test(server)

/** The owner key beside this machine's store, or '' where there is none or it can't be read */
export function ownerKeyHere() {
	const store = houseStore()
	try {
		return readFileSync(path.join(path.dirname(store), 'owner.key'), 'utf8').trim()
	} catch {
		return ''
	}
}

/** Default store and log folder: $XDG_DATA_HOME/arbe, or the folder of the house ARBE_HOUSE names */
export function dataDir() {
	const dir =
		houseDir() ||
		path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'arbe')
	mkdirSync(dir, { recursive: true })
	return dir
}

/** arbe.json: its settings, which env vars override */
export async function readConfig() {
	const dir = configDir()
	mkdirSync(dir, { recursive: true })
	const file = path.join(dir, 'arbe.json')
	const text = await readFile(file, 'utf8').catch((error) => {
		if (error.code === 'ENOENT') return '{}'
		throw error
	})
	try {
		return { file, config: JSON.parse(text) }
	} catch (error) {
		throw new Error(`Invalid JSON in ${file}. Fix the file and start arbe again.`, { cause: error })
	}
}

/** What a module does: the first sentence of its file's opening comment, or nothing */
export async function about(name) {
	const file = name.includes('/') ? path.resolve(name) : builtInFile(name)
	const text = await readFile(file, 'utf8').catch(() => '')
	const comment = text.match(/^\s*(\/\*\*?[\s\S]*?\*\/|(?:\/\/.*\n?)+)/)?.[1] ?? ''
	return comment
		.replace(/^\s*(\/\*\*?|\*\/|\*|\/\/) ?/gm, '')
		.replace(/\*\/$/, '')
		.replace(/\s+/g, ' ')
		.trim()
		.match(/^.*?\.(?=\s|$)/)?.[0]
}

const modulesDir = new URL('../modules/', import.meta.url)
/** A built-in module is one file, modules/<name>.js, or a folder holding its halves, modules/<name>/server.js and client.js */
const builtInFile = (name) =>
	existsSync(new URL(`${name}/server.js`, modulesDir))
		? new URL(`${name}/server.js`, modulesDir)
		: new URL(`${name}.js`, modulesDir)

/** Each module in modules/ → whether it's on by default, from its own `export const on` */
export async function builtIn() {
	const names = (await readdir(modulesDir, { withFileTypes: true }))
		.filter((entry) =>
			entry.isDirectory()
				? existsSync(new URL(`${entry.name}/server.js`, modulesDir))
				: entry.name.endsWith('.js'),
		)
		.map((entry) => path.basename(entry.name, '.js'))
	return Object.fromEntries(
		await Promise.all(
			names.sort().map(async (name) => [name, (await import(builtInFile(name).href)).on === true]),
		),
	)
}

/** A built-in module's settings as saved: its own `configure(given, saved)` checks and completes what Settings sent,
 * and a module without one takes none */
export async function configureModule(name, given, saved) {
	const own = (await import(builtInFile(name).href)).configure
	if (!own) throw new Error(`${name} has no settings`)
	return own(given, saved)
}

/**
 * What built-in modules that are off left in the store, settled: an off module's `off(core)` returns the extension
 * that finishes its tasks still pending, like a pick from before the director was turned off
 */
export async function leftovers(core) {
	const off = Object.keys(await builtIn()).filter((name) => !core.modulesOn.includes(name))
	return (
		await Promise.all(off.map(async (name) => (await import(builtInFile(name).href)).off?.(core)))
	).filter(Boolean)
}

/** A module exports `server(core)` and/or `runner(core)`, which return its hooks */
export async function load(end, core, settings) {
	const { file, config } = settings ?? (await readConfig())
	const defaults = await builtIn()
	let on = Object.keys(defaults).filter((name) => defaults[name])
	for (const [where, list] of [
		[file, config.modules],
		['MODULES', process.env.MODULES ? process.env.MODULES.split(',') : undefined],
	])
		if (list) on = pick(on, list, where)
	const theirs = (name) => !name.includes('/') && !(name in defaults)
	if (end === 'server')
		for (const name of on.filter(theirs)) console.warn(`no module named ${name}; skipping it`)
	on = on.filter((name) => !theirs(name))
	core.modulesOn = on
	const modules = []
	for (const name of on) {
		const own = name.includes('/')
		const make = (await import((own ? pathToFileURL(path.resolve(name)) : builtInFile(name)).href))[
			end
		]
		const named = own ? path.basename(name, '.js') : name
		if (modules.some((module) => module.name === named))
			throw new Error(`${file}: two modules are named ${named}; rename one`)
		if (make) modules.push({ name: named, ...(await make(core)) })
	}
	return modules
}

function pick(on, list, where) {
	if (!Array.isArray(list))
		throw new Error(`${where}: modules is a list, like ["+web-search", "-talk"]`)
	const changes = list.filter((name) => /^[+-]/.test(name))
	if (!changes.length) return list
	if (changes.length < list.length)
		throw new Error(
			`${where}: put + or - before every name to change defaults (like +bots,+web-search,+director), or use only bare names to replace them (like bots,web-search,director)`,
		)
	return changes.reduce(
		(on, change) =>
			change[0] === '+'
				? [...new Set([...on, change.slice(1)])]
				: on.filter((name) => name !== change.slice(1)),
		on,
	)
}
