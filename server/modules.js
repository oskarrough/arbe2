import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import net from 'node:net'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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

/** The house ARBE_HOUSE names, made if it's missing: its folder, and two ports by tens from 3100 that no other house
 * keeps and nothing listens on, so it keeps its own across restarts. A folder holding only settings gets its ports */
export async function makeHouse() {
	const dir = houseDir()
	if (!dir || existsSync(path.join(dir, 'ports.json'))) return false
	const free = (port) =>
		new Promise((resolve) => {
			const probe = net.createServer().once('error', () => resolve(false))
			probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
		})
	const folders = [
		path.dirname(housesDir()),
		...(existsSync(housesDir())
			? readdirSync(housesDir()).map((name) => path.join(housesDir(), name))
			: []),
	]
	const taken = new Set(
		folders.flatMap((folder) =>
			Object.values(whereHouse(path.join(folder, 'arbe.sqlite'))).filter(Number.isInteger),
		),
	)
	let port = 3100
	while (taken.has(port) || taken.has(port + 1) || !(await free(port)) || !(await free(port + 1)))
		port += 10
	mkdirSync(dir, { recursive: true, mode: 0o700 })
	writeFileSync(path.join(dir, 'ports.json'), JSON.stringify({ port, servePort: port + 1 }))
	return true
}

/** `arbe start --address`: the address the house's links use, kept in arbe.json, when something other than this
 * machine's Tailscale serves it */
export async function saveAddress(address) {
	if (!/^https?:\/\/[^/\s]+$/.test(address))
		throw new Error(`--address takes the house's address alone, like https://acme.tailnet.ts.net`)
	const { file, config } = await readConfig()
	if (config.address === address) return
	config.address = address
	writeFileSync(file, `${JSON.stringify(config, null, '\t')}\n`, { mode: 0o600 })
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

/** Built-in modules that took a new name: old → new */
const RENAMED = { sql: 'house', talk: 'send', status: 'terminal-status' }
/** Modules that became part of arbe itself, so a list naming them, on or off, names nothing */
const CORE = ['jump']

/**
 * An arbe.json whose `modules` names a module by its old name (RENAMED) or one that is now core (CORE), converted once
 * when a house or runner starts, after a copy goes beside it. Returns what changed for the log, or nothing. Throws if it
 * cannot back up or replace the file.
 */
export function convertModuleList() {
	const file = path.join(configDir(), 'arbe.json')
	if (!existsSync(file)) return undefined
	let text
	let config
	try {
		text = readFileSync(file, 'utf8')
		config = JSON.parse(text)
	} catch {
		return undefined
	}
	// A list the house would refuse anyway is left for its error to explain
	if (!Array.isArray(config?.modules) || config.modules.some((name) => typeof name !== 'string'))
		return undefined
	const signOf = (name) => (/^[+-]/.test(name) ? name[0] : '')
	const bareOf = (name) => name.slice(signOf(name).length)
	const core = (name) => CORE.includes(bareOf(name))
	const rename = (name) => {
		const bare = bareOf(name)
		return Object.hasOwn(RENAMED, bare) ? signOf(name) + RENAMED[bare] : name
	}
	const renamed = config.modules.filter((name) => rename(name) !== name)
	const dropped = config.modules.filter(core)
	if (!renamed.length && !dropped.length) return undefined
	const change = [
		renamed.length && `${file} named ${renamed.join(', ')}, now ${renamed.map(rename).join(', ')}`,
		dropped.length && `${file} named ${dropped.join(', ')}, now always on, so no longer listed`,
	]
		.filter(Boolean)
		.join('; ')
	const real = realpathSync(file) // Keep a symlink pointing at the converted file.
	const unique = randomUUID()
	const next = `${real}.converting-${unique}`
	let backup = `${file}.before-module-list`
	try {
		const options = { mode: 0o600, flag: 'wx' }
		try {
			writeFileSync(backup, text, options)
		} catch (error) {
			if (error.code !== 'EEXIST') throw error
			backup += `-${unique}`
			writeFileSync(backup, text, options)
		}
		const modules = config.modules.filter((name) => !core(name)).map(rename)
		// If both the old and new names were listed bare, keep that module on just once.
		const signed = config.modules.some((name) => /^[+-]/.test(name))
		// Switches change the defaults and an empty list turns them all off, so losing the last switch means no list
		const { modules: _, ...rest } = config
		const converted =
			signed && !modules.length
				? rest
				: { ...config, modules: signed ? modules : [...new Set(modules)] }
		writeFileSync(next, `${JSON.stringify(converted, null, '\t')}\n`, options)
		renameSync(next, real)
	} catch (error) {
		rmSync(next, { force: true })
		throw new Error(
			`${change}, but it couldn't be changed (${error.message}); change them there by hand`,
			{
				cause: error,
			},
		)
	}
	return `${change}; the file as it was is in ${backup}`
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
/** A built-in module is one file or a folder holding its halves, modules/<name>/server.js and client.js */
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
			names.sort().map(async (name) => {
				const text = await readFile(builtInFile(name), 'utf8')
				return [name, /^export\s+const\s+on\s*=\s*true\b/m.test(text)]
			}),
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
		await Promise.all(
			off.map(async (name) => {
				const file = builtInFile(name)
				const text = await readFile(file, 'utf8')
				if (!/^export\s+(?:async\s+)?(?:function|const|let)\s+off\b/m.test(text)) return null
				return (await import(file.href)).off?.(core)
			}),
		)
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
	const loaded = await Promise.all(
		on.map(async (name) => {
			const own = name.includes('/')
			const mod = await import((own ? pathToFileURL(path.resolve(name)) : builtInFile(name)).href)
			return { named: own ? path.basename(name, '.js') : name, make: mod[end] }
		}),
	)
	const modules = []
	for (const { named, make } of loaded) {
		if (modules.some((module) => module.name === named))
			throw new Error(`${file}: two modules are named ${named}; rename one`)
		if (make) modules.push({ name: named, ...(await make(core)) })
	}
	return modules
}

function pick(on, list, where) {
	if (!Array.isArray(list))
		throw new Error(`${where}: modules is a list, like ["+web-search", "-send"]`)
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
