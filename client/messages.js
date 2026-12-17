/** Each thread's messages, as its `thread/<id>` view and the pages before it bring them, with your sends on their way */
import { api, caughtUp, subscribeView } from './feed.js'
import { me } from './server.js'
import {
	action,
	createOptimisticStore,
	createProjection,
	createRoot,
	createSignal,
	createStore,
	getOwner,
	onFlush,
	runWithOwner,
	untrack,
} from 'solid-js'

/** Each thread's messages, once it has any: its paged feed's store, below */
const [entries, setEntries] = createStore({}, { shallow: true })
/** Whether a thread has messages before the ones on screen, which come a page at a time as you scroll up */
const [earlier, setEarlier] = createStore({})
const [people, setPeople] = createStore({})
export { entries, earlier, people }
/** Each watched thread's way to ask for its page before the ones it has, or all of them; answers once they're in */
export const pagers = new Map()
export const loadEarlier = (thread, all = false) =>
	earlier[thread] || all ? (pagers.get(thread)?.(all) ?? Promise.resolve()) : Promise.resolve()
/** When each of your sends left, by its request `key`, so its row keeps its identity once the server's copy replaces it */
const sentAt = new Map()
/** The keys of your sends a thread's feed has had: its row is the server's from then on, even if that's withdrawn */
const landed = new Set()
/** The page's lifetime owns the paged feeds, which outlive the threads on screen */
const feedsOwner = createRoot(getOwner)
/**
 * A thread's paged feed: the `thread/<id>` view's window, the pages before it loaded as you scroll up, and your sends on
 * their way, as one store. It outlives its subscription, so coming back shows the messages at once while the feed
 * catches up. Your sends are an optimistic store of their own, written by `sendMessage`: one derived from the window
 * would hold every frame and older page back until the send settled. A send leaves when the window has its copy, by its
 * request `key`, and the store forgets it when its action settles.
 */
const pagedFeeds = new Map()
/** `publish` makes the write that shows a new thread's store; a send makes it outside its action, which would hold it */
function pagedFeed(thread, publish = (write) => write()) {
	let feed = pagedFeeds.get(thread)
	if (feed) return feed
	runWithOwner(feedsOwner, () => {
		const [window, setWindow] = createSignal(/** @type {any[]} */ ([]))
		const [older, setOlder] = createSignal(/** @type {any[]} */ ([]))
		const [sends, setSends] = createOptimisticStore(/** @type {any[]} */ ([]))
		const [failed, setFailed] = createSignal(/** @type {any[]} */ ([]))
		const store = createProjection(
			() => {
				const live = window()
				const ids = new Set(live.map((entry) => entry.id))
				return [
					...older().filter((entry) => !ids.has(entry.id)),
					...live.map((entry) => {
						const at = entry.data?.key ? sentAt.get(entry.data.key) : undefined
						return at === undefined ? entry : { ...entry, sentAt: at }
					}),
					...[...sends, ...failed()].filter((entry) => !landed.has(entry.data.key)),
				]
			},
			/** @type {any[]} */ ([]),
			{ key: 'id', shallow: true },
		)
		/** `queue`, the last send on its way, which the next one waits for so they reach the server in order */
		feed = {
			window,
			setWindow,
			setOlder,
			setSends,
			setFailed,
			store,
			paged: false,
			queue: Promise.resolve(),
		}
	})
	pagedFeeds.set(thread, feed)
	publish(() =>
		setEntries((all) => {
			all[thread] = feed.store
		}),
	)
	return feed
}
/** Prepends an earlier page loaded on scroll; `more` updates `earlier[thread]` */
export function prependOlder(thread, more, hasEarlier) {
	const feed = pagedFeed(thread)
	feed.paged = true
	feed.setOlder((older) => {
		const have = new Set(older.map((entry) => entry.id))
		return [...more.filter((entry) => !have.has(entry.id)), ...older]
	})
	setEarlier((all) => {
		all[thread] = hasEarlier
	})
}
/** A `thread/<id>` frame landed: its people and `earlier` flag, and its window of messages */
function heardThread(rows, frame, reset) {
	const thread = Number(frame.view.slice('thread/'.length))
	const feed = pagedFeed(thread)
	// A reset starts a fresh server window (restart or idle eviction): drop older pages so the middle isn't missing
	if (reset) {
		feed.paged = false
		feed.setOlder([])
	}
	const meta = rows.get('thread')
	if (meta?.people)
		setPeople((all) => {
			all[thread] = meta.people
		})
	if (meta && 'earlier' in meta && !feed.paged)
		setEarlier((all) => {
			all[thread] = meta.earlier
		})
	let window = [...rows.entries()]
		.filter(([key]) => typeof key === 'number')
		.map(([, row]) => row)
		.sort((left, right) => left.id - right.id)
	// A reset, as on opening the thread again, sends every message anew: one that hasn't changed stays the same object,
	// so its row isn't built again
	if (reset) {
		const had = new Map(untrack(feed.window).map((entry) => [entry.id, entry]))
		window = window.map((entry) => {
			const before = had.get(entry.id)
			return before && JSON.stringify(before) === JSON.stringify(entry) ? before : entry
		})
	}
	for (const entry of window) if (sentAt.has(entry.data?.key)) landed.add(entry.data.key)
	feed.setWindow(window)
}
/** Watches a thread's messages until `release()` */
export const watchThread = (thread) => subscribeView(`thread/${thread}`, { heard: heardThread })
const showSending = action(function* (thread, message, outgoing, answered) {
	const feed = pagedFeed(thread)
	// Sent from another page of yours under this draft's key, its message may be here already: no second row
	if (!feed.store.some((entry) => !entry.sending && entry.data?.key === message.key)) {
		const at = performance.now()
		sentAt.set(message.key, at)
		feed.setSends((list) => {
			list.push({
				id: (feed.store.at(-1)?.id ?? 0) + 0.9,
				sending: true,
				sentAt: at,
				showName: false,
				voice: 'mine',
				clamp: true,
				failed: false,
				data: { author: me(), ...message },
			})
		})
	}
	let receipt, done
	const before = feed.queue
	feed.queue = new Promise((resolve) => (done = resolve))
	try {
		yield before
		receipt = yield api(`/api/threads/${thread}/entries`, outgoing)
	} catch (error) {
		// Its row leaves now: while another send is on its way, Solid keeps a failed action's writes until that one settles
		feed.setSends((list) => list.filter((entry) => entry.data.key !== message.key))
		throw error
	} finally {
		done()
	}
	answered(receipt)
	if (typeof receipt.seq === 'number') yield caughtUp(`thread/${thread}`, receipt.seq, receipt.boot)
})
/**
 * Your message shows the moment you send it, marked `sending`, until the thread's feed has the server's copy; this
 * answers with the server's receipt, which can come long before the feed, while the socket is down
 */
/** A send that failed stays as a row of its own, marked `failed` with its error, until you retry it */
export function keepFailed(thread, message, outgoing, error) {
	const feed = pagedFeed(thread)
	feed.setFailed((list) => [
		...list,
		{
			id: (feed.store.at(-1)?.id ?? 0) + 0.9,
			sending: true,
			sentAt: sentAt.get(message.key),
			showName: false,
			voice: 'mine',
			clamp: true,
			failed: true,
			error: error?.message ?? String(error),
			data: { author: me(), ...message },
			outgoing,
		},
	])
}
/** Sends a failed row again under its key, so it posts once even if the first try landed after all */
export function retrySend(thread, key) {
	const feed = pagedFeed(thread)
	const row = feed.store.find((entry) => entry.failed && entry.data.key === key)
	if (!row) return Promise.resolve()
	const { author: _author, ...message } = row.data
	feed.setFailed((list) => list.filter((entry) => entry.data.key !== key))
	return sendMessage(thread, message, row.outgoing).catch((error) => {
		keepFailed(thread, message, row.outgoing, error)
		throw error
	})
}
export const sendMessage = (thread, message, outgoing) => {
	pagedFeed(thread, onFlush)
	return new Promise((resolve, reject) => {
		showSending(thread, message, outgoing, resolve).catch(reject)
	})
}
