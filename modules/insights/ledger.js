/**
 * GET /api/insights returns {total, models, days, threads, by, threadCount}. `by` groups spend by bot, a thread's own
 * agent, module purpose or compaction. Days start at midnight in `timeZone` (default: the server's zone).
 * GET /api/threads/:id/insights returns {total, models}, with model rows by agent or purpose. `withChildren` includes
 * all descendants, archived too, and is absent on a leaf. Both routes take `since` (inclusive) and `until` (exclusive)
 * in epoch milliseconds. Each sum has calls, input, output, cacheRead, cacheWrite, cost and billed. Cost is list price
 * in dollars; billed counts that price for metered models, otherwise only cost the provider itself reported.
 */
import { defineDoc, UsageDoc } from '@earendil-works/pi-durable'
import { AGENT } from '../../client/to.js'
import { midnight } from '../../client/clock.js'

/** Threads the house view lists, most expensive first */
const THREADS = 30

const HOUR = 3_600_000

/** A thread's module calls, an hour's calls of one purpose and model in each bucket */
const Spent = defineDoc({
	// The document kind is part of the stored ledger, independent of the module name.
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
	/** What a module's own model call spent, added to its thread's hour */
	async function spent(thread, purpose, reply) {
		if (thread === undefined || !purpose) return
		const at = Math.floor(Date.now() / HOUR) * HOUR
		const { usage } = reply
		const key = `${at}|${purpose}|${reply.provider}/${reply.model}@${reply.runner ?? ''}`
		await core.commit(async (tx) => {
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
		})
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

	// ISO text sorts between '' and 'Z' for an open end of the range.
	const bound = (ms) => new Date(ms).toJSON() ?? (ms > 0 ? 'Z' : '')
	const range = (query) => ({
		since: bound(Number(query.get('since')) || 0),
		until: bound(Number(query.get('until')) || Infinity),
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

	// Group by runner too: the same model can be metered on one and a subscription on another.
	const byAgent = (where) => `select spent.*, agents.key, threads.title, threads.archived from (
		select thread_id as thread, conversation_id, purpose, runner, provider, model, ${SUMS} from arbe_spend
		where at >= :since and at < :until ${where}
		group by thread_id, conversation_id, purpose, runner, provider, model
	) spent left join arbe_agents agents using (conversation_id) left join arbe_threads threads on threads.id = spent.thread`
	// By the quarter hour, as every time zone's midnight falls on one
	const byDay = `select unixepoch(at) / 900 * 900000 as quarter, runner, provider, model, ${SUMS} from arbe_spend
		where at >= :since and at < :until group by quarter, runner, provider, model`
	const byChildren = `select runner, provider, model, ${SUMS} from arbe_spend
		where thread_id in (select value from json_each(:children)) and at >= :since and at < :until
		group by runner, provider, model`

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
		const between = range(query)
		const priced = await priceRows()
		const labels = await core.botLabels()
		const { rows, quarters } = await core.exact((all) => ({
			rows: all(byAgent(''), between).map(priced),
			quarters: all(byDay, between).map(priced),
		}))
		const models = merged(rows)
		const days = grouped(quarters, (row) =>
			midnight(row.quarter, query.get('timeZone') ?? undefined),
		)
			.map(([day, sums]) => ({ day, ...sums }))
			.sort((one, other) => one.day - other.day)
		const threads = new Map(rows.map((row) => [row.thread, row]))
		return {
			total: add(models),
			models,
			days,
			threads: grouped(rows, (row) => row.thread)
				.slice(0, THREADS)
				.map(([thread, sums]) => ({
					thread,
					...sums,
					title: threads.get(thread).title ?? '',
					archived: Boolean(threads.get(thread).archived),
				})),
			by: grouped(rows, (row) => whose(row, labels)).map(([by, sums]) => ({ by, ...sums })),
			threadCount: threads.size,
		}
	}

	const whose = ({ purpose, key }, labels) =>
		purpose === AGENT ? (labels[key] ?? key ?? AGENT) : purpose

	async function thread(id, query) {
		if (!(await core.thread(id)))
			throw Object.assign(new Error('Thread not found'), { status: 404 })
		const between = range(query)
		const priced = await priceRows()
		const labels = await core.botLabels()
		const children = core.descendants(id)
		return core.exact((all) => {
			const rows = all(byAgent('and thread_id = :id'), { id, ...between })
			const models = merged(
				rows.map((row) => ({ agent: whose(row, labels), ...priced(row) })),
				['agent'],
			)
			const total = add(models)
			if (!children.length) return { total, models }
			const under = all(byChildren, { children: JSON.stringify(children), ...between }).map(priced)
			return { total, models, withChildren: add([total, ...under]) }
		})
	}

	async function serve(threadId, query, body) {
		if (body !== undefined)
			throw new Error('Usage is GET /api/insights or /api/threads/:id/insights')
		return threadId === undefined ? house(query) : thread(threadId, query)
	}

	// A child's spend counts in its parent's view too.
	const spendChanged = (change) =>
		(change.type === 'entry' && ['pi.assistant', 'pi.compaction'].includes(change.value.kind)) ||
		(change.type === 'document' &&
			[UsageDoc.definition.kind, Spent.definition.kind].includes(change.record.kind))
	core.feed.define('insights', {
		keyOf: () => 'insights',
		all: async (_viewer, _param, query) => [{ key: 'insights', ...(await house(query)) }],
		match: (change) =>
			spendChanged(change) || (change.type === 'document' && change.record.kind === 'arbe.thread'),
	})
	core.feed.define('insights/', {
		keyOf: () => 'insights',
		all: async (_viewer, param, query) => [
			{ key: 'insights', ...(await thread(Number(param), query)) },
		],
		match: spendChanged,
	})

	return { spent, serve }
}
