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

Would a typed record in a thread fill itself from plain chat, well enough that you read it instead of scrolling? That flips Notion and normal chat alike: the chat log stays the source of truth so nobody has to fill out forms, while Jev and live views act as disposable lenses over it. One module, off by default: declare a type, a Jev rule that runs on each new message off the render path (cached by message and predicate), and one live table in the thread. A score in the grey zone, about 0.4 to 0.7, shows as a one-click confirm.

Open: a yes or no from Jev can't turn a message into free-text fields, and LLM extraction could eat the week or erode trust. One way around it is filling rows from what the message already has (author, link, excerpt) plus closed-set `jev-choice` fields like status, kind or owner from thread participants, and backfilling a new rule over the last 30 messages so you test trust in ten seconds instead of waiting days for traffic.

## Three kinds of function

The three speeds aren't about Lisp. They are three kinds of function: code that gives the same answer every time, a decision model like Jev that answers a closed question with a score, and an agent's turn on a chat model. The dreams module already chains all three in JS: SQL picks the messages, Jev screens them, and a bot's turn keeps what should last.

What's missing is the way down. Today anything new starts as an agent's turn and stays one, however often it repeats. Work an agent does the same way every night could become a Jev question, and a Jev question that never surprises could become a line of code. Each step down is cheaper, faster and easier to check. The house would then hold a function it can call without waking a model, which a later request can find and build on, so it grows a vocabulary by being used, while it runs, with no commit to a repo.

Using a function and changing one are two acts. An agent calling what exists is cheap and safe; an agent defining or redefining something changes the house for everyone, and wants a record you can roll back.

The hard problem then flips from friction to entropy: how do you keep a house from turning into an attic when a change takes three seconds? Defaulting every new function, type and view to its thread (carried on fork, rolled back by replay) and promoting to house scope only on purpose is one answer.

Open questions:

- Who notices that work repeats: the person, the agent doing it, or a bot's dream?
- Where do these functions live so people and agents can read, run and remove them? A scheduled task's script is the nearest thing arbe has, and it belongs to one task.
- How do you know the cheaper version is still right? Replaying it against recent history is one check; sending it back up to an agent when it starts missing is another.
- Should defining one need a person's yes, as in "Quote is approval" below?
- Should live views stay inside one thread or sidebar slot while Solid owns the core shell, rather than rebuilding the UI?

## Soft grants without shell access

Inviting a friend today means handing them bash on your runners. Could a bounded, no-shell layer for records, views and rules let guests and untrusted bots act inside a house safely? Combined with Jev, grants could check meaning as well as field names: routine changes pass above high confidence while uncertain ones route to Inbox.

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
