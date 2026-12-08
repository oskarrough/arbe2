# The thread is the log

If a thread changes name between a question and its answer, you should be able to see the rename between those two messages. You shouldn't have to know there's a thing called a _trail_. I'd change where we show what happened, not where we store it.

## What you see today

Click the thread title and Details opens beside the conversation. It shows the thread as it stands: related threads, tasks, settings and usage. Trail is a sibling tab, not a section in Details. On a phone it's a page in the side panel's list. It shows the newest 200 steps, oldest first, with times. A “posted” line takes you to the message. In the other direction, right-click a message and choose “What happened”: the panel shows its whole story, including runs that took that message together with others. “Whole trail” leaves that filter.

`arbe read 12` prints messages. `arbe trail 12` prints the steps with times; `arbe trail 12 --message 81` prints the story of message 81. Neither the page nor the CLI normally puts a rename between the messages it separated.

There aren't two transcripts. A [step](../api.md#the-trail) is a Pi entry in a second conversation owned by the thread, written in the same commit as the thing it records. `posted` refers to the message and records whom it asked at send time, not its body. A director can make a different pick later. An answer that asks no one in turn has no second “posted” line. Most steps, like a skipped task or a rename from one title to another, have no message equivalent. `arbe_trail` is the SQL view of those facts, not a third author of them.

## 1. Rename the separate view (small)

```text
Thread                       Details | Activity
Oskar   Is it ready?         09:14  Oskar asked Ada
Ada     Ready.               09:15  Renamed Draft to Launch
                             09:16  Ada answered
```

Call the tab “Activity” and the command `arbe activity 12`; keep the message menu and `--message`. This fixes an odd word. You still need two views to find out what happened between two remarks. A label, CLI spelling and docs change; scripts calling `arbe trail` must change. No data converts. Agents' messages and tools, the HTTP route, socket views and house events stay as they are.

## 2. Show what happened where it happened (medium; my pick)

```text
Oskar → Ada   Is it ready?
              ▸ 12 quiet checks
              Renamed Draft to Launch
Ada           Ready.
```

The rename gets a quiet line because neither message tells you about it. A changed runner or a skipped task with its reason earns its place the same way. An ordinary exchange gets no extra rows at all: show the addressee on the question and the error on a failed answer. Don't add “posted”, “started”, “answered” or a disclosure under every reply. A string of quiet task checks gets one count; open it for the timed lines. Older steps disappear into the thread's existing memory fold with the messages around them.

“What happened” opens the selected message's whole story beside it, including routine steps and any late outcome. It doesn't move that outcome back in time in the thread. Details stays; the separate Trail tab goes.

Use `arbe read 12 --steps` to print the interleaved history, routine steps included. Use `arbe read 12/81 --steps` for that message’s story instead of `arbe trail 12 --message 81`. Plain `read`, message links, `threads` and what gets delivered to an agent remain messages only. A rename does not wake an agent, mark the thread unread or spend context. The old CLI spelling goes; the existing trail API, SQL and event names needn't change for the sake of the page's vocabulary.

This is two reads drawn as one, not a new thread contract. Use house entry IDs for order, not wall-clock seconds. The live step feed covers only the latest 200 steps; sticking it beside the latest 50 messages loses steps in a busy thread. Add before/after bounds to the step read, with a count limit as well as ID bounds: a task can check a hundred times between messages. Return a count for consecutive quiet checks and page through their details only on demand. Page back through the gaps between messages; include steps before the first and after the last, even if there are no messages. Use `?entry=` only on request, not once per visible message: for an old message it scans forward for later outcomes.

A fork inherits messages up to the fork point. For that span, show the original thread's steps through the same point, not through the parent's _latest_ answer. From there show the fork's own steps. That reads history without copying it or firing it again. No stored records convert. The work is in display and bounded reads, not a migration.

## 3. Make the thread one stored sequence (large)

```text
Oskar → Ada   Is it ready?             message
              Renamed Draft to Launch  change
Ada           Ready.                   message
```

The page and CLI look like option 2 (the right column here names the underlying kinds). One ordered, pageable read and one live subscription spare a reader the join. A server could offer that over option 2’s separate stores too; moving the entries means the server no longer has two windows to join either. Make the mixed sequence an explicit API contract with message and step kinds; keep message-only reads for addresses, searches, normal CLI reads and agents. Only a message can be delivered, replied to, or forked from. An agent's private work stays in its own conversation.

Write new steps in the thread conversation. Keep `posted`'s routing facts even if shown on the message. Move existing steps, don't copy them afresh at the end: preserve their IDs, order and links to messages and runs. Pi forks at a conversation entry, so the fork will see the parent’s steps before that entry along with its messages. Every rebuild and event reader must distinguish inherited history from a step written here; that cost outlasts the conversion. Retire the separate step route/feed in favor of filters on the mixed read; rebuild the derived SQL rows and switch their consumers. Back up beside the store; rehearse a one-transaction startup conversion on a copy of the house. Older threads that never recorded a step don't acquire invented history.

[House events](../api.md#events) are the same in all three options. Only the documented thread kinds feed listeners, once, on commit. Runner online/offline stays house-wide. For option 3 the source changes, not the event names, payloads, scopes or the tasks waiting for them. Converting history must not fire those tasks. I'd pay for that conversion only if the two histories become expensive to read together. A nicer thread page isn't reason enough.
