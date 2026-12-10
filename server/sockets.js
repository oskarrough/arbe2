import { WebSocketServer } from 'ws'
import { errorLine } from '../lib/util.js'
import { origin, sha256 } from './auth.js'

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
