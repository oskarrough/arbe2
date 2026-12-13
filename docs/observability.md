# Asking the house about itself

How arbe answers questions about how it works: how long threads take, where they wait, what fails, what it costs. What's built is the `house` module (see [modules](modules.md)); the rest of this page is the design it came from, kept so the next step can be decided from it.

Which tools do your agents use most? Ask an agent, or count the calls yourself:

```sh
sqlite3 -readonly ~/.local/share/arbe/arbe.sqlite \
  'select tool, count(*) as calls from arbe_tool_calls group by tool order by calls desc;'
```

## What arbe records about itself

As of December 2026:

| Source                                                | What it holds                                                                                                                          | Who can ask it                                                            | Twice, or nowhere                                                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Pi's entries                                          | The truth: every message, model call (model, tokens, cost, time, why it stopped) and tool call (tool, failed, time), whole transcripts | One conversation at a time, through the API                               |                                                                                                                                    |
| Pi's tasks                                            | Turns, tool runs, deliveries, scripts, scheduled tasks: status and times                                                               | Nobody directly                                                           |                                                                                                                                    |
| The `arbe_` tables                                    | The house worked out from Pi: threads, messages, runs, turns, spend per model call, tool calls, trail, schedules                       | The thread list, search, `house`; anyone with `sqlite3`                   |                                                                                                                                    |
| The trail                                             | Some 27 kinds of step: runs, posts, questions closed, tasks fired and their scripts run, director picks, thread and bot life           | One thread at a time: `arbe trail` and the API; all of it through `house` | Run steps repeat `arbe_runs`                                                                                                       |
| Usage                                                 | Spend by thread, model, day                                                                                                            | The Usage panel                                                           | Keeps its own copy of every model call in memory, a second projection of what `arbe_spend` has; Pi keeps a third, per conversation |
| Search, memory lines                                  | Words, summaries                                                                                                                       | Agents, a thread at a time                                                |                                                                                                                                    |
| Inbox                                                 | Questions open now                                                                                                                     | Everyone                                                                  | Their history is only in the trail                                                                                                 |
| The house log                                         | Starts, restarts, updates, runners coming and going, stack traces                                                                      | Whoever opens the file                                                    | The only record of restarts and versions. It also prints the owner's sign-in link, key and all                                     |
| Runner logs, `GET /api/server`, `GET /api/read?check` | Runner health, version and table health, now                                                                                           | The owner                                                                 | No history                                                                                                                         |
| Reports, Feedback                                     | What landed, what was sent back, what was decided                                                                                      | Prose in threads                                                          | Nowhere as a fact                                                                                                                  |

Also wrong at the source: threads brought in by the Pi-session import carry the import's time as their start, and runs and the trail only begin where the trail began, so before then the house knows messages and spend but not runs.

## The model

Three ideas from systems that do this well, cut to fit a one-person house with no build step:

- Event sourcing, which arbe already has: Pi's entries are the log, and everything else is worked out from them and can be thrown away and made again.
- Traces and spans, as in OpenTelemetry, without the collector: a thread is a trace, and inside it run ⊃ turn ⊃ model call ⊃ tool call, each with a start, a length and an outcome. The trail's steps hang on the same ids.
- SQLite as the query surface, as Datasette does: the tables are the API, a few stable views are the vocabulary, and anyone can ask anything, read-only.

```mermaid
flowchart TD
  pi["Pi's records: the log"] --> read["read model: the arbe_ tables, made again at will"]
  read --> spans["spans: threads, runs, turns, model calls, tool calls"]
  read --> events["events: the trail"]
  read --> facts["facts: messages, questions, schedules, spend"]
  spans & events & facts --> views["house_ views: threads, runs, questions, tool calls, days"]
  views --> tool["the house tool: any agent, so you ask in chat"]
  views --> api["GET /api/house: you, any client"]
  views --> doctor["the doctor: a scheduled task's script"]
```

The doctor needs nothing new. A scheduled task's script already runs with no model and posts nothing unless it finds something, so a script that runs house queries is a regular check-up:

```js
// every 2h in a lead's home; posts only when something is wrong
const ask = async (sql) =>
	(await tools.house({ sql }))
		.split('\n')
		.slice(1)
		.filter((line) => line && line !== '(no rows)')
const now = (shift) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '${shift}')`
const stuck = await ask(`select title, status, started_at from house_runs
  where status in ('waiting', 'running') and started_at < ${now('-1 hour')}`)
const waiting = await ask(`select title, name, wait_ms / 3600000 from house_questions
  where outcome = 'open' and wait_ms > 8 * 3600000`)
const failing = await ask(`select model, count(*) from house_runs where status = 'failed'
  and started_at > ${now('-1 day')} group by 1 having count(*) >= 2`)
const findings = [
	...stuck.map((l) => `stuck: ${l}`),
	...waiting.map((l) => `waiting on you: ${l}`),
	...failing.map((l) => `failing: ${l}`),
]
if (findings.length) post(findings.join('\n'))
```

## The test: twelve real questions

Taken from a lead bot's home, weighted to diagnosis, and answered from a copy of a real house on 3 December 2026 by an agent with only the `house` tool, on a real turn: 39 queries, three and a half minutes, $0.23.

1. How many tool calls did one worker thread make, what did it cost, where did it wait? 84 calls, mostly bash and edit, six failed bash calls, $2.03; 36 ms queued over three runs, 14m48s in the model, 1m32s in tools, and its Inbox question still open.
2. How long from start to done? A lead's workers: median 9.6 minutes to their last report, average 86. Reviews and syncs: median 1.9. A thread has no "done"; its last report to the thread that started it is the nearest thing.
3. What is stuck? Nothing running long; eight Inbox questions open, the oldest about 31 hours.
4. Where was the person kept waiting? Median and worst wait for an answer: Do 5m / 7h37m, Choose 1m / 12m, Approve 9m30s / 6h08m; 12 of 57 questions withdrawn, 1 dismissed.
5. Which runs failed, and what in common? Three, all on one runner, none past its first model call: one Claude Code login check, two Gemini bridge sessions gone a minute apart.
6. Which tools fail most? bash by count, 1,393 of 29,129; one tool failed all 48 of its calls. bash fails 3.2% of the time for Opus, 8.8% Astra, 10.6% Sol, 13.2% Luna.
7. Did runs get slower? From 2 to 3 December, Astra went from 29 to 170 seconds a run and Sol from 57 to 235, both making more tool calls per run; Opus and Luna got faster.
8. What does a day cost? $294, $249 and $197 at list price on 1, 2 and 3 December; 45% of the last in the lead's home thread.
9. How many runs at once? 16 at the peak, against a lead's aim of six workers.
10. Which script runs most without posting? One every two minutes: 420 quiet runs, 32 posted.
11. What changed after the last restart or update? Can't tell: no restart or version is recorded anywhere but the log file.
12. What landed, and whose work was sent back? Can't tell: messages mention commits, but nothing records a push or a review's verdict.

## Directions

- A, ask what's there: the `house` tool and views, and tool calls in the tables. No change to what threads hold. Answers ten of the twelve. This is what's built.
- B, one surface: A, then the two missing facts as trail steps (the house started, on which version, and its runners coming and going; a report's outcome: done, blocked, declined, landed with its commit), and Usage reading `arbe_spend` instead of its own copy. Answers all twelve and deletes a second projection. Each step is a change to what threads hold, so each would be its own commit with its example.
- C, export traces to OpenTelemetry and look in Grafana or Jaeger. Not taken: a second store and a server to look after, and agents can't ask it.

What B would delete or merge: Usage's in-memory ledger, about 450 lines, whose panel and endpoints would read the same tables; restarts and runner lines moving from the log into the trail, leaving the log for stack traces and without the owner key; per-thread readers like a thread's trail or usage becoming named queries over the same views.

## Follow a Sentry issue

For Oskar’s house, name the project `oskarrough/arbe` so other projects stay out. `sentry issue view ARBE-6` shows the stack and release. After landing a fix for that issue, resolve it with `sentry issue resolve ARBE-6`; `sentry issue tags ARBE-6 release` tells you whether it fired on the new commit or on an older house still waiting for Update.
