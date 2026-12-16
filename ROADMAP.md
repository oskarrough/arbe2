# Roadmap

## Module secrets

How can you spot a missing secret before a feature silently fails? One option is to show “set” or “missing” next to each secret a module needs, never its value. Letting the owner set secrets there could come later.

> Secrets work pretty great in bb, t3 and grokbot already. There's a custom UI where agents can prompt the user to enter a secret under some value, user enters it, it's stored encrypted (maybe not?) somewhere and everyone is happy.

## Inbox bot

How can the Inbox bot point out that two threads depend on the same decision without repeating a question already waiting for your answer? Proposed default: ask existing threads for facts, but don’t delegate or start work.

## Rules you can see

Could the policy inside a module live in the house as data instead of as constants in a JS file? The dreams screen is the clearest case: `SCREEN`, `REPEATS` and `KEEP` are Jev questions with thresholds, and nobody can read, test or fork them from a thread. The first try would show them in a thread and replay them against last night. The director's `RULES` prompt would go next. Each module is a few lines of policy in a few hundred lines of machinery, and only the policy would move: the Pick task, batching and restarts stay JS, and `inbox` is a contract with no policy to lift.

A scheduled task with `when`, a script and `models.classify` is already the rule: on an event, judge cheaply, maybe wake an agent. A new language would be a second spelling of it.

## Records that fill themselves

Would a typed record in a thread fill itself from plain chat, well enough that you read it instead of scrolling? One module, off by default: declare a type, a Jev rule that runs on each new message, and one live table in the thread. A score in the grey zone, about 0.4 to 0.7, shows as a one-click confirm. Open: a yes or no from Jev can't turn a message into fields, and that part would take the week.

## Ideas borrowed from Lisp

The ideas, not the syntax. None is designed yet.

- Quote is approval: an agent may write any act but only quote it, and it runs when a person evaluates it. Hands off would mean a thread may only quote.
- Restarts are the inbox: a failed run pauses and offers named ways to go on (another model, skip this file) and resumes where it stopped.
- An agent is an expression: `(map (ask sonnet review) files)` is a coordinator you can read, edit and rerun.
- The house is the image: threads, bots, tasks and settings as one form, the page a view of it.

The first two change what you can trust an agent with. The others make existing things prettier.

## One verb, every surface

Every act in the house can be written as one form, `(verb noun args)`, and the CLI, the API, the agent tools, slash commands and scheduled scripts are spellings of it. Laying them side by side shows the seams:

- Agents can start threads but can't archive, stop or fork one. Should they?
- Setting a scheduled task from the terminal needs the whole when-grammar as flags.
- `arbe send` can't say which question it answers, so two open questions in one thread are ambiguous.
- `send` does three jobs for an agent: start a thread, write to one, move the agent.
- Waiting has three shapes: an agent ends its turn, the CLI blocks, the API subscribes. Probably right, but said nowhere.
