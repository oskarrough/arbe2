/** The server, as this client sees it: one versioned feed over /ws, one store in memory */
import { requestKey } from './request-key.js'
import {
	action,
	createEffect,
	createMemo,
	createOptimisticStore,
	createProjection,
	createRoot,
	createSignal,
	createStore,
	getOwner,
	latest,
	onFlush,
	onSettled,
	runWithOwner,
	snapshot,
	untrack,
} from 'solid-js'

export const params = new URLSearchParams(location.search)
/** Just the chat, or the live system around it */
/** The threads side by side on screen, in their order, as an address lists them: `columns=7,12,34` */
const columnsIn = (search) => [
	...new Set(
		(search.get('columns') ?? '')
			.split(',')
			.map(Number)
			.filter((id) => id > 0),
	),
]
export const [chat, setChat] = createSignal(!params.has('story'))

/** What a fresh page shows before the server has answered once */
const DEFAULT_SERVER = {
	modules: [],
	off: [],
	about: {},
	settings: {
		overrides: [],
		director: {},
		memory: { model: '', compactAt: null },
	},
}
export const url = params.get('server') || location.origin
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
/** Restarts the server, saving Settings' changes first when there are any, and reloads the page once it's back */
export const restart = async (settings) => {
	const { restarts } = await api(settings ? '/api/settings' : '/api/restart', settings ?? {})
	setRestarting(restarts ? 'asked' : 'stopped')
}
/** Updates the house and reloads the page once it's back. */
export const update = async () => {
	const { staged, restarts } = await api('/api/update', {})
	if (!staged) throw new Error('This is already the newest; GitHub may take a minute to catch up')
	setRestarting(restarts ? 'asked' : 'stopped')
}
export const [newThreadTools, setNewThreadTools] = createSignal(null)
/** Whether the next new thread works in a checkout of its own (the checkouts module), else in the folder itself */
export const [newThreadCheckout, setNewThreadCheckout] = createSignal(false)
/** The last key this page made, {name, connect}: the key is shown once, so it outlives the form that asked */
export const [minted, setMinted] = createSignal(null)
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
					...sends.filter((entry) => !landed.has(entry.data.key)),
				]
			},
			/** @type {any[]} */ ([]),
			{ key: 'id', shallow: true },
		)
		feed = { setWindow, setOlder, setSends, store, paged: false }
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
	const window = [...rows.entries()]
		.filter(([key]) => typeof key === 'number')
		.map(([, row]) => row)
		.sort((left, right) => left.id - right.id)
	for (const entry of window) if (sentAt.has(entry.data?.key)) landed.add(entry.data.key)
	feed.setWindow(window)
}
const [current, setCurrent] = createSignal(Number(params.get('thread')) || null)
export { current }

/** What takes the threads' place: threads, inbox, usage, or search results. */
const PAGE_PARAMS = ['inbox', 'search', 'usage']
const pageIn = (search) => {
	if (search.has('inbox')) return { kind: 'inbox' }
	if (search.get('search')) return { kind: 'search', query: search.get('search') }
	if (search.has('usage')) return { kind: 'usage' }
	return { kind: 'threads' }
}
const [page, setPage] = createSignal(pageIn(params))
export { page }

/** Where an address takes you, whatever columns or message it shows */
const placeOf = (url) => {
	const search = new URLSearchParams(url.search)
	search.delete('columns')
	search.delete('message')
	return url.pathname + search
}

/** A pick from the phone's thread list is a step of its own, even to the thread the list lies over. */
function go(address, { backTo = null, replace = false } = {}) {
	const here = new URL(location.href)
	const next = new URL(address, location.href)
	if (backTo === 'list') history.replaceState({ list: true }, '', here)
	else if (placeOf(next) === placeOf(here)) return
	if (replace) history.replaceState(history.state, '', next)
	else history.pushState(backTo ? { backTo } : null, '', next)
}

const listOpen = () => document.body.classList.contains('list')

function showPage(next, { closeDrawer = true, replace = false } = {}) {
	const backTo = next.kind === 'inbox' && listOpen() ? 'list' : null
	setPage(next)
	if (closeDrawer) drawer(null)
	const address = new URL(location.href)
	for (const key of PAGE_PARAMS) address.searchParams.delete(key)
	if (next.kind === 'search') address.searchParams.set('search', next.query)
	else if (next.kind !== 'threads') address.searchParams.set(next.kind, '')
	go(address, { backTo, replace })
}

export const openInbox = () => showPage({ kind: 'inbox' })
/** `typing` is the search field's next letter, which rewrites the results' step instead of adding one */
export const openSearch = (query, { typing = false } = {}) =>
	showPage(
		{ kind: 'search', query },
		{ closeDrawer: false, replace: typing && untrack(page).kind === 'search' },
	)
export const openUsage = () => showPage({ kind: 'usage' })

/** Focus a thread already on screen, or open it alone. A fork can bring its original beside it. */
export function openThread(id, { beside = null, backTo = null } = {}) {
	showColumns(id, beside ? [beside, id] : untrack(columns))
	setPage({ kind: 'threads' })
	setCurrent(id)
	go(hrefOf(id), { backTo: listOpen() ? 'list' : backTo })
	drawer(null)
}

/** The phone bar's back: return to the list this was picked from, or open the thread list anew */
export function backToList() {
	if (history.state?.backTo) history.back()
	else drawer('list')
}

/** Back and Forward show what the address says: the list where it was open, else that thread and page */
addEventListener('popstate', (event) => {
	const search = new URLSearchParams(location.search)
	const id = Number(search.get('thread')) || null
	setCurrent(id)
	showColumns(id, columnsIn(search))
	setPage(pageIn(search))
	if (event.state?.list) document.body.classList.add('list')
	else drawer(null)
})

/** A link to a thread opens it here, and still opens in a new tab or window when the click asks for one */
/** Ctrl-click, or Cmd-click on a Mac, opens a thread in a column beside the ones on screen */
export const besideKey = (event) => Boolean(event?.ctrlKey || event?.metaKey)

/** A thread link's click: a plain one opens the thread, Ctrl or Cmd puts it beside, Shift and Alt are the browser's */
export function followThread(event, id) {
	if (event.shiftKey || event.altKey) return
	event.preventDefault()
	if (besideKey(event)) openBeside(id)
	else openThread(id)
}

/** A thread's address: what a real link needs, so it can also be opened in a new tab or copied */
export function hrefOf(id) {
	const next = new URL(location.href)
	for (const key of [...PAGE_PARAMS, 'columns', 'message']) next.searchParams.delete(key)
	if (id) next.searchParams.set('thread', id)
	else next.searchParams.delete('thread')
	return next.pathname + next.search
}

export function drawer(which) {
	document.body.classList.toggle(
		'list',
		which === 'list' && !document.body.classList.contains('list'),
	)
}

/** A fork has its own row for a question it inherited. The store also asks for keys of nested values. */
export const inboxQuestionKey = (item) =>
	item.question && `question ${item.thread} ${item.question.id}`

export const {
	threads,
	archivedThreads,
	threadRows,
	runners,
	server,
	behind,
	changes,
	bots,
	homeBot,
	sidebarReady,
	inboxQuestions,
	inboxUnread,
	dismissQuestion,
	markRead,
	threadOf,
	homeOf,
	familyOf,
	family,
	forksIn,
	columns,
	closeColumn,
	openBeside,
	showColumns,
	archiveThread,
	renameThread,
	pauseThread,
	saveBot,
	forgetBot,
	revokeRunner,
	sendMessage,
	watchThread,
	subscribeView,
	caughtUp,
	write,
} = createRoot(() => {
	// ── One versioned feed, one in-memory store ──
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
	/** Watches a thread's messages until `release()` */
	const watchThread = (thread) => subscribeView(`thread/${thread}`, { heard: heardThread })
	const viewStore = ({ rows }, key) =>
		createOptimisticStore(rows, /** @type {any[]} */ ([]), { key })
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

	const serverSub = subscribeView('server')
	/** The `client` and `commit` of the first answer this page got: what it was loaded with */
	let loadedWith, loadedAt
	const server = createMemo(() => {
		const data = serverSub.rows()[0]
		if (!data) return DEFAULT_SERVER
		loadedWith ??= data.client
		loadedAt ??= data.commit
		return data
	})
	/** Whether a reload would bring newer client files or a server that changed since this page loaded; `stale`
	 * on the server says its own code changed since it started, which takes a restart */
	const behind = createMemo(() => {
		const now = server().client
		return Boolean(loadedWith && now && now !== loadedWith)
	})
	// The tab says which house, so two side by side tell apart
	createEffect(
		() => server().house,
		(house) => {
			document.title = house ? `${house} · arbe` : 'arbe'
		},
	)
	/** Client-only changes reload by themselves, once the tab is hidden or nobody has touched it for a minute; a server
	 * that changed waits for Update, since its new page may need its new code */
	createEffect(
		() => behind() && !server().stale,
		(due) => {
			if (!due) return
			if (document.visibilityState === 'hidden') return location.reload()
			let timer
			const reload = () => location.reload()
			const touched = () => {
				clearTimeout(timer)
				timer = setTimeout(reload, 60_000)
			}
			const left = () => document.visibilityState === 'hidden' && reload()
			const inputs = ['pointerdown', 'pointermove', 'keydown', 'wheel']
			touched()
			for (const name of inputs) addEventListener(name, touched, { capture: true, passive: true })
			document.addEventListener('visibilitychange', left)
			return () => {
				clearTimeout(timer)
				for (const name of inputs) removeEventListener(name, touched, { capture: true })
				document.removeEventListener('visibilitychange', left)
			}
		},
	)
	/** The commits since the one this page loaded on, `{subject, at}`, newest first; none when the server isn’t a checkout */
	const [changes, setChanges] = createSignal([])
	createEffect(
		() => (behind() || server().stale) && server().commit,
		(commit) => {
			if (!commit || !loadedAt || commit === loadedAt) {
				setChanges([])
				return
			}
			api(`/api/changes?since=${loadedAt}`).then(
				({ commits }) => setChanges(commits),
				() => setChanges([]),
			)
		},
	)
	const byNewest = (left, right) => right.id - left.id
	const openSub = subscribeView('threads', { sort: byNewest })
	// The sidebar waits for bots, so they're asked for before the archive and the runners
	const [bots, setOptimisticBots] = viewStore(subscribeView('bots'), 'home')
	const botsByHome = createMemo(() => new Map(bots.map((bot) => [bot.home, bot])))
	const archivedSub = subscribeView('archived', { sort: byNewest })
	const [threads, setOptimisticThreads] = viewStore(openSub, 'id')
	const [archivedThreads, setOptimisticArchived] = viewStore(archivedSub, 'id')
	/** Both lists as plain rows: a scan of the whole list reads this memo instead of every row's fields */
	const threadRows = createMemo(
		/** @returns {any} */ () => ({ open: openSub.rows(), archived: archivedSub.rows() }),
	)
	const [runners, setOptimisticRunners] = viewStore(subscribeView('runners'), 'name')
	/** Whether the sidebar shows its lists: once the server's modules, the threads, and the bots when they're on have
	 * come, so it appears whole rather than shifting as each arrives. A view whose module is off never answers, nor does
	 * one that failed, so after a deadline it shows what's there and asks again for the rest. Once shown it stays for
	 * the life of the page, through reconnects and modules switched on */
	const [sidebarReady, setSidebarReady] = createSignal(false)
	const sidebarViews = () => [
		'server',
		'threads',
		...(server().modules.includes('bots') ? ['bots'] : []),
	]
	createEffect(
		() => !sidebarReady() && sidebarViews().every((name) => views.get(name)?.arrived()),
		(ready) => {
			if (ready) setSidebarReady(true)
		},
	)
	setTimeout(() => {
		if (untrack(sidebarReady)) return
		setSidebarReady(true)
		for (const name of untrack(sidebarViews))
			if (!views.get(name)?.arrived()) sendSocket({ sub: name })
	}, 2000)
	const [inboxQuestions, setInboxQuestions] = viewStore(
		subscribeView('inbox', { sort: (left, right) => right.question.id - left.question.id }),
		inboxQuestionKey,
	)
	/** The Inbox groups the thread list's unread rows, newest first in each group. */
	const inboxUnread = createMemo(() => {
		const groups = { replies: [], failures: [], finished: [] }
		const unread = threadRows()
			.open.filter((row) => row.unread)
			.sort((left, right) => right.unread.answers[0].id - left.unread.answers[0].id)
		for (const row of unread) {
			const { answers, toPerson } = row.unread
			groups[answers[0].failed ? 'failures' : toPerson ? 'replies' : 'finished'].push(row)
		}
		return groups
	})
	const dismissQuestion = action(function* (item) {
		const key = inboxQuestionKey(item)
		setInboxQuestions((rows) => rows.filter((row) => inboxQuestionKey(row) !== key))
		const { seq, boot } = yield write(`/api/threads/${item.thread}/inbox`, {
			dismiss: item.question.id,
		})
		yield caughtUp('inbox', seq, boot)
	})
	const bothLists = ({ seq, boot }) =>
		Promise.all([caughtUp('threads', seq, boot), caughtUp('archived', seq, boot)])
	/** Marks a thread's answer or failure read, for you, without opening it; it leaves once the list says so */
	const markRead = action(function* (id) {
		yield bothLists(yield write(`/api/threads/${id}/read`, {}))
	})
	/** The row moves the moment you ask; if the server refuses, it moves back and this throws why */
	const moveRow = (id, archived) => {
		if (archived && id === current()) openThread(null)
		const moving = (archived ? threads : archivedThreads).find((row) => row.id === id)
		const moved = moving ? { ...snapshot(moving), archived } : null
		if (archived) {
			setOptimisticThreads((rows) => rows.filter((row) => row.id !== id))
			if (moved) setOptimisticArchived((rows) => [moved, ...rows].sort(byNewest))
		} else {
			setOptimisticArchived((rows) => rows.filter((row) => row.id !== id))
			if (moved) setOptimisticThreads((rows) => [moved, ...rows].sort(byNewest))
		}
	}
	const archiveThread = action(function* (id, archived) {
		moveRow(id, archived)
		yield bothLists(yield write(`/api/threads/${id}/archive`, { archived }))
	})
	const patchThread = (route, field = route) =>
		action(function* (id, value) {
			const change = { [field]: value }
			const patch = (rows) => rows.map((row) => (row.id === id ? { ...row, ...change } : row))
			setOptimisticThreads(patch)
			setOptimisticArchived(patch)
			yield bothLists(yield write(`/api/threads/${id}/${route}`, change))
		})
	const renameThread = patchThread('title')
	const pauseThread = patchThread('pause', 'paused')
	/** Changes a bot, a new name too, shown on its row at once */
	const saveBot = action(function* (name, change) {
		const { rename, ...rest } = change
		setOptimisticBots((rows) =>
			rows.map((row) =>
				row.name !== name
					? row
					: {
							...row,
							...rest,
							...(rename && { name: rename }),
							...('color' in change && {
								customColor: change.color !== null,
								color: change.color ?? row.defaultColor,
							}),
						},
			),
		)
		const saved = yield write('/api/bots', { name, ...change })
		yield caughtUp('bots', saved.seq, saved.boot)
		return saved
	})
	/** Forgetting a bot archives its home too */
	const forgetBot = action(function* (name) {
		const home = bots.find((row) => row.name === name)?.home
		setOptimisticBots((rows) => rows.filter((row) => row.name !== name))
		if (home) moveRow(home, true)
		const { seq, boot } = yield write(`/api/bots/${encodeURIComponent(name)}`, undefined, 'DELETE')
		yield Promise.all([caughtUp('bots', seq, boot), bothLists({ seq, boot })])
	})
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
		let receipt
		try {
			receipt = yield api(`/api/threads/${thread}/entries`, outgoing)
		} catch (error) {
			// Its row leaves now: while another send is on its way, Solid keeps a failed action's writes until that one settles
			feed.setSends((list) => list.filter((entry) => entry.data.key !== message.key))
			throw error
		}
		answered(receipt)
		if (typeof receipt.seq === 'number')
			yield caughtUp(`thread/${thread}`, receipt.seq, receipt.boot)
	})
	/**
	 * Your message shows the moment you send it, marked `sending`, until the thread's feed has the server's copy; this
	 * answers with the server's receipt, which can come long before the feed, while the socket is down
	 */
	const sendMessage = (thread, message, outgoing) => {
		pagedFeed(thread, onFlush)
		return new Promise((resolve, reject) => {
			showSending(thread, message, outgoing, resolve).catch(reject)
		})
	}
	const revokeRunner = action(function* (name) {
		setOptimisticRunners((rows) => rows.filter((row) => row.name !== name))
		const { seq, boot } = yield write(
			`/api/runners/${encodeURIComponent(name)}`,
			undefined,
			'DELETE',
		)
		yield caughtUp('runners', seq, boot)
	})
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
	/** Threads by id, rebuilt only when the feed updates or optimistic membership changes */
	const byId = createMemo(() => {
		threadRows()
		void threads.length
		return untrack(() => new Map(threads.map((thread) => [thread.id, thread])))
	})
	const threadOf = (id) => byId().get(id)
	/** Each agent's bot, by the agent's conversation, in every thread open or archived: what a message's writer was,
	 * whatever its name says now. Rebuilt with the lists, but handed on only when an agent came, went or changed bot */
	const homes = createMemo(
		() => {
			const { open, archived } = threadRows()
			const map = new Map()
			for (const row of [...open, ...archived])
				for (const agent of row.agents ?? [])
					if (agent.to?.home) map.set(agent.conversation, agent.to.home)
			return map
		},
		{
			equals: (before, after) =>
				before.size === after.size && [...after].every(([key, home]) => before.get(key) === home),
		},
	)
	/** The bot home of whoever wrote a message, by the conversation it carries (its own, or its answer's); else undefined */
	const homeOf = (data) => homes().get(data?.conversation ?? data?.answer?.conversation)
	// Family and fork metadata come from the feed, not one reactive read per field per relative.
	const threadRecords = createMemo(() => new Map(openSub.rows().map((row) => [row.id, row])))
	/** A thread's family, from its root's server-computed `family` list */
	const familyOf = (id) => {
		const row = threadOf(id)
		if (!row) return []
		const root = row.root ?? id
		return (threadOf(root) && threadRecords().get(root)?.family) ?? [{ id, depth: 0 }]
	}
	const forksIn = (id) => {
		const records = threadRecords()
		const forks = new Map()
		for (const member of familyOf(id)) {
			const parent = records.get(member.id)?.conversation?.parent
			if (!parent?.conversationId) continue
			const key = `${parent.conversationId} ${parent.at}`
			if (!forks.has(key)) forks.set(key, [])
			forks.get(key).push(member.id)
		}
		return forks
	}
	/** The open thread's family ids: one thread until the list has it, `[null]` for a new one */
	const family = createMemo(
		() => {
			const id = current()
			const list = id ? familyOf(id) : []
			return list.length ? list.map((member) => member.id) : [id]
		},
		// `familyOf` reads the thread row the feed replaces wholesale on every update; same members, fresh array.
		{ equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
	)
	// A reload or a pasted link starts on the columns its address lists, when the thread it opens is one of them; held
	// beside, family included, they keep the address's order whatever the family's
	const listed = columnsIn(params).includes(untrack(current)) ? columnsIn(params) : []
	/** Family members explicitly opened beside the current thread */
	const [open, setOpen] = createSignal(new Set())
	/** Other threads opened beside them with Ctrl or Cmd, in the order you opened them */
	const [beside, setBeside] = createSignal(listed)
	/** One more column, beside the ones on screen; the thread you're in stays */
	const openBeside = (id) => {
		if (!untrack(current)) return openThread(id)
		// From the inbox, search or usage, back to the threads, with this one beside
		if (untrack(page).kind !== 'threads') openThread(untrack(current))
		if (untrack(family).includes(id)) setOpen((ids) => new Set([...ids, id]))
		else setBeside((ids) => (ids.includes(id) ? ids : [...ids, id]))
	}
	/** The columns on screen: the thread you're in and the open members of its family, in the family's order */
	const columns = createMemo(
		() => {
			const shown = family().filter((id) => id === current() || open().has(id))
			const at = beside().indexOf(current())
			const before =
				at < 0
					? []
					: beside()
							.slice(0, at)
							.filter((id) => !shown.includes(id))
			const after = beside().filter((id) => !shown.includes(id) && !before.includes(id))
			return [...before, ...shown, ...after]
		},
		// Rebuilt from scratch on every read of `family`, `open` or `beside`, even when none of them actually moved a
		// column; its ids are plain values, so comparing them is cheap and keeps every reader of the layout still.
		{ equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
	)
	/** Puts back the columns an address lists, in their order, on Back or Forward */
	const showColumns = (here, ids) => {
		setOpen(new Set())
		setBeside(here && ids.includes(here) ? ids : [])
	}
	// A listed thread this reader can't open drops out once the lists have come
	createEffect(
		() => sidebarReady() && archivedSub.arrived() && [beside(), threadRows()],
		(ready) => {
			if (!ready) return
			const [, rows] = ready
			const opens = (id) =>
				id === untrack(current) || [...rows.open, ...rows.archived].some((row) => row.id === id)
			if (!untrack(beside).every(opens)) setBeside((ids) => ids.filter(opens))
		},
	)
	// Opening or closing a column rewrites the address you're on, so a reload brings the same split back and Back
	// still means the thread you were in before
	createEffect(
		() => [columns(), current(), page()],
		([shown]) => {
			const address = new URL(location.href)
			if (shown.length > 1) address.searchParams.set('columns', shown.join(','))
			else address.searchParams.delete('columns')
			const next = address.pathname + address.search.replaceAll('%2C', ',')
			if (next !== location.pathname + location.search)
				history.replaceState(history.state, '', next)
		},
	)
	/** Closing the thread you're in moves you to its nearest open neighbour, or to a new thread when it was alone */
	const closeColumn = (id) => {
		if (id === current()) {
			const shown = columns()
			const at = shown.indexOf(id)
			openThread(shown[at + 1] ?? shown[at - 1] ?? null)
		}
		setOpen((ids) => {
			const next = new Set(ids)
			next.delete(id)
			return next
		})
		setBeside((ids) => ids.filter((each) => each !== id))
	}
	return {
		threads,
		archivedThreads,
		runners,
		server,
		behind,
		changes,
		bots,
		homeBot: (id) => botsByHome().get(id),
		sidebarReady,
		inboxQuestions,
		inboxUnread,
		dismissQuestion,
		markRead,
		threadOf,
		homeOf,
		familyOf,
		family,
		forksIn,
		threadRows,
		columns,
		closeColumn,
		openBeside,
		showColumns,
		archiveThread,
		renameThread,
		pauseThread,
		saveBot,
		forgetBot,
		revokeRunner,
		sendMessage,
		watchThread,
		subscribeView,
		caughtUp,
		write,
	}
})

/** The agent that asked an inbox question, by its conversation, as the thread list has it now */
export const askerOf = (item) =>
	threadOf(item.thread)?.agents.find((agent) => agent.conversation === item.asker)?.to

/** Only open questions are waiting on a person. */
export const inboxWaits = () => inboxQuestions.length
export const inboxTitle = () => {
	const waiting = inboxWaits()
	return waiting ? `Inbox ${waiting}` : 'Inbox'
}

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

/** `first`, its first message, `{body, to, images, steer, key}`, comes in the same step; under the new-thread draft's key, it empties that draft */
export async function createThread(title, first = {}) {
	const tools = newThreadTools()
	const own = newThreadCheckout()
	const { id } = await api('/api/threads', {
		title,
		tools,
		...(own ? { checkout: 'own' } : {}),
		...first,
	})
	if (latest(newThreadTools) === tools) setNewThreadTools(null)
	setNewThreadCheckout(false)
	if (!latest(current)) openThread(id)
	return id
}

export const fork = async (id, at) =>
	openThread((await api(`/api/threads/${id}/fork`, { at })).id, { beside: id })

/** A bot as asking it asks it: by its home, which a rename keeps, with the name it has now */
export const botAgent = (bot) => ({ ...bot.to, name: bot.name, home: bot.home })
export const hues = Array.from(
	{ length: 8 },
	(_, index) => Math.round(50 + index * 137.508) % 360,
).sort((a, b) => a - b)
export const paint = (hue) => `light-dark(oklch(0.56 0.15 ${hue}), oklch(0.74 0.13 ${hue}))`
/** Guests write as `~name`, Matrix sends `@user:server`, and the owner writes by name. */
export const isPerson = (author) =>
	!!author &&
	(author.startsWith('~') || author.startsWith('@') || author === server().settings?.owner)
/** People's hues sit halfway between the bots', so a person never wears a bot's colour */
const personHues = hues.map((hue, index) => ((hue + (hues[index + 1] ?? hues[0] + 360)) / 2) % 360)
/** A person's hue, from their name alone, so every device agrees and nothing is stored */
const personHue = (author) => {
	let hash = 0
	for (const char of author.replace(/^~/, '').replace(/\+.*$/, '').toLowerCase())
		hash = (hash * 31 + char.codePointAt(0)) | 0
	return personHues[Math.abs(hash) % personHues.length]
}
/** A bot's colour, or a person's, as a style for `property`: the server sends a bot's effective hue; an agent has none */
export const hueOf = (name) =>
	bots.find((bot) => bot.name === name)?.color ?? (isPerson(name) ? personHue(name) : undefined)
export const colorOf = (name, property = 'color') => {
	const hue = hueOf(name)
	return hue === undefined ? '' : `${property}: ${paint(hue)}`
}
export function forkedFrom(thread) {
	return thread?.conversation?.parent?.conversationId
}
/** A writer's colour by their bot's home, as a style for `property`: none once that bot is forgotten, or for anyone else.
 * A name can pass to another bot; a home can't */
export const tintOf = (home, property = 'color') => {
	const hue = home === undefined ? undefined : homeBot(home)?.color
	return hue === undefined ? '' : `${property}: ${paint(hue)}`
}
export const titleOf = (id) => threadOf(id)?.title ?? `thread ${id}`

/** Who the server takes this page for, to show which messages are yours; the server decides who writes, not this */
export const me = () => server().me ?? ''
