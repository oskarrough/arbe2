/**
 * The house answers questions about itself: how long threads take, where they waited, what failed, what it cost, how
 * many tool calls a thread made. Off by default; MODULES=+house turns it on.
 *
 * It adds nothing to the store. It reads the read model's `arbe_` tables (server/read.js), the house as SQL, through
 * a few `house_` views that name what people ask about: threads with their start, reports and end, runs with their
 * wait, model, cost and outcome, Inbox questions with how long they waited, tool calls, and days. Agents ask with the
 * `house` tool; `GET /api/house?sql=<select>` answers `{columns, rows, more}` the same way, at most 200 rows, and
 * `GET /api/house` lists the views and tables with their columns.
 *
 * A query runs in a process of its own, on a read-only connection, and sees only `arbe_` tables and `house_` views,
 * never Pi's records, which hold whole transcripts and the runners' keys. It sees every thread, as search does. One
 * that runs past five seconds is killed with its process, which starts again for the next, so a slow query costs the
 * house nothing but a core for those seconds; SQLite can't be stopped mid-statement from another thread.
 */
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { spawn } from 'node:child_process'

export const on = false

const ROWS = 200
const SECONDS = 5
/** Queries waiting their turn at most, beyond the one running */
const QUEUE = 4
/** A cell's length at most, so a long message can't swell the answer */
const CELL = 2000
/** What a query may read: arbe's tables, none of Pi's or the search index, and the views */
const TABLES = [
	...[
		'threads',
		'bots',
		'agents',
		'messages',
		'asks',
		'replies',
		'reads',
		'turns',
		'runs',
		'run_messages',
		'spend',
	]
		.concat(['tool_calls', 'trail', 'schedules', 'projection'])
		.map((name) => `arbe_${name}`),
	...['run_calls', 'runs', 'threads', 'questions', 'tool_calls', 'days'].map(
		(name) => `house_${name}`,
	),
]

/** The views, each a question people ask, over the read model's tables. Times are ISO text in UTC, durations ms */
const VIEWS = String.raw`
create temp view house_runs as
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
from (select *, (select min(n.first_entry_id) from arbe_runs n where n.conversation_id = arbe_runs.conversation_id
		and n.first_entry_id > arbe_runs.first_entry_id) as next_entry_id from arbe_runs) r
join arbe_threads t on t.id = r.thread_id
left join arbe_agents a on a.conversation_id = r.conversation_id
left join (select rm.run_id, min(m.at) as at from arbe_run_messages rm join arbe_messages m on m.id = rm.message_id group by 1) asked
	on asked.run_id = r.id
left join house_run_calls calls on calls.run_id = r.id;

create temp view house_threads as
select t.id, t.title, t.parent_id, b.name as bot, t.archived,
	coalesce((select min(at) from arbe_messages where thread_id = t.id), t.created_at) as started_at,
	(select max(at) from arbe_messages where thread_id = t.id) as last_at,
	(select min(at) from arbe_messages where thread_id = t.parent_id and from_thread_id = t.id) as first_report_at,
	(select max(at) from arbe_messages where thread_id = t.parent_id and from_thread_id = t.id) as last_report_at,
	(select at from arbe_trail where thread_id = t.id and kind = 'archived' order by id desc limit 1) as archived_at,
	(select count(*) from arbe_runs where thread_id = t.id) as runs,
	(select count(*) from arbe_runs where thread_id = t.id and status = 'failed') as failed_runs,
	(select count(*) from arbe_runs where thread_id = t.id and status in ('waiting', 'running')) as live_runs,
	(select count(*) from house_questions where thread_id = t.id and outcome = 'open') as open_questions,
	(select coalesce(sum(calls), 0) from arbe_spend where thread_id = t.id) as model_calls,
	(select count(*) from arbe_tool_calls where thread_id = t.id) as tool_calls,
	(select count(*) from arbe_tool_calls where thread_id = t.id and error) as tool_errors,
	(select round(coalesce(sum(cost), 0), 4) from arbe_spend where thread_id = t.id) as cost,
	(select coalesce(sum(input + output + cache_read + cache_write), 0) from arbe_spend where thread_id = t.id) as tokens
from arbe_threads t left join arbe_bots b on b.home_id = t.id;

create temp view house_questions as
with questions as (
select q.id, q.thread_id, t.title, q.author as asker, q.at as asked_at,
	case when ltrim(q.body, '*# ') like 'Do:%' then 'Do' when ltrim(q.body, '*# ') like 'Choose:%' then 'Choose'
		when ltrim(q.body, '*# ') like 'Approve:%' then 'Approve' else 'other' end as kind,
	trim(substr(ltrim(q.body, '*# '), 1, instr(ltrim(q.body, '*# ') || char(10), char(10)) - 1), '* ') as name,
	case when d.value is not null then 'dismissed' when a.kind = 'withdrew' then 'withdrawn'
		when a.kind = 'said' then 'answered' else 'open' end as outcome,
	case when d.value is not null then s.at else a.at end as closed_at,
	case when d.value is not null then s.data ->> '$.by' else a.author end as closed_by
from arbe_messages q join arbe_threads t on t.id = q.thread_id
left join json_each(t.dismissed) d on d.value = q.id
left join arbe_messages a on a.id = (select min(r.message_id) from arbe_replies r join arbe_messages m on m.id = r.message_id
	where r.to_id = q.id and m.thread_id = q.thread_id and m.kind in ('said', 'withdrew'))
left join arbe_trail s on s.id = (select min(id) from arbe_trail where message_id = q.id and thread_id = q.thread_id and kind = 'question-dismissed')
where q.kind = 'question')
select *, cast((julianday(case when outcome = 'open' then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') else closed_at end)
	- julianday(asked_at)) * 86400000 as integer) as wait_ms from questions;

create temp view house_tool_calls as
select c.entry_id as id, c.thread_id, c.conversation_id, c.at, c.tool, c.error, c.ms, s.model, s.runner
from arbe_tool_calls c left join arbe_spend s on s.entry_id = c.call_id;

create temp view house_days as
with days as (select distinct substr(at, 1, 10) as day from arbe_messages where at is not null)
select day,
	(select count(*) from arbe_messages where kind = 'said' and at >= day and at < date(day, '+1 day')) as said,
	(select count(*) from arbe_threads where created_at >= day and created_at < date(day, '+1 day')) as threads_made,
	(select count(*) from arbe_runs where started_at >= day and started_at < date(day, '+1 day')) as runs,
	(select count(*) from arbe_runs where status = 'failed' and started_at >= day and started_at < date(day, '+1 day')) as failed_runs,
	(select coalesce(sum(calls), 0) from arbe_spend where at >= day and at < date(day, '+1 day')) as model_calls,
	(select count(*) from arbe_tool_calls where at >= day and at < date(day, '+1 day')) as tool_calls,
	(select count(*) from arbe_tool_calls where error and at >= day and at < date(day, '+1 day')) as tool_errors,
	(select round(coalesce(sum(cost), 0), 2) from arbe_spend where at >= day and at < date(day, '+1 day')) as cost,
	(select count(*) from arbe_messages where kind = 'question' and at >= day and at < date(day, '+1 day')) as questions
from days order by day;
`

/** Each run's model calls: the agent's calls from where the run starts in its conversation to where the next begins */
const RUN_CALLS = String.raw`
create temp view house_run_calls as
select r.id as run_id, count(s.entry_id) as n, sum(s.ms) as ms, round(sum(s.cost), 4) as cost,
	sum(s.input + s.output + s.cache_read + s.cache_write) as tokens, max(s.model) as model, max(s.runner) as runner
from (select id, conversation_id, first_entry_id, (select min(n.first_entry_id) from arbe_runs n
		where n.conversation_id = arbe_runs.conversation_id and n.first_entry_id > arbe_runs.first_entry_id) as next_entry_id
	from arbe_runs) r
join arbe_spend s on s.conversation_id = r.conversation_id and s.entry_id >= r.first_entry_id
	and s.entry_id < coalesce(r.next_entry_id, 1e18)
group by r.id;
`

/** The process a query runs in: the views made once, then read-only, each statement allowed only what reading needs */
const CHILD = String.raw`
const { DatabaseSync, constants: c } = require('node:sqlite')
const [file, views, rows] = JSON.parse(process.argv[1])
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
process.on('message', ({ id, sql }) => {
	try {
		const statement = db.prepare(sql)
		const columns = statement.columns().map((column) => column.name)
		const found = []
		for (const row of statement.iterate()) {
			if (found.length === rows) return process.send({ id, columns, rows: found, more: true })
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

export function server(core) {
	let child
	let asked = 0
	/** Each query waiting on an answer, with the process it was sent to */
	const pending = new Map()
	const start = () => {
		const made = spawn(
			process.execPath,
			['-e', CHILD, JSON.stringify([core.file, RUN_CALLS + VIEWS, ROWS])],
			{
				stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
			},
		)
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
					waiting.resolve({ error: 'stopped with a slow query before it; ask again' })
				}
		})
		made.unref()
		made.channel?.unref()
		return made
	}

	/** One query's `{columns, rows, more}`; one past its time is killed with its process */
	async function query(sql) {
		if (typeof sql !== 'string' || !sql.trim())
			throw Object.assign(new Error('Give a select'), { status: 400 })
		if (pending.size > QUEUE)
			throw Object.assign(
				new Error('The house is busy with other questions; ask again in a moment'),
				{
					status: 503,
				},
			)
		await core.caughtUp(() => true)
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
			asking.send({ id, sql })
		})
		if (answer.error) throw Object.assign(new Error(answer.error), { status: 400 })
		return answer
	}

	const schema = () =>
		query(
			`select m.name, group_concat(p.name, ', ') as columns from sqlite_temp_master m, pragma_table_info(m.name) p
			where m.type = 'view' and m.name like 'house_%' group by m.name
			union all select m.name, group_concat(p.name, ', ') from sqlite_master m, pragma_table_info(m.name) p
			where m.type = 'table' and m.name in (${TABLES.map((name) => `'${name}'`).join(', ')}) group by m.name`,
		).catch(() => ({ rows: [] }))

	async function serve(threadId, params, body) {
		if (threadId !== undefined || body !== undefined)
			throw new Error('Ask with GET /api/house?sql=<select>')
		return params.has('sql') ? query(params.get('sql')) : { views: (await schema()).rows }
	}

	const cell = (value) => {
		const text = value === null || value === undefined ? '' : String(value)
		return (text.length > 160 ? `${text.slice(0, 160)}…` : text).replace(/\s+/g, ' ')
	}

	const houseTool = defineTool({
		name: 'house',
		description: [
			'Ask the house about itself in SQL (SQLite, read-only): how long threads took, where they waited, which runs failed, what they cost, how many tool calls a thread made. Answers up to 200 rows as tab-separated text. Times are ISO text in UTC, durations in ms. Views:',
			'- house_threads: id, title, parent_id, bot, archived, started_at, last_at, first_report_at and last_report_at (its messages reaching the thread that started it), archived_at, runs, failed_runs, live_runs, open_questions, model_calls, tool_calls, tool_errors, cost, tokens. A thread has no "done"; for one started from another, its last report is the nearest thing.',
			'- house_runs: one agent answering what it was handed. id, thread_id, title, status (waiting, running, answered, failed, stopped, silent), agent, model, runner, asked_at, started_at, ended_at, queued_ms, ms, model_calls, model_ms, cost, tokens, tool_calls, tool_errors, error.',
			'- house_questions: Inbox questions. id, thread_id, title, asker, asked_at, kind (Do, Choose, Approve, other), name, outcome (open, answered, withdrawn, dismissed), closed_at, closed_by, wait_ms.',
			'- house_tool_calls: id, thread_id, conversation_id, at, tool, error, ms, model, runner.',
			'- house_days: day, said, threads_made, runs, failed_runs, model_calls, tool_calls, tool_errors, cost, questions.',
			'Underneath are the arbe_ tables (threads, messages, runs, turns, spend, tool_calls, trail, schedules, agents, bots); arbe_trail is every step that happened, by kind. Cost is list price in dollars, not what a subscription bills. A house older than its trail has messages and spend from before it, but no runs or steps.',
		].join('\n'),
		parameters: obj({
			sql: str({
				description: 'One select, or `schema` for every view and table with its columns',
			}),
			limit: opt(num({ description: `At most this many rows, ${ROWS} at most` })),
		}),
		replay: 'safe',
		execute: async ({ sql, limit }) => {
			const answer =
				sql.trim() === 'schema'
					? await schema().then(({ rows }) => ({ columns: ['name', 'columns'], rows, more: false }))
					: await query(sql)
			const rows = answer.rows.slice(0, Math.min(Math.max(1, limit ?? ROWS), ROWS))
			const text = [answer.columns.join('\t'), ...rows.map((row) => row.map(cell).join('\t'))].join(
				'\n',
			)
			const more = answer.more || rows.length < answer.rows.length ? '\n(more rows; narrow it)' : ''
			return {
				output: [
					{
						type: 'text',
						text: rows.length ? text + more : `${answer.columns.join('\t')}\n(no rows)`,
					},
				],
			}
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.house', tools: [houseTool] }),
		serve,
	}
}
