import { spawn } from 'node:child_process'
import { chmodSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readFile,
	rename,
	stat,
	writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { isDeepStrictEqual } from 'node:util'
import { directorTimes } from '../lib/director-times.js'
import { validateModelRules, validateReserve } from '../client/model-rules.js'
import { ownerName } from '../lib/people.js'
import { installed } from './install.js'
import { configureModule, readConfig } from './modules.js'

export const LIVE_SETTINGS = [
	'house',
	'sharedInstructions',
	'sharedBotInstructions',
	'memory',
	'director',
	'models',
]

/** A house name as kept: spaces tidied, at most 60 characters; empty for the default */
function houseNamed(given) {
	if (typeof given !== 'string') throw new Error('a house name is text')
	const house = given.replace(/\s+/g, ' ').trim()
	if ([...house].length > 60) throw new Error('a house name fits in 60 characters')
	return house
}

/** House name, saving arbe.json settings, consistent SQLite backups, and server restarts. */
export function createHouseSettings({
	root,
	file,
	settings,
	defaults,
	customModules,
	feed,
	serverSources,
	close,
	getStopping,
	setStopping,
	getUpdate,
	getHouseRunners,
	getPorts,
	memoryThresholdChanged,
}) {
	/** Only its owner reads it, since a module's settings can hold a sign-in, like the Matrix bot's token */
	const writeConfig = (config) => {
		if (existsSync(settings.file)) chmodSync(settings.file, 0o600)
		writeFileSync(settings.file, `${JSON.stringify(config, null, '\t')}\n`, { mode: 0o600 })
	}

	const settingsSaved = feed.source(0)
	serverSources.push(settingsSaved)
	const houseName = () => settings.config.house || process.env.ARBE_HOUSE || os.hostname()

	let configTurn = Promise.resolve()
	/** One arbe.json change at a time, so two saves never write over each other */
	const inConfigTurn = (change) => {
		const turn = configTurn.then(change)
		configTurn = turn.catch(() => {})
		return turn
	}

	/**
	 * Merge onto the current arbe.json, not the startup copy. Leave out defaults: memory uses each thread's agent,
	 * and the director picks a small model on its runner unless Jev is on.
	 */
	async function saveSettings({ house, ...others }) {
		const {
			modules: wanted = {},
			insights,
			memory,
			director,
			models,
			sharedInstructions,
			sharedBotInstructions,
			owner: name,
		} = others
		const named = house === undefined ? undefined : houseNamed(house)
		const known = [
			...Object.keys(defaults),
			...customModules.map((entry) => path.basename(entry, '.js')),
		]
		for (const name of Object.keys(wanted))
			if (!known.includes(name)) throw new Error(`No module named ${name}`)
		const { config: onDisk } = await readConfig()
		const next = { ...onDisk }
		const live = { ...settings.config }
		const needsRestart = []
		// The rest are modules' own settings, which each module checks and completes, the Matrix bot signing in
		const handled = [
			'modules',
			'insights',
			'memory',
			'director',
			'models',
			'sharedInstructions',
			'sharedBotInstructions',
			'owner',
		]
		for (const [name, given] of Object.entries(others)) {
			if (handled.includes(name) || !Object.hasOwn(defaults, name)) continue
			next[name] = await configureModule(name, given, onDisk[name])
			if (!Object.keys(next[name]).length) delete next[name]
			needsRestart.push(name)
		}
		if (Object.keys(wanted).length) {
			needsRestart.push('modules')
			const customPath = Object.fromEntries(
				customModules.map((entry) => [path.basename(entry, '.js'), entry]),
			)
			const nameOf = (entry) => {
				const bare = entry.replace(/^[+-]/, '')
				return bare.includes('/') ? path.basename(bare, '.js') : bare
			}
			// An explicit list replaces the defaults, even when the last switch leaves it empty.
			const current = onDisk.modules ?? []
			const replacesDefaults =
				onDisk.modules != null && !current.some((entry) => /^[+-]/.test(entry))
			const list = current.filter((entry) => {
				const name = nameOf(entry)
				return !Object.hasOwn(wanted, name) || (replacesDefaults && wanted[name])
			})
			for (const [name, on] of Object.entries(wanted)) {
				const builtIn = Object.hasOwn(defaults, name)
				if (replacesDefaults) {
					if (on && !list.some((entry) => nameOf(entry) === name))
						list.push(builtIn ? name : customPath[name])
				} else if (builtIn) {
					if (on !== defaults[name]) list.push(`${on ? '+' : '-'}${name}`)
				} else if (on) list.push(`+${customPath[name]}`)
			}
			if (replacesDefaults || list.length) next.modules = list
			else delete next.modules
		}
		/** Sets one setting in a section of arbe.json, or with `unset`, leaves it out, and the section once it's empty */
		const put = (section, key, value, unset) => {
			const now = LIVE_SETTINGS.includes(section)
			for (const config of now ? [next, live] : [next]) {
				const fields = { ...config[section] }
				if (unset) delete fields[key]
				else fields[key] = value
				if (Object.keys(fields).length) config[section] = fields
				else delete config[section]
			}
			if (!now) needsRestart.push(section)
		}
		const trimmed = (value) => (typeof value === 'string' ? value.trim() : '')
		if (insights?.limits !== undefined) {
			if (typeof insights.limits !== 'boolean')
				throw new Error('insights.limits must be true or false')
			put('insights', 'limits', true, !insights.limits)
		}
		if (memory?.model !== undefined) {
			const model = trimmed(memory.model)
			put('memory', 'model', model, !model)
		}
		if (memory?.compactAt !== undefined) {
			const tokens = Number(memory.compactAt)
			if (!Number.isInteger(tokens) || tokens < 10000)
				throw new Error('memory compacts past at least 10000 tokens')
			put('memory', 'compactAt', tokens, tokens === 100000)
		}
		if (director?.jev !== undefined) put('director', 'jev', false, director.jev !== false)
		if (director?.model !== undefined) {
			const model = trimmed(director.model)
			put('director', 'model', model, !model)
		}
		/** Each number as given, checked as the director reads it; a default is left out of arbe.json */
		for (const [field, fallback] of Object.entries({
			context: 20,
			timeout: 60,
			burst: 1.5,
			botReplyLimit: 20,
		})) {
			if (director?.[field] === undefined) continue
			const value = field === 'botReplyLimit' ? director[field] : Number(director[field])
			directorTimes({ [field]: value })
			put('director', field, value, value === fallback)
		}
		if (models !== undefined) {
			if (!models || typeof models !== 'object' || Array.isArray(models))
				throw new Error('models must be an object')
			if (models.rules !== undefined) {
				const rules = validateModelRules(models.rules)
				put('models', 'rules', rules, !Object.keys(rules).length)
			}
			if (models.reserve !== undefined) {
				const reserve = validateReserve(models.reserve)
				put('models', 'reserve', reserve, !Object.keys(reserve).length)
			}
		}
		if (name !== undefined) {
			needsRestart.push('owner')
			if (name === '') delete next.owner
			else next.owner = ownerName(name)
		}
		for (const [section, shared] of Object.entries({ sharedInstructions, sharedBotInstructions })) {
			if (shared === undefined) continue
			if (!shared || typeof shared !== 'object' || Array.isArray(shared))
				throw new Error(`${section} must be an object`)
			if (shared.useDefault !== undefined) {
				if (typeof shared.useDefault !== 'boolean')
					throw new Error(`${section}.useDefault must be true or false`)
				put(section, 'useDefault', false, shared.useDefault)
			}
			if (shared.own !== undefined) {
				if (typeof shared.own !== 'string') throw new Error(`${section}.own is text`)
				put(section, 'own', shared.own, shared.own === '')
			}
		}
		if (named) next.house = live.house = named
		else if (named === '') {
			delete next.house
			delete live.house
		}
		writeConfig(next)
		const thresholdChanged = live.memory?.compactAt !== settings.config.memory?.compactAt
		for (const section of LIVE_SETTINGS) {
			if (Object.hasOwn(live, section)) settings.config[section] = live[section]
			else delete settings.config[section]
		}
		if (thresholdChanged) memoryThresholdChanged()
		settingsSaved.value++
		if (
			!needsRestart.some((section) => !isDeepStrictEqual(next[section], settings.config[section]))
		)
			return { saved: settings.file, house: houseName(), restarts: false }
		return { saved: settings.file, ...restartSoon('settings saved') }
	}

	/**
	 * `arbe backup <folder>`: the store as one consistent file, copied while the house runs, and arbe.json, into a new
	 * folder on this machine. No owner key, runner keys, .env, old backups or checkouts; it still holds every message and
	 * hook secret, so only its owner can read it. SQLite's `VACUUM INTO` reads one snapshot, in a worker so the house
	 * keeps answering. Both files go into a staging folder of this request's own beside it, synced, and that folder is
	 * renamed into place last: a backup cut short never looks whole, and one already there is never replaced.
	 */
	async function backup(folder) {
		if (!path.isAbsolute(folder)) throw new Error('folder must be an absolute path')
		folder = path.resolve(folder)
		const taken = () =>
			Object.assign(new Error(`${folder} already holds something; pick a new folder`), {
				status: 409,
			})
		const there = await lstat(folder).catch(() => null)
		if (there && !(there.isDirectory() && !readdirSync(folder).length)) throw taken()
		await mkdir(path.dirname(folder), { recursive: true })
		const staging = await mkdtemp(
			path.join(path.dirname(folder), `.${path.basename(folder)}.partial-`),
		)
		const started = Date.now()
		try {
			await chmod(staging, 0o700)
			const store = path.join(staging, 'arbe.sqlite')
			await new Promise((resolve, reject) => {
				const worker = new Worker(
					`const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
					const { workerData } = process.getBuiltinModule('node:worker_threads')
					const db = new DatabaseSync(workerData.file, { readOnly: true })
					try { db.prepare('vacuum into ?').run(workerData.store) } finally { db.close() }`,
					{ eval: true, workerData: { file, store } },
				)
				worker.once('error', reject)
				worker.once('exit', (code) =>
					code === 0 ? resolve(undefined) : reject(new Error(`backup stopped: ${code}`)),
				)
			})
			const config = (await readConfig()).file
			const configBytes = await readFile(config).catch((error) => {
				if (error.code === 'ENOENT') return Buffer.from('{}\n')
				throw error
			})
			await writeFile(path.join(staging, 'arbe.json'), configBytes, { mode: 0o600, flag: 'wx' })
			for (const one of [store, path.join(staging, 'arbe.json')]) {
				await chmod(one, 0o600)
				const handle = await open(one, 'r')
				await handle.sync()
				await handle.close()
			}
			// Onto nothing or an empty folder only: one that filled meanwhile, another backup's, makes this fail
			await rename(staging, folder).catch((error) => {
				throw ['ENOTEMPTY', 'EEXIST', 'ENOTDIR', 'EISDIR'].includes(error.code) ? taken() : error
			})
			const parent = await open(path.dirname(folder), 'r')
			await parent.sync().finally(() => parent.close())
		} catch (error) {
			rmSync(staging, { recursive: true, force: true })
			throw error
		}
		return {
			folder,
			files: await Promise.all(
				['arbe.sqlite', 'arbe.json'].map(async (name) => ({
					file: path.join(folder, name),
					bytes: (await stat(path.join(folder, name))).size,
				})),
			),
			ms: Date.now() - started,
		}
	}

	/** Restarts after the request is answered. */
	function restartSoon(why) {
		setTimeout(() => restart(why).catch((error) => (console.error(error), process.exit(1))), 100)
		return { restarts: true }
	}

	/** Close the store before starting again. Keep the process where possible so the desktop still owns it. */
	async function restart(why) {
		const update = getUpdate()
		if (!update.release && !update.install) {
			// A failed install leaves this server as it is, since the new code would stop on a missing package
			const failed = await installed(root, 'restart')
			if (failed) return console.error(`restart: this server keeps running, since ${failed}`)
		}
		if (getStopping()) return
		console.log(`restart: ${why}; restarting`)
		// Waits for its runner, so the process after the restart isn't left a zombie it can't reap
		const houseRunners = getHouseRunners()
		const runnerExit = houseRunners.watchSelfExit()
		const stop = close()
		setStopping(stop)
		houseRunners.killSelf()
		await Promise.all([stop, runnerExit])
		// Windows locks loaded modules. Let the desktop take up the release once this process exits.
		if (process.platform === 'win32' && process.env.ARBE_DESKTOP_HOUSE) process.exit(75)
		try {
			update.activateStagedRelease()
		} catch (error) {
			console.error(
				`restart: couldn't take up ${update.stagedRelease.value?.tag}; the same release starts again`,
				error,
			)
		}
		const { port, servePort, hookPort } = getPorts()
		const env = {
			...process.env,
			PORT: String(port),
			SERVE_PORT: String(servePort),
			...(hookPort ? { HOOK_PORT: String(hookPort) } : {}),
		}
		try {
			process.execve?.(process.execPath, process.argv, env)
		} catch (error) {
			// Native Windows Node has the function but cannot replace the process.
			if (error.code !== 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') throw error
		}
		await new Promise((resolve, reject) => {
			const next = spawn(process.execPath, process.argv.slice(1), {
				env: { ...env, ARBE_RESTART_FROM: String(process.pid) },
				stdio: 'inherit',
			})
			next.once('spawn', resolve)
			next.once('error', reject)
		})
		process.exit(0)
	}

	return {
		writeConfig,
		inConfigTurn,
		houseName,
		saveSettings,
		backup,
		restartSoon,
		restart,
	}
}
