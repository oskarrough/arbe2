import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { WebSocketServer } from 'ws'
import { errorLine } from '../lib/util.js'
import { agentRefused, origin, sha256 } from './auth.js'

/** Pi's own cap on an image, in base64 */
export const IMAGE_BYTES = 4.5 * 1024 * 1024

export async function readJson(req) {
	req.setEncoding('utf8')
	let body = ''
	for await (const chunk of req) {
		body += chunk
		if (body.length > 8 * IMAGE_BYTES + 200000) throw new Error('Request too large')
	}
	try {
		return JSON.parse(body || '{}')
	} catch {
		// Not its cause: a parse error quotes the body, which can hold a key
		throw new Error('The request body is not valid JSON.')
	}
}

export function respond(res, status, value) {
	res.writeHead(status, { 'Content-Type': 'application/json' })
	res.end(JSON.stringify(value))
}

/** The client: client/client.html at /, client/welcome.html at /welcome, and every module and stylesheet beside it */
const types = {
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.woff2': 'font/woff2',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.webmanifest': 'application/manifest+json',
}

/** Browser packages resolve through Node, so npm's hoisted installs work too. */
const browserPackages = new Map([
	['solid-js', new URL('./', import.meta.resolve('solid-js'))],
	['@solidjs/web', new URL('./', import.meta.resolve('@solidjs/web'))],
	['@solidjs/html', new URL('./', import.meta.resolve('@solidjs/html'))],
	['@solidjs/signals', new URL('./dist/', import.meta.resolve('@solidjs/signals/package.json'))],
	['pele', new URL('./', import.meta.resolve('pele'))],
	['marked', new URL('./', import.meta.resolve('marked'))],
	['diff', new URL('./libesm/', import.meta.resolve('diff/package.json'))],
	['uqr', new URL('./', import.meta.resolve('uqr'))],
])

/** A file with its hash as its ETag: a page that already holds it gets a 304, so checking costs a round trip, not the file */
function sendFile(req, res, type, body, head) {
	const tag = `"${createHash('sha1').update(body).digest('base64url')}"`
	const held = (req.headers['if-none-match'] ?? '')
		.split(',')
		.map((one) => one.trim().replace(/^W\//, ''))
	if (held.includes(tag) || held.includes('*')) {
		res.writeHead(304, { ETag: tag })
		return res.end()
	}
	res.writeHead(200, { 'Content-Type': type, ETag: tag })
	res.end(head ? undefined : body)
}

async function servePackage(req, res, pathname, head) {
	for (const [name, packageRoot] of browserPackages) {
		const prefix = `/packages/${name}/`
		if (!pathname.startsWith(prefix)) continue
		const file = new URL(`./${pathname.slice(prefix.length)}`, packageRoot)
		const body =
			file.href.startsWith(packageRoot.href) &&
			/\.m?js$/.test(file.pathname) &&
			(await readFile(file).catch(() => null))
		if (!body) break
		res.setHeader('Cache-Control', 'no-cache')
		return sendFile(req, res, types['.js'], body, head)
	}
	return respond(res, 404, { error: 'Not found' })
}

/** Static client files, /packages/*, ETag responses, API dispatch, and HTTP listeners. */
export function createHttp({
	root,
	updater,
	runnerScript,
	auth,
	httpRoutes,
	feed,
	modules,
	upgrade,
}) {
	async function clientFile(pathname) {
		if (!/^\/(?:[\w-]+\/)*[\w.-]+$/.test(pathname)) return null
		const type = types[path.extname(pathname)]
		if (!type) return null
		// A module's client half is served beside it, at /modules/<name>/; its server half isn't
		const inModule = /^\/modules\/[\w-]+\//.test(pathname)
		if (inModule && pathname.endsWith('/server.js')) return null
		const body = await readFile(path.join(root, inModule ? '' : 'client', pathname)).catch(
			() => null,
		)
		return body ? { type, body } : null
	}

	async function handleRequest(req, res, serve) {
		const url = new URL(req.url, 'http://localhost')
		if (!auth.answersTo(req, serve))
			return respond(res, 421, { error: `This server doesn't answer to ${req.headers.host}` })
		const head = req.method === 'HEAD'
		const readOnly = req.method === 'GET' || head
		if (!readOnly && req.headers.origin && req.headers.origin !== origin(req))
			return respond(res, 403, {
				error: 'Cross-origin writes are refused; use the server’s own page',
			})
		if (url.pathname.startsWith('/api/')) {
			const sender = auth.whoSent(req, serve)
			if (!sender) return respond(res, 401, { error: auth.nobody(req) })
			auth.setUser(req, sender)
		}
		if (!readOnly && auth.fromAgent(req)) return respond(res, 403, { error: agentRefused })
		if (req.method === 'POST' && url.pathname === '/api/me') {
			const given = auth.bearerKey(req)
			const me = auth.senderForKey(given)
			if (!me) return respond(res, 403, { error: 'That key opens nothing here' })
			const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
			res.setHeader(
				'Set-Cookie',
				`${auth.keyCookie()}=${given}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`,
			)
			return respond(res, 201, { me })
		}
		if (req.method === 'OPTIONS') {
			res.writeHead(204)
			return res.end()
		}
		if (readOnly) {
			const answer = (type, body) => sendFile(req, res, type, body, head)
			if (
				url.pathname === '/' ||
				url.pathname === '/welcome' ||
				(/\.(js|css)$/.test(url.pathname) && url.pathname !== '/runner/updater.js')
			)
				res.setHeader('Cache-Control', 'no-cache')
			// Fonts never change under their name, so a page reloading doesn't fetch them again
			if (url.pathname.startsWith('/fonts/')) res.setHeader('Cache-Control', 'max-age=604800')
			if (url.pathname === '/')
				return answer(
					'text/html; charset=utf-8',
					await readFile(new URL('../client/client.html', import.meta.url)),
				)
			if (url.pathname === '/welcome')
				return answer(
					'text/html; charset=utf-8',
					// On a public site the page stands alone; here it links back to the house
					(await readFile(new URL('../client/welcome.html', import.meta.url), 'utf8')).replace(
						' hidden data-house',
						'',
					),
				)
			if (url.pathname.startsWith('/packages/')) return servePackage(req, res, url.pathname, head)
			const file = await clientFile(url.pathname)
			if (file) return answer(file.type, file.body)
			if (url.pathname === '/runner/updater.js') return answer(types['.js'], updater)
			if (url.pathname === '/connect-runner')
				return answer('text/plain; charset=utf-8', runnerScript(origin(req)))
		}
		const key = `${req.method} ${url.pathname}`
		for (const [pattern, handle] of httpRoutes) {
			const match = pattern.exec(key)
			if (!match) continue
			try {
				const { id, name } = match.groups ?? {}
				const param = id !== undefined ? Number(id) : name && decodeURIComponent(name)
				const result = await handle(req, param, url, res)
				if (res.headersSent) return
				// A body too big to hold comes as pieces, sent as they're made
				if (result?.[Symbol.asyncIterator]) {
					res.writeHead(200, { 'Content-Type': 'application/json' })
					return await pipeline(result, res).catch((error) =>
						console.error(`${key}: ${error.message}`),
					)
				}
				respond(
					res,
					req.method === 'POST' ? 201 : 200,
					req.method !== 'GET' && result && typeof result === 'object' && !Array.isArray(result)
						? { ...result, seq: feed.seq(), boot: feed.boot() }
						: result,
				)
			} catch (error) {
				console.error(key, error)
				for (const module of modules) module.error?.(error, error.status ?? 400)
				respond(res, error.status ?? 400, { error: errorLine(error) })
			}
			return
		}
		respond(res, 404, { error: 'Not found' })
	}

	/** A listener: the main one on HOST, or, `serve`, the one only `tailscale serve` should reach, on this machine alone */
	function listener(serve) {
		const server = http.createServer((req, res) =>
			handleRequest(req, res, serve).catch((error) => {
				// A request that breaks answers 500 instead of hanging, like the page when its file is gone
				console.error(`${req.method} ${req.url}:`, error)
				for (const module of modules) module.error?.(error, 500)
				if (res.headersSent) res.destroy()
				else respond(res, 500, { error: error.message })
			}),
		)
		server.on('upgrade', (req, socket, head) =>
			upgrade(req, socket, head, serve).catch((error) => {
				console.error(error)
				socket.destroy()
			}),
		)
		return server
	}

	return { handleRequest, listener }
}

/**
 * The one listener meant for the internet, when a module takes hooks: POST /hooks/:id and nothing else, no page, no
 * socket, no owner key or login. HOOK_PORT, or the first free port after Serve's. A few requests at a time, each with a
 * deadline, and a size cap checked before the body is read; the module checks the hook before it reads the body.
 */
const HOOK = { inFlight: 8, deadline: 10_000, bytes: 1_000_000 }
export async function startHookListener({ webhook, free, servePort }) {
	let hookPort = Number(process.env.HOOK_PORT || 0)
	if (!webhook) return hookPort
	if (!hookPort) for (hookPort = servePort + 1; !(await free(hookPort));) hookPort++
	let inFlight = 0
	const refuse = (res, status, error) => {
		res.setHeader('Connection', 'close')
		respond(res, status, { error })
	}
	const hooking = http.createServer(
		{ requestTimeout: HOOK.deadline, headersTimeout: HOOK.deadline },
		async (req, res) => {
			// Counted before anything else, so no request, even a malformed one, runs outside the cap
			if (inFlight >= HOOK.inFlight) return refuse(res, 503, 'Busy; try again')
			inFlight++
			const late = setTimeout(() => req.destroy(), HOOK.deadline)
			const body = async () => {
				const chunks = []
				let size = 0
				for await (const chunk of req) {
					size += chunk.length
					if (size > HOOK.bytes)
						throw Object.assign(new Error('Request too large'), { status: 413 })
					chunks.push(chunk)
				}
				return Buffer.concat(chunks)
			}
			try {
				const id =
					req.method === 'POST' && /^\/hooks\/(\d{1,15})$/.exec(String(req.url).split('?')[0])?.[1]
				if (!id) throw Object.assign(new Error('Not found'), { status: 404 })
				if (Number(req.headers['content-length'] ?? 0) > HOOK.bytes) {
					// Drain what the sender is still writing before refusing, so its request doesn't see the
					// connection close mid-upload (a write past a closed socket is a broken pipe, not a 413)
					for await (const _ of req) {
						/* discard */
					}
					throw Object.assign(new Error('Request too large'), { status: 413 })
				}
				respond(res, 200, await webhook(Number(id), { headers: req.headers, body }))
			} catch (error) {
				console.error('hook request:', error)
				refuse(res, error.status ?? 400, errorLine(error))
			} finally {
				inFlight--
				clearTimeout(late)
			}
		},
	)
	hooking.on('upgrade', (_req, socket) => socket.destroy())
	await new Promise((resolve) => hooking.listen(hookPort, '127.0.0.1', () => resolve(undefined)))
	return hookPort
}

const RUNNER_PING = 15_000

/** WebSocket upgrade handling for browser feeds, runner connections, and module sockets. */
export function createSockets({
	auth,
	modules,
	feed,
	runners,
	keys,
	known,
	commit,
	Runners,
	models,
	provide,
	setOffers,
	bundle,
	houseName,
	tellRunner,
	getStopping,
	tilde,
}) {
	const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true })
	/** Whom each person's socket is, so taking an invite back closes theirs */
	const personOf = new WeakMap()

	const closeGuestSockets = (guest, why) => {
		for (const socket of wss.clients) if (personOf.get(socket) === guest) socket.close(4001, why)
	}

	async function upgrade(req, raw, head, serve = false) {
		const url = new URL(req.url, 'http://localhost')
		/** A module's own socket, at /api/<module> or for a thread at /api/threads/:id/<module>: the module's `connect` takes it */
		const [, threadId, named] = url.pathname.match(/^\/api\/(?:threads\/(\d+)\/)?([\w-]+)$/) ?? []
		const taker = modules.find((module) => module.name === named && module.connect)
		if (url.pathname !== '/ws' && !taker) return raw.destroy()
		const refuse = (status) => raw.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
		if (!auth.answersTo(req, serve) || (req.headers.origin && req.headers.origin !== origin(req)))
			return refuse('403 Forbidden')
		const name = !taker && url.searchParams.get('runner')
		/** A person's socket is theirs from how it arrived, as a request is; a runner shows its own key below */
		const sender = !name && auth.whoSent(req, serve)
		if (!name && !sender) return refuse('401 Unauthorized')
		// A module's socket writes, the canvas's strokes; the feed's only reads
		if (taker && auth.fromAgent(req)) return refuse('403 Forbidden')
		const socket = await new Promise((resolve) => wss.handleUpgrade(req, raw, head, resolve))
		// Their invite may have gone while the socket opened
		if (sender && auth.whoSent(req, serve) !== sender)
			return socket.close(4001, 'Your key opens nothing here now')
		if (sender) personOf.set(socket, sender)
		if (taker)
			return taker.connect(threadId && Number(threadId), socket, url, sender).catch((error) => {
				console.error(`${named} socket:`, error)
				socket.close(
					4004,
					Buffer.from(errorLine(error))
						.subarray(0, 119)
						.toString()
						.replace(/\uFFFD$/, ''),
				)
			})
		/** A runner's connection: once closed, by its socket or by a newer one for its name, it stops wherever it is */
		const connection =
			name &&
			runners.connection(
				name,
				(code, reason) => (code ? socket.close(code, reason) : socket.terminate()),
				{
					instance: url.searchParams.get('instance') ?? '',
					updates: url.searchParams.has('updates'),
				},
			)
		/** A runner that stops answering pings, asleep or cut off without a close, is gone: its calls end as may-have-run */
		let answered = true
		const pinging =
			name &&
			setInterval(() => {
				if (!answered) return socket.terminate()
				answered = false
				socket.ping()
			}, RUNNER_PING)
		if (name) socket.on('pong', () => (answered = true))
		const close = () => {
			clearInterval(pinging)
			feed.disconnect(socket)
			// Under the name it has now, which a rename while connected moves
			if (connection && runners.disconnect(connection)) {
				console.log(`runner ${connection.name} offline`)
				tellRunner(connection.name, false)
			}
		}
		socket.on('close', close)
		socket.on('error', close)
		/** A frame that doesn't parse is dropped, so one bad client never stops the server */
		const listen = (handle) =>
			socket.on('message', (data) => {
				try {
					handle(data.toString())
				} catch (error) {
					console.error(`dropped a frame from ${name ?? 'a browser'}: ${error.message}`)
				}
			})
		if (!name) {
			socket.viewer = sender
			socket.subs = new Map()
			socket.sentSeq = new Map()
			listen((text) => {
				const message = JSON.parse(text)
				if ('sub' in message) feed.subscribe(socket, message.sub, message.after, message.boot)
				else if ('unsub' in message) feed.unsubscribe(socket, message.unsub)
				else if ('sync' in message) feed.sync(socket, message.sync, message.seq)
			})
			return
		}
		/** A runner shows its key before it counts, so nobody can take its name */
		const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
		const held = (await keys())[name]
		if (connection.phase === 'closed') return
		if (!given || held !== sha256(given)) {
			console.log(`runner ${name} turned away: ${given ? 'wrong or revoked key' : 'no key'}`)
			// A close reason holds 123 bytes at most; the runner adds how to get a key
			return socket.close(
				4001,
				given ? `${name}'s key is wrong or was revoked` : `${name} needs a key`,
			)
		}
		if (!runners.register(connection)) return
		const query = (param) => url.searchParams.get(param) || ''
		const resolved = (await known())[name]?.models ?? {}
		if (connection.phase === 'closed') return
		const dir = query('dir') || '/'
		const folders = url.searchParams.getAll('folder')
		const runner = {
			host: query('host'),
			home: query('home'),
			dir,
			folders: folders.length ? folders : [dir],
			readOnly: query('readOnly') === '1',
			box: query('box') === '1',
			version: query('version'),
			model: query('model'),
			...(query('thinking') && { thinking: query('thinking') }),
			modelError: query('modelError'),
			models: resolved,
		}
		await commit(async (tx) => {
			const all = await tx.doc(Runners)
			if (connection.phase !== 'closed') all[name] = runner
		})
		if (connection.phase === 'closed') return
		if (!models.getProvider(`runner:${name}`)) provide(name, resolved)
		listen((text) => runners.receive(connection, text))
		runners.connect(connection, (text) => socket.send(text))
		// Its models come as a message, not in the URL, which a catalog of hundreds would overflow
		const offered = await runners
			.call(name, { op: 'models' }, { signal: AbortSignal.timeout(10_000) })
			.catch(() => null)
		// A house stopping meanwhile has closed its store
		if (offered && !getStopping())
			await commit(async (tx) => {
				const all = await tx.doc(Runners)
				if (connection.phase !== 'closed' && all[name]) setOffers(all[name], offered)
			})
		if (connection.phase === 'closed') return
		tellRunner(name, true)
		socket.send(JSON.stringify({ op: 'ready', house: houseName() }))
		if (runner.version && runner.version !== bundle.version) {
			runners.outdated(connection)
		}
		console.log(
			[
				`runner ${name} online`,
				tilde(runner.dir) + (runner.readOnly ? ' (read-only)' : ''),
				runner.model || `no default model: ${runner.modelError || 'none set'}`,
			].join(' · '),
		)
	}

	return { upgrade, closeGuestSockets }
}
