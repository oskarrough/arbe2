# The API

The page in your browser has no secret door. Everything it does, it does with the same few requests you can make yourself, so a script, a phone shortcut or another app can be a client too.

```sh
api() { curl -s -H 'content-type: application/json' "localhost:23000/api/$1" ${2:+-d "$2"}; }

api threads '{"title": "hello"}' # → {"id": 3}
api threads/3/entries '{"body": "what machine is this?", "to": "sonnet@laptop"}'
api threads/3 # the thread and its newest 20 entries
api threads/3/stop '{}'
```

`to` says who answers: an agent like `opus:high@laptop`, a bot's name, or `null` for nobody.

To start a thread with just bots, use `POST /api/threads` with `to: ["Lens", "Sal"]`. Even if the message opens with `@Lens @Sal`, both are members. Opening `@`s ask only those bots. A bot mentioned but not in `to` visits, as do all the bots you mention if `to` includes a model.

If the recipient is a default rather than a choice, send `fallback` instead of `to` when starting a thread. With Jev on, `{"title":"Introductions","body":"@Lens meet @Sal","fallback":"sonnet@laptop"}` starts a thread with Lens and Sal. Opening @names always get the message. Jev can add other bots you address or introduce by @name. If no bot is invited, the fallback answers. With `to` or `checkout: "own"`, Jev makes no invitations.

## Reading threads

`GET /api/threads` lists open threads, newest activity first. `?all` adds archived threads after the open ones. `?under=3` lists the open threads below thread 3 with a reason for each status (requires `thread-status`).

`GET /api/threads/3` gives you `entries` in reading order. Each has an `id`, `kind` and `data`. A message has `data.author` and `data.body`. To read what the agent was handed, said, called and got back instead, use `?agent=agent` or name a bot. `?query=hello` finds matching entries, ignoring case.

Lists, entries and steps default to the newest 20 matches. Use `?last=40` for more or `?all` for all. `?before=42` and `?after=42` exclude entry 42. With `after` and no `last` you get everything since, even if you missed more than 20 entries. `earlier: true` in the reply means there are older entries.

`GET /api/threads/3/steps?message=42` follows one message through the steps that took it, including runs where it was one of several messages. Add `&all` for its whole history if it has more than 20 steps.

In Code Mode, `tools.threads({thread: 3, query: "hello"})` returns the same thread, including full entry bodies even when the agent sees a preview. Use `tools.threads({message: "3/42"})` for one message and `tools.threads({thread: 3, steps: true, message: 42})` for its steps.

`await tools.threads({unread: "owner", all: true})` lists open threads with answers or failures the house owner hasn’t read, newest first. Any agent or scheduled script with `threads` can ask. Like the Inbox, it skips threads while work is running or a question is open. It doesn’t mark anything read. Omit `all` for the newest 20 threads or use `last` for another limit.

Each row has `id`, `title` and `unread`. `unread.answers` has up to three openings, newest first, with `id`, `author`, `createdAt` when known, `opening` and `failed`. `unread.more` counts the rest. `unread.toPerson` says whether the newest replied to a person. Open questions are separate.

Pictures are numbered from 1. `image(await tools.threads({message: "3/42", picture: 2}))` shows the second picture on that message. Reading the message without `picture` gives you the addresses of its pictures, not their bytes.

A recording in `data.body` uses `![](/api/audio/<hash>.wav)` or the same with `.mp3`. `GET` that address for the original bytes, or send a single `Range: bytes=…` to seek. An HTML page with a recording has the same address in `page.audio`.

## HTML widgets

[Widgets](widgets.md) explains what they are and how to use them. This is the contract underneath.

An agent gives `html_render` a `name` to make a widget. Rendering again with that name in the same thread replaces the page in its original spot. Unnamed pages stay separate. The agent can read any version and render it again. The data belongs to the widget, not the version.

```html
<button id="keep">Keep</button>
<script>
	const button = document.querySelector('#keep')
	arbe.state.watch((state) => {
		button.textContent = state.keep ? 'Kept' : 'Keep'
	})
	button.onclick = () =>
		arbe.state.change((draft) => {
			draft.keep = !draft.keep
		})
</script>
```

`watch` runs on load and on every change, including the agent's. It returns a function that stops watching. `await arbe.state.get()` reads the shared object (initially `{}`). `change` takes a synchronous edit, shows it immediately, then resolves when saved or rejects and rolls back if refused. Give each item its own key: for the same key the last write wins. The frame runs inline scripts but can't fetch resources or access the house directly.

In a named widget’s click handler, `await arbe.reply(3, 'Yes')` proposes a message in thread 3. To answer open question 42 in that thread, use `await arbe.reply(3, 'Yes', 42)`. To close it without answering, use `await arbe.dismiss(3, 42)`. Use numeric IDs and open threads. Arbe shows the destination, the question if any, and the full reply outside the frame. Only the viewer can confirm. Each call resolves to `true` on success or `false` if cancelled, refused or the house didn’t confirm the write. Don’t automatically retry. Replies are plain text (up to 20,000 characters); arbe rejects hidden control characters.

- `GET /api/html?query=play` or `widgets({query: "play"})` finds up to 50 widgets across the house by name, title or thread title. Each match has `thread`, `threadTitle`, `name` and `title`, not state or source. `widgets({})` lists widgets made in this thread.
- `widget_state({thread: 3, name: "Playlist"})` reads the current state from any thread. Add `version` to read that version’s HTML instead. Omit `thread` for a local widget.
- `widget_change({thread: 3, name: "Playlist", version: 1, ops: [["s", ["keep"], true]]})` edits the live data. The optional `version` rejects changes if the design has changed since the read. Only thread 3 can render a new design. Sending `/?thread=3&widget=Playlist` as a message by itself embeds the live widget. URL-encode the name. Drafts go to the thread showing the widget.
- `GET /api/threads/3/html` lists `pages` and `widgets`. Add `?name=Playlist` for the latest `page`, `value` and `revision`. Add `&version=1` for just that version's `page`.
- `POST /api/threads/3/html?name=Playlist` with `{"version":1,"ops":[["s",["keep"],true],["d",["later"]]]}` sets one key and deletes another. A stale page version, invalid operation or result over 1 MiB refuses the whole change. A successful write returns the new state `revision`.
- `place({thread: 3, name: "Playlist", icon: "note"})` offers a button beside Search. Omit `thread` for this thread. Icons: `pin` (default), `bell`, `clock`, `note`. Only the viewer who accepts gets the button. A widget link like `/?thread=3&message=42` opens that message on click.
- `GET /api/html?pin` returns `{pin}` for the current viewer. `POST` to the same address with `{pin: {thread: 3, name: "Playlist", icon: "note"}}` to set or replace it, `{pin: null}` to remove it. Subscribe to `html-pin` for changes.
- With Inbox on, `place({name: "loose-ends", at: "above-inbox"})` offers a widget above the usual Inbox. `at: "inbox"` replaces the list instead. The default `at: "sidebar"` uses the icon beside Search. Each person has one Inbox widget independent of the sidebar. `GET /api/html?pin=inbox` and the `html-inbox-pin` feed give `{pin}`. `POST` to that address with `{pin: {thread: 3, name: "loose-ends", at: "above-inbox"}}` or `{pin: null}` to restore the usual Inbox.
- Subscribe to `html-widgets/3` for the thread’s list of named widgets without source or state, or `html-widget/3?name=Playlist` for the latest version number and shared state.

## Who you are

On the house's own machine you're the owner, no key needed. From anywhere else send a key, the owner's or an invite's:

```sh
curl -H 'Authorization: Bearer <key>' https://your-house/api/threads
```

## Following along

`arbe events` prints what happens in your house as it happens: an agent answered, a run failed, a question was asked, a runner came online. Add `--json` to pipe it into something.

To follow new posts in one thread, including replies from other threads:

```sh
arbe events 3 --json | jq 'select(.kind == "message") | .entry'
```

Use `arbe events 3 --under` to include its children and theirs. On the websocket, subscribe to `events`, `events?thread=3` or `events?under=3`. The first frame can contain recent events. The CLI skips that frame.

Each `message` has `thread`, `at` (milliseconds since the Unix epoch), `text` (a summary) and `entry: {id, author, opening}`. `opening` is the first line, shortened to 180 characters. Read the whole post with `GET /api/messages/:id`.

Each new post by a person or agent counts once in each thread it reaches. An agent’s answer also has a separate `answered` event for the run, and a question has `asked`. Scheduled reminders, status notices and history inherited by a fork don’t count. To catch up after a gap, ask for `GET /api/threads/3?after=<id>` with the last message id you saw.

The page itself listens on a websocket at `/ws`, and yours can too. Opening it isn't enough: say what you want to hear, like `{"sub": "threads"}` or `{"sub": "thread/3"}`. [client/feed.js](../client/feed.js) shows how the page does it.

## What's there

Bodies and answers are JSON. `?` marks what you can leave out.

Threads and messages:

```
GET    /api/threads                              the 20 most recently active open threads
POST   /api/threads {title, body?, to?, fallback?}  a new one, with its first message if you like
GET    /api/threads/:id                          the thread and its newest 20 entries
GET    /api/threads/archived
POST   /api/threads/:id/entries {body, to?}      send a message
POST   /api/threads/:id/withdraw {entry}         take yours back, while no agent has read it
POST   /api/threads/:id/remove-bot {home}        remove a bot by its home thread id, keeping its messages and work
POST   /api/threads/:id/stop                     end all work in it
POST   /api/threads/:id/fork {at, title?}        a new thread from message `at`
POST   /api/threads/:id/title {title}
POST   /api/threads/:id/archive {archived}       true or false
POST   /api/threads/:id/compact
GET    /api/threads/:id/steps                    what happened in it, step by step
GET    /api/messages/:id                         one message, whichever thread it's in
GET    /api/conversations/:id                    an agent's own work, tool calls and all
GET    /api/search?q=words                       messages across every thread
```

Bots, questions and scheduled tasks:

```
GET    /api/bots                                 ?names for just their names
POST   /api/bots {name, to?, instructions?}      make or change a bot; a new one needs `to`
DELETE /api/bots/:name
GET    /api/inbox                                every open question
GET    /api/inbox-bot                            the bot’s home and current HTML, with inbox-bot on
POST   /api/inbox-bot {name, to}                 start the bot once (owner only, with bots, inbox, schedule and script on)
POST   /api/threads/:id/inbox {dismiss}          close one unanswered
GET    /api/schedule                             every scheduled task
POST   /api/schedule {instructions, thread | bot | to, in | at | every | times | after | when | on, script?, count?, until?}
POST   /api/schedule {edit | cancel | pause | resume | run}   by a task's id
```

The house:

```
GET    /api/server                               its name, version, modules and who it takes you for
GET    /api/link                                 the house address without a key, or {address: null} if none
GET    /api/runners                              each runner and the models it offers, without asking it
GET    /api/runners?name=laptop&model=opus       matching provider/model@runner addresses
GET    /api/runners/:name/available              the runner's live catalog
POST   /api/runners {name}                       a key for a new runner, and the command that connects it
DELETE /api/runners/:name
GET    /api/invites
POST   /api/invites {name}
DELETE /api/invites/:name
GET    /api/insights?since=ms&until=ms           tokens and cost
GET    /api/threads/:id/insights                 usage for this thread and its subthreads
GET    /api/insights?limits                      subscription limits by runner and provider (403 when sharing is off)
GET    /api/insights?schema                      {views}: tables and columns
GET    /api/insights?sql=select&limit=20         {columns, rows, more}; `sql=schema` lists the tables
POST   /api/backup {folder}
```

`tools.runners({model: "opus", name: "laptop"})` and the filtered API request return a list of addresses you can pass straight to `send`, or `[]` for no matches. Omit `name` to search all online runners. If a live catalog fails, only the cached shortlist is searched.

`tools.runners({})` lists machines without fetching model catalogs. Use `tools.runners({name: "laptop"})` for one machine. In scripts, including scheduled tasks, add `catalog: true` to get the full rows with model lists as before. `tools.runners({name: "laptop", catalog: true})` and `GET /api/runners?name=laptop` include `available`, a list of `provider/model` names, and `cached`, true when only the shortlist was available.

`GET /api/insights?limits` gives a row per runner and provider. Each window has a label, the percentage `remaining` and `resetsAt` in milliseconds or `null`. The row's `status` is `current`, `stale` for an old reading, `not-shared` when the runner declined, or `unknown` when there's no reading.

`tools.insights({sql, limit})` and the API accept one read-only SQLite query. `limit` defaults to 200 rows. Values below 1 become 1 and values above 200 become 200. `more` is true if the query found another row.

That's most of it, not all. Every route is one line in the table near the end of [server/server.js](../server/server.js), and a module's own are in its file in [modules/](../modules). For the exact fields, make the request and look at what comes back, or have your agent read the code.

[examples/00-the-api.js](../examples/00-the-api.js) is a short walk through the basics that's run whenever arbe's code changes.
