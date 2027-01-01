/** The runner protocol, both ends */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentTools, hasToolRedefinitions } from '@earendil-works/pi-ai/utils/transcript'
import { BACKGROUND_CONTEXT, withCancel } from '@earendil-works/chord/context'
import { ExecutionError, FileError } from '@earendil-works/pi-durable/env'
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node'
import { tryEcho } from '../scripts/echo.js'
import { messageText, saidNothing } from '../client/message-text.js'

/** Fetch where the agent works, inside its box if it has one. Bound the decoded body before it leaves the runner. */
async function scriptFetch({ url, options }, signal) {
	if (!['http:', 'https:'].includes(new URL(url).protocol))
		throw new Error('fetch takes an HTTP or HTTPS URL')
	if ((options.method ?? 'GET').toUpperCase() !== 'GET' || options.body != null)
		throw new Error('fetch only supports GET')
	const headers = new Headers(options.headers)
	// The house must not mistake a local request for its owner.
	headers.set('Forwarded', 'for=unknown')
	const response = await fetch(url, { headers, signal, redirect: 'error' })
	const chunks = []
	let size = 0
	for await (const chunk of response.body ?? []) {
		size += chunk.length
		if (size > 1024 * 1024) throw new Error('fetch response exceeds 1 MiB')
		chunks.push(chunk)
	}
	return { ok: response.ok, status: response.status, body: Buffer.concat(chunks).toString() }
}

/** The three model refs, `provider/id` with or without `@runner`, whose ids look most like `asked`, best first,
 * none that share nothing: a shared run of letters counts, so `terra` finds `gpt-6.1-terra` and `sonet-5` finds
 * `claude-sonnet-5-5` */
export function closest(asked, refs) {
	const pairs = (text) => {
		const bare = text.toLowerCase().replace(/^.*\//, '')
		return new Set(Array.from(bare.slice(1), (_, at) => bare.slice(at, at + 2)))
	}
	const want = pairs(asked)
	const score = (ref) => {
		const have = pairs(ref)
		let shared = 0
		for (const pair of want) if (have.has(pair)) shared++
		return shared / (want.size || 1)
	}
	return [...new Set(refs)]
		.map((ref) => ({ ref, score: score(ref.replace(/@[^@]*$/, '')) }))
		.filter(({ score }) => score > 0)
		.sort((a, b) => b.score - a.score || a.ref.localeCompare(b.ref))
		.slice(0, 3)
		.map(({ ref }) => ref)
}

let piSessions
const loadPiSessions = () => (piSessions ??= import('../modules/pi-sessions.js'))

/** What a runner is made of, as the server ships it */
const RUNNER_FILES = [
	'runner/runner.js',
	'runner/box.js',
	'runner/login.js',
	'runner/protocol.js',
	'scripts/echo.js',
	'client/message-text.js',
	'server/modules.js',
	'modules/terminal-status.js',
	'modules/context.js',
	'modules/insights/server.js',
	'modules/insights/sources.js',
	'modules/pi-sessions.js',
]
const RUNNER_PACKAGES = [
	'@earendil-works/chord',
	'@earendil-works/pi-ai',
	'@earendil-works/pi-coding-agent',
	'@earendil-works/pi-durable',
	'ws',
]
export async function runnerBundle(dir) {
	const files = Object.fromEntries(
		await Promise.all(
			RUNNER_FILES.map(async (file) => [file, await readFile(path.join(dir, file), 'utf8')]),
		),
	)
	// Updaters fetched from a house older than v0.3.0 start runner.js at the top; it hands over to where it is now.
	// The house can't tell those updaters from newer ones, so this goes in v0.6.0, past a few months of releases.
	files['runner.js'] = "import './runner/runner.js'"
	const require = createRequire(path.join(dir, 'package.json'))
	const dependencies = Object.fromEntries(
		await Promise.all(
			RUNNER_PACKAGES.map(async (packageName) => {
				// Bun treats ws as built in, but still gives search paths for its manifest.
				const file = require.resolve
					.paths(`${packageName}/package.json`)
					.map((root) => path.join(root, packageName, 'package.json'))
					.find(existsSync)
				return [packageName, JSON.parse(await readFile(file, 'utf8')).version]
			}),
		),
	)
	return {
		version: createHash('sha256')
			.update(JSON.stringify([files, dependencies]))
			.digest('hex')
			.slice(0, 12),
		files,
		dependencies,
	}
}

/** ws closes the whole socket above 100 MiB, even when the message compresses smaller. */
const RUNNER_BYTES = 100 * 1024 * 1024
/** One post can have this many pictures. */
export const MAX_IMAGES = 8
const TOO_LARGE = 'request_too_large: runner request exceeds 100 MiB'

/** Reserve room for the call id before it is assigned. A lone oversized entry still fails at packet(). */
export function* piSessionBatches(request, entries) {
	const envelope = Buffer.byteLength(
		encode({ id: Number.MAX_SAFE_INTEGER, ...request, entries: [] }),
	)
	let bytes = envelope
	let batch = []
	for (const entry of entries) {
		const size = Buffer.byteLength(encode(entry))
		if (batch.length && bytes + 1 + size > RUNNER_BYTES) {
			yield batch
			batch = []
			bytes = envelope
		}
		bytes += size + (batch.length ? 1 : 0)
		batch.push(entry)
	}
	if (batch.length) yield batch
}

function packet(value) {
	const text = encode(value)
	if (Buffer.byteLength(text) > RUNNER_BYTES)
		throw new Error(
			value.op === 'stream' ? TOO_LARGE : `Runner ${value.op ?? 'reply'} exceeds 100 MiB; not sent`,
		)
	return text
}

function encode(value) {
	return JSON.stringify(value, function (key, item) {
		// A Buffer turns itself into JSON before this sees it; its bytes are still the holder's
		if (this[key] instanceof Uint8Array)
			return { $bytes: Buffer.from(this[key]).toString('base64') }
		if (item instanceof FileError || item instanceof ExecutionError)
			return {
				$error: item.constructor.name,
				code: item.code,
				message: item.message,
				path: item instanceof FileError ? item.path : undefined,
				spillPath: item instanceof ExecutionError ? item.spillPath : undefined,
			}
		return item
	})
}
function decode(text) {
	return JSON.parse(text, (key, item) => {
		if (item?.$bytes !== undefined) return new Uint8Array(Buffer.from(item.$bytes, 'base64'))
		if (item?.$error === 'FileError') return new FileError(item.code, item.message, item.path)
		if (item?.$error === 'ExecutionError')
			return Object.assign(
				new ExecutionError(item.code, item.message),
				item.spillPath ? { spillPath: item.spillPath } : {},
			)
		return item
	})
}

/** Pi's file methods sent over the wire. A reader returns a handle; `write` is refused on a read-only runner.
 * @typedef {Omit<import('@earendil-works/pi-durable/env').FileSystem, 'id' | 'cwd' | 'watch' | 'cleanup'>} RemoteFiles
 * @satisfies {{ [Method in keyof RemoteFiles]: 'call' | 'write' | string[] }}
 */
const FILE_METHODS = {
	absolutePath: 'call',
	joinPath: 'call',
	readTextFile: 'call',
	readTextLines: 'call',
	readBinaryFile: 'call',
	writeFile: 'write',
	appendFile: 'write',
	truncateFile: 'write',
	flushFile: 'call',
	flushDir: 'call',
	renameFile: 'write',
	fileInfo: 'call',
	listDir: 'call',
	canonicalPath: 'call',
	exists: 'call',
	createDir: 'write',
	remove: 'write',
	createTempDir: 'call',
	createTempFile: 'call',
	openTextLineReader: ['readLine', 'close'],
	openBinaryReader: ['info', 'read', 'scanLines', 'close'],
	openDirReader: ['next', 'close'],
}

/**
 * A runner's connection goes `authenticating` → `registering` → `online` → `closed`, and only an online one takes
 * calls; an outdated one that can update itself goes `updating` once it has none open, and takes no more. One map holds
 * each name's current connection. A name belongs to one runner process: its own reconnect replaces its old
 * connection, while another process under the name is refused until the first is gone. A closed one never comes back.
 * @typedef {{ name: string, instance: string, connectionId: symbol, updates: boolean, outdated?: boolean, phase: 'authenticating' | 'registering' | 'online' | 'updating' | 'closed', end: (code?: number, reason?: string) => void, calls: Set<number>, send?: (value: unknown) => void, held?: Map<string, unknown[]> }} Connection
 */
/**
 * `changed` hears whenever a runner comes online, goes, starts updating or is renamed. `calls` holds the calls under
 * way, by id; the server's is a feed source, so what each runner is asked shows as it changes
 */
export function createRunners({ changed = () => {}, calls = new Map() } = {}) {
	/** @type {Map<string, Connection>} */
	const connections = new Map()
	/** Names told to update that went to do it, until they connect again */
	const updated = new Set()
	const waiting = new Map()
	let next = 0
	/** A runner's old names, to the name it has now, so work begun under one still reaches it; a runner that takes the old name back ends it */
	const renamed = new Map()
	const currentName = (name) => (connections.has(name) ? name : (renamed.get(name) ?? name))
	const current = (name) => {
		const connection = connections.get(currentName(name))
		return connection?.phase === 'online' ? connection : undefined
	}

	function online(name, signal) {
		signal?.throwIfAborted()
		if (current(name)) return Promise.resolve()
		name = currentName(name)
		return new Promise((resolve, reject) => {
			const done = (fn) => () => {
				const pending = waiting.get(name)
				pending?.delete(ready)
				if (!pending?.size) waiting.delete(name)
				signal?.removeEventListener('abort', cancel)
				fn(signal?.reason)
			}
			const ready = done(resolve)
			const cancel = done(reject)
			waiting.set(name, (waiting.get(name) ?? new Set()).add(ready))
			signal?.addEventListener('abort', cancel, { once: true })
		})
	}

	function wakeWaiters(name) {
		for (const resolve of waiting.get(name) ?? []) resolve()
		waiting.delete(name)
	}

	/** An outdated connection with nothing open is told to update; one that updates itself takes no more calls first */
	function update(connection) {
		if (!connection.outdated || connection.phase !== 'online' || connection.calls.size) return
		connection.outdated = false
		if (connection.updates) connection.phase = 'updating'
		connection.send({ op: 'update' })
	}

	async function call(
		name,
		message,
		{ signal = undefined, onMessage = undefined, inputLimits = undefined },
	) {
		while (!current(name)) await online(name, signal)
		signal?.throwIfAborted()
		const connection = current(name)
		const id = ++next
		const request = { id, ...message }
		const stream = message.op === 'stream'
		const session = stream && message.options.sessionId
		const sent = stream && prepareStream(request, connection.held?.get(session), inputLimits)
		return new Promise((resolve, reject) => {
			const done = (fn) => (value) => {
				calls.delete(id)
				connection.calls.delete(id)
				signal?.removeEventListener('abort', cancel)
				update(connection)
				fn(value)
			}
			const cancel = () => {
				// Send before done: finishing the last call can tell the runner to exit for an update.
				if (connection.phase !== 'closed') connection.send({ id, op: 'cancel' })
				done(reject)(signal.reason ?? new Error('aborted'))
			}
			calls.set(id, {
				connection,
				op: message.op,
				what: message.model ?? message.method,
				onMessage,
				resolve: done(resolve),
				reject: done(reject),
			})
			connection.calls.add(id)
			signal?.addEventListener('abort', cancel, { once: true })
			try {
				connection.send(request)
				if (session && connection.held) keepSession(connection.held, session, sent)
			} catch (error) {
				done(reject)(error)
			}
		})
	}

	/** Closes a connection, taking its calls down with it. True when it was the name's current one. */
	function disconnect(connection) {
		const was = connection.phase
		connection.phase = 'closed'
		for (const id of connection.calls)
			calls
				.get(id)
				?.reject(
					new Error(
						`runner ${connection.name}: connection lost; the command may have run, partly or fully: check its effects before retrying`,
					),
				)
		if (connections.get(connection.name) !== connection) return false
		connections.delete(connection.name)
		if (was === 'updating') updated.add(connection.name)
		return true
	}

	return {
		call,
		online,
		isOnline: (name) => Boolean(current(name)),
		connectionId: (name) => current(name)?.connectionId,
		instance: (name) => current(name)?.instance,
		tell: (name, message) => current(name)?.send(message),
		working: (name) =>
			[...calls.values()]
				.filter((call) => call.connection.name === name)
				.map(({ op, what }) => ({ op, what })),
		/** Told to update, and gone or going to do it */
		updating: (name) => updated.has(name) || connections.get(name)?.phase === 'updating',
		/**
		 * A connection that has yet to show its key; `end` closes its socket, with a code or at once. `instance` is the
		 * runner process's own, and `updates` that it can update itself.
		 */
		connection: (name, end, { instance = '', updates = false } = {}) => {
			let phase = 'authenticating'
			const shown = (each) => each === 'online' || each === 'updating'
			return {
				name,
				instance,
				updates,
				get phase() {
					return phase
				},
				set phase(next) {
					const was = phase
					phase = next
					if (shown(was) || shown(next)) changed()
				},
				connectionId: Symbol(),
				end,
				calls: new Set(),
			}
		},
		/**
		 * Its key held: it takes the name, replacing its own process's older connection or one going to update. While
		 * another process holds the name it's refused with 4009, which the runner doesn't retry.
		 */
		register(connection) {
			if (connection.phase !== 'authenticating') return false
			const old = connections.get(connection.name)
			if (
				old &&
				(old.phase === 'updating' || (old.instance && old.instance === connection.instance))
			) {
				disconnect(old)
				old.end()
			} else if (old) {
				connection.phase = 'closed'
				connection.end(4009, `${connection.name} is already online`)
				return false
			}
			connection.phase = 'registering'
			connections.set(connection.name, connection)
			renamed.delete(connection.name)
			if (updated.delete(connection.name)) changed()
			return true
		},
		/** Registered and still current: it takes calls from now on */
		connect(connection, send, sameVersion) {
			if (connection.phase !== 'registering') return false
			connection.send = (value) => send(packet(value))
			// Only reuse history when both ends speak the same protocol.
			if (sameVersion) connection.held = new Map()
			connection.phase = 'online'
			wakeWaiters(connection.name)
			return true
		},
		/** It runs another version than the server's: it's told to update once nothing it's doing would be cut off */
		outdated(connection) {
			connection.outdated = true
			update(connection)
		},
		disconnect,
		/** A runner called `to` from now on: its connection, whoever waits for it, and work asked of `from` go there */
		rename(from, to) {
			const connection = connections.get(from)
			if (connection) {
				connections.delete(from)
				connection.name = to
				connections.set(to, connection)
			}
			for (const [old, name] of renamed) if (name === from) renamed.set(old, to)
			renamed.set(from, to)
			renamed.delete(to)
			if (updated.delete(from)) updated.add(to)
			const waiters = waiting.get(from)
			if (waiters) {
				waiting.delete(from)
				waiting.set(to, new Set([...(waiting.get(to) ?? []), ...waiters]))
			}
			if (current(to)) wakeWaiters(to)
			changed()
		},
		/** Cuts off the name's connection at once, whatever its phase, so it never comes online */
		kick(name, code, reason) {
			const connection = connections.get(name)
			if (connection && disconnect(connection)) connection.end(code, reason)
		},
		receive(connection, text) {
			const message = decode(text)
			const pending = calls.get(message.id)
			if (!pending) return
			if (pending.connection !== connection) {
				console.error(
					`runner ${connection.name}: dropped reply to call ${message.id} on another connection`,
				)
				return
			}
			if ('result' in message) pending.resolve(message.result)
			else if ('error' in message) {
				if (message.stack) console.error('runner:', message.stack)
				pending.reject(new Error(message.error))
			} else pending.onMessage?.(message)
		},
	}
}

/** Both ends of a connection keep the conversations of its last few sessions, by the same rule in the same order, so they always agree on what the runner holds */
function keepSession(kept, key, messages) {
	kept.delete(key)
	kept.set(key, messages)
	if (kept.size > 16) kept.delete(kept.keys().next().value)
}

/** Count each message once. A session key mustn't keep a second copy of the pictures alive. */
const keys = new WeakMap()
function messageKey(message) {
	if (!keys.has(message)) {
		const text = encode(message)
		keys.set(message, {
			bytes: Buffer.byteLength(text),
			pictures: Array.isArray(message.content)
				? message.content.filter((part) => part.type === 'image').length
				: 0,
			hash: createHash('sha256').update(text).digest('hex'),
		})
	}
	return keys.get(message)
}

const omitted = { type: 'text', text: '[Picture omitted]' }

/** Claude Code replays pictures inside tool errors, which Claude rejects. Omit them before they displace other pictures. */
function textOnlyErrors(message) {
	if (
		message.role !== 'toolResult' ||
		!message.isError ||
		!message.content.some((part) => part.type === 'image')
	)
		return message
	return {
		...message,
		content: message.content.map((part) => (part.type === 'image' ? omitted : part)),
	}
}

/** Fit the same history on a warm connection as after a reconnect, then send only what's new. */
function prepareStream(request, last, inputLimits) {
	const messages = request.context.messages.slice()
	request.context = { messages: [], since: 0 }
	const sent = messages.map(messageKey)
	// The runner request is exact for the socket and an estimate for the provider's own format.
	const maxBytes = Math.min(RUNNER_BYTES, inputLimits?.maxRequestBytes ?? Infinity)
	const maxPictures = inputLimits?.images?.maxPerRequest ?? Infinity
	let bytes = Buffer.byteLength(encode(request))
	let pictures = 0
	for (const [index, key] of sent.entries()) {
		bytes += key.bytes + (index ? 1 : 0)
		pictures += key.pictures
	}
	const fits = () => bytes <= maxBytes && pictures <= maxPictures
	if (!fits()) {
		const newest = messages.findLast((message) => message.role === 'user')
		const omittedBytes = Buffer.byteLength(encode(omitted))
		for (const [index, message] of messages.entries()) {
			if (fits()) break
			if (message === newest || !sent[index].pictures) continue
			const content = message.content.map((part) => {
				if (part.type !== 'image' || fits()) return part
				pictures--
				bytes -= Buffer.byteLength(encode(part)) - omittedBytes
				return omitted
			})
			messages[index] = { ...message, content }
			sent[index] = messageKey(messages[index])
		}
		if (!fits())
			throw new Error(
				bytes > RUNNER_BYTES ? TOO_LARGE : 'request_too_large: exceeds the model’s input limits',
			)
	}
	const since = last?.every((key, index) => key.hash === sent[index]?.hash) ? last.length : 0
	request.context = { messages: messages.slice(since), since }
	return sent
}

/** The models pi on the runner resolved, by `provider/id` */
export function runnerProvider(runners, name, resolved = {}) {
	const id = `runner:${name}`
	const models = Object.entries(resolved).map(([ref, model]) => ({
		...model,
		provider: id,
		id: ref,
		name: `${model.name} on ${name}`,
	}))
	/** @param {import('@earendil-works/pi-ai').StreamOptions} [options] */
	const stream = (model, context, options = {}) => {
		const events = createAssistantMessageEventStream()
		const {
			signal,
			apiKey: _apiKey,
			env: _env,
			fetch: _fetch,
			onPayload: _onPayload,
			onResponse: _onResponse,
			onProviderStreamEvent: _onProviderStreamEvent,
			telemetry: _telemetry,
			...rest
		} = options
		let partial
		if (resolved[model.id]?.provider === 'claude-code')
			context = { ...context, messages: context.messages.map(textOnlyErrors) }
		const request = { op: 'stream', model: model.id, context, options: rest }
		runners
			.call(name, request, {
				signal,
				inputLimits: model.inputLimits,
				/** The runner sends the growing message only now and then; deltas in between reuse the last */
				onMessage: ({ event }) => {
					if (event.partial) partial = event.partial
					else if (!['done', 'error'].includes(event.type)) event.partial = partial
					// The answer says which runner wrote it, which usage meters by
					if (event.type === 'done') event.message = { ...event.message, runner: name }
					if (event.type === 'error') event.error = { ...event.error, runner: name }
					events.push(event)
				},
			})
			.catch((error) =>
				events.push({
					type: 'error',
					reason: signal?.aborted ? 'aborted' : 'error',
					error: {
						...fauxAssistantMessage([]),
						api: model.api,
						provider: model.provider,
						model: model.id,
						...partial,
						stopReason: signal?.aborted ? 'aborted' : 'error',
						errorMessage: error.message,
					},
				}),
			)
			.finally(() => events.end())
		return events
	}
	return {
		id,
		name: `runner ${name}`,
		auth: {
			apiKey: {
				name: `login on ${name}`,
				resolve: async () => ({ auth: {}, source: `runner ${name}` }),
			},
		},
		getModels: () => models,
		stream,
		streamSimple: stream,
	}
}

/** @returns {import('@earendil-works/pi-durable/env').ExecutionEnv} */
export function remoteEnv(runners, name, cwd) {
	const env = /** @type {import('@earendil-works/pi-durable/env').ExecutionEnv} */ ({
		id: `runner:${name}`,
		cwd,
	})
	const request = (message, context) =>
		runners
			.call(name, message, { signal: context?.abortSignal })
			.catch((error) => ({ ok: false, error: new FileError('unknown', error.message) }))
	const reader = (handle, methods) =>
		Object.fromEntries(
			methods.map((method) => [
				method,
				(...args) => {
					const context = args.pop()
					return request({ op: 'handle', handle, method, args }, context)
				},
			]),
		)
	for (const [method, access] of Object.entries(FILE_METHODS)) {
		env[method] = async (...args) => {
			const context = args.pop()
			const result = await request({ op: 'env', cwd, method, args }, context)
			return result.ok && Array.isArray(access)
				? { ok: true, value: reader(result.value.handle, access) }
				: result
		}
	}
	env.exec = async (command, options = {}, context) => {
		const { onOutput, ...rest } = options
		return runners
			.call(
				name,
				{ op: 'env', cwd, method: 'exec', args: [command, rest] },
				{
					signal: context?.abortSignal,
					onMessage: ({ output }) => onOutput?.(output.text, context, output.info),
				},
			)
			.catch((error) => ({
				ok: false,
				error: new ExecutionError(
					context?.abortSignal?.aborted ? 'aborted' : 'unknown',
					error.message,
				),
			}))
	}
	env.watch = async () => ({
		ok: false,
		error: new FileError('not_supported', 'Watching is not supported on a runner'),
	})
	env.cleanup = async () => {}
	return env
}

/**
 * The runner's end: answers the server's calls with `ops`, the modules' and its own, streams turns through pi's models,
 * and runs files and commands for remoteEnv. `resolve(pattern, prefer, named)` is runner.js's, pi's `--model pattern`.
 */
export function serveRunner(config) {
	const { dir, resolve, echo, readOnly = false, send, onTell } = config
	const running = new Map()
	const handles = new Map()
	const kept = new Map()
	const antigravityTurns = new Map()
	const idle = new Set()
	const connection = randomUUID()
	let nextHandle = 0
	let stopped = false
	const reply = (value) => {
		if (stopped) return
		let text
		try {
			text = packet(value)
		} catch (error) {
			running.get(value.id)?.(error)
			text = encode({ id: value.id, error: error.message })
		}
		send(text)
	}
	/** Where a script's saved images and other temp files go: the runner's own corner of the temp folder */
	const temps = path.join(os.tmpdir(), `arbe-${config.name}`)
	const ops = {
		...config.ops,
		resolve: ({ model, prefer }) => resolved(model, prefer, true),
		/** The pi session files of a folder, one of them read, and a conversation's new entries appended to its own */
		'pi-session-list': async ({ cwd }) => (await loadPiSessions()).listPiSessions({ cwd: at(cwd) }),
		'pi-session-read': async ({ cwd, file }) =>
			(await loadPiSessions()).readPiSession({ cwd: at(cwd), file }),
		'pi-session': async ({ session, cwd, entries, title }) => {
			if (readOnly) throw new Error(`${config.name} is read-only`)
			return (await loadPiSessions()).writePiSession({ session, cwd: at(cwd), entries, title })
		},
		'script-fetch': ({ request }, context) => scriptFetch(request, context.abortSignal),
		stream: (message, context) => stream(message, context.abortSignal),
		env,
		handle,
	}

	/** Any path on this machine: arbe has no sandbox, so a folder is where an agent starts, not a fence */
	const at = (target, cwd = dir) => path.resolve(cwd, target ?? '.')

	/** A model goes to the server without its headers, which can hold credentials */
	async function resolved(pattern, prefer, named) {
		const {
			model: { headers: _headers, ...model },
			thinking,
			defaultThinking,
		} = await resolve(pattern, prefer, named)
		return {
			model,
			...(thinking ? { thinking } : {}),
			...(defaultThinking ? { defaultThinking } : {}),
		}
	}

	async function stream({ id, model: ref, context, options }, signal) {
		const messages = [...(context.since ? kept.get(options.sessionId) : []), ...context.messages]
		if (options.sessionId) keepSession(kept, options.sessionId, messages)
		let { model } = await resolve(ref)
		signal.throwIfAborted()
		const ordered = model.provider === 'antigravity' ? antigravityMessages(messages) : messages
		context = {
			messages: ordered.filter((message) => !saidNothing(message)).map(withoutEmptyText),
		}
		// Claude Code folds the entire system prompt to the head if it sees a redefined tool.
		// Fold just the tools so later section updates can still stay where they happened.
		if (
			model.provider === 'claude-code' &&
			context.messages[0]?.role === 'system' &&
			hasToolRedefinitions(context.messages)
		) {
			const tools = getCurrentTools(context.messages)
			context.messages = context.messages.map((message, index) => {
				if (message.role !== 'system') return message
				const { toolsAdded: _added, toolsRemoved: _removed, ...section } = message
				return index === 0 ? { ...section, toolsAdded: tools } : section
			})
		}
		if (model.provider === 'echo') {
			echo.appendResponses([
				(ctx, streamOptions) =>
					model.id === 'try'
						? tryEcho(ctx, streamOptions)
						: fauxAssistantMessage(
								`echo@${config.name} heard: ${messageText(ctx.messages.findLast((message) => message.role === 'user'))}`,
							),
			])
			model = echo.getModel(model.id) ?? echo.getModel()
		}
		const said = messages.findLast(
			(message) => message.role === 'assistant' && message.stopReason !== 'error',
		)
		// Without a session id pi-claude-code starts a fresh Claude Code process instead of the warm one.
		if (model.provider === 'claude-code' && said && quiet(said))
			options = { ...options, sessionId: undefined }
		if (model.provider !== 'antigravity') {
			await forward(options)
			return
		}
		if (readOnly) throw new Error('Antigravity needs a writable runner')
		const transient = options.cacheRetention === 'none' || !options.sessionId
		const key = transient ? randomUUID() : options.sessionId
		// Use Pi Durable’s provider UUID as the Pi session id, even after idle eviction.
		const turn = antigravityTurns.get(key) ?? { opening: config.openAntigravity?.(key), active: 0 }
		antigravityTurns.set(key, turn)
		clearTimeout(turn.timer)
		idle.delete(key)
		turn.active++
		let result
		try {
			await turn.opening
			signal.throwIfAborted()
			// Finish a tool turn where it started, then open a fresh conversation on compacted history.
			if (!turn.sessionId || said?.stopReason !== 'toolUse') {
				const head = messages.find((message) => message.role !== 'system')
				turn.sessionId = compactionSummary(head) ? `${key}:${head.timestamp}` : key
			}
			result = await forward({ ...options, sessionId: turn.sessionId })
		} finally {
			turn.active--
			if (!turn.active && !stopped) {
				if (transient || !result || signal.aborted) await retire(key)
				else if (result === 'toolUse') {
					// A cancelled thread might never return a tool result. The bridge parks for at most four hours plus escalation.
					turn.timer = setTimeout(() => retire(key), 5 * 60 * 60_000).unref()
				} else {
					turn.timer = setTimeout(() => retire(key), 60_000).unref()
					idle.add(key)
					if (idle.size > 2) await retire(idle.keys().next().value)
				}
			}
		}

		async function forward(options) {
			let reason
			let sentAt = 0
			for await (const event of config.models.streamSimple(model, context, {
				...options,
				signal,
			})) {
				if (event.type === 'done') reason = event.message.stopReason
				const due =
					['start', 'done', 'error'].includes(event.type) ||
					event.type.endsWith('_end') ||
					Date.now() - sentAt > 100
				const { partial, ...slim } = event
				if (due && partial) sentAt = Date.now()
				reply({ id, event: due ? event : slim })
			}
			return reason
		}
	}

	async function retire(key) {
		const turn = antigravityTurns.get(key)
		antigravityTurns.delete(key)
		idle.delete(key)
		clearTimeout(turn.timer)
		const close = await turn.opening?.catch(() => undefined)
		await close?.()
	}

	async function env({ id, cwd, method, args }, context) {
		const root = at(cwd)
		if (readOnly && (method === 'exec' || FILE_METHODS[method] === 'write')) {
			const message = `${config.name} is read-only: it reads its folder but changes nothing and runs no commands`
			return {
				ok: false,
				error:
					method === 'exec'
						? new ExecutionError('spawn_error', message)
						: new FileError('permission_denied', message, args[0]),
			}
		}
		const local = new NodeExecutionEnv({ cwd: root })
		if (method === 'exec') {
			const [command, options = {}] = args
			return local.exec(
				command,
				{
					...options,
					cwd: at(options.cwd, root),
					onOutput: (text, _context, info) => reply({ id, output: { text, info } }),
				},
				context,
			)
		}
		if (method === 'createTempDir' || method === 'createTempFile') return temp(method, args[0])
		if (method !== 'joinPath') args[0] = at(args[0], root)
		if (method === 'renameFile') args[1] = at(args[1], root)
		const result = await local[method](...args, context)
		if (result.ok && Array.isArray(FILE_METHODS[method])) {
			if (stopped) {
				await result.value.close(BACKGROUND_CONTEXT)
				throw new FileError('invalid', 'That runner connection is closed')
			}
			// A reader belongs to this connection, even when the next one reuses its number.
			const handle = `${connection}:${++nextHandle}`
			handles.set(handle, result.value)
			return { ok: true, value: { handle } }
		}
		return result
	}

	/** pi's own temp files, made in `temps` instead of anywhere in the temp folder */
	async function temp(method, options) {
		await mkdir(temps, { recursive: true })
		const prefix = method === 'createTempDir' ? (options ?? 'tmp-') : 'tmp-'
		const folder = await mkdtemp(path.join(temps, prefix))
		if (method === 'createTempDir') return { ok: true, value: folder }
		const file = path.join(
			folder,
			`${options?.prefix ?? ''}${randomUUID()}${options?.suffix ?? ''}`,
		)
		await writeFile(file, '')
		return { ok: true, value: file }
	}

	async function handle({ handle: key, method, args }, context) {
		const target = handles.get(key)
		if (!target) return { ok: false, error: new FileError('invalid', 'That reader is closed') }
		if (method === 'close') handles.delete(key)
		return target[method](...args, context)
	}

	return {
		receive(text) {
			if (stopped) return
			const message = decode(text)
			if (message.id === undefined) return onTell?.(message)
			if (message.op === 'cancel')
				return running.get(message.id)?.(new Error('cancelled by the server'))
			const { context, cancel } = withCancel(BACKGROUND_CONTEXT)
			running.set(message.id, cancel)
			;(ops[message.op] ?? (async () => null))(message, context)
				.then(
					(result) => reply({ id: message.id, result: result ?? null }),
					(error) => {
						if (error instanceof FileError) reply({ id: message.id, result: { ok: false, error } })
						else reply({ id: message.id, error: error.message, stack: error.stack })
					},
				)
				.finally(() => running.delete(message.id))
		},
		async stopAll() {
			stopped = true
			for (const cancel of running.values()) cancel(new Error('server disconnected'))
			running.clear()
			const readers = [...handles.values()]
			handles.clear()
			await Promise.all([
				...readers.map((reader) => reader.close(BACKGROUND_CONTEXT)),
				...Array.from(antigravityTurns.keys(), retire),
			])
		},
	}
}

const compactionSummary = (message) =>
	message?.role === 'user' &&
	messageText(message).startsWith(
		'The conversation history before this point was compacted into the following summary:',
	)

/**
 * The bridge takes only trailing users as the prompt, then checks the last one's position on the next call.
 * Move each turn's updates before its input, including in history. Pi stamps queued inputs together;
 * an earlier user with a different stamp can be a failed command whose answer Pi left out.
 */
function antigravityMessages(history) {
	const messages = history.slice()
	for (let end = messages.length; end > 0; end--) {
		if (end < messages.length && messages[end].role !== 'assistant') continue
		let updates = end
		while (messages[updates - 1]?.role === 'system') updates--
		if (updates === end) continue
		const user = messages[updates - 1]
		if (user?.role !== 'user' || compactionSummary(user)) continue
		let start = updates - 1
		while (
			messages[start - 1]?.role === 'user' &&
			messages[start - 1].timestamp === user.timestamp &&
			!compactionSummary(messages[start - 1])
		)
			start--
		messages.splice(
			start,
			end - start,
			...messages.slice(updates, end),
			...messages.slice(start, updates),
		)
	}
	return messages
}

/**
 * Claude Code drops an empty text block, as beside an image sent alone, so pi-claude-code can't line its request up
 * with pi's history and refuses every later turn. An empty block says nothing to any model.
 */
const withoutEmptyText = (message) =>
	message.role !== 'assistant' &&
	Array.isArray(message.content) &&
	message.content.some((part) => part.type === 'text' && !part.text)
		? { ...message, content: message.content.filter((part) => part.type !== 'text' || part.text) }
		: message

/**
 * A reply with no text and no tool call. A warm Claude Code process folds the next message into the one before such
 * a reply, so pi-claude-code again counts one user message fewer than pi; a fresh process replays it right.
 */
const quiet = (message) =>
	saidNothing(message) ||
	!message.content.some(
		(part) => (part.type === 'text' && part.text.trim()) || part.type === 'toolCall',
	)
