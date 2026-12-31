/** The lists the sidebar and Inbox show, open and archived threads, bots, runners and open questions, and what changes them */
import { api, caughtUp, requestView, subscribeView, viewArrived, viewStore, write } from './feed.js'
import { unreadGroups } from './inbox.js'
import { server } from './server.js'
import {
	action,
	createEffect,
	createMemo,
	createRoot,
	createSignal,
	snapshot,
	untrack,
} from 'solid-js'

/** The last key this page made, {name, connect}: the key is shown once, so it outlives the form that asked */
export const [minted, setMinted] = createSignal(null)

/** A fork has its own row for a question it inherited. The store also asks for keys of nested values. */
export const inboxQuestionKey = (item) =>
	item.question && `question ${item.thread} ${item.question.id}`

export const {
	threads,
	archivedThreads,
	archivedArrived,
	threadRows,
	runners,
	bots,
	homeBot,
	inboxBotPage,
	inboxHome,
	sidebarReady,
	inboxQuestions,
	inboxUnread,
	dismissQuestion,
	markRead,
	threadOf,
	threadRecords,
	homeOf,
	familyOf,
	forksIn,
	archiveRow,
	renameThread,
	setMentionsOnly,
	saveBot,
	forgetBotRow,
	revokeRunner,
} = createRoot(() => {
	const byNewest = (left, right) => right.id - left.id
	const openSub = subscribeView('threads', { sort: byNewest })
	// The sidebar waits for bots, so they're asked for before the archive and the runners
	const [bots, setOptimisticBots] = viewStore(subscribeView('bots'), 'home')
	const botsByHome = createMemo(() => new Map(bots.map((bot) => [bot.home, bot])))
	// The Inbox composer replaces its bot's sidebar and Activity rows, even before you visit Inbox.
	const inboxBot = subscribeView('inbox-bot')
	const hasInboxBot = createMemo(() =>
		['inbox', 'bots', 'inbox-bot'].every((name) => server().modules.includes(name)),
	)
	const inboxBotPage = createMemo(() => (hasInboxBot() ? inboxBot.rows()[0] : undefined))
	const inboxHome = createMemo(() => inboxBotPage()?.home)
	const archivedSub = subscribeView('archived', { sort: byNewest })
	const [threads, setOptimisticThreads] = viewStore(openSub, 'id')
	const [archivedThreads, setOptimisticArchived] = viewStore(archivedSub, 'id')
	/** Both lists as plain rows: a scan of the whole list reads this memo instead of every row's fields */
	const threadRows = createMemo(
		/** @returns {any} */ () => ({ open: openSub.rows(), archived: archivedSub.rows() }),
	)
	const [runners, setOptimisticRunners] = viewStore(subscribeView('runners'), 'name')
	// Once connected, its key should never show up again, even if the runner goes offline.
	createEffect(
		() => minted() && runners.some((runner) => runner.name === minted().name && runner.online),
		(connected) => {
			if (connected) setMinted(null)
		},
	)
	/** Whether the sidebar shows its lists: once the server's modules, the threads, and the bots when they're on have
	 * come, so it appears whole rather than shifting as each arrives. A view whose module is off never answers, nor does
	 * one that failed, so after a deadline it shows what's there and asks again for the rest. Once shown it stays for
	 * the life of the page, through reconnects and modules switched on */
	const [sidebarReady, setSidebarReady] = createSignal(false)
	const sidebarViews = () => [
		'server',
		'threads',
		...(server().modules.includes('bots') ? ['bots'] : []),
		...(hasInboxBot() ? ['inbox-bot'] : []),
	]
	createEffect(
		() => !sidebarReady() && sidebarViews().every(viewArrived),
		(ready) => {
			if (ready) setSidebarReady(true)
		},
	)
	setTimeout(() => {
		if (untrack(sidebarReady)) return
		setSidebarReady(true)
		for (const name of untrack(sidebarViews)) if (!viewArrived(name)) requestView(name)
	}, 2000)
	const [inboxQuestions, setInboxQuestions] = viewStore(
		subscribeView('inbox', { sort: (left, right) => right.question.id - left.question.id }),
		inboxQuestionKey,
	)
	/** The Inbox groups the thread list's unread rows, newest first in each group. */
	const inboxUnread = createMemo(() => unreadGroups(threadRows().open))
	const dismissQuestion = action(function* (item) {
		const key = inboxQuestionKey(item)
		setInboxQuestions((rows) => rows.filter((row) => inboxQuestionKey(row) !== key))
		const { seq, boot, dismissed } = yield write(`/api/threads/${item.thread}/inbox`, {
			dismiss: item.question.id,
		})
		yield caughtUp('inbox', seq, boot)
		return dismissed
	})
	const bothLists = ({ seq, boot }) =>
		Promise.all([caughtUp('threads', seq, boot), caughtUp('archived', seq, boot)])
	/** Marks a thread's answer or failure read, for you, without opening it; it leaves once the list says so */
	const markRead = action(function* (id) {
		yield bothLists(yield write(`/api/threads/${id}/read`, {}))
	})
	/** The row moves the moment you ask; if the server refuses, it moves back and this throws why */
	const moveRow = (id, archived) => {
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
	/** Archives a thread or brings it back; leaving it, if you're in it, is the router's `archiveThread` */
	const archiveRow = action(function* (id, archived) {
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
	const setMentionsOnly = patchThread('mentions-only', 'mentionsOnly')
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
	/** Forgetting a bot archives its home too; leaving it, if you're in it, is the router's `forgetBot` */
	const forgetBotRow = action(function* (name) {
		const home = bots.find((row) => row.name === name)?.home
		setOptimisticBots((rows) => rows.filter((row) => row.name !== name))
		if (home) moveRow(home, true)
		const { seq, boot } = yield write(`/api/bots/${encodeURIComponent(name)}`, undefined, 'DELETE')
		yield Promise.all([caughtUp('bots', seq, boot), bothLists({ seq, boot })])
	})
	const revokeRunner = action(function* (name) {
		setOptimisticRunners((rows) => rows.filter((row) => row.name !== name))
		const { seq, boot } = yield write(
			`/api/runners/${encodeURIComponent(name)}`,
			undefined,
			'DELETE',
		)
		yield caughtUp('runners', seq, boot)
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
	return {
		threads,
		archivedThreads,
		archivedArrived: archivedSub.arrived,
		threadRows,
		runners,
		bots,
		homeBot: (id) => botsByHome().get(id),
		inboxBotPage,
		inboxHome,
		sidebarReady,
		inboxQuestions,
		inboxUnread,
		dismissQuestion,
		markRead,
		threadOf,
		threadRecords,
		homeOf,
		familyOf,
		forksIn,
		archiveRow,
		renameThread,
		setMentionsOnly,
		saveBot,
		forgetBotRow,
		revokeRunner,
	}
})

/** The agent that asked an inbox question, by its conversation, as the thread list has it now */
export const askerOf = (item) =>
	threadOf(item.thread)?.agents.find((agent) => agent.conversation === item.asker)?.to

/** Open questions and unread failures are what wait on a person. */
export const inboxWaits = () => inboxQuestions.length + inboxUnread().failures.length
export const inboxTitle = () => {
	const waiting = inboxWaits()
	return waiting ? `Inbox ${waiting}` : 'Inbox'
}
/** A bot as asking it asks it: by its home, which a rename keeps, with the name it has now */
export const botAgent = (bot) => ({ ...bot.to, name: bot.name, home: bot.home })
export function forkedFrom(thread) {
	return thread?.conversation?.parent?.conversationId
}
export const titleOf = (id) => threadOf(id)?.title ?? `thread ${id}`

/** Threads whose title the model is rewriting, asked from the menu or the details, till it's written or why not */
const [retitling, setRetitling] = createSignal(/** @type {Set<number>} */ (new Set()))
export { retitling }
/** Asks the model for a new title for `id`; its title reads "Writing a new title…" meanwhile */
export const regenerateTitle = async (id) => {
	setRetitling((was) => new Set([...was, id]))
	try {
		return await api(`/api/threads/${id}/auto-title`, {})
	} finally {
		setRetitling((was) => new Set([...was].filter((one) => one !== id)))
	}
}
/** A thread's title as shown, or that the model is writing a new one */
export const shownTitle = (id, title) => (retitling().has(id) ? 'Writing a new title…' : title)
