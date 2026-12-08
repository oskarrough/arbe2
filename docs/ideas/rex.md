# What arbe should borrow from Rex

Borrow the way Rex lets you see and address work without opening everything. In arbe the unit is a thread, not a pane, and the lead bot is as much a user as Oskar. Sizes are rough implementation estimates, not measured.

## 1. Make the handoff explicit

Rex’s [`run` reference](https://www.superlogical.com/rex/docs/reference/cli#rex-run-flags----command) says, “Use `--focus=false` to preserve the active window.” Its split API documents a retry key so a repeat “creates nothing and returns the earlier response” ([`session.new_split`](https://www.superlogical.com/rex/docs/reference/api#sessionnew_split)). Start something elsewhere, know what you started, and don’t let a retry start it twice.

A lead already gets that shape with `send({title, body, to: "model@runner", checkout: "own"})` when checkouts are on. It starts a child and the answer wakes the lead. `send({thread: 42, body})` joins the active turn where it can; `arbe send --thread 42 --steer "…"` opts into that, and without `--steer` the CLI queues. `arbe thread "…"` starts in this shell’s folder; `arbe send --to model@runner --title "…" --no-wait "…"` starts without waiting, but the CLI has no checkout flag.

Give CLI launch the same own-checkout choice, using the [existing atomic create-and-post API](../api.md). Give the lead an explicit queue choice for follow-ups in `send`, so “check this next” doesn’t interrupt the turn writing the patch. Keep the current defaults. Workers get fewer interruptions; the lead can choose when to steer. Small: a day, no new dispatcher.

## 2. Read around a message

`threads({thread, message})` and `arbe read 12/81` open one message whole. Add a small window of its neighbours on request (`--before`, `--around`) once a worker clearly needs it.

## 3. Return to the exact reading spot

[Rex restores](https://www.superlogical.com/rex/docs/features/session-restore) “all your sessions as-is with full history” on client restart. Its [focus history](https://www.superlogical.com/rex/docs/reference/api#focus_historyreverse) lets a caller “Step back through the focus changes” it made. Those are different things: keeping work alive and getting back to where you were.

arbe already keeps work alive. Cmd/Ctrl-click opens a thread beside the current one, forks sit side by side, and the page saves the open columns in [its address](../../client/router.js) for reload and Back. Jump, when enabled, has recent threads. But the column address doesn’t tell it which message you were reading.

Restore the last reading position for each open thread on reload and Back, using the message's address. If you were following new messages, keep following instead. Keep this local to the browser. Oskar can look up a decision and return to the same part of his review. Small: a day or two, no saved workspace system.

## 4. Give repeated actions one name

In Rex a [custom action](https://www.superlogical.com/rex/docs/customize/actions) “can be bound to a key, it appears in the command palette, and it can be run from the CLI.” `rex api list` and `rex api describe` get their descriptions from [the connected server](https://www.superlogical.com/rex/docs/automate/server-api): they “always match[] that server’s version.” Its [Agents guide](https://www.superlogical.com/rex/docs/automate/agent-skill#agent-setup) reads from the installed CLI too, so it doesn’t leave the agent with an old command list.

`arbe --help` sends you to `arbe send --help` for the house commands. The [API reference](../api.md) is a file in the repo. Agents already get tool descriptions for what’s enabled, and Jump already reuses the thread menu. Don’t replace either with a generic action engine.

Try one shared name and description for the child list, `threads({under})`: Jump finds it, `arbe threads --help` explains it, and the lead learns it from the live `threads` tool. Make the CLI say if the connected house doesn’t offer it. Expand only if maintaining that one action really gets easier. This helps Oskar find it and lets workers arriving from a shell use it without reading the repo. Small pilot: a day or two. Rex’s [Key Modes](https://www.superlogical.com/rex/docs/customize/key-modes) apply shortcuts “only […] while the mode is active.” Jump already gives us that temporary scope. No new key modes or scripting language.

## Installing and updating

Rex publishes [three channels](https://www.superlogical.com/rex/docs/linux/installation#channels): stable for tagged releases, preview for tagged previews of the next one, snapshot for frequent builds. arbe needs two: stable is the tags (`#semver:*`), and main is the snapshot. Preview would be a second release process for one person’s house; skip it.

What’s worth taking is how Rex moves between them. Its [install script](https://pkgs.superlogical.com/rex/install.sh) keeps the channel you installed from on every rerun and says so: “keeping the snapshot channel that Rex was installed from. Pass --channel to switch.” Only `--channel` moves you, it “never tries another channel in its place”, and a move that goes backwards is named: “moved it from 1.2.0~preview.3 to 1.2.0~alpha.210, an older build.” arbe’s `arbe update` already follows what it was installed from and ends with `now on …`. Switching is the gap: the README says to rerun the `#main` install line by hand. Add `arbe update --channel main` and `--channel stable`, the owner’s, using the package manager that installed it, and say when stable is older than the main you’re on. Small: a day.

The script’s other habit is worth copying wherever arbe touches someone’s machine, the desktop installer and `arbe runner --docker` included: look for every missing tool first, name them all with the command that installs them, and stop with “Nothing was installed or changed.” Every change goes through one `run` that prints it, which is what makes its `--dry-run` complete. And its comments show the real output a reader will see, the way arbe’s docs try to.

## Processes that outlive a command

Rex's agent guide has an agent "Start the dev server in another tab and tell me when it's ready": it starts the server in a pane of its own, saves the pane's id, reads it with `rex capture` until the server says it's listening, waits with `rex wait --for 30s`, and stops it with `rex send-key ctrl+c` ([Agents](https://www.superlogical.com/rex/docs/automate/agent-skill)).

An arbe agent has Pi's `bash`, which waits for the command to end and keeps nothing afterwards, so a server gets `nohup … &`, a log file, and a pid to find later. How often, measured on a copy of Oskar's house on 4 December: 1,429 `bash` calls sent something to the background. 1,221 of them, in 308 threads, started arbe's own scratch servers. Every other project together made 96, in 18 threads, and 112 named no folder.

So the pain is arbe's own dev loop, not a missing agent tool. The fix is there: `try.js --detach`, which prints its address, its pid file and the line that stops it, and `try.js stop`. The workbench skill's page of pid, port and wrapper-shell rules then shrinks to one line. About half a day.

A `process` tool waits until other projects show the same numbers. If it comes, it starts small: `start` a named command on the agent's runner with a `ready` line to wait for, `read` its output, `stop` it, list the runner's processes and whose thread each belongs to. Processes die with the runner and the tool says so; no taking them back after a restart. Each has a lifetime, stopped once its thread has been quiet a day, since arbe has no session end to play the part Claude Code's background shells give theirs.

## Wind down what you started

In the same guide, "Close everything you opened" means the agent "closes the tabs and panes it created and leaves the rest alone".

arbe knows a thread's parent, and archiving one already cancels its tasks and removes its checkout. It doesn't know who started a child: anyone can create a thread with a `parent`, and the trail's `created` step has no author. So "close what I started" can't be told apart from "close anything under me", a person's thread included.

First a thread records who started it, in its own commit. Then archiving a branch: each thread in a commit of its own, so one that refuses (a bot's home) doesn't take the rest down; processes stopped before checkouts go; never a thread where a person spoke after the lead's last post, one with an open question, or one with an agent mid-turn. The answer lists what closed, what stayed, and why. Held until the first step exists.

## For later

Two small lessons from Rex's config, worth taking when we next touch settings: an unknown setting in `arbe.json` is a warning, not an error, and `rex config check` shows what a config would change before it's loaded, which `arbe config check` could copy.

And [custom actions](https://www.superlogical.com/rex/docs/customize/actions): a named action with typed arguments that a key, the command palette and the CLI all run. For arbe that would be a named prompt with typed arguments, run from the composer, `arbe do` or a scheduled task.

## What not to copy

arbe already has the better delegation loop. `send` sends a message with an author, a target and a reply that can wake the lead, not keystrokes to whatever is on screen. `schedule({after: 42, instructions: "Review the result"})` posts those instructions in the current thread when 42 is idle, even across a restart. `ask_person({body})` leaves a real question in a shared inbox with an answer routed back to its asker. Rex’s status can say a process needs you; arbe gives you somewhere to answer. And a restart doesn’t need a recipe to relaunch the agent in the right conversation.

Cut the CLI’s two-call path for sending to a new thread once #1 uses the atomic endpoint. Its recovery currently archives a thread if the first message fails; there shouldn’t be an empty thread to clean up. Drop `send --help` as the advertised way to find unrelated commands once help can point straight to them. Keep `arbe thread`: launching in this shell’s folder is a real difference, not another spelling of `send`.
