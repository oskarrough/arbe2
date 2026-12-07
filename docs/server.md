# Running the server

Connecting runners, models, who gets in, settings, where things live, the house as SQL, and known gaps.

## Connect a runner

Arbe can let agents work on any device. It works by creating a "runner" on that machine. A runner lends a machine's folders and model logins to your server. To let agents work on your laptop too, open Settings → Runners, name it and press Get command. Or run `arbe key laptop` on the server. Both give you two private commands: run the `arbe runner` line if arbe is installed on the laptop, the `curl` line if it isn't. Each carries the key.

Every runner shows up in the model picker, so `sonnet:low@laptop` is Sonnet working on the laptop. A runner started by the updater takes a newer version from the server once it's idle; Runners and `arbe runners` show each one's machine and version, and whether it's outdated or updating, so one that never updates stands out. A runner that goes quiet, as when its laptop sleeps, counts as offline within half a minute, and whatever it was running then is marked as may have run, never run again by itself. A second runner can't take a name that's online.

## Claude Code and Antigravity in pi

API keys work out of the box (Anthropic, OpenRouter and so on), and so does a ChatGPT subscription. A Claude subscription and Antigravity each need their extension, the ones below.

```sh
pi install https://github.com/earendil-works/pi-claude-code
pi install npm:pi-antigravity
```

## Runners

On the server's own machine, `arbe runner` in a folder lends that folder too, as a runner named after it; it makes its own key. A name that already holds a key belongs to another runner, offline or not: `arbe runner` asks for its own name, and takes that one over only when you name it with `--name`. When you connect with the installed `arbe runner`, its key keeps how it started, so `arbe runner --name <name>` alone starts it again with the same server, folders and `--docker`; a flag you give replaces the one kept, and `--no-docker` runs it outside the box again. A runner pointed at a different server doesn't try the previous server's saved key. The `curl` installer prints its own command for next time. A new key for a runner that has one, from Settings' Get command or `arbe key`, says it replaces it. When a machine loses its key, as when it's set up again, an offline runner's New command in Runners gives it a new one under its old name, and its threads, bots and tasks pick it up again.

Nothing moves to another runner on its own. When work waits for a runner that's offline, a thread's agent, a bot asked there, or a scheduled task that starts a new thread on it, it says so: "vps is offline. Run on", with a button for each online runner that has its model. Pressing one moves it there, as picking that runner in the model picker would: same model and thinking, its folder starting over in that runner's, and a turn held up by the runner it leaves starts again there. A turn that had already called a tool doesn't, since that tool may have run: the thread says so, and asking again is yours. For a bot, the bot moves, so asking it anywhere asks it there; for a scheduled task, its runs start there from now on. The model picker lists offline runners greyed out, and says when a pick on another runner starts the folder over.

An agent works on its own runner, but can run a command on any runner in the house: `runners` lists the house's runners, and `bash` takes a `runner` to run it there, in that runner's folder. Its conversation stays put; a command whose runner drops mid-call reports it may have run.

Agents start in the folder you run arbe from. Add shortcuts with `--dir ~/sites --dir ~/notes`; threads start in the first, and the folder picker suggests them all. A thread can start in any folder on the machine, though: type its path in the picker. Arbe has no sandbox of its own: doing one properly is hard, and a half-baked one would only make you feel safe. To keep a runner's agents out of your files, run it in a Docker box with `--docker` ([sandboxes.md](sandboxes.md)).

On a server, install arbe as a command, `npm i -g --allow-git=all 'github:oskarrough/arbe2#semver:*'` or `pnpm add -g 'github:oskarrough/arbe2#semver:*'`; either takes the newest release, not main. Since npm 12, npm and npx refuse packages from GitHub without `--allow-git=all`; pnpm doesn't need it. Bun doesn't resolve `#semver:*` to a tag, so `bun add -g oskarrough/arbe2#main` follows main, including commits between releases. Or fork/clone the repo and `npm link` (or `pnpm link`) it.

## Who gets in

[SECURITY.md](../SECURITY.md) says who gets in and what they can do. To let in your other devices and friends, point `tailscale serve` at the port the server prints marked `serve`, never the first one, then bring each of your devices in with the owner link and each friend with an invite, from Settings' Sharing or `arbe link` and `arbe invite`. The server prints the owner link as it starts, marked `open`, and until another machine can reach it, the one command that fixes that, marked `reach`. Your name is `owner` in arbe.json, or else your login on the server's machine.

### Give the house a Tailscale Service name

In the Tailscale admin console, define a Service (say `arbe`) on `tcp:443` and give the people who need it access to `svc:arbe` on that port. On the tagged device hosting the house, run the line below, replacing `3001` with the port arbe prints as `serve`. Never use the owner port.

```sh
tailscale serve --service=svc:arbe --https=443 http://127.0.0.1:3001
```

Under Services, approve the host unless your policy approves it automatically. `tailscale serve status --json` shows what it's serving. See [Tailscale's Service setup](https://tailscale.com/docs/features/tailscale-services#get-started) for prerequisites and permissions.

An owner link or runner command can use the Service name. A friend on another tailnet can't reach it: serve the machine's address too and use that for their invite. For a team who are members of your tailnet, [A house for a team](team-house.md) shows how to use the Service address for invites as well.

## Several houses on one machine

One machine can host several houses side by side, say one for each team you lend a machine to. Each has its own threads, settings, owner key, invites and runners, and none of them sees another. The house `arbe start` starts is the machine's first; the others have names.

```sh
arbe house create team-a                 # its folder, and two ports it keeps
arbe start --house team-a -d --no-runner # in the background; without -d, in this terminal
arbe house ls                            # which are up, where, and their folders
arbe link --house team-a                 # you, into it as its owner
arbe invite sam --house team-a           # and anyone else
arbe stop --house team-a
```

`arbe house remove team-a` asks you to confirm, then permanently deletes the stopped house’s folder, including its threads, settings, keys and log. It won’t remove a running house or the machine’s first house, and leaves project folders, Docker and Tailscale alone.

Every arbe command takes `--house <name>`, or `ARBE_HOUSE` from the environment: the server, the CLI and `arbe runner` alike. A named house keeps everything in `~/.local/share/arbe/houses/<name>` (under `$XDG_DATA_HOME`), its `arbe.json` and `.env` included, and listens on the ports `create` picked, by tens from 3100. To share one with a team, give it its own Tailscale machine as in [A house for a team](team-house.md). When another node serves it, `"address": "https://acme.<tailnet>.ts.net"` in its `arbe.json` is the address links and invites use.

`--house team-a` uses team-a's store and both ports from its `ports.json`, even from another house's shell. If either port is busy, the house won't start on a different one. A runner keeps its saved folders and Docker choice, but `--house` replaces its saved address. Give `--server` as well to dial a different address on purpose; the command tells you which address it selected. For a Docker box, use the house’s network address, not a different house’s localhost port. Without `--house`, an agent's commands still talk to the house it works for.

If you serve several houses on this machine's Tailscale address, people who can reach it can see each house's sign-in page, though only an invite lets them in. A runner on this machine, the house's own included, runs everyone's agents as you; start a lent house with `--no-runner` and let its people bring their own.

## Settings

Settings live in `~/.config/arbe/arbe.json` (or under `$XDG_CONFIG_HOME`), wherever you start. For example, to turn web search on and talk off:

```json
{
	"modules": ["+web-search", "-talk"]
}
```

Use `+` and `-` to change the defaults; a list of bare names replaces them. A name that matches no module in `modules/` gets a warning on start-up and is skipped, not a refusal to boot.

A house is called after its machine, or after its folder if `arbe house` made it; `"house": "Team A"` gives it another name, which its tab, Settings and invites show. Its owner can rename it in Settings, or by right-clicking the name in the list's foot, and that takes no restart.

Threads live in `${XDG_DATA_HOME:-~/.local/share}/arbe/arbe.sqlite`, with its SQLite sidecars, lock and `arbe.log` beside it. It's arbe's database: Pi Durable keeps its records there, and the `arbe_` tables beside them hold the house as plain SQL (see [below](#the-house-as-sql)). Settings stay in `${XDG_CONFIG_HOME:-~/.config}/arbe/arbe.json`. `DB_PATH` selects another store and puts its log beside it; it does not move settings.

arbe used to be called ade. The first server, runner or CLI to start on a machine from back then moves `~/.config/ade` and `~/.local/share/ade` to arbe's folders, leaving a link at each old name, and renames `ade.json`, `ade.sqlite` and `ade.log`; it waits while an older server still holds the store. The server then renames the records' `ade.…` kinds to `arbe.…` in one transaction, after a copy of the store goes beside it as `arbe.sqlite.before-arbe`, and builds the `arbe_` tables afresh.

A thread keeps what each of its agents and bots hasn't read yet as a place in the thread, the last message it was handed, plus the odd message left behind it while the director picked. So a member waiting on an offline runner costs every post the same few bytes, however long the thread. A store from before it kept them that way gets converted when the server starts, after a copy of it goes beside it as `arbe.sqlite.before-positions`. Going back to an older release after that means putting the copy back first.

Server secrets, like `TYPESAFE_API_KEY`, go in `${XDG_CONFIG_HOME:-~/.config}/arbe/.env`, loaded at start-up if it exists; a variable already set in the shell wins over it.

For the machine's first house, the server's address, port, Serve port and data file come from the environment (`HOST`, `PORT`, `SERVE_PORT`, `DB_PATH`), and so can `MODULES`. These win over the file. `SERVE_PORT` is the first free one after `PORT` unless you set it; set it, so `tailscale serve` always finds it.

## The house as SQL

Arbe's database also holds the house as ordinary tables, beside the records Pi Durable keeps there: `arbe_threads`, `arbe_bots`, `arbe_agents`, `arbe_messages` (with `arbe_asks`, `arbe_replies` and `arbe_reads`), `arbe_runs` (with `arbe_run_messages`), `arbe_turns`, `arbe_spend`, `arbe_tool_calls`, `arbe_trail` and `arbe_schedules`, and a full-text index over the messages. Open it with `sqlite3 ~/.local/share/arbe/arbe.sqlite` and `.schema arbe_runs` says what each column is. Everything of ours starts with `arbe_`; the rest is Pi's.

Pi's records stay the truth; arbe works these tables out from them, and reads them itself for the threads list. A start keeps them when they're true as of Pi's last commit, as a clean stop leaves them; after a crash, or once arbe changes what they hold, it makes them again from Pi's records, in the background (about six seconds for 90,000 entries), and the list reads Pi's records meanwhile. From then each commit goes into them within a twentieth of a second, or at once when the list asks in between; if one ever fails to apply, `arbe_projection` says `broken` and they're made again. The owner's `POST /api/read {"rebuild": true}` drops them and makes them again now. Ids are Pi's own: a message's id here is its entry id everywhere else. Times are ISO text in UTC, and null where Pi holds none, as for messages older than their timestamps.

SQLite lets one writer in at a time, and Pi's commits come first: the tables are written from a thread of their own, in short transactions a few times a second, so a commit seldom finds them being written and then waits milliseconds.

A run is messages handed to an agent and what came of it: `waiting`, `running`, `answered`, `failed`, `stopped`, or `silent` when it posted nothing itself, usually because its messages joined a turn another run answered. A turn is one stretch of the agent working, and the model calls in `arbe_spend` belong to turns, each with how long it took and why it stopped; each tool call in `arbe_tool_calls` names the model call that asked for it, the tool, whether it failed and how long it took. With `house` on, agents and the API ask these tables in SQL through a few named views (see [modules](modules.md)). A run names its turn only once Pi's own record of the input says which entry answered it; where that can't be shown, `turn_id` is null rather than a guess.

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

What's still running, on what, and how many model calls in:

```sql
select runs.id, threads.title, (select agent from arbe_trail where run_id = runs.id and kind = 'started') as agent, runs.status, runs.started_at, turns.model, turns.runner,
  (select count(*) from arbe_spend where turn_id = turns.id) as calls
from arbe_runs runs
join arbe_threads threads on threads.id = runs.thread_id
left join arbe_turns turns on turns.conversation_id = runs.conversation_id and turns.status = 'running'
where runs.status in ('waiting', 'running')
order by runs.id;
```

When will this fire, and when did it last?

```sql
select schedules.id, schedules.status, schedules.next_run_at, threads.title, schedules.set_by, schedules.schedule,
  (select max(at) from arbe_messages where schedule_id = schedules.id) as last_ran
from arbe_schedules schedules join arbe_threads threads on threads.id = schedules.thread_id
where schedules.status in ('waiting', 'paused')
order by schedules.next_run_at is null, schedules.next_run_at;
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

`GET /api/read` says whether the tables are current, the commit they're true as of and how many rows each has. `GET /api/read?check` compares them with Pi's records, both as one transaction sees them, off the server's own thread, and answers `{seq, differences}`: each difference `{check, table, id, differs}`, none when they agree. It checks two ways: the tables against ones made afresh, every column of every row (`rebuild`), and their facts and links against Pi's records in SQL that shares nothing with the code that wrote them (`pi`). The same check runs a minute after the server starts and once a day, and writes what it finds to `arbe.log`. A bot is its home thread here, its name a label; an agent in a thread goes by its key there, `agent` or a bot's home id. `arbe_spend` leaves out what compaction cost, which `usage` counts.

## Updates

If `arbe --version` says your Bun copy came from `oskarrough/arbe2#stable`, run `bun add -g oskarrough/arbe2#main` once. `bun update -g arbe` keeps the ref it was installed from, so it won't switch branches for you. If that copy runs your house, start it again to run the new code.

A global install updates itself: Update, in the list's foot, shows when it finds something newer (on main for the Bun install above, or a release for npm and the pnpm install above). It fetches it with the package manager that installed it, then restarts into it; `arbe update` does the same from a terminal and says which commit came up. npm doesn't note what it installed from, so its updates always follow releases. An install from before global updates needs its install line run once more. The server's own runner comes back with it, and runners on other machines started with the `curl … connect-runner` line follow on their own. A runner started with `arbe runner` from a global install of its own doesn't: it says when the server is newer. Update that machine's copy (`bun update -g arbe` for Bun, or rerun the npm or pnpm install line), then start the runner again. The README's `npx …#semver:*` line fetches the newest release each time it starts arbe. The desktop app checks every ten minutes and gets a newer one ready beside the running one; Update, in the list's foot, restarts into it. From a terminal, the owner's `arbe update` does the same. For a house running from a checkout, open Settings to check origin’s main. Update fast-forwards and restarts a clean checkout on main. For other Git checkouts, Settings gives you the pull command. For jj checkouts, it just shows where you stand. `arbe update` only tells you how for a checkout. The `arbe` in your terminal can be another copy than the house's, say a bun install beside a house run from a checkout: `arbe update` then says so, with both versions and the line that updates the terminal's copy, which it leaves for you to run; `arbe --version` says which copy and commit it is, and a command it doesn't know names both and that line.

## Known gaps

- A scheduled task's script (`script`, on by default) calls `post`, `done` and `keep` through Code Mode's `globals`, which pi-durable marks internal. examples/61 pins them: if a pi-durable upgrade breaks them, `pnpm examples` fails there instead of checks going quiet.
