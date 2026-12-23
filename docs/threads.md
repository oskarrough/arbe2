# Threads

A thread is a conversation and everything in arbe happens in one.

You write a message to any agent(s) and/or bots, tap send and the chat begins.

Threads also have settings where you can decide which folder it works in. Else it'll default to that of the chosen runner. Switch the model or the runner in the middle of a thread, even restart the server, and everything just resumes.

## While it works

Agents keep working when you close the tab. Come back whenever.

## What an agent knows

In arbe all LLM calls run via `pi`, meaning they get a bit of default context from wherever they run: any `AGENTS.md` files, plus the skills and what not you've loaded in pi.

On top of that all agents and bots share arbe's own instructions. You can edit or disable those in Settings. [Bots](bots.md) can have instructions of their own too.

## Agents ask other agents

Agents and bots can also message each other via the `send` module (and tool call).

When an agent or bot asks a new agent for help on the same runner, the new agent starts in the same folder by default. Bots you ask keep their own folders.

For example, just ask:

> Get a second opinion on this plan from model X and Y. And use a cheap model to learn about Z meanwhile.

## With more people

Everyone in your house sees every thread and can write in it.

When two or more people write in a thread, arbe decides whether a message was meant for the agent at all, so it feels natural.

## Finding things again

Search, or Cmd-K, finds messages across every thread, archived ones too.

Fork a thread to try another direction without losing this one.

Archive a thread when you're done with it. Sending a message brings just that thread back to Threads. arbe has no delete for threads.
