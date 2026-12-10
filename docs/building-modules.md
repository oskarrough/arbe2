# Building a module

A module is `modules/<name>.js`, or a folder with `server.js` and, for a page, `client.js`. `export const on = false` keeps it off by default; `server(core)` returns its hooks, as [server/modules.js](../server/modules.js) loads them and `core` in [server/server.js](../server/server.js) lists what it can call. Read schedule, hooks, matrix, notes and inbox before writing one: they're the patterns.

Reuse before you build. No `setInterval` poller, no listener of your own, no store of your own.

- State, retries, timers, cancellation: Pi Durable's `defineDoc`, `defineTask` (a stored sleep, not a timer), `defineSignal`, in `extension: defineExtension({tools, tasks, sections})`.
- Anything periodic, or "tell me when X": a scheduled task, with a script so no model turn runs until it finds something ([schedule.js](../modules/schedule.js), [script.js](../modules/script.js)). A module that polls on a timer makes such a task, never a loop of its own, durable or not; only a long-poll (below) holds its own request.
- Reacting to the house: its events, [client/events.js](../client/events.js), which tasks wait on with `when`; in code, the `entryStored`, `ended`, `runner` hooks.
- Asking an agent or posting in a thread: `core.send`, and `send` between agents ([send.js](../modules/send.js)).
- Live state on a page: `core.feed.define` a view; state no commit carries is a `core.feed.source` or `sourceMap` in its `sources`, Settings' status in `core.serverSources`.
- Reads across threads: the read model, `core.exact((all) => all(sql))` over the `arbe_` tables ([docs/server.md](server.md#the-house-as-sql)).
- Settings: export `configure(given, saved)`, whose answer is saved to arbe.json under the module's name; `server(core)` returns `settings` to show them. HTTP: `serve` answers `/api/<name>` and `/api/threads/:id/<name>`.
- What agents read: a tool's text and a section's `render`; both are behaviour, checked with [agent-probes](agent-probes.md).

Getting outside events in:

| Way                     | How                                                                      | Fits                                                                    |
| ----------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Long-poll outward       | the module holds one request open, as Matrix's `/sync?timeout=30000`     | a private house; the service offers it                                  |
| Scheduled task + script | the script polls an API every so often and calls `post` only on news     | a private house; any API with a status to read                          |
| Incoming hook           | `schedule({on})` takes POSTs at `/hooks/<task id>` on the hooks listener | push-only services; needs a public port, e.g. Funnel scoped to `/hooks` |
| Tailscale               | the house stays on the tailnet; only `/hooks` ever goes public           | the boundary for all of the above                                       |

A private house prefers outward ways; only a push-only service justifies a hook.

Landing one: off by default; an example only for a new promise ([AGENTS.md](../AGENTS.md#code)); a line in [modules.md](modules.md) and in [FEATURE-MAP.md](../FEATURE-MAP.md); probes rerun if it adds agent text.
