/** What every example shares */
import WebSocket from 'ws'
import { execFileSync, spawn } from 'node:child_process'
import {
	createWriteStream,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import {
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { serveRunner } from '../runner/protocol.js'
import { messageText as text } from '../client/message-text.js'

/** The shell's arbe settings stay out of every server and runner an example starts: a dev shell's MODULES=+director routes posts with no `to` to nobody, and its TYPESAFE_API_KEY would send every pick to Jev. `shellEnv` keeps what was there, so a script like try.js can still layer its own MODULES on top. */
export const shellEnv = {}
for (const name of [
	'MODULES',
	'MEMORY_MODEL',
	'SEARCH_URL',
	'STATUS',
	'ARBE_HOUSE',
	'ARBE_DESKTOP_HOUSE',
	'ARBE_OWNER_KEY',
	'ARBE_KEY',
	'ARBE_LENT',
	'ARBE_LAUNCHER',
	'ARBE_AGENT_OF',
	'ARBE_SERVER',
	'SERVE_PORT',
	'TYPESAFE_API_KEY',
	'DIRECTOR_MODEL',
]) {
	shellEnv[name] = process.env[name]
	delete process.env[name]
}

export const repo = path.resolve(import.meta.dirname, '..')
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The first server asks for a port below the system's ephemeral range and says which it got; later ones, restarts,
 * keep it, and Serve's listener's. Not port 0: that comes from the ephemeral range, which every outgoing connection
 * draws on too, and with examples running side by side one of them took a restarting server's port in the moment it
 * was free, so the server moved to the next one and the example's requests failed.
 */
export let base
const ephemeral = (() => {
	try {
		return Number(
			readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').trim().split(/\s+/)[0],
		)
	} catch {
		return 32768
	}
})()
let port = 0
const firstPort = () => 10000 + Math.floor(Math.random() * Math.max(1000, ephemeral - 10002))
export let servePort = 0
/** The hooks listener's port, once a server with hooks on has printed it */
export let hookPort = 0
/** The owner, as the server names them: whoever asks from its own machine */
export let owner
/** A friend as the server names them: `~` and the name on their invite */
export const person = (name) => `~${name}`

/** Its on-disk path, case as stored, since a shell's `pwd` prints that and macOS's temp folder sits behind a symlink */
export const tmp = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'arbe-example-')))
export const configDir = path.join(tmp, 'arbe')
mkdirSync(configDir)
export const db = path.join(tmp, 'store.sqlite')
export const dir = path.join(tmp, 'folder')
mkdirSync(dir)
/** Runners get a home of their own, so no pi logins; 11-real-model gives them the real one */
export const home = path.join(tmp, 'home')
mkdirSync(home)

const procs = new Set()
// Windows has no process-group signals. Stop the runner too, before its house disappears.
function killTree(child) {
	if (child.exitCode !== null || child.signalCode !== null) return
	try {
		execFileSync(
			path.join(process.env.SystemRoot, 'System32', 'taskkill.exe'),
			['/T', '/F', '/PID', String(child.pid)],
			{ windowsHide: true },
		)
	} catch (error) {
		// taskkill's "process not found": the child exited between the check and the command.
		if (error.status !== 128) throw error
	}
}
process.on('exit', () => {
	// Disposable stores need no graceful shutdown; don't orphan a server waiting on a task.
	for (const child of procs) {
		try {
			if (process.platform === 'win32') killTree(child)
			else process.kill(-child.pid, 'SIGKILL')
		} catch (error) {
			if (error.code !== 'ESRCH') throw error
		}
	}
	// A final jj metadata write can race removal while SIGKILL takes effect.
	rmSync(tmp, { recursive: true, force: true, maxRetries: 3 })
})
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

/** Servers and runners use the example's own store and XDG folders, never the person's settings, logs or checkouts. */
export function start(file, args = [], env = {}, cwd = tmp) {
	return command(process.execPath, [path.resolve(repo, file), ...args], {
		cwd,
		env: {
			...process.env,
			PORT: String(port || firstPort()),
			...(servePort ? { SERVE_PORT: String(servePort) } : {}),
			HOST: '127.0.0.1',
			DB_PATH: db,
			XDG_CONFIG_HOME: tmp,
			XDG_DATA_HOME: tmp,
			...env,
		},
	})
}

/** Where every child's lines go too, each stamped with the time and who said it, once a script like try.js asks */
let log
export const logTo = (file) => {
	log = createWriteStream(file, { flags: 'a' })
}
const stamp = (who, chunk) =>
	String(chunk)
		.split('\n')
		.filter((line) => line.trim())
		.map((line) => `${new Date().toISOString().slice(11, 23)} ${who} ${line}\n`)
		.join('')

/** Own the whole process group until the example exits, even if its leader exits first. */
export function command(file, args = [], options = {}) {
	const child = spawn(file, args, {
		stdio: ['ignore', 'pipe', 'pipe'],
		...options,
		detached: true,
	})
	const who = path.basename(args[0] ?? file)
	child.stdout?.on('data', (chunk) => {
		log?.write(stamp(who, chunk))
		if (process.env.VERBOSE) process.stdout.write(`[${file}] ${chunk}`)
	})
	child.stderr?.on('data', (chunk) => {
		log?.write(stamp(`${who} err`, chunk))
		process.stdout.write(`[${file} err] ${chunk}`)
	})
	child.on('exit', (code, signal) => log?.write(stamp(who, `exited ${signal ?? code}`)))
	if (child.pid) procs.add(child)
	return child
}

export async function server(
	env = {},
	{ cwd = undefined, args = ['--no-runner'], file = 'server/server.js', tries = 0 } = {},
) {
	const child = Object.assign(start(file, args, env, cwd), { printed: '', said: '' })
	child.stderr.on('data', (chunk) => (child.said += chunk))
	// It prints its ports once it listens, however long a restart's recovery takes; a clock here once ran out under load.
	// `printed` keeps all it says, for what comes after.
	const printed = await new Promise((resolve, reject) => {
		const read = (chunk) => {
			child.printed += chunk
			if (!/^ +log /m.test(child.printed)) return
			child.off('close', exited)
			resolve(child.printed)
		}
		const exited = (code) => reject(new Error(`the server exited before it listened: ${code}`))
		child.stdout.on('data', read)
		child.once('close', exited)
	}).catch((error) => {
		// A first port is free when the server checks it, but another suite running side by side can take it before it listens
		if (!port && !env.PORT && child.said.includes('EADDRINUSE') && tries < 3) return null
		throw error
	})
	if (printed === null) return server(env, { cwd, args, file, tries: tries + 1 })
	const ports = JSON.parse(
		readFileSync(path.join(path.dirname(env.DB_PATH ?? db), 'ports.json'), 'utf8'),
	)
	const listening = Number(ports.port)
	if (port && listening !== port)
		throw new Error(
			`the server came back on ${listening}, not ${port}: something took its port meanwhile`,
		)
	port ||= listening
	servePort ||= Number(ports.servePort)
	hookPort ||= Number(/hooks +http:\/\/127\.0\.0\.1:(\d+)/.exec(printed)?.[1])
	base = `http://127.0.0.1:${port}`
	owner ??= (await api('GET', '/api/server')).json.me
	return child
}

export async function runner(name, { args = [], env = {}, wait = true, dir: folder = dir } = {}) {
	const child = start(
		'runner/runner.js',
		['--server', base, '--name', name, '--dir', folder, ...args],
		{
			HOME: home,
			ARBE_KEY: await keyFor(name),
			...env,
		},
	)
	if (wait)
		await new Promise((resolve, reject) => {
			let output = ''
			const ready = (chunk) => {
				output += chunk
				if (![`as ${name}.`, `as ${name},`].some((line) => output.includes(line))) return
				child.stdout.off('data', ready)
				child.off('exit', exited)
				resolve(undefined)
			}
			const exited = (code) => {
				child.stdout.off('data', ready)
				reject(new Error(`${name} exited before connecting: ${code}`))
			}
			child.stdout.on('data', ready)
			child.once('exit', exited)
		})
	return child
}

export const keyFor = async (name) => (await api('POST', '/api/runners', { name })).json.key

/** Each friend's invite key, by name, made the first time they ask */
const invites = new Map()
/** The key on `name`'s invite: the owner invites them once, and a retry gets the same key back */
export async function inviteKey(name) {
	if (!invites.has(name))
		invites.set(
			name,
			(await api('POST', '/api/invites', { name, key: `example-invite-${name}` })).json.key,
		)
	return invites.get(name)
}
/** A request from the owner, on the server's own machine; `as` a friend's name, from them through Tailscale Serve with
 * their invite's key */
export async function api(method, route, body, as = undefined) {
	const res = await fetch(`http://127.0.0.1:${as ? servePort : port}${route}`, {
		method,
		headers: {
			'content-type': 'application/json',
			...(as && {
				'tailscale-user-login': `${as}@github`,
				authorization: `Bearer ${await inviteKey(as)}`,
			}),
		},
		body: body && JSON.stringify(body),
	})
	return { status: res.status, json: await res.json() }
}
export const createThread = async (title) => (await api('POST', '/api/threads', { title })).json.id
export const sendEntry = (id, body, to = undefined, as = undefined) =>
	api('POST', `/api/threads/${id}/entries`, { body, to }, as)
/** A thread with every message, where a plain read answers the newest 50 */
export const view = async (id) => (await api('GET', `/api/threads/${id}?all`)).json
/** An agent's own conversation, found by its name or by `provider/id@runner`, whatever it thinks */
export const conversationOf = async (thread, name) =>
	(
		await api(
			'GET',
			`/api/conversations/${thread.agents.find((agent) => agent.name === name || `${agent.to?.model}@${agent.to?.runner}` === name)?.conversation}`,
		)
	).json
/** A thread's memory lines, from its raw Pi conversation */
export const linesOf = async (id) =>
	(await api('GET', `/api/conversations/${id}`)).json.entries
		.filter((entry) => entry.kind === 'arbe.line')
		.map((entry) => ({ id: entry.id, ...entry.data }))
export const answers = (thread) => thread.entries.filter((entry) => entry.data.answer)
export const brief = (thread) =>
	JSON.stringify(
		thread?.entries.map((entry) => [entry.id, entry.data.author, entry.data.body.slice(0, 40)]),
	)
export { text }

/** A message as its thread shows it once the director's pick for it is in, which its trail's `picked` step says */
export async function routed(id, entry) {
	await until(
		async () =>
			(await api('GET', `/api/threads/${id}/steps?all&message=${entry}`)).json.some(
				(step) => step.kind === 'picked',
			),
		30000,
	)
	return (await view(id)).entries.find((one) => one.id === entry)?.data
}
export async function until(fn, ms = 8000, every = 100) {
	const end = Date.now() + ms
	while (Date.now() < end) {
		const result = await fn().catch(() => null)
		if (result) return result
		await sleep(every)
	}
	return null
}

export const kill = (child, signal = 'SIGTERM') =>
	new Promise((resolve) => {
		if (child.exitCode !== null || child.signalCode !== null) return resolve(undefined)
		child.once('exit', () => resolve(undefined))
		if (process.platform === 'win32') killTree(child)
		else child.kill(signal)
	})

/** Every thread settled: no agent working or waiting for a runner, so nothing more will land until someone asks */
export const quiet = (ms) =>
	until(
		async () =>
			(await api('GET', '/api/threads')).json.every(
				(thread) => !['working', 'waiting', 'offline'].includes(thread.status),
			),
		ms,
	)

/** One thread settled: not working, and not `waiting` or `offline` unless `or` names that status */
export const settled = (id, { or = undefined, ms = undefined } = {}) =>
	until(async () => {
		const thread = await view(id)
		return thread.status === or || !['working', 'waiting', 'offline'].includes(thread.status)
			? thread
			: null
	}, ms)

/** A runner's row says it's online */
export const online = (name, ms) =>
	until(
		() =>
			api('GET', '/api/runners').then((response) =>
				response.json.some((runner) => runner.name === name && runner.online),
			),
		ms,
	)

/** Wait until a runner is inside a tool, before steering or stopping its answer. */
export const executing = (name = undefined) =>
	until(
		async () =>
			(await api('GET', '/api/runners')).json.some(
				(runner) =>
					(!name || runner.name === name) && runner.calls.some((call) => call.what === 'exec'),
			),
		8000,
		10,
	)

export const answered = (id, count = 1, ms) =>
	until(async () => {
		const thread = await view(id)
		return answers(thread).length >= count &&
			!['working', 'waiting', 'offline'].includes(thread.status)
			? thread
			: null
	}, ms)

let failed = 0
/** @param {unknown} [extra] */
export function check(ok, what, extra = '') {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${extra}`}`)
	if (!ok) failed++
}
export function done() {
	console.log(failed ? `${failed} failed` : 'all ok')
	process.exit(failed ? 1 : 0)
}

/** A runner in this process, reconnecting like runner.js, serving `models` as `serveRunner` does */
export async function localRunner(
	name,
	{
		models,
		resolve,
		echo,
		onTell = undefined,
		model = '',
		query = [],
		readOnly = false,
		ops = undefined,
	},
) {
	let socket,
		closing = false
	const key = await keyFor(name)
	const connect = () => {
		socket = new WebSocket(
			`ws://127.0.0.1:${port}/ws?${new URLSearchParams([['runner', name], ['dir', dir], ['model', model], ...query, ...(readOnly ? [['readOnly', '1']] : [])])}`,
			{ headers: { authorization: `Bearer ${key}` } },
		)
		const runner = serveRunner({
			name,
			dir,
			models,
			resolve,
			echo,
			readOnly,
			ops,
			send: (text) => socket.readyState === WebSocket.OPEN && socket.send(text),
			onTell: (message) => {
				if (message.op !== 'ready') onTell?.(message)
			},
		})
		socket.onmessage = ({ data }) => runner.receive(data)
		socket.onclose = () => {
			runner.stopAll()
			if (!closing) setTimeout(connect, 300)
		}
		socket.onerror = () => {}
	}
	connect()
	await online(name)
	return {
		close: () => {
			closing = true
			socket.close()
		},
	}
}

/** A local runner whose only model, echo/echo, answers route(request) at once, or streams at `tokensPerSecond` for an example that watches it write */
export async function scriptedRunner(
	name,
	route,
	{
		onTell = undefined,
		model = {},
		query = undefined,
		readOnly = undefined,
		ops = undefined,
		tokensPerSecond = undefined,
	} = {},
) {
	const script = fauxProvider({
		provider: 'echo',
		models: [{ id: 'echo', ...model }],
		tokensPerSecond,
	})
	script.setResponses(Array.from({ length: 2000 }, () => route))
	const models = createModels()
	models.setProvider(script.provider)
	return localRunner(name, {
		models,
		resolve: () => ({ model: script.getModel() }),
		echo: script,
		onTell,
		model: 'echo/echo',
		query,
		readOnly,
		ops,
	})
}

export const say = (text) => fauxAssistantMessage([fauxText(text)])
/** The newest message a director's ask picks for, its body without the author */
export const newest = (ask) =>
	(
		ask
			.split(/New messages?:\n/)[1]
			?.split('\n\nCandidates:')[0]
			.split('\n')
			.at(-1) ?? ''
	).replace(/^\[[^\]]+\] /, '')
export const call = (name, args) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })
