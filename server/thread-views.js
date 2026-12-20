import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { writtenTo } from '../client/to.js'
import { messageText } from '../client/message-text.js'
import { workLine } from '../lib/agent-work.js'
import { addressOf } from '../client/address.js'
import { isReply } from '../client/reply.js'
import { firstLine } from '../lib/messages.js'
import { stepText } from '../lib/events.js'
import { addressed } from './images.js'

/** With no reader, anyone's read counts. */
const readThrough = (reads, reader) =>
	reader ? (reads[reader] ?? 0) : Math.max(0, ...Object.values(reads))

/** The latest answer or failure, or idle if that answer has already been seen (for an unread dot). */
function answerStatus(facts, seen = 0) {
	if (!facts.said || seen >= facts.said) return 'idle'
	return facts.failed ? 'error' : 'done'
}

/** Short display label for an author: a model's bare id, a tailnet login without `~` or `+provider`, or a name as is */
const shortLabel = (author) =>
	!author
		? ''
		: author.includes('@')
			? author.split('@')[0].split('/').pop().split(':')[0]
			: author.startsWith('~')
				? author.slice(1).replace(/\+.*$/, '')
				: author

/** Thread lists, rows, message shaping, paged windows, trails, message lookup, and cached thread facts. */
export function createThreadViews({
	getOwner,
	agentOf,
	harness,
	storage,
	sqlTables,
	placed,
	thread,
	threadIds,
	conversation,
	conversationRecord,
	work,
	known,
	busiest,
	agentsIn,
	familyField,
	latestMessage,
	routed,
	noteRoute,
	withRoute,
	KIND,
	TRAIL,
	hooks,
}) {
	/** People only, as the server names them: a bot speaking in its own room writes with no agent's mark, and older stores
	 * hold names anyone could claim */
	const persons = (names) => names.filter((name) => name === getOwner() || name.startsWith('~'))

	/** Filled together at startup. A changed thread reads only its own facts next time. Cache the promise before
	 * waiting for the worker so a commit during the wait still invalidates it. */
	const facts = new Map()
	let filling = Promise.resolve()

	/** A thread's facts include its own messages and the part of each ancestor it inherited. */
	function listFacts(all, id = undefined) {
		const params = id === undefined ? [] : [id]
		const where = id === undefined ? '' : 'where thread_id = ?'
		const waiting = new Set(hooks.unanswered?.(all, id))
		const rows = new Map(
			all(
				`with facts as materialized (select id as thread_id,
				(select max(id) from arbe_thread_messages where shown_in_thread_id = threads.id) as latest,
				(select max(id) from arbe_thread_messages where shown_in_thread_id = threads.id and kind in ('answer','error')) as said
				from arbe_threads threads ${id === undefined ? '' : 'where id = ?'})
			select facts.*, (select kind = 'error' from arbe_messages where id = facts.said) as failed from facts`,
				...params,
			).map(({ thread_id, ...row }) => [
				thread_id,
				{
					...row,
					question: waiting.has(thread_id),
					agents: new Map(),
					writers: new Map(),
					unread: new Map(),
				},
			]),
		)
		for (const { thread_id, conversation_id, ...settings } of all(
			`select thread_id, conversation_id, runner, model, thinking, folder from arbe_agents ${where}`,
			...params,
		))
			rows.get(thread_id).agents.set(conversation_id, settings)
		for (const { thread_id, author, first } of all(
			`select shown_in_thread_id as thread_id, author, min(iif(kind = 'stopped', null, id)) as first
			from arbe_thread_messages where writer ${id === undefined ? '' : 'and shown_in_thread_id = ?'}
			group by shown_in_thread_id, author order by min(id)`,
			...params,
		))
			rows.get(thread_id).writers.set(author, first)
		return rows
	}

	function fillFacts() {
		// Only readers wait for the worker. Don't warm a thread from a snapshot a commit has already invalidated.
		filling = sqlTables
			.exact((all) => {
				for (const [id, row] of listFacts(all)) if (!facts.has(id)) facts.set(id, row)
			})
			.catch((error) => console.error(`First read of the tables: ${error.message}`))
		return filling
	}

	const invalidateFacts = (id) => facts.set(id, null)

	async function factsOf(id) {
		await filling
		if (!facts.get(id)) {
			const pending = sqlTables.exact((all) => listFacts(all, id).get(id))
			facts.set(id, pending)
			pending.catch(() => facts.get(id) === pending && facts.delete(id))
		}
		return facts.get(id)
	}

	/** A thread's own status: `waiting` on a person while a question is open, else its work's, or when idle, `done` or
	 * `error` for an unread answer in a thread its reader wrote in. */
	function status(row, busy, reader, threadFacts) {
		if (threadFacts.question) return 'waiting'
		const now = busiest(busy.map((job) => job.status))
		if (now !== 'idle') return now
		const found = answerStatus(threadFacts, readThrough(row.reads, reader))
		// An answer or failure is the reader's only where they wrote; in a thread agents keep among themselves, its asker got it
		const wrote = persons([...threadFacts.writers.keys()])
		return (reader ? wrote.includes(reader) : wrote.length) ? found : 'idle'
	}

	/** The most recent settled run, even if it said nothing. */
	const latestRun = (threadTrail) =>
		threadTrail &&
		latestMessage(
			threadTrail,
			({ data }) => ['answered', 'failed', 'stopped'].includes(data.kind),
			TRAIL,
		)

	/** For a reference to a thread, an answer or failure stays visible after it's been read. */
	async function threadStates(ids) {
		ids = new Set([...ids].filter((id) => placed.has(id)))
		if (!ids.size) return new Map()
		const jobs = await work(ids)
		return new Map(
			await Promise.all(
				[...ids].map(async (id) => {
					const threadFacts = await factsOf(id)
					if (threadFacts.question) return /** @type {const} */ ([id, 'waiting'])
					const running = busiest(jobs.filter((job) => job.thread === id).map((job) => job.status))
					if (running !== 'idle') return /** @type {const} */ ([id, running])
					const last = (await latestRun((await thread(id)).trail))?.data.kind
					if (last)
						return /** @type {const} */ ([
							id,
							last === 'answered' ? 'done' : last === 'stopped' ? 'idle' : last,
						])
					const answered = answerStatus(threadFacts)
					return /** @type {const} */ ([id, answered === 'error' ? 'failed' : answered])
				}),
			),
		)
	}

	const authors = async (id) => persons([...(await factsOf(id)).writers.keys()])

	/** The newest unread answers and failures, and how many more there are; the newest decides where the row goes. */
	async function unreadOf(threadFacts, id, seen) {
		if (threadFacts.unread.has(seen)) return threadFacts.unread.get(seen)
		const unread = await sqlTables.exact((all) => {
			const rows = all(
				`select id, author, at, body, kind, count(*) over () as total from arbe_thread_messages
				where shown_in_thread_id = ? and id > ? and kind in ('answer', 'error') order by id desc limit 3`,
				id,
				seen,
			)
			if (!rows.length) return null
			const answers = rows.map(({ id: msgId, author, at, body, kind }) => ({
				id: msgId,
				author,
				createdAt: at ?? undefined,
				opening: firstLine(body),
				failed: kind === 'error',
			}))
			const toPerson =
				all(
					`select 1 from arbe_replies reply join arbe_thread_messages asked on asked.id = reply.to_id
				where reply.message_id = ? and asked.shown_in_thread_id = ? and asked.kind = 'said' limit 1`,
					rows[0].id,
					id,
				).length > 0
			return { answers, more: rows[0].total - answers.length, toPerson }
		})
		threadFacts.unread.set(seen, unread)
		return unread
	}

	/** On a list, every thread shares the same runner settings and bot names. */
	async function threadRow(id, reader, doc, busy, runnersKnown = undefined, names = undefined) {
		const { homesOf, botLabels, remembers } = hooks
		const { reads, hidden, picks: __, trail: ___, ...row } = doc
		names ??= { live: (await homesOf?.()) ?? {}, all: (await botLabels?.()) ?? {} }
		const threadFacts = await factsOf(id)
		const agents = await agentsIn(row, busy, runnersKnown, threadFacts, names)
		const rowStatus = status(doc, busy, reader, threadFacts)
		return {
			id,
			...row,
			/** A bot's home shows the bot's name; its stored title stays as it was */
			title: names.live[id] ?? row.title,
			/** Stored as `hidden` still; renaming the doc's own key would need migrating every already-archived thread */
			archived: hidden,
			/** With memory on, whether it remembers; without, nothing */
			memory: remembers?.(row),
			readers: Object.keys(reads),
			agents,
			/** Whether it has work, whatever its status shows: an open question doesn't hide a running agent */
			busy: busy.length > 0,
			status: rowStatus,
			/** An archived thread's never waits in the inbox, and reading it back would cost the list a read of each */
			unread:
				!hidden && ['done', 'error'].includes(rowStatus)
					? await unreadOf(threadFacts, id, readThrough(reads, reader))
					: null,
			/** The id of its newest message, which sorts threads by latest activity; its own id before it has one */
			latest: threadFacts.latest ?? id,
			...(!hidden && familyField(id)),
			conversation: await conversationRecord(id),
		}
	}

	/** `[id, row]` for each of `ids`, the row null for a thread the list doesn't show: the open ones, or the archived */
	const threadRows = async (ids, reader, archived = false) => {
		const { homesOf, botLabels } = hooks
		const [jobs, homes, runnersKnown, labels] = await Promise.all([
			work(new Set(ids)),
			homesOf?.() ?? {},
			known(),
			botLabels?.() ?? {},
		])
		const names = { live: homes, all: labels }
		const byThread = Map.groupBy(jobs, (job) => job.thread)
		return Promise.all(
			ids.map(async (id) => [
				id,
				placed.get(id)?.hidden === archived
					? await threadRow(
							id,
							reader,
							await thread(id),
							byThread.get(id) ?? [],
							runnersKnown,
							names,
						)
					: null,
			]),
		)
	}

	const threadList = async (reader, archived = false) =>
		(await threadRows(threadIds(), reader, archived)).flatMap(([, row]) => row ?? [])

	/** Sort before shaping rows: a short list needs only the newest threads' agents and unread answers. */
	async function mostRecent(ids, last, archived = false) {
		const rows = await Promise.all(
			ids
				.filter((id) => placed.get(id)?.hidden === archived)
				.map(async (id) => ({ id, latest: (await factsOf(id))?.latest ?? id })),
		)
		return rows
			.sort((a, b) => b.latest - a.latest || b.id - a.id)
			.slice(0, last)
			.map((one) => one.id)
	}

	/** The API and threads tool share the same bounds; live feeds still need every open row. */
	async function readThreads(
		reader,
		{
			thread: id = undefined,
			under,
			agent,
			message,
			steps = false,
			query,
			after,
			before,
			last,
			all,
			archived = false,
		},
	) {
		const invalid = (text) => {
			throw Object.assign(new Error(text), { status: 400 })
		}
		for (const [name, value] of Object.entries({ after, before, last, message, under })) {
			if (
				value !== undefined &&
				(!Number.isSafeInteger(value) || value < (name === 'after' ? 0 : 1))
			)
				invalid(`${name} needs ${name === 'after' ? 'a nonnegative' : 'a positive'} integer`)
		}
		if (all && last !== undefined) invalid('Choose all or last, not both')
		if (!all && after === undefined) last ??= 20
		if (steps) {
			if (
				!id ||
				agent !== undefined ||
				query !== undefined ||
				under !== undefined ||
				after !== undefined ||
				before !== undefined
			)
				invalid('Give steps a thread and optionally a message, last or all')
			return trail(id, { entry: message, last: last ?? Infinity })
		}
		if (message !== undefined) invalid('Give message with steps, or read it by its address')
		if (id === undefined) {
			if (agent !== undefined || query !== undefined || before !== undefined || after !== undefined)
				invalid('Give a thread to read')
			if (under !== undefined) {
				if (!hooks.threadStatusList)
					invalid('Turn on thread-status in Settings → Modules on this house')
				return hooks.threadStatusList(under, last)
			}
			const sorted = async (hidden) => {
				const ids = await mostRecent(threadIds(), last, hidden)
				return (await threadRows(ids, reader, hidden)).flatMap(([, row]) => row ?? [])
			}
			if (all && !archived) return (await Promise.all([sorted(false), sorted(true)])).flat()
			return sorted(archived)
		}
		if (under !== undefined) invalid('Use under to list threads, not to read one')
		const needle = query?.toLowerCase()
		if (agent !== undefined)
			return agentWork(id, agent, { needle, after, before, last: last ?? Infinity })
		const {
			entries: raw,
			earlier,
			seed,
		} = await windowOf(await conversation(id), { after, before, last, needle })
		return {
			...(await threadPage(id, reader, raw, seed)),
			...(earlier !== undefined && { earlier }),
		}
	}

	/** One agent's visible words, calls and results, never its thinking or system instructions. */
	async function agentWork(id, agent, { needle, after, before, last }) {
		await conversation(id)
		const { agents } = await thread(id)
		const candidates = await Promise.all(
			Object.entries(agents).map(async ([key, { conversation }]) => {
				const one = await agentOf(conversation, key)
				return { name: one ? writtenTo(one) : key, key, conversation }
			}),
		)
		const exact = candidates.filter((one) => one.name === agent || one.key === agent)
		const found = exact.length ? exact : candidates.filter((one) => one.name.includes(agent))
		if (!agent || found.length !== 1)
			throw Object.assign(
				new Error(
					`${found.length ? 'Several' : 'No'} agents in thread ${id} match ${agent}: ${(found.length ? found : candidates).map((one) => one.name).join(', ') || 'none'}`,
				),
				{ status: 400 },
			)
		const [selected] = found
		const handle = await harness.conversation(selected.conversation, context)
		const entries = []
		const bounds = {
			order: /** @type {const} */ ('descending'),
			...(before !== undefined && { maxEntryId: before - 1 }),
			...(after !== undefined && { minEntryId: after + 1 }),
		}
		for (let cursor; entries.length < last;) {
			const page = await handle.entries(bounds, 100, cursor, context)
			const own = []
			for (const { id, kind, model = [] } of page.items.toReversed())
				for (const message of model) {
					const { role } = message
					if (role === 'user') own.push({ id, kind, role, text: messageText(message) })
					if (role === 'toolResult')
						own.push({
							id,
							kind,
							role,
							tool: message.toolName,
							isError: message.isError,
							text: messageText(message),
						})
					if (role === 'assistant')
						for (const part of message.content) {
							if (part.type === 'text' && part.text) own.push({ id, kind, role, text: part.text })
							if (part.type === 'toolCall')
								own.push({ id, kind, role, tool: part.name, arguments: part.arguments })
						}
				}
			entries.unshift(
				...(needle ? own.filter((one) => workLine(one).toLowerCase().includes(needle)) : own),
			)
			if (!(cursor = page.next)) break
		}
		return { thread: id, agent: selected.name, entries: entries.slice(-last) }
	}

	/**
	 * A thread's first message, `question`, and the first answer to it, `answer`, as `viewer` sees them, or `null` each:
	 * read from the start only until the answer's there
	 */
	async function opening(threadId, viewer) {
		const handle = await conversation(threadId)
		const read = []
		for (let cursor; ;) {
			const page = await handle.entries({ order: 'ascending' }, 10, cursor, context)
			read.push(...page.items)
			const first = read.find((entry) => entry.kind === KIND)
			if (first && read.some((entry) => entry.data?.re?.includes(first.id))) break
			if (!(cursor = page.next)) break
		}
		const messages = await shapeMessages(threadId, routed(read), viewer)
		const question = messages[0] ?? null
		const answer =
			(question && messages.find((entry) => entry.data.re?.includes(question.id))) ?? null
		return { thread: threadId, question, answer }
	}

	/**
	 * Shapes a thread's messages for one viewer so any client draws them without deriving author changes, reply targets,
	 * cross-thread labels or row kinds. `seed` is the message right before a paged window so the first visible row knows
	 * whether the author changed.
	 */
	async function shapeMessages(threadId, list, viewer, { seed = undefined, row = undefined } = {}) {
		if (!list.length) return []
		const { botNames, homesOf, botLabels } = hooks
		row ??= await thread(threadId)
		const botSet = new Set((await botNames?.()) ?? [])
		const homes = (await homesOf?.()) ?? {}
		const names = (await botLabels?.()) ?? {}
		const isGroup = Object.keys(row.agents).length > 1 || (await authors(threadId)).length > 1
		const byPerson = ({ data }) => isReply(data) && !botSet.has(data.author)
		const all = seed ? [seed, ...list] : list
		const byId = new Map(all.map((entry) => [entry.id, entry]))
		// A send back to another thread is still a reply when its question is off the page.
		for (const { data } of list) {
			if (data.from || !data.conversation || data.error) continue
			for (const id of data.re ?? []) {
				if (byId.has(id)) continue
				const question = (await storage.entry(id, context))?.entry
				if (question?.kind === KIND && question.data.from) byId.set(id, question)
			}
		}
		const firstAnswer = new Map()
		const sentMap = new Map()
		const otherIds = new Set()
		for (const entry of all) {
			const { from, re } = entry.data
			if (!from) {
				for (const id of re ?? []) if (!firstAnswer.has(id)) firstAnswer.set(id, entry.id)
				const question = (re ?? [])
					.map((id) => byId.get(id))
					.find((item) => item?.data.from && !item.data.re && firstAnswer.get(item.id) === entry.id)
				if (question) sentMap.set(entry.id, question)
			}
			const cross = sentMap.get(entry.id) ?? (from && from !== threadId ? entry : undefined)
			if (cross?.data.from) otherIds.add(cross.data.from)
		}
		const otherTitles = new Map(
			await Promise.all(
				[...otherIds].map(
					async (other) =>
						/** @type {[number, string | undefined]} */ ([
							other,
							homes[other] ?? (await thread(other))?.title,
						]),
				),
			),
		)
		let previous, written, last, answering, prevTime
		const shaped = []
		for (const entry of all) {
			const data = entry.data
			const curTime = data.createdAt ? Date.parse(data.createdAt) : undefined
			if (prevTime && curTime && curTime - prevTime > 3_600_000)
				last = !isGroup ? undefined : (answering = undefined)
			if (curTime) prevTime = curTime
			const replied =
				data.answer && !data.from && data.re?.length ? byId.get(Math.max(...data.re)) : undefined
			const to =
				isGroup &&
				replied &&
				byPerson(replied) &&
				previous &&
				byPerson(previous) &&
				replied.data.author !== data.author &&
				replied !== previous &&
				replied !== written
					? replied.data.author
					: undefined
			const sent = sentMap.get(entry.id)
			const cross = sent ?? (data.from && data.from !== threadId ? entry : undefined)
			const voice = sent
				? 'sent'
				: cross
					? 'received'
					: data.scheduledTask
						? 'run'
						: data.stopped
							? 'stopped'
							: data.author === viewer
								? 'mine'
								: 'said'
			const agentRow = !byPerson(entry)
			const prior = !isGroup && agentRow ? (answering ?? data.author) : last
			const showName = voice === 'said' && Boolean(data.author && (data.author !== prior || to))
			if (['sent', 'received', 'run'].includes(voice)) last = undefined
			else {
				if (data.author !== viewer) last = data.author
				if (data.author && agentRow) answering = data.author
			}
			previous = entry
			if (!data.answer && !data.error) written = entry
			if (entry === seed) continue
			const far = cross && {
				otherAuthor: cross.data.author,
				otherThread: cross.data.from,
				otherLabel:
					botSet.has(cross.data.author) || !otherTitles.get(cross.data.from)
						? shortLabel(cross.data.author) || `thread ${cross.data.from}`
						: otherTitles.get(cross.data.from),
			}
			shaped.push({
				...entry,
				// Whom it asks by the names they have now, as the API takes them
				...(data.to && { data: { ...data, to: data.to.map((one) => names[one] ?? one) } }),
				showName,
				voice,
				...(to && { to }),
				...far,
				clamp: byPerson(entry) || data.author === viewer,
				failed: Boolean(data.error),
				...(data.picked && { picked: data.picked, pickedNobody: Boolean(data.pickedNobody) }),
			})
		}
		return shaped
	}

	/**
	 * A thread's newest messages, read back from its end: those after `after`, before `before`, written since the time
	 * `since`, or the newest `last` that `matches`, with their picks. Stop after the message matching `until`.
	 */
	async function newest(
		handle,
		{
			after = -1,
			before = undefined,
			since = '',
			last = Infinity,
			matches = undefined,
			until = undefined,
		} = {},
	) {
		const routes = new Map()
		// Picks or withdrawals appended after `before` can target messages before `before`
		if (before !== undefined) {
			for (let cursor; ;) {
				const page = await handle.entries(
					{ order: 'ascending', minEntryId: before },
					200,
					cursor,
					context,
				)
				for (const entry of page.items) noteRoute(entry, routes)
				if (!(cursor = page.next)) break
			}
		}
		const found = []
		const query = {
			order: /** @type {const} */ ('descending'),
			...(before !== undefined && { maxEntryId: /** @type {any} */ (before - 1) }),
		}
		// A message's pick or withdrawal comes after it, so reading back meets it first
		const pageSize = until ? 32 : Math.min(200, Math.max(last * 2, 32))
		read: for (let cursor; found.length < last;) {
			const page = await handle.entries(query, pageSize, cursor, context)
			for (const entry of page.items) {
				if (entry.id <= after || (since && entry.kind === KIND && entry.data.createdAt < since))
					break read
				noteRoute(entry, routes)
				const message = entry.kind === KIND && withRoute(entry, routes)
				if (!message || (matches && !matches(message))) continue
				if (found.push(message) >= last || until?.(message)) break read
			}
			if (!(cursor = page.next)) break
		}
		return found.reverse()
	}

	/** A window of non-withdrawn messages from `handle`, plus `earlier` and the 1-entry `seed` before it when `last` is given */
	async function windowOf(
		handle,
		{ after = undefined, before = undefined, last = undefined, needle = undefined } = {},
	) {
		const found = await newest(handle, {
			after,
			before,
			last: last === undefined ? Infinity : last + 1,
			matches: (entry) =>
				!entry.data.withdrawn && (!needle || entry.data.body?.toLowerCase().includes(needle)),
		})
		if (last === undefined) return { entries: found, earlier: undefined, seed: undefined }
		const earlier = found.length > last
		return {
			entries: earlier ? found.slice(-last) : found,
			earlier,
			seed: earlier ? found[0] : undefined,
		}
	}

	/** A thread's row and people, with `raw` messages shaped for `reader`; `seed` is the message before them */
	async function threadPage(id, reader, raw, seed) {
		const [doc, jobs, runnersKnown] = await Promise.all([thread(id), work(new Set([id])), known()])
		const [row, wrote, entries] = await Promise.all([
			threadRow(id, reader, doc, jobs, runnersKnown),
			authors(id),
			shapeMessages(id, raw, reader, { seed, row: doc }),
		])
		const people = [...new Set([...wrote, ...persons(row.readers)])]
		return { ...row, people, entries: entries.map((entry) => addressed(id, entry)) }
	}

	/**
	 * The message at an address (client/address.js), shaped for `reader`: `{thread, title, entry}`, the message as `thread`
	 * shows it, or the thread that wrote it when the address names none. A thread that doesn't show it, a fork's
	 * parent's message after it forked say, fails naming the one that does; nothing guesses.
	 */
	async function messageAt(address, reader) {
		const { thread: asked, message } = addressOf(address) ?? {}
		if (!message)
			throw Object.assign(new Error(`${address} is no message address`), { status: 400 })
		const record = (await storage.entry(message, context))?.entry
		if (!record || record.kind !== KIND)
			throw Object.assign(new Error(`No message ${message}`), { status: 404 })
		const id = asked ?? record.conversationId
		const [entry] = await newest(await conversation(id), {
			after: message - 1,
			before: message + 1,
		})
		if (!entry)
			throw Object.assign(
				new Error(`Thread ${id} has no message ${message}; thread ${record.conversationId} does`),
				{ status: 404 },
			)
		const page = await threadPage(id, reader, [entry])
		return { thread: id, title: page.title, entry: page.entries[0] }
	}

	/**
	 * A thread's trail: its steps oldest first, each `{id, entry?, at, kind, text, …}`. With `entry`, that message's story
	 * only: its own steps and the runs that took it; else the newest `last` steps.
	 */
	async function trail(
		id,
		{ entry = undefined, last = entry === undefined ? 200 : Infinity } = {},
	) {
		await conversation(id)
		const kept = (await thread(id)).trail
		const handle = kept && (await harness.conversation(kept, context))
		const steps = []
		if (!handle) return steps
		for (let cursor; ;) {
			const page = await handle.entries(
				entry === undefined ? { order: 'descending' } : { order: 'ascending', minEntryId: entry },
				500,
				cursor,
				context,
			)
			for (const { id: at, kind, data } of page.items) {
				const step = /** @type {any} */ (data)
				if (
					kind === TRAIL &&
					(entry === undefined ||
						step.entry === entry ||
						step.answer === entry ||
						step.held?.includes(entry))
				)
					steps.push({ id: at, ...step, text: stepText(step) })
			}
			if (!(cursor = page.next) || (entry === undefined && steps.length >= last)) break
		}
		return entry === undefined ? steps.slice(0, last).reverse() : steps.slice(-last)
	}

	return {
		status,
		latestRun,
		threadStates,
		authors,
		threadRow,
		threadRows,
		threadList,
		mostRecent,
		factsOf,
		invalidateFacts,
		fillFacts,
		opening,
		shapeMessages,
		windowOf,
		threadPage,
		readThreads,
		messageAt,
		trail,
		newest,
	}
}
