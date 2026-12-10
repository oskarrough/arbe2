/**
 * GET /api/usage returns {total, models, days, threads, by, threadCount}. `by` groups spend by bot, a thread's own
 * agent, module purpose or compaction. Days start at midnight in `timeZone` (default: the server's zone).
 * GET /api/threads/:id/usage returns {total, models}, with model rows by agent or purpose. `withChildren` includes
 * all descendants, archived too, and is absent on a leaf. Both routes take `since` (inclusive) and `until` (exclusive)
 * in epoch milliseconds. Each sum has calls, input, output, cacheRead, cacheWrite, cost and billed. Cost is list price
 * in dollars; billed counts that price for metered models, otherwise only cost the provider itself reported.
 * Pi turns, module calls and compactions are indexed in memory on first read and kept current by commit hooks.
 */
import { DatabaseSync } from 'node:sqlite'
import { defineDoc, UsageDoc } from '@earendil-works/pi-durable'
import { AGENT } from '../../client/to.js'
import { copyDoc } from '../../lib/durable.js'
import { midnight } from '../../client/clock.js'

const ASSISTANT = 'pi.assistant'
/** Threads the house view lists, most expensive first */
const THREADS = 30

const COMPACTION = 'compaction'
const HOUR = 3_600_000

/** A thread's module calls, an hour's calls of one purpose and model in each bucket */
const Spent = defineDoc({
	kind: 'arbe.usage',
	version: 1,
	scope: 'conversation',
	history: 'latest',
	fork: 'initial',
	checkpointWhen: () => true,
	initial: () => ({ buckets: {} }),
})

const SUMS = `sum(calls) as calls, sum(input) as input, sum(output) as output, sum(cache_read) as cacheRead,
	sum(cache_write) as cacheWrite, sum(cost) as cost, sum(cost * from_provider) as reported`

export function ledger(core) {
	const db = new DatabaseSync(':memory:')
	// `purpose` is empty for an agent's turn, else what spent it: a module's purpose, or compaction
	db.exec(`
		create table spend (
			id integer primary key, entry integer unique, conversation integer, at integer, purpose text not null,
			runner text, provider text, model text, calls integer, input real, output real, cache_read real, cache_write real,
			cost real, from_provider integer
		);
		create index spend_by_conversation on spend (conversation, at);
	`)
	const insert = db.prepare(`
		insert or ignore into spend
			(entry, conversation, at, purpose, runner, provider, model, calls, input, output, cache_read, cache_write, cost, from_provider)
		values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`)
	/** One row: an entry's turn (`entry` its id), or a module's or compaction's (none); `runner` the one that ran it, if known */
	const put = (entry, conversation, at, purpose, runner, provider, model, calls, usage) =>
		insert.run(
			entry,
			conversation,
			at,
			purpose,
			runner ?? '',
			provider ?? '',
			model ?? '',
			calls,
			usage.input ?? 0,
			usage.output ?? 0,
			usage.cacheRead ?? 0,
			usage.cacheWrite ?? 0,
			typeof usage.cost === 'number' ? usage.cost : (usage.cost?.total ?? 0),
			usage.reported ?? (usage.cost?.totalFromProvider ? 1 : 0),
		)

	/** One stored entry: an agent's model answer becomes a turn, once */
	function entryStored(entry) {
		if (entry.kind !== ASSISTANT) return
		for (const message of entry.model ?? [])
			if (message.role === 'assistant' && message.usage)
				put(
					entry.id,
					entry.conversationId,
					message.timestamp ?? 0,
					'',
					message.runner,
					message.provider,
					message.model,
					1,
					message.usage,
				)
	}

	/** A thread's module calls, as its doc has them now, in place of what was known of them */
	const forget = db.prepare(
		`delete from spend where conversation = ? and entry is null and purpose != '${COMPACTION}'`,
	)
	function calls(thread, buckets) {
		forget.run(thread)
		for (const bucket of Object.values(buckets ?? {}))
			put(
				null,
				thread,
				bucket.at,
				bucket.purpose,
				bucket.runner,
				bucket.provider,
				bucket.model,
				bucket.calls,
				{
					...bucket,
					reported: bucket.reported ? 1 : 0,
				},
			)
	}

	/** What a module's own model call spent, added to its thread's hour */
	async function spent(thread, purpose, reply) {
		if (thread === undefined || !purpose) return
		const at = Math.floor(Date.now() / HOUR) * HOUR
		const { usage } = reply
		const key = `${at}|${purpose}|${reply.provider}/${reply.model}@${reply.runner ?? ''}`
		const buckets = await core.commit(async (tx) => {
			const doc = await tx.doc(Spent, thread)
			doc.buckets[key] ??= {
				at,
				purpose,
				...(reply.runner ? { runner: reply.runner } : {}),
				provider: reply.provider,
				model: reply.model,
				calls: 0,
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				cost: 0,
				reported: false,
			}
			const bucket = doc.buckets[key]
			bucket.calls += 1
			bucket.input += usage.input ?? 0
			bucket.output += usage.output ?? 0
			bucket.cacheRead += usage.cacheRead ?? 0
			bucket.cacheWrite += usage.cacheWrite ?? 0
			bucket.cost += usage.cost?.total ?? 0
			bucket.reported ||= Boolean(usage.cost?.totalFromProvider)
			return copyDoc(doc.buckets)
		})
		if (done) calls(thread, buckets)
	}

	const kept = db.prepare(`
		select sum(input) as input, sum(output) as output, sum(cache_read) as cacheRead,
			sum(cache_write) as cacheWrite, sum(cost) as cost
		from spend where conversation = ? and provider = ? and model = ? and (purpose = '' or purpose = '${COMPACTION}')
	`)
	/**
	 * Compaction: what a conversation's ledger holds beyond the turns and compactions already known, per model, spread
	 * over `times`, when its compactions were written
	 */
	function settle(conversation, ledger, times) {
		for (const [name, usage] of Object.entries(ledger?.models ?? {})) {
			const slash = name.indexOf('/')
			const [provider, model] = [name.slice(0, slash), name.slice(slash + 1)]
			const known = /** @type {any} */ (kept.get(conversation, provider, model)) ?? {}
			const beyond = {
				input: (usage.input ?? 0) - (known.input ?? 0),
				output: (usage.output ?? 0) - (known.output ?? 0),
				cacheRead: (usage.cacheRead ?? 0) - (known.cacheRead ?? 0),
				cacheWrite: (usage.cacheWrite ?? 0) - (known.cacheWrite ?? 0),
				cost: (usage.cost?.total ?? 0) - (known.cost ?? 0),
			}
			// A ledger younger than its turns holds less than they do; only what's beyond them is compaction's
			if (
				!(beyond.cost > 1e-9 || beyond.output > 0) ||
				Object.values(beyond).some((value) => value < -1e-6)
			)
				continue
			const share = Object.fromEntries(
				Object.entries(beyond).map(([key, value]) => [key, value / times.length]),
			)
			for (const at of times)
				put(null, conversation, at, COMPACTION, '', provider, model, 1, {
					...share,
					reported: usage.cost?.totalFromProvider ? 1 : 0,
				})
		}
	}

	/** A conversation's ledger changed: once the build is done, what it adds beyond the commit's turns is a compaction */
	function documentStored(change) {
		if (!done || change.record.kind !== UsageDoc.definition.kind) return
		const { conversationId, value } = change
		// After the commit's entries, which the same publication hands over in any order
		queueMicrotask(() => settle(conversationId, value, [Date.now()]))
	}

	/** Every turn, module call and compaction so far, read on the first request; what's stored meanwhile goes in as it comes */
	let ready
	let done = false
	async function build() {
		for (const { id, owner } of await core.conversations()) {
			const found = await core.entries(id)
			const [ledger, spentHere] = await Promise.all([
				core.snapshot(UsageDoc, id),
				owner ? undefined : core.snapshot(Spent, id),
			])
			db.exec('begin')
			try {
				// A fork reads its parent's entries too; only its own were spent here
				const own = found.filter((entry) => entry.conversationId === id)
				for (const entry of own) entryStored(entry)
				const compactions = own.filter((entry) => entry.kind === 'pi.compaction')
				const last = own.findLast((entry) => entry.kind === ASSISTANT)?.model?.[0]?.timestamp ?? 0
				settle(
					id,
					ledger,
					compactions.length
						? compactions.map((entry) => entry.model?.[0]?.timestamp ?? last)
						: [last],
				)
				if (spentHere) calls(id, spentHere.buckets)
				db.exec('commit')
			} catch (error) {
				db.exec('rollback')
				throw error
			}
		}
		done = true
	}
	const built = () => {
		ready ??= build().catch((error) => {
			ready = undefined
			throw error
		})
		return ready
	}

	/**
	 * Whether a model's cost is a bill: the runner that ran it offers its provider on an API key, and it isn't one of
	 * the free ones there. A row that doesn't know its runner, compaction's or one from before rows kept it, is a bill
	 * when any runner meters it so.
	 */
	async function priceRows() {
		const all = await core.known()
		const meters = (runner, provider, model) =>
			Boolean(runner?.metered?.includes(provider) && !runner.free?.includes(`${provider}/${model}`))
		return (/** @type {any} */ { runner, reported, ...row }) => {
			const { provider, model } = row
			const cost = row.cost ?? 0
			const metered = runner
				? meters(all[runner], provider, model)
				: Object.values(all).some((one) => meters(one, provider, model))
			return { ...row, cost, billed: metered ? cost : (reported ?? 0) }
		}
	}

	const range = (query) => ({
		since: Number(query.get('since')) || 0,
		until: Number(query.get('until')) || Number.MAX_SAFE_INTEGER,
	})
	const add = (rows) =>
		rows.reduce(
			(total, row) => {
				for (const key of Object.keys(total)) total[key] += row[key] ?? 0
				return total
			},
			{ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, billed: 0 },
		)
	/** Rows summed by what `key` says each belongs to, most expensive first */
	const grouped = (rows, key) =>
		[...Map.groupBy(rows, key)]
			.map(([group, of]) => [group, add(of)])
			.sort((one, other) => other[1].cost - one[1].cost)

	// Each grouped by runner too, as one model may be a bill on one runner and a subscription on another
	const byModel = db.prepare(`
		select runner, provider, model, ${SUMS} from spend where at >= :since and at < :until
		group by runner, provider, model
	`)
	const byConversation = db.prepare(`
		select conversation, purpose, runner, provider, model, ${SUMS} from spend where at >= :since and at < :until
		group by conversation, purpose, runner, provider, model
	`)
	// By the quarter hour, as every time zone's midnight falls on one
	const byDay = db.prepare(`
		select at / 900000 * 900000 as quarter, runner, provider, model, ${SUMS} from spend
		where at >= :since and at < :until group by quarter, runner, provider, model
	`)
	const ofConversation = db.prepare(`
		select purpose, runner, provider, model, ${SUMS} from spend
		where conversation = :conversation and at >= :since and at < :until
		group by purpose, runner, provider, model
	`)
	const ofConversations = db.prepare(`
		select runner, provider, model, ${SUMS} from spend
		where conversation in (select value from json_each(:conversations)) and at >= :since and at < :until
		group by runner, provider, model
	`)
	/** Priced rows of one model on several runners as one row, most expensive first; `also` the other fields that keep rows apart */
	const merged = (rows, also = []) =>
		grouped(rows, (row) =>
			JSON.stringify([...also.map((key) => row[key]), row.provider, row.model]),
		).map(([group, sums]) => {
			const values = JSON.parse(group)
			const [provider, model] = values.slice(also.length)
			return {
				...Object.fromEntries(also.map((key, index) => [key, values[index]])),
				provider,
				model,
				...sums,
			}
		})

	/** The house: its total, each model, each day, the threads that cost most, and each bot across its threads */
	async function house(query) {
		await built()
		const between = range(query)
		const priced = await priceRows()
		const models = merged(/** @type {any[]} */ (byModel.all(between)).map(priced))
		const days = grouped(/** @type {any[]} */ (byDay.all(between)).map(priced), (row) =>
			midnight(row.quarter, query.get('timeZone') ?? undefined),
		)
			.map(([day, sums]) => ({ day, ...sums }))
			.sort((one, other) => one.day - other.day)
		const owners = new Map(
			(await core.conversations()).map((one) => [one.id, one.owner?.conversationId ?? one.id]),
		)
		const rows = /** @type {any[]} */ (byConversation.all(between)).map((row) => ({
			...priced(row),
			thread: owners.get(row.conversation) ?? row.conversation,
		}))
		const threadIds = [...new Set(rows.map((row) => row.thread))]
		const found = await Promise.all(threadIds.map((id) => core.thread(id)))
		const docs = new Map(threadIds.map((id, index) => [id, found[index]]))
		const labels = await core.botLabels()
		/** Who spent it: a module's purpose or compaction, else a bot by name, else the thread's own agent */
		const whose = (row) => {
			if (row.purpose) return row.purpose
			const agents = Object.entries(docs.get(row.thread)?.agents ?? {})
			const key = agents.find(([, agent]) => agent.conversation === row.conversation)?.[0]
			return key && key !== AGENT ? (labels[key] ?? key) : AGENT
		}
		return {
			total: add(models),
			models,
			days,
			threads: grouped(rows, (row) => row.thread)
				.slice(0, THREADS)
				.map(([thread, sums]) => ({
					thread,
					...sums,
					title: docs.get(thread)?.title ?? '',
					archived: Boolean(docs.get(thread)?.hidden),
				})),
			by: grouped(rows, whose).map(([by, sums]) => ({ by, ...sums })),
			threadCount: threadIds.length,
		}
	}

	async function thread(id, query) {
		const doc = await core.thread(id)
		if (!doc) throw Object.assign(new Error('Thread not found'), { status: 404 })
		await built()
		const between = range(query)
		const priced = await priceRows()
		const labels = await core.botLabels()
		const names = new Map(
			Object.entries(doc.agents ?? {}).map(([key, { conversation }]) => [
				conversation,
				labels[key] ?? key,
			]),
		)
		const all = await core.conversations()
		const owned = all.filter((one) => one.id === id || one.owner?.conversationId === id)
		const models = merged(
			owned.flatMap((one) =>
				/** @type {any[]} */ (ofConversation.all({ conversation: one.id, ...between })).map(
					({ purpose, ...row }) => ({
						agent: purpose || (names.get(one.id) ?? AGENT),
						...priced(row),
					}),
				),
			),
			['agent'],
		)
		const total = add(models)
		const under = new Set(core.descendants(id))
		if (!under.size) return { total, models }
		const theirs = all
			.filter((one) => under.has(one.owner?.conversationId ?? one.id))
			.map((one) => one.id)
		const spentUnder = /** @type {any[]} */ (
			ofConversations.all({ conversations: JSON.stringify(theirs), ...between })
		).map(priced)
		return { total, models, withChildren: add([total, ...spentUnder]) }
	}

	async function serve(threadId, query, body) {
		if (body !== undefined) throw new Error('Usage is GET /api/usage or /api/threads/:id/usage')
		return threadId === undefined ? house(query) : thread(threadId, query)
	}

	// A child's spend counts in its parent's view too.
	const spendChanged = (change) =>
		(change.type === 'entry' && change.value.kind === ASSISTANT) ||
		(change.type === 'document' &&
			[UsageDoc.definition.kind, Spent.definition.kind].includes(change.record.kind))
	core.feed.define('usage', {
		keyOf: () => 'usage',
		all: async (_viewer, _param, query) => [{ key: 'usage', ...(await house(query)) }],
		match: (change) =>
			spendChanged(change) || (change.type === 'document' && change.record.kind === 'arbe.thread'),
	})
	core.feed.define('usage/', {
		keyOf: () => 'usage',
		all: async (_viewer, param, query) => [
			{ key: 'usage', ...(await thread(Number(param), query)) },
		],
		match: spendChanged,
	})

	return { entryStored, documentStored, spent, serve }
}
