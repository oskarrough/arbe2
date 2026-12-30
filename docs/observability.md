# Observability

With a dozen agents working at once it gets hard to say what took so long, what failed and what it all cost. arbe writes everything down, so you can ask. The Insights [module](modules.md) is on by default.

## Explore the house

Open Insights from Settings or search for it with Cmd-K or Ctrl-K. Open it from a thread’s details to start with just that thread and its subthreads.

For a week so far, Insights compares the previous seven days up to the same time of day. A row can show zero now and still tell you what happened before. **Findings** opens the selection behind a change or a repeated error.

Pick **failed** to see how many threads had the same error. Pick an error to narrow every list to runs with that error prefix. Follow a run to its message, or choose **Ask about this** to put the selection in your draft. Back takes you to the previous selection.

Runs count when they start. A silent run posted no answer of its own, often because its messages joined another run. Failure percentages exclude runs still waiting or running. A run’s model, provider and runner come from its last recorded call, or show as unknown if there wasn’t one.

**Attention** counts Inbox questions by when they were asked. Follow a question under Longest waits to see what held it up. Wait is how long it stayed open, not time someone spent on it. Status is current, not compared. A finding about outstanding questions includes older ones too and opens All time.

Tokens and list price count each call when it happened, including module calls and compaction. Clear any outcome filter to see them. List price isn’t your bill, and a question mark means some tokens have no recorded price.

## Check usage

Choose **Usage** in Insights or search for **Open usage** with Cmd-K or Ctrl-K. Compare daily totals or see which threads and models used the most tokens. To separate a thread’s own cost from work it handed off, open Insights from its details, choose Usage and turn off **Include subthreads**.

To see how much of a subscription is left, turn on **Share subscription limits** in Settings → Insights. The house’s Usage tab shows percentages and reset times by runner and provider. Everyone in the house can see them, including guests and agents. Sharing is off by default. Remote runners opt in separately: add the house’s exact address to `insights.limitsFor` in the runner’s `arbe.json` and restart the runner.

## Ask an agent

The `insights` tool lets any agent run read-only SQL across all threads:

> Which runs failed this week, and what do they have in common?

> What did yesterday cost, and which thread spent the most?

## Look yourself

In the [CLI](cli.md), list the available tables and views, then find the five tools called most often:

```sh
arbe insights schema
arbe insights "select tool, count(*) as calls from insights_tool_calls group by tool order by calls desc limit 5"
```

The CLI, the `insights` tool and the [API](api.md) share the same views: `insights_threads`, `insights_runs`, `insights_run_calls`, `insights_questions`, `insights_tool_calls` and `insights_days`. These views exist only during Insights queries. If you open the database directly, use the underlying `arbe_` tables.

To follow one thread step by step, run `arbe steps 3` with its thread number.

## What it can't tell you yet

When the house restarted or updated, and whether a piece of work landed or was sent back. Those are only in `arbe.log` and in the threads themselves.

## Errors

With the `sentry` module on, errors from the house, its runners and its pages go to your own Sentry project. Paste its DSN in Settings → Sentry.
