/**
 * The house as plain SQL tables, in arbe's database beside the records Pi Durable keeps there: `arbe_threads`,
 * `arbe_messages`, `arbe_runs`, `arbe_turns`, `arbe_model_calls`, `arbe_spend_buckets`, `arbe_tool_calls`, `arbe_trail`,
 * `arbe_schedules`, `arbe_bots` and their links, to read with `sqlite3`, and the threads list reads them too.
 *
 * Pi's records stay the truth. The `arbe_` tables are worked out from them and nothing but this file writes them, so
 * they can be dropped at any time. A start keeps them when they're true as of Pi's last commit, as a clean stop leaves
 * them, catches them up from the records written since when Pi moved ahead (as after a crash or reboot), and otherwise
 * makes them again from Pi's records as one transaction sees them (about six seconds for 90,000 entries, in the
 * background). From then each commit Pi stores is applied whole, in one transaction that also moves
 * `arbe_projection.seq`. A commit that fails to apply, or one that doesn't follow the last, marks them `broken` and
 * they're made again. Ids are Pi's own, times ISO text in UTC.
 *
 * One writer at a time is SQLite's rule, and Pi's commits are the ones that matter. So the tables are written by a
 * worker thread on a connection of its own, which waits its turn, never holds the server's thread, and writes seldom
 * and briefly: the commits of each twentieth of a second together, or five milliseconds' worth and then five of
 * leaving the database alone while the tables are being made. Pi's migrations
 * look only at their own version row and never at a table they don't know; the `arbe_` prefix keeps a table Pi adds
 * later from meeting one of ours.
 *
 * The tables are current views: what the house is now, not what it was. A thread's or a bot's past is in its trail,
 * which keeps a step for each change. Messages, asks, replies, trail steps, agents' spend, tool calls and the search index come
 * from Pi's entries alone; the rest mirror its documents and task records.
 *
 * `GET /api/read` answers `{file, state, seq, version, rows}`. `POST /api/read {rebuild: true}` drops the tables and
 * makes them again now. `GET /api/read?check` compares them with Pi's records, both as one transaction sees them:
 * `{seq, differences: [{check, table, id, differs}]}`, none when they agree. `rebuild` is the tables against ones
 * made afresh, every column of every row; `pi` is their facts and links against Pi's records, in SQL that shares
 * nothing with the code that wrote them. The check also runs a minute after start and once a day, and logs only
 * differences and failures.
 */
import { fork } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads'
import { byAgent } from '../client/reply.js'
import { stepText } from '../lib/events.js'

/** The projector's logic: raise it with any change to what a row holds, so `projection.version` names what wrote the file */
const LOGIC = 8
/** The one version of Pi's tables this reads */
const PI_SCHEMA = 3
const DAY = 86_400_000

const SCHEMA = `
create table arbe_projection (
	one            integer primary key check (one = 1),
	version        text    not null,           -- this schema and the projector's logic, hashed
	seq            integer not null,           -- Pi's commit this file is true as of
	last_id        integer not null,           -- Pi's newest record id as of seq, for incremental catch-up
	state          text    not null,           -- 'current', or 'broken: why' until it's made again
	built_at       text    not null
) strict;

create table arbe_threads (
	id             integer primary key,        -- Pi's conversation id
	title          text    not null,
	parent_id      integer references arbe_threads (id),
	forked_from_id integer references arbe_threads (id),
	forked_at_id   integer,                    -- the last entry of forked_from_id it shares
	created_at     text,
	archived       integer not null check (archived in (0, 1)),
	mentions_only  integer not null check (mentions_only in (0, 1)),
	hands_off      integer not null check (hands_off in (0, 1)),
	trail_id       integer                     -- Pi's conversation holding its trail
) strict;

-- What each thread shows of whose messages: itself whole, and each thread it was forked from, directly or not, up to
-- the last entry it shares. A message m shows in thread t where t has a row (t, m.thread_id) with m.id <= until_id
create table arbe_ancestry (
	thread_id      integer not null references arbe_threads (id),
	ancestor_id    integer not null references arbe_threads (id),   -- the thread itself included
	until_id       integer,                    -- the last entry of ancestor_id it shows; null for the thread itself
	primary key (thread_id, ancestor_id)
) strict, without rowid;
create index arbe_ancestry_by_ancestor on arbe_ancestry (ancestor_id, until_id);

-- A bot is its home thread; its name is a label that can change
create table arbe_bots (
	home_id        integer primary key references arbe_threads (id),
	name           text    not null unique,
	model          text,
	thinking       text,
	runner         text,
	folder         text,
	instructions   text    not null
) strict;

-- A thread's one agent (key 'agent') and each bot in it, by its home thread's id
create table arbe_agents (
	conversation_id integer primary key,       -- Pi's conversation: what this agent has read, its tool calls, its answers
	thread_id      integer not null references arbe_threads (id),
	key            text    not null,           -- 'agent', a bot's home id, or the name of a bot forgotten before bots had ids
	runner         text,                       -- where it runs now; none for a model off any runner
	model          text,                       -- none when its pi.agent document sets none; a fork's is a copy of its source's as of the fork
	thinking       text,
	folder         text,                       -- the whole path, on its runner's machine
	unique (thread_id, key)
) strict;

create table arbe_messages (
	id             integer primary key,        -- Pi's entry id; a thread's messages in id order are in the order written
	thread_id      integer not null references arbe_threads (id),
	at             text,                       -- null where Pi holds no time, as for messages before 2026-11-19
	author         text    not null,
	kind           text    not null check (kind in ('said', 'answer', 'error', 'question', 'withdrew', 'posted', 'scheduled', 'stopped')),
	body           text    not null,           -- empty once withdrawn, unless a fork still shows it
	writer         integer not null,           -- counts among the thread's writers, even when stopping it
	images         integer not null,           -- how many; the bytes stay in Pi
	from_thread_id integer references arbe_threads (id),   -- the thread that posted it here
	run_id         integer references arbe_runs (id),      -- the run that wrote it, for an answer or error
	schedule_id    integer references arbe_schedules (id), -- the scheduled task that posted it
	picked         text,                       -- the director's reason, once it picked
	withdrawn      integer not null default 0 check (withdrawn in (0, 1)),
	shown_in_id    integer references arbe_threads (id)    -- once withdrawn, the fork that still shows it, where search finds it
) strict;

-- Whom a message asks, as it says: the thread's agent as model@runner, a bot by its home's id, or before bots had ids, its name
create table arbe_asks (
	message_id     integer not null references arbe_messages (id),
	agent          text    not null,
	primary key (message_id, agent)
) strict, without rowid;

-- The messages a message answers, or for a withdrawal, the question it takes back
create table arbe_replies (
	message_id     integer not null references arbe_messages (id),
	to_id          integer not null references arbe_messages (id),
	primary key (message_id, to_id)
) strict, without rowid;

-- Dismissals belong to the thread that shows the question, not necessarily the one that asked it.
create table arbe_dismissed (
	thread_id      integer not null references arbe_threads (id),
	message_id     integer not null references arbe_messages (id),
	primary key (thread_id, message_id)
) strict, without rowid;

-- The newest message each person has read in each thread
create table arbe_reads (
	thread_id      integer not null references arbe_threads (id),
	person         text    not null,
	message_id     integer not null,
	primary key (thread_id, person)
) strict, without rowid;

-- A turn: one stretch of an agent working, from the messages it takes to its last word. Pi's pi.generation task.
create table arbe_turns (
	id             integer primary key,
	thread_id      integer not null references arbe_threads (id),
	conversation_id integer not null,
	status         text    not null check (status in ('running', 'completed', 'failed', 'stopped')),
	started_at     text,
	ended_at       text,
	provider       text,                       -- what it ran as, from its first model call
	model          text,
	runner         text
) strict;

-- A run: messages handed to an agent, and what came of it. Several runs can share a turn, when one takes more
-- messages while it works. Pi's arbe.deliver task.
create table arbe_runs (
	id             integer primary key,
	thread_id      integer not null references arbe_threads (id),
	conversation_id integer not null,
	status         text    not null check (status in ('waiting', 'running', 'answered', 'failed', 'stopped', 'silent')),
	started_at     text,
	ended_at       text,
	turn_id        integer references arbe_turns (id),     -- the turn that answered it; none where Pi can't say
	answer_id      integer references arbe_messages (id),
	error          text,
	admit_id       integer,                    -- Pi's arbe.admit task, which hands it its messages
	submission_id  integer,                    -- Pi's submission: the input the agent took
	first_entry_id integer                     -- where it starts in the agent's conversation
) strict;
create index arbe_runs_by_admit on arbe_runs (admit_id);
create index arbe_runs_by_submission on arbe_runs (submission_id);

-- The messages a run took
create table arbe_run_messages (
	run_id         integer not null references arbe_runs (id),
	message_id     integer not null references arbe_messages (id),
	primary key (run_id, message_id)
) strict, without rowid;

-- One agent model call per pi.assistant entry
create table arbe_model_calls (
	entry_id       integer primary key,
	thread_id      integer not null references arbe_threads (id),
	conversation_id integer not null,
	turn_id        integer references arbe_turns (id),
	at             text    not null,
	runner         text    not null,
	provider       text    not null,
	model          text    not null,
	input          real    not null,
	output         real    not null,
	cache_read     real    not null,
	cache_write    real    not null,
	cost           real    not null,
	from_provider  integer not null check (from_provider in (0, 1)),  -- the provider reported the cost itself
	ms             integer,
	stop           text                        -- why it stopped: 'toolUse', 'stop', 'length', 'error', 'aborted'
) strict;
create index arbe_model_calls_by_conversation on arbe_model_calls (conversation_id);

-- A module's hour of calls, or a compaction's share of its conversation's totals for a model
create table arbe_spend_buckets (
	thread_id      integer not null references arbe_threads (id),
	bucket         text    not null,
	conversation_id integer,                   -- the agent's for compaction; none for a module
	at             text    not null,
	purpose        text    not null,
	runner         text    not null,
	provider       text    not null,
	model          text    not null,
	calls          integer not null,
	input          real    not null,
	output         real    not null,
	cache_read     real    not null,
	cache_write    real    not null,
	cost           real    not null,
	from_provider  integer not null check (from_provider in (0, 1)),
	primary key (thread_id, bucket)
) strict, without rowid;

create view arbe_spend as
select entry_id, thread_id, conversation_id, turn_id, at, 'agent' as purpose, runner, provider, model, 1 as calls,
	input, output, cache_read, cache_write, cost, from_provider, ms, stop from arbe_model_calls
union all
select null, thread_id, conversation_id, null, at, purpose, runner, provider, model, calls,
	input, output, cache_read, cache_write, cost, from_provider, null, null from arbe_spend_buckets;

-- One row per tool call an agent made: Pi's pi.tool-result entry, under the turn of the model call that asked for it,
-- taken to be its conversation's newest model call before it, as Pi writes a call's results right after it
create table arbe_tool_calls (
	entry_id       integer primary key,
	thread_id      integer not null references arbe_threads (id),
	conversation_id integer not null,
	turn_id        integer references arbe_turns (id),
	call_id        integer,                    -- the model call that asked for it: arbe_model_calls' entry_id
	at             text    not null,
	tool           text    not null,
	error          integer not null check (error in (0, 1)),
	ms             integer
) strict;

-- What happened in a thread, one step a row
create table arbe_trail (
	id             integer primary key,        -- Pi's entry id
	thread_id      integer not null references arbe_threads (id),
	message_id     integer,                    -- the message the step is about
	run_id         integer,                    -- the run it's a step of
	at             text    not null,
	kind           text    not null,
	agent          text,
	text           text    not null,           -- the step as a sentence
	data           text    not null check (json_valid(data))   -- the rest of what it recorded
) strict;

create table arbe_schedules (
	id             integer primary key,        -- Pi's arbe.scheduled-task id
	thread_id      integer not null references arbe_threads (id),
	set_by         text    not null,
	instructions   text    not null,
	schedule       text    not null check (json_valid(schedule)),
	after_thread_id integer references arbe_threads (id),
	status         text    not null check (status in ('waiting', 'paused', 'ended', 'cancelled')),
	next_run_at    text,
	set_at         text,
	ended_at       text
) strict;

-- A question's withdrawal is part of the question on screen, never a search result of its own.
create view arbe_searchable as select id, body from arbe_messages where kind != 'withdrew';
create virtual table arbe_messages_fts using fts5 (
	body, content = 'arbe_searchable', content_rowid = 'id', tokenize = 'porter unicode61 remove_diacritics 2'
);

-- Every message as seen from each thread that shows it, without copying the inherited rows into a fork
create view arbe_thread_messages as
select ancestry.thread_id as shown_in_thread_id, messages.*
from arbe_ancestry ancestry join arbe_messages messages on messages.thread_id = ancestry.ancestor_id
	and messages.id <= coalesce(ancestry.until_id, 9223372036854775807);

-- Each thread a person wrote in whose newest answer or error they haven't read
create view arbe_unread as
select wrote.person, arbe_threads.id as thread_id, arbe_threads.title, newest.id as message_id, newest.kind = 'error' as failed
from arbe_threads
join (select distinct shown_in_thread_id as thread_id, author as person from arbe_thread_messages where kind = 'said') wrote on wrote.thread_id = arbe_threads.id
left join arbe_reads on arbe_reads.thread_id = arbe_threads.id and arbe_reads.person = wrote.person
join arbe_messages newest on newest.id = (
	select max(id) from arbe_thread_messages where shown_in_thread_id = arbe_threads.id and kind in ('answer', 'error'))
where not arbe_threads.archived and newest.id > coalesce(arbe_reads.message_id, 0);
`

/** Only indexes the projector itself needs are made before the rows go in. */
const INDEXES = `
create index arbe_threads_by_parent on arbe_threads (parent_id);
create index arbe_messages_by_thread on arbe_messages (thread_id, id);
create index arbe_messages_by_kind on arbe_messages (thread_id, kind, id, author);
create index arbe_messages_by_run on arbe_messages (run_id) where run_id is not null;
create index arbe_messages_writers on arbe_messages (thread_id, id, author, kind) where writer;
create index arbe_messages_questions on arbe_messages (thread_id, id) where kind = 'question';
create index arbe_replies_by_to on arbe_replies (to_id);
create index arbe_turns_by_conversation on arbe_turns (conversation_id, id);
create index arbe_turns_by_status on arbe_turns (status) where status = 'running' or status = 'failed' or status = 'stopped';
create index arbe_runs_by_thread on arbe_runs (thread_id, id);
create index arbe_runs_by_conversation on arbe_runs (conversation_id, first_entry_id);
create index arbe_runs_by_status on arbe_runs (status, id);
create index arbe_runs_empty on arbe_runs (status) where submission_id is null and answer_id is null and error is null;
create index arbe_runs_by_turn on arbe_runs (turn_id);
create index arbe_run_messages_by_message on arbe_run_messages (message_id);
create index arbe_tool_calls_by_thread on arbe_tool_calls (thread_id, entry_id);
create index arbe_tool_calls_by_conversation on arbe_tool_calls (conversation_id, entry_id);
create index arbe_model_calls_by_thread on arbe_model_calls (thread_id, at);
create index arbe_model_calls_by_at on arbe_model_calls (at);
create index arbe_model_calls_by_turn on arbe_model_calls (turn_id) where turn_id is not null;
create index arbe_trail_by_thread on arbe_trail (thread_id, id);
create index arbe_trail_by_message on arbe_trail (message_id, id) where message_id is not null;
create index arbe_trail_by_run on arbe_trail (run_id) where run_id is not null;
create index arbe_schedules_by_thread on arbe_schedules (thread_id);
create index arbe_schedules_by_next on arbe_schedules (next_run_at) where next_run_at is not null;
`
const SEARCH_TRIGGERS = `
create trigger arbe_messages_fts_in after insert on arbe_messages when new.kind != 'withdrew' begin
	insert into arbe_messages_fts (rowid, body) values (new.id, new.body);
end;
create trigger arbe_messages_fts_out after delete on arbe_messages when old.kind != 'withdrew' begin
	insert into arbe_messages_fts (arbe_messages_fts, rowid, body) values ('delete', old.id, old.body);
end;
create trigger arbe_messages_fts_body after update of body on arbe_messages when old.kind != 'withdrew' begin
	insert into arbe_messages_fts (arbe_messages_fts, rowid, body) values ('delete', old.id, old.body);
	insert into arbe_messages_fts (rowid, body) values (new.id, new.body);
end;
`

const TABLES = {
	threads: 'id',
	ancestry: 'thread_id, ancestor_id',
	bots: 'home_id',
	agents: 'conversation_id',
	messages: 'id',
	asks: 'message_id, agent',
	replies: 'message_id, to_id',
	dismissed: 'thread_id, message_id',
	reads: 'thread_id, person',
	turns: 'id',
	runs: 'id',
	run_messages: 'run_id, message_id',
	model_calls: 'entry_id',
	spend_buckets: 'thread_id, bucket',
	tool_calls: 'entry_id',
	trail: 'id',
	schedules: 'id',
}
const version = createHash('sha256')
	.update(`${LOGIC}\n${SCHEMA}${INDEXES}${SEARCH_TRIGGERS}`)
	.digest('hex')
	.slice(0, 12)
/** Null where Pi has no time yet, as for a task it hasn't started */
const iso = (ms) => (ms === undefined || ms === null ? null : new Date(ms).toISOString())
/** Kinds as an SQL list, for `kind in (…)`: Pi 1.8 stores them as plain text */
const sqlList = (kinds) => kinds.map((kind) => `'${kind}'`).join(', ')

const MESSAGE = 'arbe.message'
const ROUTE = 'arbe.route'
const WITHDRAWAL = 'arbe.withdrawal'
const TRAIL = 'arbe.trail'
const ASSISTANT = 'pi.assistant'
const TOOL_RESULT = 'pi.tool-result'
const THREAD = 'arbe.thread'
const BOTS = 'arbe.bots'
const AGENT = 'pi.agent'
const USAGE = 'arbe.usage'
const PI_USAGE = 'pi.usage'
const COMPACTION = 'pi.compaction'
const DELIVER = 'arbe.deliver'
const ADMIT = 'arbe.admit'
const GENERATION = 'pi.generation'
const SCHEDULED = 'arbe.scheduled-task'
/** What's read whole of the entries and tasks the projector takes; of a model call, a tool result and a turn, only
 * what it keeps, since the rest is megabytes and these cross to another thread */
const WHOLE_ENTRIES = [MESSAGE, ROUTE, WITHDRAWAL, TRAIL]
const WHOLE_TASKS = [DELIVER, ADMIT, SCHEDULED]
const KEPT_OF_MODEL = {
	[ASSISTANT]: [
		'role',
		'usage',
		'provider',
		'model',
		'runner',
		'timestamp',
		'durationMs',
		'stopReason',
	],
	[COMPACTION]: ['timestamp'],
	[TOOL_RESULT]: ['role', 'toolName', 'isError', 'durationMs', 'timestamp'],
}
const turnState = (status, outcome) =>
	status === 'terminal' ? { status, outcome: { status: outcome } } : { status }

/** A message's kind, from what its entry alone says */
const kindOf = (data) =>
	data.error
		? 'error'
		: data.answer
			? 'answer'
			: data.waitingOnPerson
				? 'question'
				: data.withdraws !== undefined
					? 'withdrew'
					: data.scheduledTask
						? 'scheduled'
						: data.stopped
							? 'stopped'
							: byAgent(data)
								? 'posted'
								: 'said'

/** Our own connection to the database: it waits its turn behind Pi's commits, and never checks a foreign key on a
 * write; the check holds the rows to them */
function open(file) {
	const db = new DatabaseSync(file)
	db.exec(`pragma busy_timeout = ${BUSY}; pragma synchronous = normal; pragma foreign_keys = off`)
	return db
}

/** Takes the read model's tables out of `db`, if it has them: a transaction a table, the one that says they're
 * current first, so none of it holds Pi's commits up for long */
function dropFrom(db) {
	db.exec('drop table if exists arbe_projection')
	// Before the split, arbe_spend itself was a table.
	const spend = db.prepare("select type from sqlite_schema where name = 'arbe_spend'").get()
	if (spend) db.exec(spend.type === 'table' ? 'drop table arbe_spend' : 'drop view arbe_spend')
	db.exec(
		'drop view if exists arbe_unread; drop view if exists arbe_thread_messages; drop view if exists arbe_searchable',
	)
	for (const table of ['messages_fts', ...Object.keys(TABLES)])
		db.exec(`drop table if exists arbe_${table}`)
}

/**
 * Writes Pi's records into `db`'s tables: one function per kind of record, each an upsert by Pi's id. `apply` takes
 * one commit's records, or a whole snapshot's, in the order they depend on each other, whatever order they came in.
 */
function projector(db) {
	const prepared = new Map()
	const statement = (sql) => {
		let found = prepared.get(sql)
		if (!found) prepared.set(sql, (found = db.prepare(sql)))
		return found
	}
	const run = (sql, ...params) => statement(sql).run(...params)
	const get = (sql, ...params) => statement(sql).get(...params)
	const all = (sql, ...params) => statement(sql).all(...params)
	/** Each of Pi's conversations: the thread that owns it, and where it was forked from */
	const conversations = new Map()
	const threadOf = (conversation) =>
		conversations.get(conversation)?.owner?.conversationId ?? conversation
	/** Each agent's runner, model, thinking and folder, as its pi.agent document has them, whether or not a thread lists it yet */
	const settings = new Map()

	function thread(id, doc) {
		const tools = doc.tools ?? []
		const forked = conversations.get(id)?.parent
		run(
			`insert into arbe_threads (id, title, parent_id, forked_from_id, forked_at_id, created_at, archived, mentions_only, hands_off, trail_id)
			values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			on conflict (id) do update set title = excluded.title, parent_id = excluded.parent_id,
				created_at = excluded.created_at, archived = excluded.archived, mentions_only = excluded.mentions_only,
				hands_off = excluded.hands_off, trail_id = excluded.trail_id
			where (title, parent_id, created_at, archived, mentions_only, hands_off, trail_id) is not (excluded.title,
				excluded.parent_id, excluded.created_at, excluded.archived, excluded.mentions_only, excluded.hands_off, excluded.trail_id)`,
			id,
			doc.title ?? '',
			doc.parent ?? null,
			forked?.conversationId ?? null,
			forked?.at ?? null,
			doc.createdAt || null,
			doc.hidden ? 1 : 0,
			doc.mentionsOnly ? 1 : 0,
			['-write', '-edit', '-bash'].every((tool) => tools.includes(tool)) ? 1 : 0,
			doc.trail ?? null,
		)
		// A fork never moves, so its rows are written once, from its parent's, which an older thread has already
		run(
			'insert or ignore into arbe_ancestry (thread_id, ancestor_id, until_id) values (?, ?, null)',
			id,
			id,
		)
		if (forked) {
			const { changes } = run(
				`insert or ignore into arbe_ancestry (thread_id, ancestor_id, until_id)
				select ?, ancestor_id, min(ifnull(until_id, ?), ?) from arbe_ancestry where thread_id = ?`,
				id,
				forked.at,
				forked.at,
				forked.conversationId,
			)
			if (changes) restoreInFork(id)
		}
		// Dismissals, including those inherited at a fork, are permanent.
		for (const message of doc.dismissed ?? [])
			run('insert or ignore into arbe_dismissed (thread_id, message_id) values (?, ?)', id, message)
		// Every post changes the thread's document, rarely its reads or agents: rows written again as they were still cost a page each
		const reads = Object.entries(doc.reads ?? {}).map(([person, message]) => [id, person, message])
		if (!same(all('select * from arbe_reads where thread_id = ?', id), reads)) {
			run('delete from arbe_reads where thread_id = ?', id)
			for (const read of reads)
				run('insert into arbe_reads (thread_id, person, message_id) values (?, ?, ?)', ...read)
		}
		const agents = Object.entries(doc.agents ?? {}).map(([key, agent]) => [
			agent.conversation,
			id,
			key,
			...(settings.get(agent.conversation) ?? [null, null, null, null]),
		])
		if (same(all('select * from arbe_agents where thread_id = ?', id), agents)) return
		run('delete from arbe_agents where thread_id = ?', id)
		for (const agent of agents)
			run(
				'insert into arbe_agents (conversation_id, thread_id, key, runner, model, thinking, folder) values (?, ?, ?, ?, ?, ?, ?)',
				...agent,
			)
	}
	/** Whether `rows` as read hold the same values as `wanted`, in any order */
	const same = (rows, wanted) => {
		const key = (values) => JSON.stringify(values)
		const have = new Set(rows.map((row) => key(Object.values(row))))
		return rows.length === wanted.length && wanted.every((values) => have.has(key(values)))
	}

	const settingsOf = (doc) => [
		doc?.model?.provider?.match(/^runner:(.+)$/)?.[1] ?? null,
		doc?.model?.modelId ?? null,
		doc?.thinkingLevel ?? null,
		doc?.cwd ?? null,
	]
	function agent(conversation, doc) {
		const row = settingsOf(doc)
		settings.set(conversation, row)
		run(
			'update arbe_agents set runner = ?, model = ?, thinking = ?, folder = ? where conversation_id = ?',
			...row,
			conversation,
		)
	}
	/** A fork's copy of a document carries no value: the one Pi stored for it, none once a retirement has swept it away */
	const copied = (id) => {
		const stored = get(
			'select content from document_revisions where document_id = ? order by seq desc limit 1',
			id,
		)
		return stored && JSON.parse(stored.content)
	}

	function bots(doc) {
		run('delete from arbe_bots')
		for (const [home, bot] of Object.entries(doc))
			if (!bot.forgotten)
				run(
					'insert into arbe_bots (home_id, name, model, thinking, runner, folder, instructions) values (?, ?, ?, ?, ?, ?, ?)',
					Number(home),
					bot.name,
					bot.to?.model ?? null,
					bot.to?.thinking ?? null,
					bot.to?.runner ?? null,
					bot.to?.dir ?? null,
					bot.instructions ?? '',
				)
	}

	function bucket(threadId, key, conversation, row) {
		run(
			`insert into arbe_spend_buckets (thread_id, bucket, conversation_id, at, purpose, runner, provider, model,
				calls, input, output, cache_read, cache_write, cost, from_provider) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			threadId,
			key,
			conversation,
			row.at,
			row.purpose,
			row.runner ?? '',
			row.provider ?? '',
			row.model ?? '',
			row.calls ?? 0,
			row.input ?? 0,
			row.output ?? 0,
			row.cacheRead ?? 0,
			row.cacheWrite ?? 0,
			row.cost ?? 0,
			row.reported ? 1 : 0,
		)
	}

	/** A thread's module calls, as its usage document has them now */
	function usage(threadId, doc) {
		run('delete from arbe_spend_buckets where thread_id = ? and conversation_id is null', threadId)
		for (const [key, row] of Object.entries(doc?.buckets ?? {}))
			bucket(threadId, key, null, { ...row, at: iso(row.at) })
	}

	// Pi may place a summary after the commit that paid for it. Keep the two facts separately.
	const totals = new Map()
	const times = new Map()
	function summary({ conversationId, model }) {
		if (!times.has(conversationId)) times.set(conversationId, [])
		times.get(conversationId).push(iso(model?.[0]?.timestamp))
	}

	/** Only what pi.usage holds beyond the conversation's own model calls is compaction. Pi doesn't keep a
	 * breakdown, so divide it equally over its summaries, or use the last call's time if none was placed. */
	function compactions(conversation) {
		const thread = threadOf(conversation)
		run(
			'delete from arbe_spend_buckets where thread_id = ? and conversation_id = ?',
			thread,
			conversation,
		)
		const models = totals.get(conversation)
		totals.delete(conversation)
		for (const [name, total] of Object.entries(models ?? {})) {
			const slash = name.indexOf('/')
			const provider = name.slice(0, slash)
			const model = name.slice(slash + 1)
			const calls = get(
				`select sum(input) as input, sum(output) as output, sum(cache_read) as cacheRead,
				sum(cache_write) as cacheWrite, sum(cost) as cost from arbe_model_calls
				where conversation_id = ? and provider = ? and model = ?`,
				conversation,
				provider,
				model,
			)
			const beyond = {
				input: (total.input ?? 0) - (calls.input ?? 0),
				output: (total.output ?? 0) - (calls.output ?? 0),
				cacheRead: (total.cacheRead ?? 0) - (calls.cacheRead ?? 0),
				cacheWrite: (total.cacheWrite ?? 0) - (calls.cacheWrite ?? 0),
				cost: (total.cost?.total ?? 0) - (calls.cost ?? 0),
			}
			// Older conversations can have calls from before Pi started keeping totals.
			if (
				!(beyond.cost > 1e-9 || beyond.output > 0) ||
				Object.values(beyond).some((value) => value < -1e-6)
			)
				continue
			// Only a conversation with a charge needs its totals again when a summary arrives later.
			totals.set(conversation, models)
			const stamps = times.get(conversation) ?? [null]
			const share = Object.fromEntries(
				Object.entries(beyond).map(([field, value]) => [field, value / stamps.length]),
			)
			for (const [index, stamp] of stamps.entries()) {
				const at =
					stamp ??
					get(
						'select at from arbe_model_calls where conversation_id = ? order by entry_id desc limit 1',
						conversation,
					)?.at ??
					iso(0)
				bucket(thread, `compaction|${conversation}|${name}|${index}`, conversation, {
					at,
					purpose: 'compaction',
					provider,
					model,
					calls: 1,
					...share,
					reported: total.cost?.totalFromProvider,
				})
			}
		}
	}

	function message({ id, conversationId, byTaskId, data }) {
		const kind = kindOf(data)
		const runId = (kind === 'answer' || kind === 'error') && byTaskId ? byTaskId : null
		const { changes } = run(
			`insert into arbe_messages (id, thread_id, at, author, kind, body, writer, images, from_thread_id, run_id, schedule_id, picked)
			values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing`,
			id,
			conversationId,
			data.createdAt ?? null,
			data.author ?? '',
			kind,
			data.body ?? '',
			byAgent(data) ? 0 : 1,
			data.images?.length ?? 0,
			data.from ?? null,
			runId,
			data.scheduledTask ?? null,
			data.picked ?? null,
		)
		// A message seen again changes nothing: its asks may since be the director's
		if (!changes) return
		for (const agent of data.to ?? [])
			run('insert or ignore into arbe_asks (message_id, agent) values (?, ?)', id, agent)
		for (const to of [
			...(data.re ?? []),
			...(data.withdraws === undefined ? [] : [data.withdraws]),
		])
			run('insert or ignore into arbe_replies (message_id, to_id) values (?, ?)', id, to)
		if (kind === 'answer') run('update arbe_runs set answer_id = ? where id = ?', id, runId)
		if (kind === 'error') run('update arbe_runs set error = ? where id = ?', data.body ?? '', runId)
		if (runId) settle(runId)
	}

	function route({ data }) {
		run('update arbe_messages set picked = ? where id = ?', data.picked ?? null, data.message)
		run('delete from arbe_asks where message_id = ?', data.message)
		for (const agent of data.to ?? [])
			run('insert or ignore into arbe_asks (message_id, agent) values (?, ?)', data.message, agent)
	}

	/** A new fork can show a message already taken out of search. Read its words back from Pi only if the fork
	 * stops before the first withdrawal. In a rebuild the threads come first, so withdrawal handles every fork. */
	function restoreInFork(threadId) {
		for (const message of all(
			`select messages.id, messages.thread_id, ancestry.until_id from arbe_ancestry ancestry
			join arbe_messages messages on messages.thread_id = ancestry.ancestor_id and messages.id <= ancestry.until_id
			where ancestry.thread_id = ? and messages.withdrawn and messages.shown_in_id is null`,
			threadId,
		))
			run(
				`update arbe_messages set shown_in_id = :fork,
					body = (select coalesce(record ->> '$.data.body', '') from entries where id = :id)
				where id = :id and :until_id < (select min(id) from entries where conversation_id = :thread_id and id > :id
					and record ->> '$.kind' = '${WITHDRAWAL}' and record ->> '$.data.message' = :id)`,
				{ ...message, fork: threadId },
			)
	}

	/** Keep the words only where a fork shares the message but not the withdrawal. Search links to the first one. */
	function withdrawal({ id, conversationId, data }) {
		const fork = get(
			`select thread_id as id from arbe_ancestry
			where ancestor_id = ? and until_id >= ? and until_id < ? order by thread_id limit 1`,
			conversationId,
			data.message,
			id,
		)
		run(
			`update arbe_messages set body = iif(?, body, ''), images = 0, withdrawn = 1, shown_in_id = ? where id = ? and not withdrawn`,
			fork ? 1 : 0,
			fork?.id ?? null,
			data.message,
		)
	}

	function step({ id, data }) {
		const { thread, entry, at, kind, agent, run: runId, ...rest } = data
		run(
			`insert into arbe_trail (id, thread_id, message_id, run_id, at, kind, agent, text, data) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
			on conflict (id) do nothing`,
			id,
			thread,
			entry ?? null,
			runId ?? null,
			iso(at),
			kind,
			agent ?? null,
			stepText(data),
			JSON.stringify(rest),
		)
	}

	/** One model call an agent made, under the turn that made it: Pi's task that wrote the entry */
	function call({ id, conversationId, byTaskId, model }) {
		for (const said of model ?? []) {
			if (said.role !== 'assistant' || !said.usage) continue
			const { usage } = said
			run(
				`insert into arbe_model_calls (entry_id, thread_id, conversation_id, turn_id, at, runner, provider, model,
					input, output, cache_read, cache_write, cost, from_provider, ms, stop)
				values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (entry_id) do nothing`,
				id,
				threadOf(conversationId),
				conversationId,
				byTaskId ?? null,
				iso(said.timestamp ?? 0),
				said.runner ?? '',
				said.provider ?? '',
				said.model ?? '',
				usage.input ?? 0,
				usage.output ?? 0,
				usage.cacheRead ?? 0,
				usage.cacheWrite ?? 0,
				typeof usage.cost === 'number' ? usage.cost : (usage.cost?.total ?? 0),
				(usage.reported ?? usage.cost?.totalFromProvider) ? 1 : 0,
				said.durationMs ?? null,
				said.stopReason ?? null,
			)
			if (byTaskId)
				run(
					'update arbe_turns set provider = ?, model = ?, runner = ? where id = ? and model is null',
					said.provider ?? '',
					said.model ?? '',
					said.runner ?? '',
					byTaskId,
				)
		}
	}

	/** One tool call's result, under the turn whose model call asked for it: the newest call in its conversation before it */
	function toolCall({ id, conversationId, model }) {
		for (const result of model ?? []) {
			if (result.role !== 'toolResult') continue
			run(
				`insert into arbe_tool_calls (entry_id, thread_id, conversation_id, turn_id, call_id, at, tool, error, ms)
				select ?, ?, ?, asked.turn_id, asked.entry_id, ?, ?, ?, ?
				from (select null) left join (select turn_id, entry_id from arbe_model_calls where conversation_id = ? and entry_id < ?
					order by entry_id desc limit 1) asked on true
				where true on conflict (entry_id) do nothing`,
				id,
				threadOf(conversationId),
				conversationId,
				iso(result.timestamp ?? 0),
				result.toolName ?? '',
				result.isError ? 1 : 0,
				result.durationMs ?? null,
				conversationId,
				id,
			)
		}
	}

	const ended = (task) => (task.state.status === 'terminal' ? task.state.outcome.status : undefined)

	function turn(task) {
		const outcome = ended(task)
		run(
			`insert into arbe_turns (id, thread_id, conversation_id, status, started_at, ended_at) values (?, ?, ?, ?, ?, ?)
			on conflict (id) do update set status = excluded.status, started_at = excluded.started_at,
				ended_at = excluded.ended_at`,
			task.id,
			threadOf(task.conversationId),
			task.conversationId,
			outcome === undefined
				? 'running'
				: outcome === 'completed'
					? 'completed'
					: outcome === 'aborted'
						? 'stopped'
						: 'failed',
			iso(task.startedAt),
			iso(task.endedAt),
		)
	}

	/** How Pi's task ended, kept in `status` until `settle` reads it with the run's answer and error */
	const TASK = { completed: 'silent', aborted: 'stopped', failed: 'failed', faulted: 'failed' }
	function deliver(task) {
		const outcome = ended(task)
		run(
			`insert into arbe_runs (id, thread_id, conversation_id, admit_id, status, started_at, ended_at) values (?, ?, ?, ?, ?, ?, ?)
			on conflict (id) do update set started_at = excluded.started_at, ended_at = excluded.ended_at,
				status = iif(excluded.status = 'waiting', arbe_runs.status, excluded.status)`,
			task.id,
			task.conversationId,
			task.input.agent,
			task.input.admit ?? null,
			outcome === undefined ? 'waiting' : TASK[outcome],
			iso(task.startedAt),
			iso(task.endedAt),
		)
		settle(task.id)
	}

	/** The admission that handed a run its messages: which ones, and as which input of the agent's */
	function admit(task) {
		const result = ended(task) === 'completed' ? task.state.outcome.result : undefined
		const found = result && get('select id from arbe_runs where admit_id = ?', task.id)
		if (!found) return
		if (result.submission)
			run('update arbe_runs set submission_id = ? where id = ?', result.submission, found.id)
		for (const held of result.held ?? [])
			run(
				'insert or ignore into arbe_run_messages (run_id, message_id) values (?, ?)',
				found.id,
				held,
			)
	}

	/** Pi's record of an input: where it sits in the agent's conversation and, once answered, the entry that answers it,
	 * whose turn is the run's */
	function submission(record) {
		if (record.type !== 'input') return
		const found = get('select id, status from arbe_runs where submission_id = ?', record.id)
		if (!found) return
		if (record.entry !== undefined)
			run('update arbe_runs set first_entry_id = ? where id = ?', record.entry, found.id)
		if (record.status === 'placed' && found.status === 'waiting')
			run(`update arbe_runs set status = 'running' where id = ?`, found.id)
		if (record.status === 'done')
			run(
				'update arbe_runs set turn_id = (select turn_id from arbe_model_calls where entry_id = ?) where id = ?',
				record.answer,
				found.id,
			)
	}

	/** A run that ended is answered or failed by what it posted, whatever order the two arrived in */
	function settle(id) {
		run(
			`update arbe_runs set status = case when answer_id is not null then 'answered' when error is not null then 'failed'
				else status end where id = ? and status = 'silent'`,
			id,
		)
	}

	function schedule(task) {
		const { input, state } = task
		const checkpoint = state.checkpoint ?? {}
		const { at, every, after } = input
		const plan = checkpoint.schedule ?? input.schedule ?? { at, every, after }
		const outcome = ended(task)
		run(
			`insert into arbe_schedules (id, thread_id, set_by, instructions, schedule, after_thread_id, status, next_run_at, set_at, ended_at)
			values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			on conflict (id) do update set instructions = excluded.instructions, schedule = excluded.schedule,
				after_thread_id = excluded.after_thread_id, status = excluded.status, next_run_at = excluded.next_run_at,
				set_at = excluded.set_at, ended_at = excluded.ended_at`,
			task.id,
			task.conversationId,
			input.by ?? input.author ?? '',
			checkpoint.instructions ?? input.instructions ?? input.note ?? '',
			JSON.stringify(plan),
			plan.after ?? null,
			outcome
				? outcome === 'aborted'
					? 'cancelled'
					: 'ended'
				: checkpoint.paused
					? 'paused'
					: 'waiting',
			outcome ? null : iso(state.until),
			iso(task.startedAt),
			iso(task.endedAt),
		)
	}

	const ENTRIES = {
		[MESSAGE]: message,
		[ROUTE]: route,
		[WITHDRAWAL]: withdrawal,
		[TRAIL]: step,
		[ASSISTANT]: call,
		[COMPACTION]: summary,
		[TOOL_RESULT]: toolCall,
	}
	const TASKS = {
		[DELIVER]: deliver,
		[ADMIT]: admit,
		[GENERATION]: turn,
		[SCHEDULED]: schedule,
	}

	/**
	 * `records` is `{conversations, documents, tasks, entries, submissions}`, each a list of Pi's records; a document is
	 * `{kind, owner, value}`, its value undefined once retired. They go in in the order they lean on each other: a
	 * thread before its agents' work, a run before the message that answers it, an answer before the input it settles.
	 */
	function apply(
		{ conversations: made = [], documents = [], tasks = [], entries = [], submissions = [] },
		tick = () => {},
	) {
		for (const record of made) conversations.set(record.id, record)
		const changedUsage = new Set()
		for (const { kind, owner, value, copy } of documents.toSorted(
			(a, b) =>
				Number(b.kind === THREAD) - Number(a.kind === THREAD) ||
				(a.kind === THREAD ? a.owner - b.owner : 0),
		)) {
			if (kind === THREAD && value) thread(owner, value)
			else if (kind === AGENT) agent(owner, copy ? copied(copy) : value)
			else if (kind === BOTS) bots(value ?? {})
			else if (kind === USAGE) usage(owner, value)
			else if (kind === PI_USAGE) {
				totals.set(owner, value?.models)
				changedUsage.add(owner)
			}
			tick()
		}
		const order = [GENERATION, ...WHOLE_TASKS]
		for (const task of tasks.toSorted(
			(a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.id - b.id,
		)) {
			TASKS[task.kind]?.(task)
			tick()
		}
		for (const entry of entries.toSorted((a, b) => a.id - b.id)) {
			ENTRIES[entry.kind]?.(entry)
			if (entry.kind === COMPACTION || entry.kind === ASSISTANT)
				changedUsage.add(entry.conversationId)
			tick()
		}
		for (const conversation of changedUsage) {
			compactions(conversation)
			tick()
		}
		for (const record of submissions.toSorted((a, b) => a.id - b.id)) {
			submission(record)
			tick()
		}
		// An admission that found nothing to take leaves a Deliver that did nothing: not a run
		if (tasks.length)
			run(
				`delete from arbe_runs where status = 'silent' and submission_id is null and answer_id is null and error is null`,
			)
	}

	/** What a start that keeps the tables needs to know of Pi's records to go on: every conversation, and each agent's
	 * settings, model totals and compaction times */
	function know({ conversations: made, documents, entries }) {
		for (const record of made) conversations.set(record.id, record)
		for (const { kind, owner, value } of documents) {
			if (kind === PI_USAGE) totals.set(owner, value.models)
			else settings.set(owner, settingsOf(value))
		}
		for (const entry of entries) summary(entry)
	}

	return { apply, know }
}

/** Pi's commit its records are true as of, read in the transaction `pi` is in */
const piSeq = (pi) => pi.prepare('select next_seq - 1 as seq from durable_metadata').get().seq
/** Pi's newest record id as of that commit, read in the same transaction */
const piLastId = (pi) =>
	Number(pi.prepare('select next_id from durable_metadata').get().next_id) - 1

/** The current documents of `kinds`, each `{kind, owner, value}`. Ours and Pi's agents' store their whole value on
 * every change, so the newest revision is the value. */
const documentsOf = (pi, kinds, where = '', ...params) =>
	pi
		.prepare(
			`select documents.kind, documents.owner_id as owner, revisions.kind as revision, revisions.content
			from documents join document_revisions revisions on revisions.document_id = documents.id
			where documents.kind in (${sqlList(kinds)}) and documents.retired_at is null ${where}
				and revisions.seq = (select max(seq) from document_revisions where document_id = documents.id)`,
		)
		.all(...params)
		.map(({ kind, owner, revision, content }) => {
			if (revision !== 'base') throw new Error(`Pi holds a ${kind} document as changes, not whole`)
			return { kind, owner, value: JSON.parse(content) }
		})
const conversationsOf = (pi) =>
	pi
		.prepare('select record from conversations')
		.all()
		.map((row) => JSON.parse(row.record))

/** Pi indexes entries that set a new head separately. Read each conversation's summaries in entry order. */
const summariesOf = (pi, where = '', ...params) =>
	pi
		.prepare(
			`select id, conversation_id as conversationId, record ->> '$.model[0].timestamp' as at
			from entries where head is not null and json_extract(record, '$.kind') = '${COMPACTION}' ${where}
			order by conversation_id desc, id`,
		)
		.all(...params)
		.map(({ id, conversationId, at }) => ({
			id,
			conversationId,
			kind: COMPACTION,
			model: [{ timestamp: at }],
		}))

/**
 * Everything the read model is made from, as Pi's records stand at one commit: `pi` is a connection inside a
 * transaction, so no commit lands between two of its reads. Answers `{seq, lastId, records}`.
 */
function snapshot(pi) {
	const all = (sql) => /** @type {any[]} */ (pi.prepare(sql).all())
	const stored = pi.prepare('select version from durable_schema').get().version
	if (stored !== PI_SCHEMA)
		throw new Error(
			`Pi's records are in schema ${stored}; the read model reads schema ${PI_SCHEMA}`,
		)
	const parsed = (rows) => rows.map((row) => JSON.parse(row.record))
	const modelEntries = (kind) =>
		all(
			`select id, conversation_id as conversationId, record ->> '$.byTaskId' as byTaskId,
				(select json_group_array(json_object(${KEPT_OF_MODEL[kind]
					.map((field) => `'${field}', item.value ${field === 'usage' ? '->' : '->>'} '$.${field}'`)
					.join(', ')}))
				from json_each(record, '$.model') item) as model
			from entries where json_extract(record, '$.kind') = '${kind}'`,
		).map(({ model, ...entry }) => ({ ...entry, kind, model: JSON.parse(model) }))
	return {
		seq: piSeq(pi),
		lastId: piLastId(pi),
		records: {
			conversations: conversationsOf(pi),
			documents: documentsOf(pi, [THREAD, BOTS, USAGE, PI_USAGE, AGENT]),
			tasks: [
				...parsed(all(`select record from tasks where kind in (${sqlList(WHOLE_TASKS)})`)),
				...all(
					`select id, conversation_id as conversationId, status, record ->> '$.startedAt' as startedAt,
						record ->> '$.endedAt' as endedAt, record ->> '$.state.outcome.status' as outcome
					from tasks where kind = '${GENERATION}'`,
				).map(({ status, outcome, ...task }) => ({
					...task,
					kind: GENERATION,
					state: turnState(status, outcome),
				})),
			],
			entries: [
				...parsed(
					all(
						`select record from entries where json_extract(record, '$.kind') in (${sqlList(WHOLE_ENTRIES)})`,
					),
				),
				...modelEntries(ASSISTANT),
				...summariesOf(pi),
				...modelEntries(TOOL_RESULT),
			],
			submissions: parsed(all('select record from submissions')),
		},
	}
}

const OPEN_TASK_STATUSES = sqlList(['pending', 'running', 'waiting', 'sleeping', 'completing'])
const OPEN_SUBMISSION_STATUSES = sqlList(['queued', 'placed'])

/**
 * Only the Pi records created or able to have changed since `(fromSeq, fromId)`, read in one snapshot transaction so
 * startup after an ungraceful stop catches up in place instead of rescanning the whole database and rebuilding FTS5.
 */
function catchUp(pi, fromSeq, fromId) {
	const all = (sql, ...params) => /** @type {any[]} */ (pi.prepare(sql).all(...params))
	const stored = pi.prepare('select version from durable_schema').get().version
	if (stored !== PI_SCHEMA)
		throw new Error(
			`Pi's records are in schema ${stored}; the read model reads schema ${PI_SCHEMA}`,
		)
	const parsed = (rows) => rows.map((row) => JSON.parse(row.record))
	const modelEntries = (kind) =>
		all(
			`select id, conversation_id as conversationId, record ->> '$.byTaskId' as byTaskId,
				(select json_group_array(json_object(${KEPT_OF_MODEL[kind]
					.map((field) => `'${field}', item.value ${field === 'usage' ? '->' : '->>'} '$.${field}'`)
					.join(', ')}))
				from json_each(record, '$.model') item) as model
			from entries where id > ? and commit_seq > ? and json_extract(record, '$.kind') = '${kind}'`,
			fromId,
			fromSeq,
		).map(({ model, ...entry }) => ({ ...entry, kind, model: JSON.parse(model) }))
	const entries = [
		...parsed(
			all(
				`select record from entries where id > ? and commit_seq > ? and json_extract(record, '$.kind') in (${sqlList(WHOLE_ENTRIES)})`,
				fromId,
				fromSeq,
			),
		),
		...modelEntries(ASSISTANT),
		...summariesOf(pi, 'and id > ? and commit_seq > ?', fromId, fromSeq),
		...modelEntries(TOOL_RESULT),
	]

	const documents = documentsOf(
		pi,
		[THREAD, BOTS, USAGE, PI_USAGE, AGENT],
		'and revisions.seq > ?',
		fromSeq,
	)
	const seenUsage = new Set(
		documents.filter((doc) => doc.kind === PI_USAGE).map((doc) => doc.owner),
	)
	const usageOwners = [
		...new Set(
			entries
				.filter((entry) => entry.kind === ASSISTANT || entry.kind === COMPACTION)
				.map((entry) => entry.conversationId)
				.filter((id) => !seenUsage.has(id)),
		),
	]
	if (usageOwners.length)
		documents.push(
			...documentsOf(pi, [PI_USAGE], `and documents.owner_id in (${usageOwners.join(', ')})`),
		)
	for (const { conversation_id } of all(
		`select conversation_id from arbe_agents
		where (runner is not null or model is not null or thinking is not null or folder is not null)
			and not exists (select 1 from documents where scope_kind = 'conversation' and owner_id = arbe_agents.conversation_id and kind = '${AGENT}' and retired_at is null)`,
	))
		documents.push({ kind: AGENT, owner: conversation_id, value: undefined })
	for (const { thread_id } of all(
		`select distinct thread_id from arbe_spend_buckets
		where conversation_id is null
			and not exists (select 1 from documents where scope_kind = 'conversation' and owner_id = arbe_spend_buckets.thread_id and kind = '${USAGE}' and retired_at is null)`,
	))
		documents.push({ kind: USAGE, owner: thread_id, value: undefined })
	for (const { conversation_id } of all(
		`select distinct conversation_id from arbe_spend_buckets
		where conversation_id is not null
			and not exists (select 1 from documents where scope_kind = 'conversation' and owner_id = arbe_spend_buckets.conversation_id and kind = '${PI_USAGE}' and retired_at is null)`,
	))
		documents.push({ kind: PI_USAGE, owner: conversation_id, value: undefined })
	if (
		all('select 1 from arbe_bots limit 1').length &&
		!all(
			`select 1 from documents where scope_kind = 'session' and kind = '${BOTS}' and retired_at is null limit 1`,
		).length
	)
		documents.push({ kind: BOTS, owner: 0, value: undefined })

	const taskMap = new Map()
	const takeWholeTasks = (where, ...params) => {
		for (const row of all(
			`select record from tasks where kind in (${sqlList(WHOLE_TASKS)}) and ${where}`,
			...params,
		)) {
			const task = JSON.parse(row.record)
			taskMap.set(task.id, task)
		}
	}
	const takeGenerations = (where, ...params) => {
		for (const { status, outcome, ...task } of all(
			`select id, conversation_id as conversationId, status, record ->> '$.startedAt' as startedAt,
				record ->> '$.endedAt' as endedAt, record ->> '$.state.outcome.status' as outcome
			from tasks where kind = '${GENERATION}' and ${where}`,
			...params,
		))
			taskMap.set(task.id, { ...task, kind: GENERATION, state: turnState(status, outcome) })
	}
	takeWholeTasks('id > ?', fromId)
	takeWholeTasks(`status in (${OPEN_TASK_STATUSES})`)
	takeGenerations('id > ?', fromId)
	takeGenerations(`status in (${OPEN_TASK_STATUSES})`)
	const openTaskIds = new Set([
		...all(`select id from arbe_turns where status = 'running'`).map((row) => row.id),
		...all(`select id from arbe_runs where status in ('waiting', 'running')`).map((row) => row.id),
		...all(
			`select admit_id as id from arbe_runs where admit_id is not null and submission_id is null`,
		).map((row) => row.id),
		...all(`select id from arbe_schedules where status in ('waiting', 'paused')`).map(
			(row) => row.id,
		),
	])
	for (const task of taskMap.values())
		if (task.kind === DELIVER && task.input?.admit != null) openTaskIds.add(task.input.admit)
	const missingTasks = [...openTaskIds].filter((id) => !taskMap.has(id))
	if (missingTasks.length) {
		const list = missingTasks.join(', ')
		takeWholeTasks(`id in (${list})`)
		takeGenerations(`id in (${list})`)
	}

	const submissionMap = new Map()
	const takeSubmissions = (where, ...params) => {
		for (const row of all(`select record from submissions where ${where}`, ...params)) {
			const record = JSON.parse(row.record)
			submissionMap.set(record.id, record)
		}
	}
	takeSubmissions('id > ?', fromId)
	takeSubmissions(`status in (${OPEN_SUBMISSION_STATUSES})`)
	const openSubmissionIds = new Set(
		all(
			`select distinct submission_id as id from arbe_runs
			where submission_id is not null and (status in ('waiting', 'running') or (status in ('answered', 'silent') and turn_id is null))`,
		).map((row) => row.id),
	)
	for (const task of taskMap.values()) {
		const sub = task.kind === ADMIT && task.state?.outcome?.result?.submission
		if (sub != null) openSubmissionIds.add(sub)
	}
	const missingSubmissions = [...openSubmissionIds].filter((id) => !submissionMap.has(id))
	if (missingSubmissions.length) takeSubmissions(`id in (${missingSubmissions.join(', ')})`)

	return {
		seq: piSeq(pi),
		lastId: piLastId(pi),
		records: {
			conversations: [],
			documents,
			tasks: [...taskMap.values()],
			entries,
			submissions: [...submissionMap.values()],
		},
	}
}

/** One of Pi's publications as the projector takes records: only the kinds it reads, and of each only what it keeps */
function recordsOf(publication) {
	const records = { conversations: [], documents: [], tasks: [], entries: [], submissions: [] }
	let lastId = 0
	for (const change of publication.changes) {
		const changedId =
			change.type === 'document' || change.type === 'document.copy'
				? change.record.id
				: change.value.id
		if (changedId > lastId) lastId = changedId
		if (change.type === 'conversation') records.conversations.push(change.value)
		else if (change.type === 'submission') records.submissions.push(change.value)
		else if (change.type === 'entry') {
			const { id, conversationId, byTaskId, kind, model } = /** @type {any} */ (change.value)
			if (Object.hasOwn(KEPT_OF_MODEL, kind))
				records.entries.push({
					id,
					conversationId,
					byTaskId,
					kind,
					model: (model ?? []).map((item) =>
						Object.fromEntries(KEPT_OF_MODEL[kind].map((field) => [field, item[field]])),
					),
				})
			else if (WHOLE_ENTRIES.includes(kind)) records.entries.push(change.value)
		} else if (change.type === 'task') {
			const { id, conversationId, kind, startedAt, endedAt, state } = /** @type {any} */ (
				change.value
			)
			if (kind === GENERATION)
				records.tasks.push({
					id,
					conversationId,
					kind,
					startedAt,
					endedAt,
					state: turnState(state.status, state.outcome?.status),
				})
			else if (WHOLE_TASKS.includes(kind)) records.tasks.push(change.value)
		} else if (change.record.kind === AGENT) {
			const owner = /** @type {number} */ (change.conversationId)
			if (change.type === 'document.copy')
				records.documents.push({ kind: AGENT, owner, copy: change.record.id })
			else
				records.documents.push({
					kind: AGENT,
					owner,
					value: change.kind === 'retire' ? undefined : change.value,
				})
		} else if ([THREAD, BOTS, USAGE, PI_USAGE].includes(change.record.kind)) {
			// A copy carries no value, and none of these is copied by a fork: one that is means this no longer knows them
			if (change.type !== 'document') throw new Error(`a ${change.record.kind} document was copied`)
			records.documents.push({
				kind: change.record.kind,
				owner: change.conversationId ?? 0,
				value: change.kind === 'retire' ? undefined : change.value,
			})
		}
	}
	return { records: JSON.parse(JSON.stringify(records)), lastId }
}

/** Makes the tables in `db` and fills them from `records`, true as of commit `seq`; `tick` is called between rows.
 * Answers the projector that filled them, which knows every conversation from here on */
function fill(db, { seq, lastId, records }, tick = () => {}) {
	db.exec(SCHEMA)
	db.prepare(
		`insert into arbe_projection (one, version, seq, last_id, state, built_at) values (1, ?, ?, ?, 'being made', ?)`,
	).run(version, seq, lastId, new Date().toISOString())
	const project = projector(db)
	project.apply(records, tick)
	for (const index of INDEXES.trim().split(';\n')) {
		db.exec(index)
		tick()
	}
	// FTS5's rebuild command would hold the write lock for the whole history. Give Pi a turn between batches.
	const next = db.prepare('select min(id) as id from arbe_searchable where id > ?')
	const batch = db.prepare(`insert into arbe_messages_fts (rowid, body)
		select id, body from arbe_searchable where id between ? and ?`)
	let through = 0
	for (;;) {
		const { id } = next.get(through)
		if (id === null) break
		through = id + 255
		batch.run(id, through)
		tick()
	}
	db.exec(SEARCH_TRIGGERS)
	for (const table of Object.keys(TABLES)) {
		db.exec(`analyze arbe_${table}`)
		tick()
	}
	db.exec(`update arbe_projection set state = 'current'`)
	return project
}

const rowsOf = (db, table) =>
	db
		.prepare(`select * from arbe_${table} order by ${TABLES[table]}`)
		.all()
		.map((row) => JSON.stringify(row))

/** `ours` against one made afresh from the same commit: each row only one of them has, or has differently */
function againstRebuild(ours, fresh) {
	const differences = []
	for (const table of Object.keys(TABLES)) {
		const keys = TABLES[table].split(', ')
		const keyed = (rows) =>
			new Map(rows.map((row) => [keys.map((key) => JSON.parse(row)[key]).join('/'), row]))
		const mine = keyed(rowsOf(ours, table))
		const theirs = keyed(rowsOf(fresh, table))
		for (const [id, row] of theirs) {
			if (!mine.has(id)) differences.push({ check: 'rebuild', table, id, differs: 'missing' })
			else if (mine.get(id) !== row) {
				const [left, right] = [JSON.parse(mine.get(id)), JSON.parse(row)]
				const columns = Object.keys(right).filter((column) => left[column] !== right[column])
				differences.push({ check: 'rebuild', table, id, differs: columns.join(', ') })
			}
		}
		for (const id of mine.keys())
			if (!theirs.has(id))
				differences.push({ check: 'rebuild', table, id, differs: 'not in a rebuild' })
	}
	return differences
}

/**
 * The read model's facts and links against Pi's own records, in SQL of its own: nothing here calls the projector, so
 * the two can't share a mistake. One row per difference.
 */
const FACTS = `
create temp view pi_document as
select documents.kind, documents.owner_id as owner, revisions.content
from documents join document_revisions revisions on revisions.document_id = documents.id
where documents.retired_at is null
	and revisions.seq = (select max(seq) from document_revisions where document_id = documents.id);
create temp table pi_thread as
select owner as id, content as doc from pi_document where kind = '${THREAD}';
create temp table pi_agent as
select owner as conversation_id, content as doc from pi_document where kind = '${AGENT}';
create index temp.pi_agent_by_conversation on pi_agent (conversation_id);
create temp table pi_ancestry as
with recursive line (thread_id, ancestor_id, until_id) as (
	select id, id, null from pi_thread
	union all select line.thread_id, conversations.record ->> '$.parent.conversationId',
		min(ifnull(line.until_id, conversations.record ->> '$.parent.at'), conversations.record ->> '$.parent.at')
	from line join conversations on conversations.id = line.ancestor_id
	where conversations.record ->> '$.parent.conversationId' in (select id from pi_thread))
select * from line;
create temp table pi_message as
select id, conversation_id as thread_id, record ->> '$.data.author' as author, record ->> '$.data.createdAt' as at,
	record ->> '$.data.body' as body, record ->> '$.byTaskId' as task, record ->> '$.data.answer' is not null as answers,
	record ->> '$.data.error' is not null as fails, record -> '$.data.to' as asked
from entries where json_extract(record, '$.kind') = '${MESSAGE}';
create index temp.pi_message_by_id on pi_message (id);
create temp table pi_route as
select record ->> '$.data.message' as message, max(id) as id from entries
where json_extract(record, '$.kind') = '${ROUTE}' group by 1;
create temp table pi_withdrawn as
select record ->> '$.data.message' as message, min(id) as id from entries where json_extract(record, '$.kind') = '${WITHDRAWAL}' group by 1;
create temp table pi_shown as
select pi_withdrawn.message, (select min(thread_id) from pi_ancestry
	where ancestor_id = pi_message.thread_id and until_id >= pi_message.id and until_id < pi_withdrawn.id) as fork
from pi_withdrawn join pi_message on pi_message.id = pi_withdrawn.message;
create temp table pi_call as
select id, conversation_id, record ->> '$.byTaskId' as turn, coalesce(record ->> '$.model[0].usage.cost.total', record ->> '$.model[0].usage.cost') as cost
from entries where json_extract(record, '$.kind') = '${ASSISTANT}' and record ->> '$.model[0].usage' is not null;
create index temp.pi_call_by_id on pi_call (id);
create temp table pi_tool as
select entries.id, result.value ->> '$.toolName' as tool, coalesce(result.value ->> '$.isError', 0) as error
from entries, json_each(entries.record, '$.model') result
where json_extract(entries.record, '$.kind') = '${TOOL_RESULT}' and result.value ->> '$.role' = 'toolResult';

select 'threads' as table_name, id, 'missing' as differs from pi_thread where id not in (select id from arbe_threads)
union all select 'threads', id, 'not in Pi' from arbe_threads where id not in (select id from pi_thread)
union all select 'threads', arbe_threads.id, 'title, parent, archived or mentions-only' from arbe_threads join pi_thread using (id)
	where arbe_threads.title is not doc ->> '$.title' or arbe_threads.parent_id is not doc ->> '$.parent'
		or arbe_threads.archived is not coalesce(doc ->> '$.hidden', 0) or arbe_threads.mentions_only is not coalesce(doc ->> '$.mentionsOnly', 0)
union all select 'ancestry', pi_ancestry.thread_id, 'missing or other cutoff: ' || pi_ancestry.ancestor_id from pi_ancestry
	where not exists (select 1 from arbe_ancestry where thread_id = pi_ancestry.thread_id and ancestor_id = pi_ancestry.ancestor_id
		and until_id is pi_ancestry.until_id)
union all select 'ancestry', thread_id, 'not in Pi: ' || ancestor_id from arbe_ancestry
	where not exists (select 1 from pi_ancestry where thread_id = arbe_ancestry.thread_id and ancestor_id = arbe_ancestry.ancestor_id)
union all select 'dismissed', id, 'different questions' from pi_thread
	where (select json_group_array(message_id order by message_id) from arbe_dismissed where thread_id = pi_thread.id)
		is not (select json_group_array(value order by value) from json_each(pi_thread.doc, '$.dismissed'))
union all select 'reads', pi_thread.id, 'differs' from pi_thread
	where (select coalesce(json_group_object(person, message_id), '{}') from (select * from arbe_reads where thread_id = pi_thread.id order by person))
		is not (select coalesce(json_group_object(key, value), '{}') from (select key, value from json_each(pi_thread.doc, '$.reads') order by key))
union all select 'agents', pi_thread.id, 'missing or moved: ' || each.key from pi_thread, json_each(pi_thread.doc, '$.agents') each
	where not exists (select 1 from arbe_agents where conversation_id = each.value ->> '$.conversation' and key = each.key and thread_id = pi_thread.id)
union all select 'agents', conversation_id, 'not in its thread in Pi' from arbe_agents
	where not exists (select 1 from pi_thread, json_each(pi_thread.doc, '$.agents') each
		where pi_thread.id = arbe_agents.thread_id and each.key = arbe_agents.key and each.value ->> '$.conversation' = arbe_agents.conversation_id)
union all select 'agents', arbe_agents.conversation_id, 'runner, model, thinking or folder' from arbe_agents
	left join pi_agent using (conversation_id)
	where json_array(arbe_agents.runner, arbe_agents.model, arbe_agents.thinking, arbe_agents.folder)
		is not json_array(iif(doc ->> '$.model.provider' glob 'runner:?*', substr(doc ->> '$.model.provider', 8), null),
			doc ->> '$.model.modelId', doc ->> '$.thinkingLevel', doc ->> '$.cwd')
union all select 'messages', id, 'missing' from pi_message where id not in (select id from arbe_messages)
union all select 'messages', id, 'not in Pi' from arbe_messages where id not in (select id from pi_message)
union all select 'messages', arbe_messages.id, 'thread, author or time' from arbe_messages join pi_message using (id)
	where arbe_messages.thread_id != pi_message.thread_id or arbe_messages.author is not coalesce(pi_message.author, '')
		or arbe_messages.at is not pi_message.at
union all select 'messages', arbe_messages.id, 'body' from arbe_messages join pi_message using (id)
	where arbe_messages.body is not iif(arbe_messages.id in (select message from pi_shown where fork is null), '', coalesce(pi_message.body, ''))
union all select 'messages', arbe_messages.id, 'withdrawn in one only' from arbe_messages
	where arbe_messages.withdrawn != (arbe_messages.id in (select message from pi_withdrawn))
union all select 'messages', arbe_messages.id, 'withdrawn but still in search' from arbe_messages
	where arbe_messages.withdrawn and arbe_messages.body != '' and arbe_messages.shown_in_id is null
union all select 'messages', arbe_messages.id, 'not found in the fork that still shows it' from arbe_messages
	where arbe_messages.shown_in_id is not (select fork from pi_shown where message = arbe_messages.id)
union all select 'asks', pi_message.id, 'not whom Pi says it asks' from pi_message left join pi_route on pi_route.message = pi_message.id
	where (select coalesce(json_group_array(agent), '[]') from (select agent from arbe_asks where message_id = pi_message.id order by agent))
		is not (select coalesce(json_group_array(value), '[]') from (select value from json_each(coalesce(
			(select record -> '$.data.to' from entries where id = pi_route.id), pi_message.asked, '[]')) order by value))
union all select 'trail', id, 'missing' from entries where json_extract(record, '$.kind') = '${TRAIL}' and id not in (select id from arbe_trail)
union all select 'trail', id, 'not in Pi' from arbe_trail where id not in (select id from entries)
union all select 'runs', arbe_runs.id, 'not a Deliver task in Pi' from arbe_runs where id not in (select id from tasks where kind = '${DELIVER}')
union all select 'runs', tasks.id, 'missing' from tasks
	where kind = '${DELIVER}' and id not in (select id from arbe_runs)
		and exists (select 1 from submissions where conversation_id = tasks.record ->> '$.input.agent'
			and request_id = tasks.record ->> '$.input.admit')
union all select 'runs', arbe_runs.id, 'ended in one, not in the other' from arbe_runs join tasks using (id)
	where (arbe_runs.status in ('waiting', 'running')) != (tasks.status != 'terminal')
union all select 'runs', arbe_runs.id, 'answer' from arbe_runs
	where arbe_runs.answer_id is not (select max(id) from pi_message where task = arbe_runs.id and answers)
union all select 'runs', pi_message.task, 'an answer or error of no run' from pi_message
	where (answers or fails) and task is not null and task not in (select id from arbe_runs)
union all select 'runs', arbe_runs.id, 'failed without an error, or the reverse' from arbe_runs
	where (arbe_runs.status = 'answered' and arbe_runs.answer_id is null)
		or (arbe_runs.status = 'failed' and arbe_runs.error is null
			and (select record ->> '$.state.outcome.status' from tasks where id = arbe_runs.id) = 'completed')
union all select 'runs', arbe_runs.id, 'turn is not the one that wrote its answer' from arbe_runs join submissions on submissions.id = arbe_runs.submission_id
	where arbe_runs.turn_id is not (select turn from pi_call where id = submissions.record ->> '$.answer')
union all select 'runs', arbe_runs.id, 'input' from arbe_runs
	where arbe_runs.submission_id is not (select id from submissions where conversation_id = arbe_runs.conversation_id
		and request_id = arbe_runs.admit_id)
union all select 'run_messages', arbe_runs.id, 'not the messages its admission took' from arbe_runs
	where (select coalesce(json_group_array(message_id), '[]') from (select message_id from arbe_run_messages where run_id = arbe_runs.id order by message_id))
		is not (select coalesce(json_group_array(value), '[]') from (select value from json_each(coalesce(
			(select record -> '$.state.outcome.result.held' from tasks where id = arbe_runs.admit_id), '[]')) order by value))
union all select 'turns', id, 'missing' from tasks where kind = '${GENERATION}' and id not in (select id from arbe_turns)
union all select 'turns', id, 'not in Pi' from arbe_turns where id not in (select id from tasks)
union all select 'turns', arbe_turns.id, 'ended in one, running in the other' from arbe_turns join tasks using (id)
	where (arbe_turns.status = 'running') != (tasks.status != 'terminal')
union all select 'model_calls', id, 'missing' from pi_call where id not in (select entry_id from arbe_model_calls)
union all select 'model_calls', entry_id, 'not in Pi' from arbe_model_calls where entry_id not in (select id from pi_call)
union all select 'model_calls', arbe_model_calls.entry_id, 'turn or cost' from arbe_model_calls join pi_call on pi_call.id = arbe_model_calls.entry_id
	where arbe_model_calls.turn_id is not pi_call.turn or abs(arbe_model_calls.cost - coalesce(pi_call.cost, 0)) > 1e-9
union all select 'spend_buckets', owner, 'a module''s calls or cost' from pi_document
	where kind = '${USAGE}'
		and (select json_array(coalesce(sum(calls), 0), round(coalesce(sum(cost), 0), 6)) from arbe_spend_buckets
				where thread_id = pi_document.owner and conversation_id is null)
			is not (select json_array(coalesce(sum(value ->> '$.calls'), 0), round(coalesce(sum(value ->> '$.cost'), 0), 6))
				from json_each(pi_document.content, '$.buckets'))
union all select 'tool_calls', id, 'missing' from pi_tool where id not in (select entry_id from arbe_tool_calls)
union all select 'tool_calls', entry_id, 'not in Pi' from arbe_tool_calls where entry_id not in (select id from pi_tool)
union all select 'tool_calls', arbe_tool_calls.entry_id, 'tool or error' from arbe_tool_calls join pi_tool on pi_tool.id = arbe_tool_calls.entry_id
	where arbe_tool_calls.tool is not pi_tool.tool or arbe_tool_calls.error != pi_tool.error
union all select 'schedules', id, 'missing' from tasks where kind = '${SCHEDULED}' and id not in (select id from arbe_schedules)
union all select 'schedules', id, 'not in Pi' from arbe_schedules where id not in (select id from tasks)
union all select 'schedules', arbe_schedules.id, 'status, instructions or next run' from arbe_schedules join tasks using (id)
	where (arbe_schedules.status in ('waiting', 'paused')) != (tasks.status != 'terminal')
		or (arbe_schedules.status = 'paused') != coalesce(tasks.record ->> '$.state.checkpoint.paused', 0)
		or arbe_schedules.instructions is not coalesce(tasks.record ->> '$.state.checkpoint.instructions',
			tasks.record ->> '$.input.instructions', tasks.record ->> '$.input.note', '')
		or (tasks.status != 'terminal' and cast(strftime('%s', arbe_schedules.next_run_at) as integer)
			is not (tasks.record ->> '$.state.until') / 1000)
union all select 'bots', null, 'differs' where
	(select coalesce(json_group_object(home_id, name), '{}') from (select * from arbe_bots order by home_id))
	is not (select coalesce(json_group_object(key, value ->> '$.name'), '{}') from (select key, value
		from pi_document, json_each(pi_document.content)
		where pi_document.kind = '${BOTS}' and value ->> '$.forgotten' is null order by cast(key as integer)))
union all select 'messages', null, 'the search index holds another number of them'
	where (select count(*) from arbe_searchable) != (select count(*) from arbe_messages_fts_docsize)
union all select "table", rowid, 'points at no ' || parent from pragma_foreign_key_check
`

/** How long one of our transactions stays open, in milliseconds, and how long the worker then leaves the database
 * alone, so a commit of Pi's that found it writing gets in */
const SLICE = 5
/** How often the commits Pi stored go into the tables, together: the fewer times we write, the fewer of Pi's commits
 * find us writing */
const BEAT = 50
const pause = new Int32Array(new SharedArrayBuffer(4))
/** How long the write-ahead log may get, in pages, before the worker has it start over: about 4 MB */
const LOG_PAGES = 1000
/** How long it may get while Pi's commits never pause, about 100 MB */
const LOG_PAGES_MOST = 25_000
/** How long the worker waits its turn to write, in milliseconds */
const BUSY = 5000
/** How long Pi's commits pause, in milliseconds, before the worker has the log start over */
const QUIET = 1000

/**
 * The worker: the one writer of the read model's tables, on a thread and a connection of its own, so its writes wait
 * for Pi's and never hold the server's thread. It takes, in order, `make` (the tables again from Pi's records as they
 * stand) and each `publication` (one commit's records), and tells the server each `state` and `seq`.
 */
function keep(file) {
	const db = open(file)
	const tell = (message) => parentPort.postMessage(message)
	let project
	let seq
	let lastId = 0
	/** The log starting over, waiting for Pi's commits to pause */
	let quiet

	/**
	 * Moves what's been written from the write-ahead log into the database, here and not on the server's thread, where
	 * Pi's commits would do it and stall everything while they do. Two writers taking turns can keep the log from
	 * ever starting over, so once it's long and all of it is in the database, this makes it start over. That holds
	 * Pi's commits while it copies what came since, so it waits for a quiet moment, unless the log is very long or
	 * it's asked to start over `now`, as while the tables are made. It never waits for readers, as one may be on the
	 * server's thread, itself waiting for a commit; it tries again later instead.
	 */
	function settle(now = false) {
		const { log, checkpointed } = /** @type {any} */ (
			db.prepare('pragma wal_checkpoint(passive)').get()
		)
		if (log <= LOG_PAGES || checkpointed < log) return
		clearTimeout(quiet)
		quiet = undefined
		if (!now && log < LOG_PAGES_MOST) return void (quiet = setTimeout(() => settle(true), QUIET))
		db.exec('pragma busy_timeout = 0')
		try {
			db.prepare('pragma wal_checkpoint(restart)').get()
		} finally {
			db.exec(`pragma busy_timeout = ${BUSY}`)
		}
	}
	/** Pi's records at one commit, read whole on a connection of its own */
	function now() {
		const reader = new DatabaseSync(file, { readOnly: true })
		try {
			reader.exec('begin')
			return snapshot(reader)
		} finally {
			reader.close()
		}
	}

	function make() {
		project = undefined
		tell({ state: 'being made', seq: null })
		try {
			const at = now()
			let since = performance.now()
			dropFrom(db)
			db.exec('begin immediate')
			project = fill(db, at, () => {
				if (performance.now() - since < SLICE) return
				db.exec('commit')
				settle(true)
				Atomics.wait(pause, 0, 0, SLICE)
				db.exec('begin immediate')
				since = performance.now()
			})
			db.exec('commit')
			settle(true)
			seq = at.seq
			lastId = at.lastId
			tell({ state: 'current', seq })
		} catch (error) {
			if (db.isTransaction) db.exec('rollback')
			project = undefined
			tell({
				state: `broken: it could not be made (${error.message})`,
				seq: null,
				error: String(error.stack),
			})
		}
	}

	/** Goes on from the tables as they are when they're true as of `at`, catches them up in place when Pi moved ahead
	 * (as after an ungraceful stop), and otherwise makes them again */
	function resume(at) {
		const reader = new DatabaseSync(file, { readOnly: true })
		let delta
		try {
			reader.exec('begin')
			const ours = projectionOf(reader)
			if (ours?.version === version && ours.state === 'current' && ours.seq <= at) {
				const target = piSeq(reader)
				project = projector(db)
				project.know({
					conversations: conversationsOf(reader),
					documents: [
						...documentsOf(reader, [AGENT]),
						...documentsOf(
							reader,
							[PI_USAGE],
							'and owner_id in (select conversation_id from arbe_spend_buckets where conversation_id is not null)',
						),
					],
					entries:
						ours.seq < target
							? summariesOf(reader, 'and id <= ?', ours.lastId)
							: summariesOf(reader),
				})
				seq = ours.seq
				lastId = ours.lastId
				if (ours.seq < target) delta = catchUp(reader, ours.seq, ours.lastId)
			}
		} catch (error) {
			project = undefined
			tell({ error: `read: could not go on from the tables (${error.message})` })
		} finally {
			// Closed before any making, whose checkpoints wait for every reader
			reader.close()
		}
		if (!project) return make()
		if (delta) {
			try {
				db.exec('begin immediate')
				project.apply(delta.records)
				db.prepare('update arbe_projection set seq = ?, last_id = ?').run(delta.seq, delta.lastId)
				db.exec('commit')
				seq = delta.seq
				lastId = delta.lastId
			} catch (error) {
				if (db.isTransaction) db.exec('rollback')
				return fail(`catch-up from commit ${seq} to ${delta.seq} failed (${error.message})`)
			}
		}
		tell({ state: 'current', seq })
	}

	/**
	 * Once Pi has closed: the tables true as of its last commit. Its close writes, unpublished, the tasks it stopped back
	 * as pending, which changes nothing here, where a task that hasn't ended is one that hasn't ended, and commits it
	 * tells may follow them; so the next start keeps them.
	 */
	function closed() {
		if (!project) return
		const reader = new DatabaseSync(file, { readOnly: true })
		try {
			const last = piSeq(reader)
			const id = piLastId(reader)
			if (last > seq || id > lastId)
				db.prepare('update arbe_projection set seq = ?, last_id = ?').run(
					(seq = Math.max(seq, last)),
					(lastId = Math.max(lastId, id)),
				)
		} finally {
			reader.close()
		}
	}

	/** Stops the tables being taken for current, and makes them again */
	function fail(why) {
		tell({ error: `read: ${why}; making the tables again` })
		try {
			if (db.isTransaction) db.exec('rollback')
			db.prepare('update arbe_projection set state = ?').run(`broken: ${why}`)
		} catch {
			// The tables themselves may be what failed; they're replaced either way
		}
		make()
	}

	/** The commits Pi stored since the last beat, each with its records and the commit they're true as of */
	let stored = []
	let beat
	/** The last commit told before Pi began to close: after it, a commit missing between two is one of the writes Pi's
	 * close makes without telling, the tasks it stopped back as pending */
	let closing

	/** Those commits into the tables, and the commit they're now true as of, in one transaction or not at all */
	function apply() {
		beat = undefined
		const publications = stored
		stored = []
		// Not made, or already in what they were made from
		const next = publications.filter((publication) => project && publication.seq > seq)
		if (!next.length) return
		const gap = next.find((publication, at) => {
			const before = next[at - 1]?.seq ?? seq
			return publication.seq !== before + 1 && !(closing !== undefined && before >= closing)
		})
		if (gap) return fail(`commit ${gap.seq} did not follow the one before it`)
		try {
			const nextId = Math.max(lastId, ...next.map((publication) => publication.lastId ?? 0))
			db.exec('begin immediate')
			for (const publication of next) project.apply(publication.records)
			db.prepare('update arbe_projection set seq = ?, last_id = ?').run(next.at(-1).seq, nextId)
			db.exec('commit')
			if (Math.floor(next.at(-1).seq / 50) !== Math.floor(seq / 50)) settle()
			seq = next.at(-1).seq
			lastId = nextId
			tell({ state: 'current', seq })
		} catch (error) {
			fail(`commits ${next[0].seq} to ${next.at(-1).seq} did not apply (${error.message})`)
		}
	}

	parentPort.on('message', (message) => {
		if (message.start) resume(message.start.at)
		else if (message.make) make()
		else if (message.closing) closing = stored.at(-1)?.seq ?? seq
		else if (message.flush) {
			clearTimeout(beat)
			clearTimeout(quiet)
			apply()
			closed()
			try {
				db.exec('pragma optimize')
			} catch (error) {
				tell({ error: `read: could not refresh SQLite statistics (${error.message})` })
			}
			tell({ flushed: true })
		} else if (message.apply) {
			clearTimeout(beat)
			apply()
		} else if (message.publication) {
			stored.push(message.publication)
			beat ??= setTimeout(apply, BEAT)
			quiet?.refresh()
		}
	})
}

/** A child process holds one read transaction for the whole comparison, never delaying publication of new commits. */
function compare(file, tries = 0) {
	const reader = new DatabaseSync(file, { readOnly: true })
	const fresh = open(':memory:')
	try {
		reader.exec('begin')
		const ours = reader.prepare('select seq, state from arbe_projection').get()
		if (ours.state === 'current' && ours.seq !== piSeq(reader)) {
			if (tries < 100) return void setTimeout(() => compare(file, tries + 1), 100)
			return process.send({ moving: true, differences: [] })
		}
		const at = snapshot(reader)
		const differences =
			ours.state === 'current'
				? (fill(fresh, at), againstRebuild(reader, fresh))
				: [{ check: 'rebuild', table: 'projection', id: null, differs: ours.state }]
		const statements = FACTS.trim().split(';\n')
		for (const sql of statements.slice(0, -1)) reader.exec(sql)
		for (const row of reader.prepare(statements.at(-1)).all())
			differences.push({ check: 'pi', table: row.table_name, id: row.id, differs: row.differs })
		process.send({ seq: at.seq, differences })
	} catch (error) {
		process.send({ error: error.message, differences: [] })
	} finally {
		reader.close()
		fresh.close()
	}
}

if (import.meta.main && process.send) compare(process.argv[2])
if (!isMainThread && workerData?.sqlTables) keep(workerData.sqlTables.file)

/** The tables' own row, or none before they're first made */
function projectionOf(db) {
	try {
		return /** @type {any} */ (
			db.prepare('select version, seq, last_id as lastId, state from arbe_projection').get()
		)
	} catch {
		return undefined
	}
}

/** Reads the projection in one transaction, once the worker has applied every commit already in Pi when asked. */
export function createSqlTables(file, harness) {
	let keeper
	let state = 'not made yet'
	let seq = null
	let checker
	let checking
	let changed = Promise.withResolvers()
	let applying = false
	function wake() {
		applying = false
		changed.resolve(undefined)
		changed = Promise.withResolvers()
	}

	/** The worker, started with the tables' making */
	function kept() {
		if (keeper) return keeper
		keeper = new Worker(new URL(import.meta.url), { workerData: { sqlTables: { file } } })
		keeper.unref()
		keeper.on('message', (message) => {
			if (message.error) console.error(message.error)
			if (message.state) {
				state = message.state
				seq = message.seq
				wake()
			}
			if (message.flushed) flushed?.()
		})
		keeper.once('error', (error) => {
			console.error('read: its worker failed:', error)
			state = `broken: its worker failed (${error.message})`
			seq = null
			wake()
		})
		return keeper
	}

	/** Pi's `close`, then every commit it told into the tables, so the next start keeps them */
	let closing = false
	let flushed
	async function stop(close) {
		closing = true
		kept().postMessage({ closing: true })
		// A native SQLite query may outlast the shutdown deadline. Flush without waiting for it.
		checker?.kill()
		await close()
		return new Promise((resolve) => {
			flushed = resolve
			kept().postMessage({ flush: true })
		})
	}

	const reader = new DatabaseSync(file, { readOnly: true })
	reader.exec('pragma cache_size = -32000')
	const statements = new Map()
	const all = (sql, ...params) => {
		if (!statements.has(sql)) statements.set(sql, reader.prepare(sql))
		return statements.get(sql).all(...params)
	}
	async function exact(job) {
		// Pi's close also writes unpublished commits; during close only the published ones can be waited for.
		const at = closing ? published : piSeq(reader)
		for (;;) {
			if (state.startsWith('broken'))
				throw Object.assign(new Error(`Read tables ${state}`), { status: 503 })
			if (state === 'current') {
				reader.exec('begin')
				try {
					const ours = projectionOf(reader)
					if (ours?.version === version && ours.state === 'current' && ours.seq >= at)
						return job(all)
				} finally {
					reader.exec('commit')
				}
				if (!applying) {
					applying = true
					kept().postMessage({ apply: true })
				}
			}
			await changed.promise
		}
	}

	function committed(publication) {
		kept().postMessage({ publication: { seq: publication.seq, ...recordsOf(publication) } })
	}

	// Overlapping checks share one snapshot and one in-memory rebuild.
	async function check() {
		while (!closing && state !== 'current') {
			if (state.startsWith('broken')) return { error: state, differences: [] }
			await changed.promise
		}
		if (closing) return { moving: true, differences: [] }
		if (checking) return checking
		try {
			checker = fork(import.meta.filename, [file], { execArgv: [] })
		} catch (error) {
			return { error: error.message, differences: [] }
		}
		checking = new Promise((resolve) => {
			checker.once('message', resolve)
			checker.once('error', (error) => resolve({ error: error.message, differences: [] }))
			checker.once('close', (code, signal) => {
				checker = undefined
				checking = undefined
				resolve(
					closing
						? { moving: true, differences: [] }
						: { error: `check exited (${signal ?? code})`, differences: [] },
				)
			})
		})
		return checking
	}
	async function checked() {
		const { seq: at, error, differences } = await check()
		if (error)
			return console.error(
				`read: the check failed: ${error}. Retry with GET /api/read?check to verify the thread list, search and stats.`,
			)
		if (!differences.length) return
		console.error(
			`read: the tables differ from Pi's records at commit ${at}. The thread list, search and stats may be off. ` +
				`Rebuild with POST /api/read {"rebuild":true}. Differences: ${differences.length}`,
		)
		for (const one of differences.slice(0, 20))
			console.error(`read:   ${one.check}  ${one.table}  ${one.id ?? ''}  ${one.differs}`)
	}

	function start() {
		setTimeout(checked, 60_000).unref()
		setInterval(checked, DAY).unref()
	}

	async function serve(threadId, query, body) {
		if (threadId !== undefined)
			throw new Error(
				'The read model is GET /api/read, GET /api/read?check and POST /api/read {rebuild: true}',
			)
		if (body !== undefined) {
			if (body.rebuild !== true) throw new Error('POST /api/read takes {rebuild: true}')
			kept().postMessage({ make: true })
			return { rebuilding: true }
		}
		if (query.has('check')) return check()
		const rows = {}
		if (state === 'current') {
			const db = new DatabaseSync(file, { readOnly: true })
			for (const table of Object.keys(TABLES))
				rows[table] = db.prepare(`select count(*) as rows from arbe_${table}`).get().rows
			db.close()
		}
		return { file, state, seq, version, rows }
	}

	// Told of every commit from here, then Pi's last commit read in the same turn, so none falls between the two
	harness.observeCommits({
		advance: (publication) => {
			// A throw here would end Pi's telling the tables of commits
			try {
				published = publication.seq
				committed(publication)
			} catch (error) {
				console.error(error)
				kept().postMessage({ make: true })
			}
		},
		end: () => {},
	})
	let published = piSeq(reader)
	kept().postMessage({ start: { at: published } })

	return { start, serve, stop, exact }
}
