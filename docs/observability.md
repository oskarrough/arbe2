# Observability

With a dozen agents working at once it gets hard to say what took so long, what failed and what it all cost. arbe writes everything down, so you can ask. Insights is on by default.

## Explore the house

Open Insights from Settings or search for it with Cmd-K or Ctrl-K. Open it from a thread’s details to start with just that thread and its subthreads.

For a week so far, Insights compares the previous seven days up to the same time of day. A row can show zero now and still tell you what happened before. **Findings** opens the selection behind a change or a repeated error.

Pick **failed** to see how many threads had the same error. Pick an error to narrow every list to runs with that error prefix. Follow a run to its message, or choose **Ask about this** to put the selection in your draft. Back takes you to the previous selection.

Runs count when they start. A silent run posted no answer of its own, often because its messages joined another run. Failure percentages exclude runs still waiting or running. A run’s model, provider and runner come from its last recorded call, or show as unknown if there wasn’t one.

**Attention** counts Inbox questions by when they were asked. Follow a question under Longest waits to see what held it up. Wait is how long it stayed open, not time someone spent on it. Status is current, not compared. A finding about outstanding questions includes older ones too and opens All time.

Tokens and list price count each call when it happened, including module calls and compaction. Clear any outcome filter to see them. List price isn’t your bill, and a question mark means some tokens have no recorded price.

## Ask an agent

The `insights` tool lets any agent run read-only SQL across all threads:

> Which runs failed this week, and what do they have in common?

> What did yesterday cost, and which thread spent the most?

It reads the house's own tables, read-only: threads, runs, tool calls, questions and spend.

## Look yourself

- Usage, in Insights: tokens and cost per thread, model and day.
- `arbe steps 3`: what happened in thread 3, step by step.
- The same tables with plain SQL:

```sh
sqlite3 -readonly ~/.local/share/arbe/arbe.sqlite \
  'select tool, count(*) as calls from arbe_tool_calls group by tool order by calls desc;'
```

## What it can't tell you yet

When the house restarted or updated, and whether a piece of work landed or was sent back. Those are only in `arbe.log` and in the threads themselves.

## Errors

With the `sentry` module on, errors from the house, its runners and its pages go to your own Sentry project. Paste its DSN in Settings → Sentry.
