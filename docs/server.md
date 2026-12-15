# Running the server

1. Install arbe: `curl -fsSL arbe.house/install | sh`. With a screen, use `curl -fsSL arbe.house/install | sh -s -- --cli` to skip the desktop app.
2. Run `arbe server run` in the foreground, or `arbe server start` to leave it running in the background. Both print the link that opens your house. Stop it with `arbe server stop`.

## Connect a runner

Arbe can let agents work on any device. It works by creating a "runner" on that machine. A runner lends a machine's folders and model logins to your server. To let agents work on your laptop too, open Settings → House → Runners, name it and press Get command. Or run `arbe runner key laptop` on the server. Both give you two private commands: run the `arbe runner` line if arbe is installed on the laptop, the `curl` line if it isn't. Each carries the key.

Every runner shows up in the model picker, so `sonnet:low@laptop` is Sonnet working on the laptop. A runner started by the updater takes a newer version from the server once it's idle; Runners and `arbe runner ls` show each one's machine and version, and whether it's outdated or updating. A runner that goes quiet, as when its laptop sleeps, counts as offline within half a minute, and whatever it was running then is marked as may have run, never run again by itself. A second runner can't take a name that's online.

## Claude Code and Antigravity in pi

API keys work out of the box (Anthropic, OpenRouter and so on), and so does a ChatGPT subscription. A Claude subscription and Antigravity each need their extension, the ones below.

```sh
pi install https://github.com/earendil-works/pi-claude-code
pi install npm:pi-antigravity
```

## Runners

On the server's own machine, `arbe runner` in a folder lends that folder too, as a runner named after it; it makes its own key. A name that already holds a key belongs to another runner, offline or not: `arbe runner` asks for its own name, and takes that one over only when you name it with `--name`. When you connect with the installed `arbe runner`, its key keeps how it started, so `arbe runner --name <name>` alone starts it again with the same server, folders and `--docker`; a flag you give replaces the one kept, and `--no-docker` runs it outside the box again. A runner pointed at a different server doesn't try the previous server's saved key. The `curl` installer prints its own command for next time. A new key for a runner that has one, from Settings' Get command or `arbe runner key`, says it replaces it. When a machine loses its key, as when it's set up again, an offline runner's New command in Runners gives it a new one under its old name, and its threads, bots and tasks pick it up again.

Nothing moves to another runner on its own. When work waits for a runner that's offline, a thread's agent, a bot asked there, or a scheduled task that starts a new thread on it, it says so: "vps is offline. Run on", with a button for each online runner that has its model. Pressing one moves it there, as picking that runner in the model picker would: same model and thinking, its folder starting over in that runner's, and a turn held up by the runner it leaves starts again there. A turn that had already called a tool doesn't, since that tool may have run: the thread says so, and asking again is yours. For a bot, the bot moves, so asking it anywhere asks it there; for a scheduled task, its runs start there from now on. The model picker lists offline runners greyed out, and says when a pick on another runner starts the folder over.

An agent works on its own runner, but can run a command on any runner in the house: `runners` lists the house's runners, and `bash` takes a `runner` to run it there, in that runner's folder. Its conversation stays put; a command whose runner drops mid-call reports it may have run.

Agents start in the folder you run arbe from. Add shortcuts with `--dir ~/sites --dir ~/notes`; threads start in the first, and the folder picker suggests them all. A thread can start in any folder on the machine, though: type its path in the picker. Arbe has no sandbox of its own: doing one properly is hard, and a half-baked one would only make you feel safe. To keep a runner's agents out of your files, run it in a Docker box with `--docker` ([sandboxes.md](sandboxes.md)).

## Who gets in

[SECURITY.md](../SECURITY.md) says who gets in and what they can do. To let in your other devices and friends, point `tailscale serve` at the house's Serve port, never the one in its link (`arbe invite` prints the line that does it until Serve is set up), then bring each of your devices in with the owner link and each friend with an invite, from Settings → House → People, `arbe invite` and `arbe invite <name>`. The server's first line is the owner link: at the address your other devices reach, or on this machine's when nothing else reaches the house. Your name is `owner` in arbe.json, or else your login on the server's machine.

### Give the house a Tailscale Service name

In the Tailscale admin console, define a Service (say `arbe`) on `tcp:443` and give the people who need it access to `svc:arbe` on that port. On the tagged device hosting the house, run the line below, replacing `23001` with the house's Serve port, the last number of the `tailscale serve` line `arbe invite` prints until Serve is set up. Never use the owner port.

```sh
tailscale serve --service=svc:arbe --https=443 http://127.0.0.1:23001
```

Under Services, approve the host unless your policy approves it automatically. `tailscale serve status --json` shows what it's serving. See [Tailscale's Service setup](https://tailscale.com/docs/features/tailscale-services#get-started) for prerequisites and permissions.

An owner link or runner command can use the Service name. A friend on another tailnet can't reach it: serve the machine's address too and use that for their invite. For a team who are members of your tailnet, [A house for a team](team-house.md) shows how to use the Service address for invites as well.

## Several houses on one machine

One machine can host several houses side by side, say one for each team you lend a machine to. Each has its own threads, settings, owner key, invites and runners, and none of them sees another. By default, the server runs the machine’s first house; the others have names.

```sh
arbe house new team-a -d --no-runner          # makes it, with two ports it keeps, and runs it in the background
arbe server start --house team-a --no-runner  # starts it again after a stop
arbe house ls                                 # which are up, where, and their folders
arbe invite --house team-a                    # you, into it as its owner
arbe invite sam --house team-a                # and anyone else
arbe server stop --house team-a
```

`arbe house remove team-a` asks you to confirm, then permanently deletes the stopped house’s folder, including its threads, settings, keys and log. It won’t remove a running house or the machine’s first house, and leaves project folders, Docker and Tailscale alone.

Every arbe command takes `--house <name>`, or `ARBE_HOUSE` from the environment: the server, the CLI and `arbe runner` alike. A named house keeps everything in `~/.local/share/arbe/houses/<name>` (under `$XDG_DATA_HOME`), its `arbe.json` and `.env` included. To share one with a team, give it its own Tailscale machine as in [A house for a team](team-house.md). When another node serves it, `--address https://acme.<tailnet>.ts.net`, given to `arbe house new`, `arbe server run` or `arbe server start`, sets the address links and invites use.

The first house tries 23000 and 23001. Named houses start at 23010 and 23011. Each skips ahead by ten until both ports are free and no other house keeps either, even a stopped one. The second port is for Tailscale Serve, never the first.

Upgrading from 3000 or the old 3100 range? Stop and start each house once. It saves the old pair in `ports.json.bak`. Check `arbe house ls` for the new local links, point each proxy at the **Serve** port shown by `arbe invite`, check any hook forwards and restart Docker runners.

`--house team-a` uses team-a's store and both ports from its `ports.json`, even from another house's shell. If either port is busy, the house won't start on a different one. A runner keeps its saved folders and Docker choice, but `--house` replaces its saved address. Give `--server` as well to dial a different address on purpose; the command tells you which address it selected. For a Docker box, use the house’s network address, not a different house’s localhost port. Without `--house`, an agent's commands still talk to the house it works for.

If you serve several houses on this machine's Tailscale address, people who can reach it can see each house's sign-in page, though only an invite lets them in. A runner on this machine, the house's own included, runs everyone's agents as you; start a lent house with `--no-runner` and let its people bring their own.

## Settings

Settings live in `~/.config/arbe/arbe.json` (or under `$XDG_CONFIG_HOME`), wherever you start. For example, to turn web search on and send off:

```json
{
	"modules": ["+web-search", "-send"]
}
```

Use `+` and `-` to change the defaults; a list of bare names replaces them. A name that matches no module in `modules/` gets a warning on start-up and is skipped, not a refusal to boot.

A house is called after its machine, or after its folder if `arbe house` made it; `"house": "Team A"` gives it another name, which its tab, Settings and invites show. Anyone in the house can rename it in Settings' House, and that takes no restart.

Threads live in `${XDG_DATA_HOME:-~/.local/share}/arbe/arbe.sqlite`, with its SQLite sidecars, lock and `arbe.log` beside it, so every folder you start in sees the same threads. Pi Durable keeps its records there, and the `arbe_` tables beside them hold the house as plain SQL (see [below](#the-house-as-sql)). Settings stay in `${XDG_CONFIG_HOME:-~/.config}/arbe/arbe.json`. `DB_PATH` selects another store and puts its log beside it; it does not move settings.

`arbe backup ~/arbe-backup`, on the house's machine, copies threads and settings into that new folder while arbe runs, leaving out `owner.key`, runner keys and `.env`. To restore, `arbe server stop`, delete any `arbe.sqlite-wal`, `-shm` or `-journal` beside the store, copy `arbe.sqlite` and `arbe.json` back over the two files above, and start it again.

A store last opened by an arbe older than v0.5.13 can hold shapes this one no longer converts. The server refuses it and says to start v0.5.13 on it once first.

Server secrets, like `TYPESAFE_API_KEY`, go in `${XDG_CONFIG_HOME:-~/.config}/arbe/.env`, loaded at start-up if it exists; a variable already set in the shell wins over it.

For the machine's first house, the server's address, port, Serve port and data file come from the environment (`HOST`, `PORT`, `SERVE_PORT`, `DB_PATH`), and so can `MODULES`. These win over the file. Setting `PORT` or `SERVE_PORT` overrides automatic allocation. `PORT=0` asks the system for free ports. `--no-runner` starts the server without lending this machine as a runner.

## The house as SQL

Arbe's database also holds the house as ordinary tables, beside the records Pi Durable keeps there: threads, bots, agents, messages, runs, turns, model calls (`arbe_spend`), tool calls, the trail and scheduled tasks, and a full-text index over the messages. Everything of ours starts with `arbe_`; the rest is Pi's. Open it with `sqlite3 ~/.local/share/arbe/arbe.sqlite`, and `.schema arbe_runs` says what each column is. `arbe_messages` holds a message once, in the thread that wrote it; to include what a fork inherited, read `arbe_thread_messages` with `shown_in_thread_id` set to the fork's id. With `house` on, agents and the API ask these tables through a few named views (see [modules](modules.md)).

Pi's records stay the truth; arbe works these tables out from them, and reads them itself for the threads list. After a crash, or once arbe changes what they hold, reads wait while a worker makes them again; if a commit ever fails to apply, `arbe_projection` says `broken` and they're made again. The owner's `POST /api/read {"rebuild": true}` makes them again now. Ids are Pi's own: a message's id here is its entry id everywhere else. Times are ISO text in UTC, and null where Pi holds none, as for messages older than their timestamps.

A run is messages handed to an agent and what came of it: `waiting`, `running`, `answered`, `failed`, `stopped`, or `silent` when it posted nothing itself, usually because its messages joined a turn another run answered. A turn is one stretch of the agent working; the model calls in `arbe_spend` belong to turns, and each tool call in `arbe_tool_calls` names the model call that asked for it. A run names its turn only once Pi's own record of the input says which entry answered it; where that can't be shown, `turn_id` is null rather than a guess. A bot is its home thread here, its name a label; an agent in a thread goes by its key there, `agent` or a bot's home id. `arbe_spend` leaves out what compaction cost, which `usage` counts.

The tables are what the house is now. What a thread, a bot or a scheduled task used to be is in `arbe_trail`, which keeps a step for each change (see [the trail](api.md#the-trail)).

Why did this fail? The failed runs since a date, with what was asked, and one message's whole story:

```sql
select runs.started_at, threads.title, (select agent from arbe_trail where run_id = runs.id and kind = 'started') as agent, substr(asked.body, 1, 40) as asked, runs.error
from arbe_runs runs
join arbe_threads threads on threads.id = runs.thread_id
left join arbe_messages asked on asked.id = (select max(message_id) from arbe_run_messages where run_id = runs.id)
where runs.status = 'failed' and runs.started_at >= '2026-11-22'
order by runs.id desc;

select at, text from arbe_trail where message_id = 194709 order by id;
```

What did that answer cost? Thread 489's last five answers, each with the turn that wrote it; `runs_in_turn` above 1 means the turn, and its cost, answered that many runs:

```sql
with answer as (select * from arbe_messages where thread_id = 489 and kind = 'answer' order by id desc limit 5)
select answer.id, answer.author, substr(answer.body, 1, 30) as said, turns.model, turns.runner,
  round((julianday(turns.ended_at) - julianday(turns.started_at)) * 86400) as seconds,
  (select count(*) from arbe_spend where turn_id = turns.id) as calls,
  (select round(sum(cost), 2) from arbe_spend where turn_id = turns.id) as cost,
  (select count(*) from arbe_runs shared where shared.turn_id = turns.id) as runs_in_turn
from answer join arbe_runs runs on runs.id = answer.run_id left join arbe_turns turns on turns.id = runs.turn_id
order by answer.id desc;
```

`GET /api/read` says whether the tables are current and how many rows each has. `GET /api/read?check` compares them with Pi's records and answers `{seq, differences}`, empty when they agree: every row against tables made afresh, and their facts and links against Pi's records in SQL that shares nothing with the code that wrote them. The same check runs a minute after the server starts and once a day, and writes what it finds to `arbe.log`.

## Updates

A global install checks for updates where it came from. The CLI from arbe.house follows releases there. Existing GitHub installs still follow their branch or release tags. When there's something newer, Update appears at the foot of the list. It fetches the update with the package manager that installed arbe, then restarts into it; `arbe update` does the same from a terminal and says which commit came up. The server's own runner comes back with it, and runners started with the `curl … connect-runner` line follow on their own. A runner started with `arbe runner` from a global install of its own says when the server is newer: update that machine's copy, then start the runner again. The desktop app updates itself as [Releasing](releasing.md) describes.

Settings → House shows the version ready to install, the last successful check or why the house couldn’t check. The sidebar only shows updates and problems. A checkout checks origin’s main when you open the page and again when you open Settings. Update fast-forwards and restarts a clean checkout on main; local edits, a different branch or commits of your own keep it from pulling. `arbe update` never pulls a checkout: it restarts the house on the code on disk once that changed, and otherwise says there's nothing newer.

`arbe update` (or `arbe upgrade`) starts with the `arbe` in your terminal, which can be another copy than the house's, say a bun install beside a house run from a checkout: it fetches the newest with the package manager that installed it, then sees to the house, one line each. A copy the Arbe app installed updates with its house; a checkout stays as it is on disk. `arbe --version` says which copy and commit it is.

## Thread checkouts

With `checkouts` on, these are the rules, and why:

- Each thread gets its own checkout, because agents working in parallel in one folder trample each other's edits and tests.
- A clean checkout, everything in it pushed, is removed when its run ends.
- One with uncommitted or unpushed work is removed once its thread is archived or has been quiet for a day. Unfinished work gets landed or dropped; nothing is saved aside.
- When a thread runs again, a missing checkout is recreated from `main@origin`, and the agent is told its unpushed edits are gone.

The exceptions, like a workspace nested inside another, are in [modules.md](modules.md).

## Known gaps

- A scheduled task's script (`script`, on by default) calls `post`, `done` and `keep` through Code Mode's `globals`, which pi-durable marks internal. examples/61 pins them: if a pi-durable upgrade breaks them, `pnpm examples` fails there instead of checks going quiet.
