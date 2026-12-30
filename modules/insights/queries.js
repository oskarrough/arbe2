/**
 * The house answers questions about itself: how long threads take, where they waited, what failed, what it cost, how
 * many tool calls a thread made.
 *
 * It adds nothing to the store. It reads the read model's `arbe_` tables (server/sql-tables.js), the house as SQL, through
 * a few `insights_` views that name what people ask about: threads with their start, reports and end, runs with their
 * wait, model, cost and outcome, Inbox questions with how long they waited, tool calls, and days. Agents ask with the
 * `insights` tool; `GET /api/insights?sql=<select>&limit=20` answers `{columns, rows, more}` the same way, at most 200 rows.
 * `sql=schema` lists the views and tables with their columns. `GET /api/insights?schema` gives just those rows as `views`.
 *
 * A query runs in a process of its own, on a read-only connection, and sees only arbe's own tables and views,
 * never Pi's records, which hold whole transcripts and the runners' keys. It sees every thread, as search does. One
 * that runs past five seconds is killed with its process, which starts again for the next, so a slow query costs the
 * house nothing but a core for those seconds; SQLite can't be stopped mid-statement from another thread.
 */
import { arr, bool, nullable, num, obj, opt, str, union } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { spawn } from 'node:child_process'
import { OPEN_QUESTIONS, THREAD_QUESTIONS } from '../inbox.js'

const queryError = (message, status = 400) => Object.assign(new Error(message), { status })

const ROWS = 200
const SECONDS = 5
/** Queries waiting their turn at most, beyond the one running */
const QUEUE = 4
/** A cell's length at most, so a long message can't swell the answer */
const CELL = 2000
/** What a query may read: arbe's tables, none of Pi's or the search index, and the views */
const TABLES = [
	...'threads ancestry thread_messages bots agents messages asks replies dismissed reads turns runs run_messages model_calls spend_buckets spend tool_calls steps trail schedules projection'
		.split(' ')
		.map((name) => `arbe_${name}`),
	...'run_calls runs threads questions tool_calls days'
		.split(' ')
		.map((name) => `insights_${name}`),
]

/** Each run with where the next run in its conversation begins, so its calls are the entries in between */
const RUN_SPANS = String.raw`(select *, (select min(n.first_entry_id) from arbe_runs n where n.conversation_id = arbe_runs.conversation_id
		and n.first_entry_id > arbe_runs.first_entry_id) as next_entry_id from arbe_runs)`

/** The views, each a question people ask, over the read model's tables. Times are ISO text in UTC, durations ms */
const VIEWS = String.raw`
create temp view arbe_steps as select * from arbe_trail;

create temp view insights_run_calls as
select r.id as run_id, count(s.entry_id) as n, sum(s.ms) as ms, round(sum(s.cost), 4) as cost,
	sum(s.input + s.output + s.cache_read + s.cache_write) as tokens, max(s.model) as model, max(s.runner) as runner
from ${RUN_SPANS} r
join arbe_model_calls s on s.conversation_id = r.conversation_id and s.entry_id >= r.first_entry_id
	and s.entry_id < coalesce(r.next_entry_id, 1e18)
group by r.id;

create temp view insights_runs as
select r.id, r.thread_id, t.title, r.status,
	(select agent from arbe_trail where run_id = r.id and kind = 'started' limit 1) as agent,
	coalesce(calls.model, a.model) as model, coalesce(calls.runner, a.runner) as runner,
	asked.at as asked_at, r.started_at, r.ended_at,
	cast((julianday(r.started_at) - julianday(asked.at)) * 86400000 as integer) as queued_ms,
	cast((julianday(coalesce(r.ended_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))) - julianday(r.started_at)) * 86400000 as integer) as ms,
	coalesce(calls.n, 0) as model_calls, coalesce(calls.ms, 0) as model_ms, coalesce(calls.cost, 0) as cost,
	coalesce(calls.tokens, 0) as tokens,
	(select count(*) from arbe_tool_calls c where c.conversation_id = r.conversation_id and c.entry_id >= r.first_entry_id
		and c.entry_id < coalesce(r.next_entry_id, 1e18)) as tool_calls,
	(select count(*) from arbe_tool_calls c where c.conversation_id = r.conversation_id and c.entry_id >= r.first_entry_id
		and c.entry_id < coalesce(r.next_entry_id, 1e18) and c.error) as tool_errors,
	r.error, r.conversation_id
from ${RUN_SPANS} r
join arbe_threads t on t.id = r.thread_id
left join arbe_agents a on a.conversation_id = r.conversation_id
left join (select rm.run_id, min(m.at) as at from arbe_run_messages rm join arbe_messages m on m.id = rm.message_id group by 1) asked
	on asked.run_id = r.id
left join insights_run_calls calls on calls.run_id = r.id;

create temp view insights_threads as
select t.id, t.title, t.parent_id, b.name as bot, t.archived,
	coalesce((select min(at) from arbe_messages where thread_id = t.id), t.created_at) as started_at,
	(select max(at) from arbe_messages where thread_id = t.id) as last_at,
	(select min(at) from arbe_messages where thread_id = t.parent_id and from_thread_id = t.id) as first_report_at,
	(select max(at) from arbe_messages where thread_id = t.parent_id and from_thread_id = t.id) as last_report_at,
	(select at from arbe_trail where thread_id = t.id and kind = 'archived' order by id desc limit 1) as archived_at,
	(select count(*) from arbe_runs where thread_id = t.id) as runs,
	(select count(*) from arbe_runs where thread_id = t.id and status = 'failed') as failed_runs,
	(select count(*) from arbe_runs where thread_id = t.id and status in ('waiting', 'running')) as live_runs,
	(select count(*) from (${OPEN_QUESTIONS}) where thread_id = t.id) as open_questions,
	(select coalesce(sum(calls), 0) from arbe_spend where thread_id = t.id) as model_calls,
	(select count(*) from arbe_tool_calls where thread_id = t.id) as tool_calls,
	(select count(*) from arbe_tool_calls where thread_id = t.id and error) as tool_errors,
	(select round(coalesce(sum(cost), 0), 4) from arbe_spend where thread_id = t.id) as cost,
	(select coalesce(sum(input + output + cache_read + cache_write), 0) from arbe_spend where thread_id = t.id) as tokens
from arbe_threads t left join arbe_bots b on b.home_id = t.id;

create temp view insights_questions as
with questions as (
select q.id, q.thread_id, t.title, q.author as asker, q.at as asked_at,
	trim(substr(ltrim(q.body, '*# '), 1, instr(ltrim(q.body, '*# ') || char(10), char(10)) - 1), '* ') as name,
	case when shown.dismissed then 'dismissed' when a.kind = 'withdrew' then 'withdrawn'
		when a.kind = 'said' then 'answered' else 'open' end as outcome,
	case when shown.dismissed then s.at else a.at end as closed_at,
	case when shown.dismissed then s.data ->> '$.by' else a.author end as closed_by
from (${THREAD_QUESTIONS}) shown
join arbe_messages q on q.id = shown.id join arbe_threads t on t.id = q.thread_id
left join arbe_messages a on a.id = shown.reply_id
left join arbe_trail s on s.id = (select min(id) from arbe_trail where message_id = q.id and thread_id = q.thread_id and kind = 'question-dismissed')
where shown.thread_id = shown.source_id)
select *, cast((julianday(case when outcome = 'open' then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else closed_at end)
	- julianday(asked_at)) * 86400000 as integer) as wait_ms from questions;

create temp view insights_tool_calls as
select c.entry_id as id, c.thread_id, c.conversation_id, c.at, c.tool, c.error, c.ms, s.model, s.runner
from arbe_tool_calls c left join arbe_model_calls s on s.entry_id = c.call_id;

create temp view insights_days as
with messages as (
	select substr(at, 1, 10) as day, sum(kind = 'said') as said, sum(kind = 'question') as questions
	from arbe_messages where at is not null group by day
), threads as (
	select substr(created_at, 1, 10) as day, count(*) as threads_made from arbe_threads group by day
), runs as (
	select substr(started_at, 1, 10) as day, count(*) as runs, sum(status = 'failed') as failed_runs
	from arbe_runs group by day
), spend as (
	select substr(at, 1, 10) as day, sum(calls) as model_calls, round(sum(cost), 2) as cost
	from arbe_spend group by day
), tools as (
	select substr(at, 1, 10) as day, count(*) as tool_calls, sum(error) as tool_errors
	from arbe_tool_calls group by day
)
select day, said, coalesce(threads_made, 0) as threads_made, coalesce(runs, 0) as runs,
	coalesce(failed_runs, 0) as failed_runs, coalesce(model_calls, 0) as model_calls,
	coalesce(tool_calls, 0) as tool_calls, coalesce(tool_errors, 0) as tool_errors, coalesce(cost, 0) as cost, questions
from messages left join threads using (day) left join runs using (day)
	left join spend using (day) left join tools using (day) order by day;
`

const SCHEMA = `select m.name, group_concat(p.name, ', ') as columns
	from (select name from sqlite_temp_master where type = 'view'
		union all select name from sqlite_master where type in ('table', 'view')) m,
		pragma_table_info(m.name) p
	where m.name in (${TABLES.map((name) => `'${name}'`).join(', ')}) group by m.name
	order by m.name like 'insights_%' desc, m.name`

/** The process a query runs in: the views made once, then read-only, each statement allowed only what reading needs */
const CHILD = String.raw`
const { DatabaseSync, constants: c } = require('node:sqlite')
const [file, views] = JSON.parse(process.argv[1])
const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 })
db.exec(views)
db.exec('pragma query_only = 1')
const allowed = new Set([c.SQLITE_SELECT, c.SQLITE_READ, c.SQLITE_FUNCTION, c.SQLITE_RECURSIVE])
// Of the store's own tables only those named; a read without a column, as count(*) is, names no schema, so every
// other table in the store is refused by name, Pi's and the search index's alike
const tables = new Set(${JSON.stringify(TABLES)})
const refused = new Set(db.prepare("select name from sqlite_master where type in ('table', 'view')").all()
	.map(({ name }) => name).filter((name) => !tables.has(name) && name !== 'sqlite_master'))
db.setAuthorizer((action, first, second) =>
	action === c.SQLITE_PRAGMA ? (first === 'table_info' && tables.has(second) ? c.SQLITE_OK : c.SQLITE_DENY)
	: !allowed.has(action) ? c.SQLITE_DENY
	: action === c.SQLITE_READ && refused.has(first) ? c.SQLITE_DENY
	: c.SQLITE_OK)
process.on('disconnect', () => process.exit())
process.on('message', ({ id, sql, limit }) => {
	try {
		const statement = db.prepare(sql)
		const columns = statement.columns().map((column) => column.name)
		const found = []
		for (const row of statement.iterate()) {
			if (found.length === limit) return process.send({ id, columns, rows: found, more: true })
			found.push(columns.map((name) => {
				const value = row[name]
				if (typeof value === 'bigint') return Number(value)
				if (typeof value === 'string' && value.length > ${CELL}) return value.slice(0, ${CELL}) + '…'
				return value instanceof Uint8Array ? '(' + value.length + ' bytes)' : value
			}))
		}
		process.send({ id, columns, rows: found, more: false })
	} catch (error) {
		process.send({ id, error: error.message })
	}
})
`

export function queries(core) {
	let child
	let asked = 0
	/** Each query waiting on an answer, with the process it was sent to */
	const pending = new Map()
	const start = () => {
		const made = spawn(process.execPath, ['-e', CHILD, JSON.stringify([core.file, VIEWS])], {
			stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
		})
		made.on('message', (/** @type {any} */ { id, ...answer }) => {
			pending.get(id)?.resolve(answer)
			pending.delete(id)
		})
		made.on('error', () => made.kill('SIGKILL'))
		made.on('exit', () => {
			if (child === made) child = undefined
			for (const [id, waiting] of pending)
				if (waiting.asking === made) {
					pending.delete(id)
					waiting.resolve({
						error: 'stopped with a slow query before it; ask again',
					})
				}
		})
		made.unref()
		made.channel?.unref()
		return made
	}

	/** One query's `{columns, rows, more}`; one past its time is killed with its process */
	async function query(sql, limit = ROWS) {
		if (!Number.isFinite(limit)) throw queryError('Give a number for limit')
		if (typeof sql !== 'string' || !sql.trim()) throw queryError('Give a select')
		if (pending.size > QUEUE)
			throw queryError('The house is busy with other questions; ask again in a moment', 503)
		await core.exact(() => true)
		child ??= start()
		const asking = child
		const id = ++asked
		const answer = await new Promise((resolve) => {
			pending.set(id, { resolve, asking })
			setTimeout(() => {
				if (!pending.has(id)) return
				pending.delete(id)
				if (child === asking) child = undefined
				asking.kill('SIGKILL')
				resolve({
					error: `stopped after ${SECONDS}s; narrow it, or lean on what's indexed (ids, thread_id, at)`,
				})
			}, SECONDS * 1000).unref()
			asking.send({
				id,
				sql: sql.trim() === 'schema' ? SCHEMA : sql,
				limit: Math.min(ROWS, Math.max(1, Math.trunc(limit))),
			})
		})
		if (answer.error) throw queryError(answer.error)
		return answer
	}

	async function serve(threadId, params, body) {
		if (threadId !== undefined || body !== undefined)
			throw new Error('Ask with GET /api/insights?sql=<select>')
		if (!params.has('sql')) return { views: (await query('schema')).rows }
		return query(params.get('sql'), Number(params.get('limit') ?? ROWS))
	}

	const cell = (value) => {
		const text = value === null || value === undefined ? '' : String(value)
		return (text.length > 160 ? `${text.slice(0, 160)}…` : text).replace(/\s+/g, ' ')
	}

	const insightsTool = defineTool({
		name: 'insights',
		description: [
			`Ask the house about itself in SQL (SQLite, read-only): how long threads took, where they waited, which runs failed, what they cost, how many tool calls a thread made. Answers up to ${ROWS} rows as tab-separated text. Times are ISO text in UTC, durations in ms. For time windows, compare \`julianday(at)\` with \`julianday('now','-1 day')\` (or your cutoff), since \`datetime()\` uses a space where stored timestamps have a T. Views:`,
			'- insights_threads: id, title, parent_id, bot, archived, started_at, last_at, first_report_at and last_report_at (its messages reaching the thread that started it), archived_at, runs, failed_runs, live_runs, open_questions, model_calls, tool_calls, tool_errors, cost, tokens. A thread has no "done"; for one started from another, its last report is the nearest thing.',
			'- insights_runs: one agent answering what it was handed. id, thread_id, title, status (waiting, running, answered, failed, stopped, silent), agent, model, runner, asked_at, started_at, ended_at, queued_ms, ms, model_calls, model_ms, cost, tokens, tool_calls, tool_errors, error.',
			'- insights_questions: Inbox questions. id, thread_id, title, asker, asked_at, name (its first line), outcome (open, answered, withdrawn, dismissed), closed_at, closed_by, wait_ms.',
			'- arbe_messages: id, thread_id, at, author, kind, body (full text). An insights_questions id is its message id.',
			'- insights_tool_calls: id, thread_id, conversation_id, at, tool, error, ms, model, runner.',
			'- insights_days: day, said, threads_made, runs, failed_runs, model_calls, tool_calls, tool_errors, cost, questions.',
			'Use sql: "schema" for the readable tables and their exact columns. Underneath are the arbe_ tables (threads, messages, runs, turns, spend, tool_calls, schedules, agents, bots). The arbe_steps view lists every step that happened, by kind. Cost is list price in dollars, not what a subscription bills. Older houses have messages and spend from before they recorded runs and steps.',
		].join('\n'),
		parameters: obj({
			sql: str({
				description: 'One select, or `schema` for every view and table with its columns',
			}),
			limit: opt(num({ description: `At most this many rows, ${ROWS} at most` })),
		}),
		structuredOutputSchema: obj({
			columns: arr(str()),
			rows: arr(arr(nullable(union([str(), num()])))),
			more: bool(),
		}),
		replay: 'safe',
		execute: async ({ sql, limit }) => {
			const answer = await query(sql, limit)
			const { rows } = answer
			const more = answer.more ? '\n(more rows; narrow it)' : ''
			const body = rows.length
				? rows.map((row) => row.map(cell).join('\t')).join('\n') + more
				: '(no rows)'
			return {
				output: [{ type: 'text', text: `${answer.columns.join('\t')}\n${body}` }],
				structuredOutput: answer,
			}
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.insights', tools: [insightsTool] }),
		serve,
	}
}
