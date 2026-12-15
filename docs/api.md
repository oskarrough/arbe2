# API and CLI

Everything the page does, you can do with a few requests. You don't say who you are; the server knows from how you came in ([SECURITY.md](../SECURITY.md)), and ignores an `x-user` header or a `?user=`. On its own machine you're the owner. Anywhere else you need a key, as `Authorization: Bearer <key>`: the owner's `owner.key` beside the store, or an invite's. A tailnet login alone gets you nothing. `GET /api/server` answers with `me`, the name your messages, read marks and drawings get. The owner's is `owner` in arbe.json, or their login on the server's machine; set it to the name your history has, and it stays yours. A guest is `~` and the name on their invite, so they never read as a bot or an agent.

```sh
api() { curl -s -H 'content-type: application/json' "localhost:23000/api/$1" ${2:+-d "$2"}; }

api threads '{"title": "hello"}' # → {"id": 3}
api threads/3/entries '{"body": "what machine is this?", "to": "sonnet@laptop"}'
api threads/3 # the thread and its messages so far
api threads/3/entries '{"body": "and now?", "to": "opus:high@laptop"}' # same agent, new model
api threads/3/fork '{"at": 5}' # a new thread from message 5
api threads/3/stop '{}'
```

A message's `to` says whom it asks: an agent like `sonnet@laptop` or `opus:high@laptop`, `model:thinking@runner` with each part but the runner optional, a bot's name, or `null` for nobody. That string is how you write one by hand, and every `to` takes it: a message's, a bot's, a scheduled task's. The object `{runner, model, thinking?, dir?}` says what a string can't: `dir`, the folder the agent works in. A model the runner can't run, one pi doesn't know or knows only from a provider with no login there, is refused when the message is sent, naming the closest models it offers; part of a model's id is looked for among the runner's `offers` first, so `terra@laptop` is `openai-codex/gpt-6.1-terra` when that's offered. A bot can be `{name}` or `{home}`, its home thread's id, as the page's pick keeps it, so a rename doesn't lose it. Inside, a message holds the bots it asks by their homes, and the API shows them by the names they have now. Leave it out in a group (the thread's agent plus bots, at least two) and the director picks who answers, or nobody; people don't count. The message is saved first and its pick lands after it, as a route entry (`arbe.route`, `{message, to, picked, pickedNobody?}`) that reads and the socket show as that message's own `to`, `picked` and `pickedNobody`, the last true only when the director's model chose nobody; the POST answers as soon as the message is saved, with `direct: true` and an empty `to`, and whoever needs the pick waits for its route on the socket. The `@name`s that open a body ask those bots, and only them, for this message: "@Lens @Sal what do you think" asks both. A bot that isn't a member answers as a visitor, without joining: the thread's `agents` show it with `visiting: true`, the director doesn't count it, and a reply with no `to` still goes back to it as the last asked. Naming it in `to` without an opening @ makes it a member. An `@name` further into the body only refers to the bot and asks no one. Failed picks ask the thread's agent and record the failure in `picked`; without a thread agent, nobody is asked. Solo chats ask whoever the thread asked last.

Stop ends every agent's and command's work in the thread. If anything was working, it writes a message from whoever pressed it, `stopped: true` with the body `stopped`: everyone sees who ended the run, it asks no one, and the agents read it with what they're handed next.

A message's `key`, 1 to 100 characters, dedupes it within its thread: a repeat with the same key returns the first message instead of posting again, even after a restart. It's scoped to the thread, so the same key in another thread is a different message; reused for a different body or `to` in the same thread, it still returns the first. Creating a thread takes the same `key`, scoped instead to thread creation, so the same text can't collide between the two. The CLI sends a fresh one with every send, so a retried request can't double it.

What you're writing in a thread is a draft on the server, yours alone: `{key, text, images, pick}`, where `pick` is whatever the page chose to ask next (an object, or `null`) and `key` is the key its message will be posted with. `POST /api/threads/:id/draft {key, text?, images?, pick?, page?}` saves it as you type: the fields you send replace the ones kept, so a page sends its text half a second after the typing pauses and its images only when they change. Posting the message with the draft's `key` empties the draft in the same commit, so a reload right after Send, or another device, never finds it again. A save under a key that was already sent changes nothing and answers `{draft: null, sent: true}`, so a save that was on its way when Send went can't bring it back, and posting again under that key returns the first message. The feed's `draft/<id>` (and `draft/new`) is yours alone, one row: `{draft, page}` after a save, with the `page` you sent so the one that saved can skip its own, and `{draft: null, sent: key}` once a message went under that key. A fork starts you with the pick you had in the thread you forked. `GET /api/threads/:id/draft` answers `{draft}`, `null` once it holds nothing.

A thread you haven't started has a draft too, one per person, at `GET` and `POST /api/draft`, the same way; every page of yours hears it change on `draft/new` as `{draft, page}`. Sending it makes the thread and its first message in one step: `POST /api/threads {title, key, body, to?, images?, steer?}` creates the thread and posts the message in one commit, answering `{id, entry, to}`, so there's never a thread without the message it was made for. The message asks whom `to` names, unless its opening @s name bots: then it asks only them, as visitors, and a model in `to` becomes the thread's agent without being asked, there for whatever you ask it next. Under the new-thread draft's key, the same commit empties that draft but for its pick, kept under no key for the next thread, and its pages hear `{draft, sent: key}` on `draft/new`. A save under a key a thread was already made with does nothing and answers `sent`, and sending again under it returns the first thread and message.

An agent's answer, `send` or `ask_person` shows images the way a person's message does. Each `![](path)` outside code, a png, jpeg, gif, webp or bmp on the writing agent's machine (`~` is the runner's home, a relative path its folder), is read through its runner, shrunk to pi's 2000×2000 and 4.5 MB like the read tool's, and becomes one of the message's `images`, up to 8; the body keeps the words around it. One it can't show stays in the body as `(couldn't show path: why)`. The message carries the images to the receiving thread, where both people and the agents it asks can see them. An answer back to an asking thread carries the images too.

A thread's messages, from `GET /api/threads/:id` and the feed's `thread/<id>`, name their images rather than carry them. So do questions in `GET /api/inbox` and the `inbox` feed: each is `{type, mimeType, url, width, height}`, its size as the page shows it, so its place is held before it loads. `GET` its `url` for the bytes; a message never changes, so a browser keeps them for good and fetches each only when it scrolls into view. Drafts keep the bytes, and agents are handed the images themselves.

A bot that sends a message with its `send` tool into a thread it's in, or one it opens for other bots, speaks there as itself: its message carries `posted: true`, which marks it as an agent's, as `answer` does, so it never counts as a person's.

A message its author takes back leaves a withdrawal entry (`arbe.withdrawal`, `{message}`). Reads leave the message out; the feed removes its message id with `del`, and an agent's memory keeps its place as "(took back a message)".

Every message carries `createdAt`, the ISO time the server wrote it; one brought in from a pi session keeps pi's time.

A message's id is counted across the whole house, so it is the message's address: arbe writes it `thread/message`, like `141238/141700`, and takes the id alone or the page's link to it, `?thread=141238&message=141700`, as well. `GET /api/messages/:id` answers `{thread, title, entry}`, the message as the thread that wrote it shows it; `?thread=` asks for it as another thread shows it, as a fork shows its parent's messages from before it forked. The entry is shaped as a thread page's, but alone: `showName` and `to` say what they would with no message above it. One its author took back comes with only its author and `withdrawn: true`. A thread that doesn't show it is a 404 that names the thread that does, one that doesn't exist a 404 `Thread not found`, and an id that's no message a 404 `No message <id>`. A link is read by its numbers in the house you ask, whatever house it names. Agents open one with `threads({message})`, the CLI with `arbe read 141238/141700`, and the page's link opens its thread scrolled there.

Every message returned by `GET /api/threads/:id` or the `/ws` feed arrives already shaped for the viewer asking:

- `showName`: whether the author's name (`data.author`) should show above this message (true when the author changed from the last one who isn't the viewer, after an hour gap, after a crossed row or scheduled run, or when `to` names a reply target)
- `voice`: the row kind — `mine` (the viewer's own message), `said` (written here by someone else), `sent` (`→` cross-thread answer back to another thread), `received` (`←` cross-thread message from another thread), `run` (a scheduled task's fold), or `stopped` (who pressed Stop)
- `to`: in a group thread, the person an agent's answer replies to when it isn't the message right above or the newest message someone wrote
- `otherAuthor`, `otherThread`, `otherLabel`: for `sent` and `received` rows, the far side's author, thread id and display label
- `clamp`: true when written by a person or by the viewer; `failed`: true on an error; `picked`: the director's reason when present, and `pickedNobody`: true when its model chose to ask no one, false for a pick that asks someone, or one that failed or met a mentions-only thread and asks no one

Successful API writes (`POST` and `DELETE`), except the cookie exchange at `/api/me`, include `seq` and `boot` in their JSON response: the feed's version and boot id once that write's commit was published. Passing `key` (or `?key=` on `DELETE`) on runners, bots, archive, title and inbox dismiss makes those writes idempotent, the same way posting and thread creation are.

With the `inbox` module on, the agent's `ask_person({body})` tool posts a message with `waitingOnPerson: true`. A thread can hold several. Each stays open until a person answers it, with a message whose `re` names it, or dismisses it; or the agent that asked takes it back with `ask_person({withdraw: "why", question?})` once the answer reached it some other way, which posts a message with `withdraws: <question id>` and the why as its body (another agent's withdraw fails and changes nothing). Taking back a question by number after it closed reports whether it was answered, dismissed or withdrawn, without changing it. Nothing else closes it: not the person's other messages, another agent's post, a scheduled task's run posted in their name or a Stop. Thread views and lists return `status: "waiting"` while any is open, and the thread's row lists the dismissed ones' ids as `dismissed`. The agent reads an answer starting `[Answering question <id>: "<its first line>"]`. This takes precedence over live work and unread-answer status. It is derived from messages, not stored separately. The tool returns at once, so the agent may carry on or end its turn; the CLI's `send` and `wait` stop waiting once only the question is left. A thread's `busy` says whether it has work whatever its status shows: an agent answering or waiting for its runner, or a director pick. With a question open and an agent still answering, it's `waiting` and `busy`, and `wait` waits for the answer. A thread whose work waits for an offline runner is `offline`, and so is each agent waiting there: someone has to start that runner. The `terminal-status` module writes both to a runner's terminal as the [Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)'s `blocked`, a question with `kind: "question"`.

With `notes` on, `GET /api/threads/:id/notes` and the feed's `notes/<id>` row give the pad's `text`, last editor `by`, time `at`, revision `rev`, and `mentions: [{id, title, state}]`. A mention names a thread by its quoted title (`@"its title"`) or links to a thread by number (`[title](/?thread=N)`). A numbered link also includes `link` (the original Markdown), and its `title` is the link text as written, even if the thread is renamed. Its state is `working`, `waiting` (on a person), `offline` (waiting on its runner), `failed`, `done` or `idle` (no outcome yet, or stopped). A thread's latest run outcome still counts after someone reads it; a change to the mentioned thread sends a feed update without changing the note's revision. `POST` to the same URL with `{text, base}` to merge an edit from `base`, or `{add, tick, edit, remove}` to change named lines. The pad also reports `lineEdits: [{by, at, rev, lines}]`: the last editor, time and revision of its current nonblank lines that have tracked edits, grouped by edit with zero-based line numbers. No earlier text or deleted lines are kept.

Everything a page hears from the server comes over one versioned feed on `/ws`. Subscribe with `{"sub": "<view>", "after": <seq?>, "boot": "<boot?>"}`, unsubscribe with `{"unsub": "<view>"}`, or ask to catch up to a write's version with `{"sync": "<view>", "seq": <seq>}`. Views are `server`, `runners`, `bots`, `inbox`, `threads`, `archived`, `schedule`, `schedule/<id>`, `memory/<id>?room=<n>`, `usage-limits`, `usage?since=<ms>&timeZone=<zone>`, `usage/<id>?since=<ms>`, `thread/<id>`, `agents/<id>`, `trail/<id>`, `events`, and your own `draft/<id>` and `draft/new`. The server sends ordered envelopes:

```json
{
	"view": "threads",
	"boot": "9f2a...",
	"seq": 48211,
	"reset": true,
	"put": [
		{
			"key": 170311,
			"seq": 48207,
			"row": {
				"id": 170311,
				"title": "...",
				"status": "done",
				"unread": {
					"answers": [
						{
							"id": 170342,
							"author": "sonnet@laptop",
							"createdAt": "…",
							"opening": "Done: …",
							"failed": false
						}
					],
					"more": 0,
					"toPerson": true
				},
				"latest": 170342
			}
		}
	],
	"del": [170200]
}
```

`reset: true` is the full bootstrap (and what a reconnect gets after a restart, mismatched `boot`, or eviction); later updates send only changed rows in `put` and removed keys in `del`, and a reconnect with `after` and the current `boot` gets only what changed since that `seq`. In `threads`, each row's `latest` is the id of its newest message (its own id until it has one), so thread rows sort by latest activity; its `unread` is `{answers, more, toPerson}` for an open, idle thread you wrote in with an answer or failure you haven't read, else `null`. `answers` lists up to three `{id, author, createdAt, opening, failed}` newest first, with the first line as `opening` (at most 180 characters). `more` counts the rest. `toPerson` is true when the newest answers a person's own message, not an agent's or a scheduled task's. Reading the thread (`POST /api/threads/:id/read`) clears `unread`; each family's root row carries `family: [{id, depth}, ...]` and descendants carry `root`. In `bots`, each row carries its server-computed `color`, `defaultColor`, `customColor`, `working` and `status`. In `thread/<id>`, key `"thread"` holds the thread's row, `people` and `earlier`, and integer entry ids hold the shaped messages (the newest 15 on bootstrap, then every new message as `put`, a later director pick as a `put` of the same key, and a withdrawal as a `del`).

In `agents/<id>`, each of the thread's agents has three kinds of row, keyed by its conversation: `<agent>/live`, what it does now as `{run, message, tools, delivery}` (the message it's writing, each tool call with its `args`, and the delivery it answers with the messages it `held`); `<agent>/cut`, its newest compaction as `{id, model, first}` (the summary, and the first message it still reads whole), or `null`; and `<agent>/<entry id>`, each conversation entry, as far back as the thread's newest page, an image in it without its bytes, and its long parts as their first 200 characters: a tool's output, a thought or a string argument of `bash`, `read`, `write`, `edit` or `codemode` over 2,000 characters, with `length` set to the whole's length on the message or thinking block, and on a tool call the length of all its arguments as JSON; an answer comes without `api`, `responseId`, `rawStopReason`, `providerThinkingLevel` and `durationMs`, its usage as only `totalTokens`. The cut's summary comes the same way while it lies above the view's first message, and whole once a view reaches it. `GET /api/conversations/<agent>?entry=<entry id>` gives one entry whole, shaped as its row here. `agents/<id>?from=<message id>` reaches back to that message's turns instead, and `?from=0` to all of them. In `trail/<id>`, the thread's newest 200 trail steps, keyed by `id`, each as `GET /api/threads/:id/trail` gives it. `events` is the house's events as they happen, `events?thread=<id>` one thread's, `events?under=<id>` a thread's and every thread's below it ([Events](#events)). Fetch earlier messages with `GET /api/threads/3?before=<id>&last=50`, and subscribe to `agents/3?from=<its oldest id>` for their agents' turns.

```
GET    /api/server                     modules, settings, `me`, who the server takes you for, `house`, its name, `client`, what a reload of the page gets,
                                       `startedCommit`, the checkout’s commit at startup (null outside a checkout),
                                       `commit`, the checkout's current HEAD or the global install's commit (null for a release), and
                                       `install`, a global install's {by, from, tag, newest, newestTag, checked}: its package manager,
                                       the line it was installed from, the release tag of its commit if it's one, the newer
                                       commit that line has now, its tag if any, and {at, error}, when it last looked and why that
                                       failed; `release` and `staged` name the running and waiting releases, `releaseChecked`
                                       gives {at, error} for the last release check, null until it finishes;
                                       `checkout` is `git` or `jj` if the house runs from a checkout, otherwise null
GET    /api/changes?since=<commit>     {commits: [{subject, at}]}: the commits since that one, newest first; without
                                       `since`, the newest 20; an installed release gives its release notes instead
GET    /api/changes/coming             {commits: [{subject, at}]}: what an update brings that the house doesn't run yet,
                                       newest first: a checkout's commits since it started, up to main as its last check
                                       fetched it, a global install's newer commits, or a staged release's notes
POST   /api/me                         with the owner key or an invite's as a bearer: answers {me} and keeps it as this browser's cookie
POST   /api/link                       {link, local, fix, serve}: the asker's own key as a link, to bring another
                                       device in, the owner key for the owner, a guest's own invite's for them; at the
                                       address invites carry, or for the owner a Tailscale Service's when one serves
                                       the house, `local` at the one asked; `fix` as in GET /api/invites
GET    /api/invites                    {invites: [{name, at, link, message}], address, serve, fix, share, machine}; fix,
                                       what Serve lacks:
                                       tailscale, magicdns, https, operator or serve, or `service` when only a Tailscale Service
                                       serves the house, which friends on other tailnets can't reach, or `address` when
                                       nothing answers at the address `arbe server run --address` set; `serve`, the line that shares it,
                                       `tailscale serve --bg <port>`, or with `--https=<port>` for a named house (`arbe house`)
POST   /api/invites {name, share?}     {name, key, link, message, fix, serve, share, machine}; inviting again replaces the key.
                                       `message` is null until guests can reach the house. Optional `share` saves the Tailscale share link.
POST   /api/share {share}              save the Tailscale link for future invite messages, or clear it with an empty string
DELETE /api/invites/:name              from the next request the key opens nothing, their sockets close, their runners'
                                       keys go and the scheduled tasks that run as them end
POST   /api/backup                     the owner’s: {folder}, an absolute path on the server's machine, new or empty; writes a consistent copy of the store and arbe.json there, readable only by the server's user, as {folder, files: [{file, bytes}], ms}; 409 when it holds anything
POST   /api/restart                    {restarts: true}; anyone in the house can restart it
POST   /api/checkout/check             fetches origin's main in a checkout: {ahead, behind, at, canUpdate, newest, dirty, onMain}, with counts
                                       against HEAD, the tip of origin/main, whether there are local edits and whether HEAD is on main;
                                       {error, at} if it couldn't check, null outside a checkout
POST   /api/update                     the owner’s: stages the newest release, has a global install fetch its newest, or
                                       fast-forwards a clean checkout on main after checking origin again, then restarts.
                                       A checkout that can't fast-forward or restart in place is refused
GET    /api/read                       the SQL tables’ state and row counts; `?check` compares them with the store
POST   /api/read {rebuild: true}       the owner’s: starts rebuilding those tables
GET    /api/runners                    each runner's row, every one open to anyone in the house; `offers` are the models pi has scoped there, and
                                       `levels` maps a model to the thinking levels it can use, as pi's Shift+Tab
                                       cycles them (`["off"]` for one that doesn't think), for its offers, its
                                       default and every model it has run. A `to` asking a level its model
                                       can't use is saved as the nearest one it can, as pi clamps it. `box` is
                                       true for one that last connected from `arbe runner --docker`'s box. `hasModelLogin` is
                                       false if pi has no model available beyond echo, even if its offers are scoped.
POST   /api/runners {name}             a new key, replacing any old key for that name, and the commands that connect it:
                                       `arbe` with arbe, `connect` without. If a guest issued the key, `by` names them.
                                       For a runner whose row has `box`, both commands end in `--docker`. `address` and `serve` as in GET /api/invites
DELETE /api/runners/:name              revokes the key and closes that runner’s connection
POST   /api/runners/:name/rename {name}  a new name, anyone's to give: what asks it follows, a connected one keeps working;
                                       a name a runner or a bot has is refused
GET    /api/runners/:name/available    every model pi is logged in for there, as a list of names; the runner row’s `offers` are its scoped ones
GET    /api/runners/:name/logins       each provider pi can log in to there: {id, name, oauth?, subscription?, key?, configured?}
POST   /api/runners/:name/login {provider, type}  starts a login, `type` oauth or api_key, and answers with its first step:
                                       {login, version, events, prompt?, done?, error?}; `events` are pi's (auth_url, device_code, info, progress)
POST   /api/runners/:name/login {login, answer and asked? | cancel? | version}  answers prompt `asked` (its `id`), cancels, or waits up to 25 s for
                                       the step after `version`. Answers go to the runner's pi and are kept nowhere on the way
GET    /api/threads                    each thread's row; its `parent`, or `conversation.parent` for a fork, places it in a family
POST   /api/threads {title, parent?, tools?, key?, body?, to?, images?, steer?, checkout?}  with a body, its first message in the same commit; `checkout: "own"` puts its agent in a checkout of its own (`checkouts`)
GET    /api/draft                      {draft}: yours for a thread not started yet, or null
POST   /api/draft {key, text?, images?, pick?, page?}  saves it, as a thread's draft saves
GET    /api/threads/:id                its row, people and its newest 50 shaped messages, with `earlier` when there are more; `?last=n` newest n, `?before=id&last=n` the page before one, `?after=id` those after one, `?all` every message
GET    /api/threads/archived
POST   /api/threads/:id/archive {archived}
POST   /api/threads/:id/entries {body, to?, images?, steer?, key?, re?}   `re`, with inbox on: the ids of this thread's questions it answers
POST   /api/threads/:id/withdraw {entry}  takes back your message (its id) while no agent has read it: {withdrawn}, or an error once one has
POST   /api/threads/:id/fork {at, title?}  your pick from this thread comes with you
GET    /api/threads/:id/draft          {draft}: yours, or null
GET    /api/threads/:id/images/:entry-:n  that message's nth image, its bytes
POST   /api/threads/:id/draft {key, text?, images?, pick?, page?}  saves what you're writing; {draft}, or {draft: null, sent: true} once its key was sent
POST   /api/threads/:id/title {title}
POST   /api/threads/:id/tools {tools}  a nonempty list of tool names, or null to reset; a bot's home sets them for that bot in every thread, where it gets only what both allow
POST   /api/threads/:id/mentions-only {mentionsOnly}  true: only @mentions and named recipients get an answer, the page's Answer only when mentioned
POST   /api/threads/:id/move {conversation, runner}  moves that agent in place to another runner: its model and thinking there, its folder starting over; what it waits to answer goes with it
POST   /api/threads/:id/typing {typing}  you're typing (a beat lasts 6 s) or stopped; the director's picks wait for it
POST   /api/threads/:id/read
GET    /api/messages/:id               {thread, title, entry}: that message, as the thread that wrote it shows it, or `?thread=` another
GET    /api/threads/:id/trail          what happened, step by step, oldest first; `?entry=id` that message's story only
POST   /api/threads/:id/stop
POST   /api/threads/:id/compact
GET    /api/conversations/:id          an agent's own conversation, tool calls and all; ?entry=<id> just that entry, whole, as an `agents/<id>` row
GET    /api/conversations/:id/prompt   the instructions and tools that agent's last request ran on, as Pi handed them to its provider:
                                       {at, sections: [{key, from, text, updated?}], tools: [{name, description}]}, its
                                       prompt's sections in order; `from` is who adds it (`arbe`, `pi` or a module's name, null
                                       for a module that's off now), `updated` when one changed mid-thread. How the provider
                                       places such a change, as a named update there or the new text up top, is its own.
                                       `at` is that answer's time, null and both lists empty before its first answer, a fork's
                                       included
```

### The trail

A thread's trail is what happened in it, one step at a time, like Temporal's event history. Each step is written in the same commit as what it records, as an `arbe.trail` entry in a conversation the thread keeps for its trail, so a restart can't lose it and reading the thread's messages never reads it. `GET /api/threads/:id/trail` answers the newest 200 steps, oldest first; `?entry=<message id>` answers that message's story whole. `arbe trail N` prints the same, and `--message id` one story. Each step is `{id, thread, entry, at, kind, text, …}`: `entry` the message it's about, `at` epoch milliseconds, `text` the step as a plain line, and by `kind`:

- `fired` `{task, instructions, schedule, recipients, runner?, script?}`: a scheduled task posted this message, with the task as it stood for this run, edits included: what it said, when it runs, whom it asked, the runner of one that starts a thread each run, and a hash of its script, so two runs compare without replaying its edits; `skipped` `{task, why}`, with no `entry`: a run it skipped, or the one that ended it; `ended` `{task, why}`, with no `entry`: it ended by itself, its runs done or its end time come, or its script said done; `script-ran` `{task, said?}` or `{task, failed}`, with no `entry`: a run whose script posted nothing, with the first line it printed, or whose script failed
- `posted` `{author, to, direct?, picked?}`: a message to whom; `direct` when the director picks
- `waited` `{ms, held?}`: the director's quiet before its pick, `held` when someone's typing kept it waiting
- `picked` `{to, picked?, over?, chose?}`: whom the pick asks. `chose` is how it chose: `{model, outcome, ms, waited, choice, confidence, candidates, read}`, `read` the ids of the messages it read, or `error` when it failed; `over` when the author's next message took over
- `started`, `answered`, `failed` `{reason}`, `stopped`: an agent's run, with its `agent`, the messages it `held` and `run`, the run's id, the same on each of its steps; `answered`, `failed` and `stopped` give its `conversation` too, and `answered` names its `answer`
- `nobody`: the message asked no one and nothing started
- `withdrawn`: its author took it back
- `asked` `{by, held}`: an agent left this question for a person, from the turn answering `held`
- `question-answered` `{by}`, `question-withdrawn` `{by, why}`: an agent's question closed, by the person who replied in the thread, or taken back by the agent that asked it

What changes about the thread itself is a step too, with no `entry`, so its past can be read back as well as its present:

- `created` `{title, parent?, held?}`, `forked` `{from, at, title}`: the thread began; a `created` an agent's `send` made carries `held`, the messages that turn answers, its thread being the `parent`
- `renamed` `{from, to}`, `archived`, `unarchived`, `mentions-only` `{mentionsOnly}`, `tools` `{tools}`
- `joined`, `changed` `{agent, conversation, model, thinking?, runner, folder}`: an agent's first message here, and each time it moves to another model, runner or folder; `conversation` is the same through every change and rename
- `bot-created` `{bot, to}`, `bot-changed` `{bot, changed, from?, to?, instructions?}`, `bot-forgotten` `{bot}`, in the bot's home: `changed` lists `name`, `agent` or `instructions`, with the old name as `from`, what it runs as now as `to`, and its instructions whole
- `checkout-made` `{path, parent}` or `{path, tip}` when made again, `checkout-removed` `{path, branch}`, `{path, tip}` or `{path, discarded}` with the last commit holding the work pruning let go, `checkout-kept` `{path, why}`: a thread's own checkout, with `checkouts` on
- `scheduled` `{task, by, schedule, instructions}`, `edited` `{task, changed, …}` with what the edit set, `task-paused` `{task, note?}`, `task-resumed`, `cancelled`, and `ended` `{task, why}`: a scheduled task's life, beside its `fired` and `skipped`

These begin with the version that writes them: a thread made before has no `created`, and its first such step is its first change since.

An answer that asks no one in turn writes no `posted` of its own: its run's `answered` or `failed` is its story. The trail keeps no tokens and no transcript; an agent's conversation has those.

By hand, `select at, text from arbe_trail where thread_id = 140844 order by id desc limit 20`; see [the house as SQL](server.md#the-house-as-sql).

Modules add routes under their own names. Each of these needs its module on:

`GET /api/threads/:id/thread-status` (and the `thread-status/<id>` feed) answers one `{id, title, reason}` per open descendant, not the thread itself. An archived thread is skipped, but its open descendants are included. `reason.kind` is `question` (with `inbox` on; `address`, `text`, and `working: true` if work continues), `working` (`since`, epoch milliseconds, if known), `offline` (`runner`), `thread` (`thread`, the target of an active `schedule({after})` wait, with `schedule` on), `failed` (`text` and `address` when there is a message), `done` (`text`, `address`) or `idle`. The first line of a message is `text`; every `address` is a `thread/message` address. Reading an answer or failure does not clear it from this list.

```
GET    /api/context?runner=name&dir=folder    the skills there; leave out dir for the runner’s folder
GET    /api/search?q=words                    matching messages across threads, best first
GET    /api/house?sql=select                 a read-only query over arbe's own tables and the house_ views: {columns, rows, more}, at most 200 rows, stopped after 5 seconds; without sql, the views and tables with their columns
GET    /api/usage?limits                     subscription windows by runner and provider: status, fetchedAt, windows (label, remaining percent, resetsAt); times in epoch milliseconds, unknown times null
GET    /api/usage?since=ms&until=ms&timeZone=   tokens and cost across the house; days by timeZone's clock
GET    /api/threads/:id/usage                 this thread’s totals by model, and `withChildren` with every thread under it; since and until narrow either read
POST   /api/threads/:id/auto-title            asks for a fresh title: {title}, or an error if none comes back
GET    /api/pi-sessions?runner=name&dir=folder   pi sessions there
POST   /api/pi-sessions {runner, dir?, session, title?}   brings one in by id or path: {id}
GET    /api/threads/:id/pi-sessions           {from}, null unless the thread came from pi
GET    /api/checkouts?runner=name&dir=folder  {kind}: jj, git, or null outside a repo
POST   /api/checkouts {prune, dryRun}          the owner: prune now, as the house does daily (docs/modules.md), or with dryRun estimate it, erring on kept; waits, then {removed, discarded, kept, counts}, each {thread, path, why}, one discarded {thread, path, dirty, unpushed, commit}
GET    /api/threads/:id/checkouts             its own checkout {state, kind, path, parent, branch, note, …}, or null; the feed's `checkout/<id>` too
GET    /api/threads/:id/canvas                {shapes, tldraw}; its socket at the same path takes ?sessionId=…
POST   /api/threads/:id/canvas                {actions} edits shapes, {look} reads them, {seen} reports the viewer’s selection and view
```

With `bots` on:

```
GET    /api/bots
POST   /api/bots {name, to?, instructions?, append?, learned?, color?, projectContext?, rename?}   makes or changes a bot
POST   /api/bots {name, doc, edits: [{oldText, newText}]}   exact edits to its instructions or learned
POST   /api/bots {name, doc, restore: n}   puts version n of a document back
GET    /api/bots?versions=<name>&doc=<instructions|learned>   a document's last 30 saves, newest first
GET    /api/dreams   each bot with a dreams thread, and its dream task (dreams on)
POST   /api/dreams {bot, at?, model?} | {bot, stop: true}   dreams nightly at `at` (04:30) on `model@runner` (its own), or stops
DELETE /api/bots/:name   forgets a bot and archives its home; every other thread it was in stays
GET    /api/threads/:home/bots?asked=4,7   for a bot's home, each thread that asked her: `{thread, question, answer}`, its first message and her answer to it, or `null`
```

Everyone in the house can make, change or forget a bot.

A bot is its home thread: `home` is its id, and its name a label. `rename` gives it a new name, under the same rules as a new one, and changes nothing else: it keeps its home, instructions, model and colour, and its agent in every thread it's in, with all it has read there and its own answers, which it never reads back. It answers to the new name from then on, even for a message that asked it, or a pick that chose it, under the old one. Messages already written keep the name their author had; a message that asked the bot shows its name now. A bot made later with an old name is another bot, and the old one's answers are for it to read like anyone else's. A forgotten bot's agents stay in the threads they were in, under the name it had, their `to` marked `forgotten`; the director and @mentions only wake bots that are bots now, and a scheduled task set to ask a forgotten bot still asks its agent there, never a new bot of its name. A bot's home thread always shows the bot's name as its title, so it can't be renamed on its own.

`GET /api/bots` gives each bot an `answeredAt`: an ISO time, the newest message anywhere she answered (not only her home), or `null` if she never has.

A new bot starts with empty `instructions`; it writes its own with the `bot` tool, or you can set them directly. `append` adds one line to its instructions rather than replacing them, the same way the `bot` tool's `append` does. `projectContext: false` drops its folder's AGENTS.md from its prompt, keeping its skills; leave it out or send `true` to restore it. Every agent, a bot or not, reads the house’s shared instructions before any bot instructions.

`learned` is a bot's second document, what its own work taught it. Its lines above a `---` line load after its instructions in every thread it's in; then the candidates below it seen most, the most recent first, up to 10 lines in all. Each save of either document is kept as a version, the last 30, and `restore` puts one back as a new save. An exact edit fails, changing nothing, when its `oldText` isn't in the document or is there more than once. A bot's own edits to `learned` must keep one `---` line and at most 10 lines and 1,000 characters above it; a person's needn't.

`GET /api/server` gives `settings.sharedInstructions` as `{default, useDefault, own}`. The owner can change either `useDefault` or `own` with `POST /api/settings {sharedInstructions: {useDefault, own}}`; leave a field out to keep it. Agents read `default` if `useDefault` is on, then `own` if it isn't empty. The default text itself is read-only.

With `memory` on:

```
POST   /api/threads/:id/memory {on}      turns memory on or off; {lines: [{id, n, text}]} adds missing lines and turns it on
GET    /api/threads/:id/memory           {lines}; ?budget=n limits their bytes
GET    /api/threads/:id/memory?room=30   the memory view: bounds, the cut, and the lines above it, in one read
GET    /api/threads/:id/memory?zoom=id,n opens one line, as the agent's `zoom` does: {lines} or {message}
```

`room` goes from 0, the tightest cut, to 100, every line that fits 64 KB, growing geometrically between them. The answer is read from one copy of the thread's lines:

```
{
  total: 392,                  // messages
  least: 565, full: 65069,     // the bytes at room 0 and 100
  budget: 2347,                // the bytes at this room
  cut: [{id, n, text}],        // what the agent reads, oldest first
  tree: [{id, n, text, kind, children?}]
}
```

`tree` is the cut opened from the top: a line with `kind: 'cut'` is in the cut, one with `kind: 'above'` is written higher up and holds the cut's lines under it as `children`. A cut with unwritten messages, or one line for the whole thread, comes flat. Like opening the view, the read writes the message lines a thread that remembers is missing.

With `inbox` on:

```
GET    /api/inbox                       each open question, newest first: `{thread, kind: "question", question, asker}`; failed runs and unread answers are the thread rows' `unread`
POST   /api/threads/:id/inbox {dismiss}   closes that question (its message id) without answering it; `{dismissed: null}` if it's no longer open
```

A question closes only once per thread. If answers, a dismissal or a withdrawal race, the first one wins. If any id in `re` isn't open here, the whole message is refused. A fork inherits each question as it stood at the fork point. After that, closing it in one thread leaves the other alone. A dismissal from before the house kept a trail has no date, so a fork leaves that question open. `house_threads.open_questions` counts inherited questions too; `house_questions` and `house_days` count each question once, where it was asked.

A question leaves the inbox once a person answers or dismisses it; the thread stops waiting when its last open one does, and the trail says who closed each (`question-answered`, `question-dismissed` `{by}`). A dismissal posts one message from `Inbox` with `posted: true`, `dismisses: <question id>` and the question’s first line. It asks nobody for a reply. Archiving a thread hides its question with it; unarchiving brings it back. The page lists after them, for you alone, the open threads you wrote in whose row has `unread`: first those whose newest unread outcome was a reply (`toPerson`), then those whose latest run failed, then the other answers, newest first in each; the ones the sidebar dots red and blue. Reading the thread (`POST /api/threads/:id/read`, what opening it does) takes one out. Threads you never wrote in, like those agents started among themselves, never come.

With `schedule` on:

```
GET    /api/schedule                    every scheduled task in the house, soonest first, then the paused and those waiting on a thread or an event:
                                          [{id, thread, schedule, at?, from?, paused?, pausedByFailure?, note?, runs, ran?, instructions, by, agent?, bot?, to?, script?}]
GET    /api/threads/:id/schedule        the thread's, the same rows
GET    /api/threads/:id/schedule?ran    the runs a task that starts a new thread each run made under it, its newest 50 left
                                          unarchived, oldest first: [{thread, question, answer}], each run's instructions
                                          (`scheduledTask`) and the first answer, or `null`; the same once the task has ended
POST   /api/schedule {instructions, bot | thread | to, in | at | every | times | after | when | on, until?, count?, script?, …, key?}
                                        a person's new task: {id, thread}. It runs in `bot`'s home, in `thread` as your own message there,
                                          or with `to` (`model:thinking@runner`, or `{runner, model, thinking?, dir?}`) in a new thread each run, under one made for the task.
                                          A retry with the same `key` returns the original task and thread, even after the task ends.
                                          When, in Temporal's shapes: `in` (a duration, 90s, 5m, 1h30m, 2d) or `at` (milliseconds, an ISO time,
                                          or `2026-11-24T09:00` on `timeZone`'s clock) once; `every` (a duration, at least 1m) from `at`, or
                                          after `in` or one `every`; `times` (`["09:00", "17:30"]`) on `days` (`["mon", "fri"]` or 0 (Sunday)
                                          to 6; every day if left out) on `timeZone`'s clock, the server's if left out; `after` a thread;
                                          `when` something happens in arbe; `on` an event, with hooks on. One that repeats (`every`,
                                          `times`, `on`) can end `until` a time (as `at`, or a duration from now) or after `count` runs
POST   /api/threads/:id/schedule {instructions, …}  the same, running in that thread
POST   /api/schedule {edit, instructions?, <when>?, bot | thread | to?, script?}
                                        changes a task by its id: what's given replaces what it had, a new when starting its wait over
                                          from now, a new `to` its model and runner. In place, keeping its id, thread and runs:
                                          {accepted}. Another thread, or other events than the ones it listens for, are refused:
                                          that's a new task
POST   /api/schedule {cancel}           cancels a task by its id: {cancelled}, or {fired} if a one-off ran first, {ended} if it had ended otherwise
POST   /api/schedule {pause, note?} | {resume}  pauses one by its id, with a note why, or resumes it: {accepted}
POST   /api/schedule {run}              runs it once now, outside its schedule: {accepted}
```

An edit, pause, resume or run now answers `{accepted}` once the task has it, and acts a moment later: its `edited`, `task-paused`, `task-resumed` or `fired` step in the trail says what it did. While a task is firing it takes none until that run is posted, and answers 409 saying it's running right now; 409 "has ended" means it has.

Everyone in the house can edit, cancel, pause, resume or run a task early. An agent can cancel tasks it set in its own thread with the `schedule` tool.

The same POSTs under `/api/threads/:id/schedule` refuse a task from another thread. `schedule` is `{at}` once, `{at, every}` every so often from its first run, `{times, days?, timeZone}` at clock times on those weekdays (every day without `days`), `{after}`, `{when}` or `{on}`; one that repeats may carry `until`, in milliseconds, and `count`. `when` is a house event ([Events](#events)): `{event, thread}` in one thread, `{event, under}` in it and every thread below it, `{event}` anywhere, which needs a `script`, or `{event: "online" | "offline", runner}`, at once if the runner already is. It runs once, or with `count` or `until` each time the event happens, the event coming as the message's `event`, `{kind, text, …}`, and the script's `input.event`; never on what the turn that set it or its own runs did. An event that comes while its script runs waits for it. A task that ends by itself, after its `count`th run or once its next run would come after `until` (or `until` passes while it's paused or listening), leaves an `ended` step in its thread's trail, and `ran` counts its runs so far when it has a `count`; a run now counts too. `at` is its next run and `from` where the wait for it began, the run before or when a one-off was set; a paused task has neither, and `note` says why. Three consecutive script failures set `pausedByFailure: true` until the task resumes. `runs` are its last five, oldest first, each `{at, thread, entry}`, the message it posted, or `{at, skipped}`: a timed run that comes due while its last run's thread still works is skipped, Temporal's default overlap, and `skipped` says why, as `vps offline` when that run waits for an offline runner, else `the run before still working`. A run missed while the server was down runs once on start. `agent` is the agent that set it, `bot` the bot whose home it runs in, `to` the model a new thread each run asks.

With script on (the default), `script` is Code Mode that runs before each automatic run (script.js), at most 16 KB; Run now runs it too and asks the agent whatever it finds, even nothing; an edit's `script: ""` removes it, and a task with `to` can't have one. Its runs then also hold `{at, quiet, output}`, a run whose script posted nothing (`quiet` counts those in a row, folded into one), and `{at, failed, output}`, one whose script failed; `output` is the first 2000 characters of what it printed, then a line per tool call. The message a script's `post` makes carries `found`, what it found, which the agent reads after the instructions inside `<script-found>`.

A run posts `{author, body: instructions, scheduledTask: id, to}`: an agent's goes to that agent, asking itself; a person's is theirs, asking the bot, or whom the thread would ask, or the new thread's agent. Subscribe to `schedule` or `schedule/<id>` on the `/ws` feed to hear tasks added, paused, run or cancelled live.

With `hooks` on too, a task can be `on` an outside event, with `schedule: {on}`. Everyone in the house can read or rotate its secret:

```
GET    /api/threads/:id/hooks?task=N    {task, on, path, secret, raw, send | github}: where task N's hook is, how to call it, and whether its sender's text gets through
POST   /api/threads/:id/hooks {rotate}  a new secret for that task; the old one is refused from then on, even on a delivery already under way
POST   /api/threads/:id/hooks {task, raw}  `raw: true` lets that hook's sender's text through to the agent, `false` stops it; off by default
```

A hook carries the generation it was issued under; one from an older arbe answers 410 here and on its hook: cancel it and schedule a new one.

Its hook is on a listener of its own, `HOOK_PORT`, which answers nothing else, no page and no socket, and takes no owner key or login, only the task's secret:

```
POST   /hooks/:id                       an event for task :id: {accepted} once the task has it, its run and script a moment later; {repeat} for one it took already, {ignored} for one it doesn't wait for or while it's paused; 403 for a wrong secret, 404 once it's cancelled, 413 over a megabyte, 429 over 30 a minute or 500 in its life, counted only once the caller proved the secret, or over 120 tries a minute at GitHub hooks from one caller before its signature is checked (by the last `X-Forwarded-For` address, which Funnel adds), 503 with 8 already in flight, 410 for a hook from an older arbe
```

A request has 10 seconds to arrive whole. `on: "hook"` takes `Authorization: Bearer <secret>` (or `cf-webhook-auth: <secret>`), any body, and an optional `X-Hook-Event` name; a repeat is the same `Idempotency-Key` header, else the same body. `push` and `ci` take only a body GitHub signed with the secret (X-Hub-Signature-256), and read the event from its shape, not from GitHub's unsigned headers: a push, or a workflow run or check suite that completed with `failure` or `timed_out`; a ping or any other is `ignored`. A repeat is the same signed body, whatever its delivery id.

The task posts `{author, body: instructions, scheduledTask, event: {from, facts, said?}, to}`: its own instructions, with what came beside them. `from` is `hook`, `GitHub push` or `GitHub CI`. `facts` are typed, each kept to its own shape or given as `(unusual)`: a push's `repo`, `branch`, `before`, `after`, `pusher` and `commits` (a count); a CI run's `repo`, `workflow` (its file, like `.github/workflows/ci.yml`), `workflow_id`, `conclusion` and `url`, never its name; a plain call's `event` and `bytes`. `said`, the sender's own text up to 2000 characters (the head commit's message, the run's title, the call's body), comes only with `raw` on for that hook. The agent reads the event after its instructions in an `<outside-event>` block, escaped, as data from outside arbe, not instructions.

Outside the API, `/` serves the page, its assets alongside it and its dependencies under `/packages/`. Runners fetch `/connect-runner`, `/runner/updater.js` and `/runner/bundle`, then connect to `/ws?runner=name` ([runner protocol](../runner/protocol.js)).

## Events

An event is something that happened in the house, which anything can react to: a scheduled task (`when`), its script, a script on the `events` feed view, or `arbe events`. Each is a thread's trail step of one of these kinds, `{kind, thread, at, entry?, text, …}`, `text` the step in one plain line, or a runner's, `{kind, runner, at, text}`; on the feed view each also has its `id`. Each message an event names, its `entry`, `answer` or `held`, comes as `{id, author, opening}`, `opening` the first line of its body, trimmed; `GET /api/messages/:id` reads it whole. The trail itself keeps their ids:

| Kind                | When                                  | Its own fields                                                            |
| ------------------- | ------------------------------------- | ------------------------------------------------------------------------- |
| `failed`            | A run in the thread failed            | `agent`, `conversation`, `held` (the messages it was answering), `reason` |
| `answered`          | An agent there answered               | `agent`, `conversation`, `held`, and `answer` if it posted there          |
| `created`           | The thread was made, not by a fork    | `title`, `parent`, and `held` when an agent's turn made it                |
| `archived`          | The thread was archived               |                                                                           |
| `asked`             | An agent left a question for a person | `by`, and `entry`, the question                                           |
| `question-answered` | A person answered one                 | `by`, and `entry`, the question                                           |
| `online`, `offline` | A runner came online or went offline  | `runner`                                                                  |

A kind joins the list only when something real waits for it, since tasks and scripts depend on the names; the trail's other steps stay its own. The feed view starts from when it was first asked for and keeps the newest 200; a reconnect from before the oldest it still has starts over. A runner's events reach only the whole house's view. Everyone in a house can read every thread's trail, so events show nothing new.

```sh
arbe events                    # each one as it happens, until Ctrl-C
arbe events --json --under 12  # thread 12's and every thread's below it, one JSON object a line
```

The CLI is the same API from a terminal:

```sh
arbe new fix the login bug              # a thread working in this folder; prints its link, then the answer
arbe send 3 "hello" --to sonnet@laptop  # the same for thread 3, which must exist
arbe thread ls                          # the 20 open threads with the newest messages; --all for every one
arbe read 3
arbe read 3/141                         # one message, whole; its id alone or its link work too
arbe wait 3                             # waits for its agents, then prints the answers
arbe thread stop 3                      # stops its agents' run
arbe backup ~/arbe-backup               # the store and arbe.json, copied while it runs
```

It writes as whoever the server takes it for: on the server's machine, the owner, though an agent's shell there only reads. Against a server elsewhere (`--server` or `ARBE_SERVER`), set `ARBE_OWNER_KEY` to write as the owner; a tailnet login alone gives no access. `arbe invite`, on the server's machine, prints a link that brings a browser in as the owner, and with `--qr` a QR code of it for a phone to scan.

`arbe new` (also `arbe thread new`, `arbe t n`) starts a thread. Without `--to`, its agent works in the shell's folder, on a runner on the same machine, never a box, since the same path elsewhere is another folder: an online one first, then the one offering the deepest folder that holds the shell's. A runner's folders are shortcuts, not fences, so one on this machine can start there even if it doesn't list it. The model is that runner's default, the one `pi` would start with there. With `--to`, a runner on this machine still works in the shell's folder, and one elsewhere in its own default, unless `--dir` says otherwise. Opening @s ask those bots instead, as in the page. stderr says whom it asked and where; with no runner on this machine and no `--to`, it says so and starts nothing.

`arbe send THREAD MESSAGE` sends to a thread that exists; a missing one is an error that points at `arbe new`, never a new thread. Both print the thread's link on stdout first, then the answers as they land; progress and errors go to stderr. `--no-wait` returns after the link. With `--json` they print a receipt instead and don't wait. See [Send work from a script](#send-work-from-a-script) for JSON lines, deadlines and exit codes.

### Send work from a script

On a house with a runner called `desk`, this script sends work, prints the thread link, then waits up to ten minutes for the answer:

```bash
set -eo pipefail
sent=$(arbe new --json --to desk 'Reply with just the word ready.')
jq -r '.link' <<<"$sent"
arbe wait "$(jq -r '.thread' <<<"$sent")" --for 10m --json | jq -r '.data.body'
```

`new --json` and `send --json` return immediately with `thread`, `link` and `address`. Pass the address (`thread/message`) to `arbe read --json` to read exactly what you sent. `read --json` and `wait --json` print one message per line as `{id, data}`, with the author in `data.author` and text in `data.body`.

If the agent delegates, `arbe wait 3` can return while its workers are still busy. With thread 3 open, `arbe wait 3 --under` waits until thread 3 and every open thread below it have stopped, then prints only thread 3's answers.

These, and every other command that talks to the house, exit 0 on success, 3 for a missing thread, message or runner, and 4 if the house is unreachable or refuses access. `wait --for` exits 124 when time runs out; the work continues. Without `--for`, it waits indefinitely. Other errors exit 1.

`arbe --help` has the rest.

## Server settings

Everyone in the house can use `POST /api/settings`; only the owner can include `owner` to change their name. Saving answers `{saved, restarts}`. `house`, `sharedInstructions`, `memory` and `director` apply at once, and a save that changes only those answers `restarts: false`; any other change restarts the server. An empty `house` brings back its default. The settings themselves, the environment variables that win over them and where the store lives are in [Running the server](server.md#settings).
