/** The server's one versioned feed over /ws, as this client hears it: the socket, its views in memory, and writes */
import { requestKey } from './request-key.js'
import {
	createEffect,
	createMemo,
	createOptimisticStore,
	createRoot,
	createSignal,
	onSettled,
} from 'solid-js'

export const url = new URLSearchParams(location.search).get('server') || location.origin
/** A link with a key after `#key=`, the owner's or an invite's, brings this browser in: the server keeps it as a
 * cookie, and the address drops it */
const linkKey = new URLSearchParams(location.hash.slice(1)).get('key')
/** Why this browser can't come in, in the server's words, or a link's key that opens nothing; then it's all the page shows */
const [shutOut, setShutOut] = createSignal('')
export { shutOut }
if (linkKey) {
	history.replaceState(null, '', location.pathname + location.search)
	const response = await fetch(`${url}/api/me`, {
		method: 'POST',
		headers: { authorization: `Bearer ${linkKey}` },
	}).catch(() => null)
	if (response && !response.ok)
		setShutOut(
			'This link doesn’t open this house: its invite was taken back or replaced. Ask whoever sent it for a new one.',
		)
}
export const api = (path, body, method = body === undefined ? 'GET' : 'POST') =>
	fetch(url + path, {
		headers: { 'Content-Type': 'application/json' },
		method,
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	})
		.catch((error) => {
			throw error instanceof TypeError ? new Error("Can't reach the server") : error
		})
		.then(async (response) => {
			const json = await response.json()
			if (!response.ok) throw new Error(json.error)
			return json
		})

/** The page's one socket, open again a second after it closes, unless the server no longer lets this browser in */
function connect(receive, opened, closed) {
	const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/ws`)
	socket.onopen = () => opened(socket)
	socket.onmessage = (event) => receive(JSON.parse(event.data))
	socket.onclose = async () => {
		closed()
		const response = await fetch(`${url}/api/server`).catch(() => null)
		if (response?.status === 401) {
			const { error } = await response.json()
			return setShutOut((already) => already || error)
		}
		setTimeout(() => connect(receive, opened, closed), 1000)
	}
}

/** Page lifetime; components own the messages of just the threads on screen. */
const [connected, setConnected] = createSignal(false)
export { connected }
/** '' until this page asks the server to restart; 'asked', then 'down' once the socket drops, and the page reloads when
 * it's back; 'stopped' where the server can't restart itself */
const [restarting, setRestarting] = createSignal('')
export { restarting }
/** Restarts the server and reloads the page once it's back */
export const restart = async () => {
	const { restarts } = await api('/api/restart', {})
	setRestarting(restarts ? 'asked' : 'stopped')
}
export const saveSettings = async (settings) => {
	const { restarts, seq, boot } = await api('/api/settings', settings)
	if (restarts) setRestarting('asked')
	else await caughtUp('server', seq, boot)
	return restarts
}
/** Updates the house and reloads the page once it's back. */
export const update = async () => {
	const { staged, restarts } = await api('/api/update', {})
	if (!staged) throw new Error('This is already the newest; GitHub may take a minute to catch up')
	setRestarting(restarts ? 'asked' : 'stopped')
}

export const { subscribeView, viewStore, viewArrived, askAgain, caughtUp, write } = createRoot(
	() => {
		let socket = null
		const sendSocket = (frame) => {
			if (socket?.readyState === 1) socket.send(JSON.stringify(frame))
		}
		/** Active views on this page, keyed by view name: `{ seq, synced, arrived, map, rows, setRows, waiters, refs, sort, heard }`, `arrived` once its first frame came */
		const views = new Map()
		const orderOf = (view) => {
			const list = [...view.map.values()]
			return view.sort ? list.sort(view.sort) : list
		}
		/** Whether a view has what a write at `seq` made; a write from before a restart (another `boot`) never comes, so it has */
		const reached = (view, seq, boot) =>
			Boolean(boot && view.boot && boot !== view.boot) || (view.synced && (view.seq ?? -1) >= seq)
		const wakeWaiters = (view, force = false) => {
			view.waiters = view.waiters.filter((waiter) => {
				if (!force && !reached(view, waiter.seq, waiter.boot)) return true
				waiter.resolve()
				return false
			})
		}
		const applyFrame = (frame) => {
			const view = views.get(frame.view)
			if (!view) return
			const reset = Boolean(frame.reset || (view.boot && frame.boot && frame.boot !== view.boot))
			let changed = false
			if (reset) {
				view.map = new Map((frame.put ?? []).map((item) => [item.key, item.row]))
				view.boot = frame.boot ?? null
				view.seq = frame.seq
				view.synced = true
				changed = true
			} else {
				if (frame.boot) view.boot = frame.boot
				if (view.seq !== null && frame.seq < view.seq) return
				if (view.seq === null || frame.seq > view.seq) {
					for (const item of frame.put ?? []) {
						view.map.set(item.key, item.row)
						changed = true
					}
					for (const key of frame.del ?? []) {
						if (view.map.delete(key)) changed = true
					}
					view.seq = frame.seq
				}
				view.synced = true
			}
			view.setArrived(true)
			if (changed) {
				view.setRows(orderOf(view))
				view.heard?.(view.map, frame, reset)
			}
			wakeWaiters(view, reset)
		}
		/** `heard(rows, frame, reset)` hears each frame that changed the view, for a caller that takes its rows apart */
		const subscribeView = (name, { sort, heard } = {}) => {
			let view = views.get(name)
			if (!view) {
				const [rows, setRows] = createSignal(/** @type {any[]} */ ([]))
				const [arrived, setArrived] = createSignal(false)
				view = {
					arrived,
					setArrived,
					boot: null,
					seq: null,
					synced: false,
					map: new Map(),
					rows,
					setRows,
					waiters: [],
					refs: 0,
					sort,
					heard,
				}
				views.set(name, view)
			} else if (sort && !view.sort) {
				view.sort = sort
			}
			if (view.refs++ === 0) sendSocket({ sub: name })
			return {
				arrived: view.arrived,
				rows: view.rows,
				release: () => {
					if (--view.refs > 0) return
					views.delete(name)
					wakeWaiters(view, true)
					sendSocket({ unsub: name })
				},
			}
		}
		/** A view's rows as an optimistic store, reconciled by `key`, which actions write ahead of the server */
		const viewStore = ({ rows }, key) =>
			createOptimisticStore(rows, /** @type {any[]} */ ([]), { key })
		const viewArrived = (name) => views.get(name)?.arrived() ?? false
		/** Asks again for a view that hasn't answered */
		const askAgain = (name) => sendSocket({ sub: name })
		const caughtUp = (name, seq, boot = undefined) => {
			const view = views.get(name)
			if (!view || reached(view, seq, boot)) return Promise.resolve()
			sendSocket({ sync: name, seq })
			return new Promise((resolve) => view.waiters.push({ seq, boot, resolve }))
		}
		/** Writes that failed to reach the server, resent on socket reconnect with the same `key` */
		const inflight = new Map()
		const write = async (path, body, method = 'POST') => {
			const key = requestKey()
			const target =
				body === undefined
					? `${path}${path.includes('?') ? '&' : '?'}key=${encodeURIComponent(key)}`
					: path
			const payload = body === undefined ? undefined : { ...body, key }
			const attempt = () => api(target, payload, method)
			try {
				return await attempt()
			} catch (error) {
				if (error.message !== "Can't reach the server") throw error
				return new Promise((resolve, reject) => {
					inflight.set(key, () => {
						inflight.delete(key)
						attempt().then(resolve, reject)
					})
				})
			}
		}
		onSettled(() => {
			connect(
				applyFrame,
				(ws) => {
					socket = ws
					if (restarting() === 'down') location.reload()
					setConnected(true)
					// What's on screen comes first: the open thread before the lists
					for (const [name, view] of [...views].sort(
						([a], [b]) => b.includes('/') - a.includes('/'),
					)) {
						view.synced = false
						sendSocket({
							sub: name,
							...(view.seq !== null && view.boot ? { after: view.seq, boot: view.boot } : {}),
						})
					}
					for (const resend of inflight.values()) resend()
				},
				() => {
					socket = null
					if (restarting() === 'asked') setRestarting('down')
					setConnected(false)
					for (const view of views.values()) view.synced = false
				},
			)
		})
		return { subscribeView, viewStore, viewArrived, askAgain, caughtUp, write }
	},
)

/** Subscribe to a dynamic view while `nameOf()` returns a view name; releases when it changes or disposes */
export function feedView(nameOf, options) {
	const [active, setActive] = createSignal(/** @type {any} */ (null))
	createEffect(nameOf, (name) => {
		if (!name) {
			setActive(null)
			return
		}
		const sub = subscribeView(name, options)
		setActive(sub)
		return () => sub.release()
	})
	return createMemo(() => active()?.rows() ?? [])
}
/** Subscribe to a single-row dynamic view (`recap/<id>`, `memory/<id>`, `usage/<id>`, `usage`) */
export function feedItem(nameOf) {
	const rows = feedView(nameOf)
	return createMemo(() => rows()[0] ?? null)
}
