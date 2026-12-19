# Observability

With a dozen agents working at once it gets hard to say what took so long, what failed and what it all cost. arbe writes everything down, so you can ask. This part is young: most of it sits behind a module that's off by default.

## Ask an agent

Turn on the `house` module in Settings → Manage modules. Then any agent can look things up:

> Which runs failed this week, and what do they have in common?

> What did yesterday cost, and which thread spent the most?

It reads the house's own tables, read-only: threads, runs, tool calls, questions and spend.

## Look yourself

- Usage, in Settings: tokens and cost per thread, model and day.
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
