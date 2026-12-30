/** Where the page is: the thread you're in, the page in the threads' place, the columns beside it, and the address that says so */
import { widgetAddress } from './address.js'
import { api } from './feed.js'
import {
	archiveRow,
	archivedArrived,
	bots,
	familyOf,
	forgetBotRow,
	sidebarReady,
	threadRows,
} from './lists.js'
import { createEffect, createMemo, createRoot, createSignal, latest, untrack } from 'solid-js'

const phone = matchMedia('(max-width: 700px)')
export const params = new URLSearchParams(location.search)
// Inbox sits to the left of the threads; only thread ids go to the thread feeds.
const hasInbox = (search) => search.get('columns')?.split(',').includes('inbox') ?? false
const [inboxColumn, setInboxColumn] = createSignal(hasInbox(params))
export { inboxColumn }
/** The threads side by side on screen, in their order, as an address lists them: `columns=7,12,34` */
const columnsIn = (search) => [
	...new Set(
		(search.get('columns') ?? '')
			.split(',')
			.map(Number)
			.filter((id) => id > 0),
	),
]
const [current, setCurrent] = createSignal(Number(params.get('thread')) || null)
export { current }

/** What takes the threads' place: threads, inbox or insights. */
const PAGE_PARAMS = ['inbox', 'insights', 'widget']
const pageIn = (search) => {
	if (search.has('inbox')) return { kind: 'inbox' }
	if (search.has('insights')) return { kind: 'insights', selection: search.get('insights') }
	return { kind: 'threads', widget: widgetAddress(search)?.name }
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
	if (next.kind !== 'threads') address.searchParams.set(next.kind, next.selection ?? '')
	go(address, { backTo, replace })
}

export function openInbox(event) {
	if (besideKey(event) && !phone.matches) {
		if (page().kind !== 'threads') openThread(current())
		setInboxColumn(true)
		return
	}
	setInboxColumn(false)
	showPage({ kind: 'inbox' })
}

export function closeInbox() {
	if (page().kind === 'inbox') openThread(current())
	else setInboxColumn(false)
}
export const openInsights = (selection = '') => showPage({ kind: 'insights', selection })

/** Focus a thread already on screen, or open it alone. A fork can bring its original beside it, a new thread every pane open. */
export function openThread(id, { beside = null, backTo = null, widget = null } = {}) {
	showColumns(id, beside ? [beside, id].flat() : untrack(columns))
	setPage({ kind: 'threads', widget })
	setCurrent(id)
	go(widget ? `${hrefOf(id)}&widget=${encodeURIComponent(widget)}` : hrefOf(id), {
		backTo: listOpen() ? 'list' : backTo,
	})
	drawer(null)
}

export function closeWidget(_event) {
	const here = new URL(location.href)
	here.searchParams.delete('widget')
	history.replaceState(history.state, '', here)
	setPage(pageIn(here.searchParams))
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
	setInboxColumn(hasInbox(search))
	setPage(pageIn(search))
	if (event.state?.list) document.body.classList.add('list')
	else drawer(null)
})

/** A phone starts at home, the list, unless the address names a thread or a page */
if (phone.matches && untrack(page).kind === 'threads' && !untrack(current)) {
	history.replaceState({ list: true }, '', location.href)
	document.body.classList.add('list')
}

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

/** On a phone the list lies over the thread, so opening it is a step that back closes */
export function drawer(which) {
	const open = which === 'list'
	if (open && !listOpen() && phone.matches) history.pushState({ list: true }, '', location.href)
	document.body.classList.toggle('list', open)
}

const { family, columns, columnAddress, closeColumn, openBeside, showColumns, madeFromPane } =
	createRoot(() => {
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
			if (untrack(page).kind === 'inbox') {
				openThread(id, { backTo: 'inbox' })
				setInboxColumn(!phone.matches)
				return
			}
			if (!untrack(current)) return openThread(id)
			// From Insights, back to the threads, with this one beside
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
			// A new thread's pane, `null`, is one of them only while others are open beside it
			setBeside(ids.length > 1 && ids.includes(here) ? ids : [])
		}
		// A listed thread this reader can't open drops out once the lists have come
		createEffect(
			() => sidebarReady() && archivedArrived() && [beside(), threadRows()],
			(ready) => {
				if (!ready) return
				const [, rows] = ready
				const opens = (id) =>
					id === null ||
					id === untrack(current) ||
					[...rows.open, ...rows.archived].some((row) => row.id === id)
				if (!untrack(beside).every(opens)) setBeside((ids) => ids.filter(opens))
			},
		)
		// The address bar and links copied from messages share the split. A new thread has no id yet.
		const columnAddress = createMemo(() => {
			const kept = columns().filter((id) => id !== null)
			if (inboxColumn()) return ['inbox', ...kept].join(',')
			return kept.length > 1 ? kept.join(',') : ''
		})
		// Changing the split rewrites the address so Back still means the thread you were in before.
		createEffect(
			() => [columnAddress(), current(), page()],
			([split]) => {
				const address = new URL(location.href)
				if (split) address.searchParams.set('columns', split)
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
				if (shown.length === 1 && inboxColumn()) return openInbox()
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
		/** A new thread's pane becomes the thread its first message made, where it stood */
		const madeFromPane = (id) => {
			const shown = untrack(columns)
			if (shown.length < 2 || !shown.includes(null)) return false
			setOpen(new Set())
			setBeside(shown.map((each) => (each === null ? id : each)))
			if (!untrack(current)) {
				setPage({ kind: 'threads' })
				setCurrent(id)
				go(hrefOf(id))
			}
			return true
		}
		return { family, columns, columnAddress, closeColumn, openBeside, showColumns, madeFromPane }
	})

export { family, columns, columnAddress, closeColumn, openBeside }

/** Archives a thread or brings it back, leaving it first if you're in it */
export const archiveThread = (id, archived) => {
	if (archived && id === current()) openThread(null)
	return archiveRow(id, archived)
}
/** Forgets a bot, leaving its home first if you're in it */
export const forgetBot = (name) => {
	if (bots.find((row) => row.name === name)?.home === current()) openThread(null)
	return forgetBotRow(name)
}

export const [newThreadTools, setNewThreadTools] = createSignal(null)
/** Whether the next new thread works in a checkout of its own (the checkouts module), else in the folder itself */
export const [newThreadCheckout, setNewThreadCheckout] = createSignal(false)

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
	if (!madeFromPane(id) && !latest(current)) openThread(id)
	return id
}

export const fork = async (id, at) =>
	openThread((await api(`/api/threads/${id}/fork`, { at })).id, { beside: id })
