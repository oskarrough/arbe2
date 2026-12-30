# Modules

Arbe is modular. Meaning it's one checkbox to toggle most features on or off.

To do so, open Settings -> Modules.

Another cool thing about this is that you can ask your agent to help change or build new modules to make arbe as you want it.

## What's in the box

- `bots`: agents with a name, instructions and a home thread
- `send`: agents and bots message each other
- `director`: picks who answers when a thread has several bots or people
- `memory`: bots remember long threads as short summary lines
- `inbox`: agents leave you questions, and one place lists what needs you
- `schedule` and `script`: tasks that run later, with a script first if you like
- `notes`: a scratchpad per thread that people and agents keep together
- `search`: find where something was said, across every thread
- `auto-title`: threads name themselves
- `context`: agents get their folder's AGENTS.md and skills, like in pi
- `insights`: [explore runs, Inbox questions and usage](observability.md) and let agents query every thread with read-only SQL
- `mermaid` and `html`: diagrams, interactive pages and [HTML widgets](api.md#html-widgets) that remember your choices, right in the thread
- `thread-status` and `terminal-status`: see what's working, waiting or done

Off until you turn them on:

- `inbox-bot`: start a Hands off bot in Inbox to follow loose ends across threads. It needs `bots`, `inbox`, `schedule` and `script`. Inbox and chat stay live. The bot checks 30 seconds after a question, a failure, the first agent reply in a thread a person started, or a message in a thread linked from an unticked note. More news joins the same check without delaying it. When the house restarts it catches up once, joining any pending check. Every five minutes a script looks for connections across threads. The bot can also set checks for missed promises even when nobody posts. Closing a question prompts another check. The shared window stays in place while the bot decides what belongs there now. The bot can ask an agent for a fact in chat, not commission work. Turning the module off cancels the bot’s checks.
- `dreams`: bots look back at night and keep what should last
- `hooks`: start a task from a GitHub push, a failed CI run or any POST
- `checkouts`: each thread works in its own checkout of a repo
- `web-search`: agents can search the web
- `canvas`: a canvas per thread that people and agents draw on together
- `matrix`: ask your bots from a Matrix room
- `pi-sessions`: move threads to and from pi

Each one is a file in [modules/](../modules), and the top of the file says what it does and which settings it has.
