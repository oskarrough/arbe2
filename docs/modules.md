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
- `usage`: the tokens each thread and the whole house spent
- `mermaid` and `html`: diagrams and small interactive pages, right in the thread
- `thread-status` and `terminal-status`: see what's working, waiting or done

Off until you turn them on:

- `inbox-bot`: start a Hands off bot in Inbox to follow loose ends across threads. Its shared window follows the owner's Inbox. New messages wake it right away. If it’s busy, it checks all the changes together when it’s free. Answering, dismissing or withdrawing a question hides the window until the bot updates it. It’s instructed not to commission work, but can still ask agents questions.
- `dreams`: bots look back at night and keep what should last
- `hooks`: start a task from a GitHub push, a failed CI run or any POST
- `checkouts`: each thread works in its own checkout of a repo
- `web-search`: agents can search the web
- `canvas`: a canvas per thread that people and agents draw on together
- `matrix`: ask your bots from a Matrix room
- `pi-sessions`: move threads to and from pi
- `house`: ask the house about itself, in SQL

Each one is a file in [modules/](../modules), and the top of the file says what it does and which settings it has.
