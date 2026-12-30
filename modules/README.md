# Building a module

A module is `modules/<name>.js`, or a folder with `server.js` and, for a page, `client.js`. `export const on = false` keeps it off by default; `server(core)` returns its hooks, as [server/modules.js](../server/modules.js) loads them and `core` in [server/server.js](../server/server.js) lists what it can call. Read schedule, hooks, matrix, notes and inbox before writing one: they're the patterns.

Reuse before you build. No `setInterval` poller, no listener of your own, no store of your own.

- State, retries, timers, cancellation: Pi Durable's `defineDoc`, `defineTask` (a stored sleep, not a timer), `defineSignal`, in `extension: defineExtension({tools, tasks, sections})`.
- Anything periodic, or "tell me when X": a scheduled task, with a script so no model turn runs until it finds something ([schedule.js](schedule.js), [script.js](script.js)). A module that polls on a timer makes such a task, never a loop of its own, durable or not; only a long-poll (below) holds its own request.
- Reacting to the house: its events, [client/events.js](../client/events.js), which tasks wait on with `when`; in code, the `entryStored`, `ended`, `runner` hooks.
- Asking an agent or posting in a thread: `core.send`, and `send` between agents ([send.js](send.js)).
- Live state on a page: `core.feed.define` a view; state no commit carries is a `core.feed.source` or `sourceMap` in its `sources`, Settings' status in `core.serverSources`.
- Reads across threads: the read model, `core.exact((all) => all(sql))` over the `arbe_` tables ([below](#the-house-as-sql)).
- Settings: export `configure(given, saved)`, whose answer is saved to arbe.json under the module's name; `server(core)` returns `settings` to show them. HTTP: `serve` answers `/api/<name>` and `/api/threads/:id/<name>`.
- What agents read: a tool's text and a section's `render`; both are behaviour, checked with [agent-probes](../examples/agent-probes.js).

Getting outside events in:

| Way                     | How                                                                      | Fits                                                                    |
| ----------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Long-poll outward       | the module holds one request open, as Matrix's `/sync?timeout=30000`     | a private house; the service offers it                                  |
| Scheduled task + script | the script polls an API every so often and calls `post` only on news     | a private house; any API with a status to read                          |
| Incoming hook           | `schedule({on})` takes POSTs at `/hooks/<task id>` on the hooks listener | push-only services; needs a public port, e.g. Funnel scoped to `/hooks` |
| Tailscale               | the house stays on the tailnet; only `/hooks` ever goes public           | the boundary for all of the above                                       |

A private house prefers outward ways; only a push-only service justifies a hook.

Landing one: off by default; an example only for a new promise ([AGENTS.md](../AGENTS.md#code)); its settings and setup in the comment at the top of its file, one line in [modules.md](../docs/modules.md) and in [FEATURE-MAP.md](../FEATURE-MAP.md); probes rerun if it adds agent text.

## The house as SQL

Arbe's database also holds the house as ordinary tables, beside the records Pi Durable keeps there: threads, bots, agents, messages, runs, turns, model calls, tool calls, steps and scheduled tasks, and a full-text index over the messages. Everything of ours starts with `arbe_`; the rest is Pi's. Open it with `sqlite3 ~/.local/share/arbe/arbe.sqlite`, and `.schema arbe_runs` says what each column is. `arbe_messages` holds a message once, in the thread that wrote it; to include what a fork inherited, read `arbe_thread_messages` with `shown_in_thread_id` set to the fork's id. With `insights` on, agents and the API ask these tables through a few named views (see the top of [queries.js](insights/queries.js)).

Pi's records stay the truth; arbe works these tables out from them, and reads them itself for the threads list. After a crash, or once arbe changes what they hold, reads wait while a worker makes them again; if a commit ever fails to apply, `arbe_projection` says `broken` and they're made again. The owner's `POST /api/read {"rebuild": true}` makes them again now. Ids are Pi's own: a message's id here is its entry id everywhere else. Times are ISO text in UTC, and null where Pi holds none, as for messages older than their timestamps.

A run is messages handed to an agent and what came of it: `waiting`, `running`, `answered`, `failed`, `stopped`, or `silent` when it posted nothing itself, usually because its messages joined a turn another run answered. A turn is one stretch of the agent working; the model calls in `arbe_model_calls` belong to turns, and each tool call in `arbe_tool_calls` names the model call that asked for it. A run names its turn only once Pi's own record of the input says which entry answered it; where that can't be shown, `turn_id` is null rather than a guess. A bot is its home thread here, its name a label; an agent in a thread goes by its key there, `agent` or a bot's home id.

Usage reads `arbe_spend`, a view that combines `arbe_model_calls` (one row per agent call) with `arbe_spend_buckets` (a module's calls by hour, and compaction). Sum `calls` for the count and `cost` for the list price in dollars. Pi gives a total per model, not the cost of each compaction, so arbe divides what's left after the agent's calls equally among the conversation's summaries. A fork pays only for its own work.

A row in `arbe_dismissed` pairs a thread with a question it shows as dismissed. A fork inherits the dismissal only if it includes the notice.

The tables are what the house is now. The `insights` module's `arbe_steps` view shows [what happened](../docs/observability.md), one step for each change to a thread, bot or scheduled task. In SQLite directly, read the underlying `arbe_trail` table.

Why did this fail? The failed runs since a date, with what was asked, and one message's whole story:

```sql
select runs.started_at, threads.title, (select agent from arbe_trail where run_id = runs.id and kind = 'started') as agent, substr(asked.body, 1, 40) as asked, runs.error
from arbe_runs runs
join arbe_threads threads on threads.id = runs.thread_id
left join arbe_messages asked on asked.id = (select max(message_id) from arbe_run_messages where run_id = runs.id)
where runs.status = 'failed' and runs.started_at >= '2026-11-22'
order by runs.id desc;

select at, text from arbe_trail where message_id = 194709 order by id;
```

What did that answer cost? Thread 489's last five answers, each with the turn that wrote it; `runs_in_turn` above 1 means the turn, and its cost, answered that many runs:

```sql
with answer as (select * from arbe_messages where thread_id = 489 and kind = 'answer' order by id desc limit 5)
select answer.id, answer.author, substr(answer.body, 1, 30) as said, turns.model, turns.runner,
  round((julianday(turns.ended_at) - julianday(turns.started_at)) * 86400) as seconds,
  (select count(*) from arbe_model_calls where turn_id = turns.id) as calls,
  (select round(sum(cost), 2) from arbe_model_calls where turn_id = turns.id) as cost,
  (select count(*) from arbe_runs shared where shared.turn_id = turns.id) as runs_in_turn
from answer join arbe_runs runs on runs.id = answer.run_id left join arbe_turns turns on turns.id = runs.turn_id
order by answer.id desc;
```

`GET /api/read` says whether the tables are current and how many rows each has. `GET /api/read?check` compares them with Pi's records and answers `{seq, differences}`, empty when they agree: every row against tables made afresh, and their facts and links against Pi's records in SQL that shares nothing with the code that wrote them. The same check runs a minute after the server starts and once a day, and writes what it finds to `arbe.log`.
