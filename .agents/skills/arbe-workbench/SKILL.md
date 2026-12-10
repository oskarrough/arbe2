---
name: arbe-workbench
description: How to run, check and measure arbe while working on it - the try.js scratch server and its scripted bot's commands, the CLI, agent-browser, a copy of the real data, a real-model runner, pnpm perf, pnpm fuzz, what Sentry has seen, and jj workspace mechanics. Load it before you start a server, open a browser, measure a run, fix a bug, or work in a .work/ workspace.
---

# Arbe workbench

AGENTS.md has the rules; this is the how.

## Workspace and landing

- A rehearsal or scratch repo has no real `origin`: clone it locally, or remove its remote, so a stray push can't reach GitHub.
- Every edit to arbe2 starts in your own jj workspace, even a one-line fix. In a thread's fresh checkout, run `mkdir -p .work` first. Then `jj workspace add .work/<name> -r main` and `pnpm install --frozen-lockfile`. Workspaces have no `.git`: use `jj status`, `jj file list`, `jj log -r main@origin`. **Screenshots always go in `~/sites/arbe2/.work/<name>-shots/`, a sibling folder — never `/tmp`, never inside `.work/<name>/` itself**, which is the workspace and is deleted, screenshots and all, when you forget it; after cleanup, check the file is still there before you post it.
- `main` can be behind `main@origin` even right after a fetch; check `jj log -r @-` against `main@origin` and `jj rebase -s @- -o main@origin` before starting.
- Run `set -o pipefail; pnpm check` once, uncut (piping it through `tail` hides a failure), and add `&& pnpm examples` unless the change is client-only (client/ and modules' client halves: CSS, copy, markup, JS); then commit only your paths: `jj commit -m … <paths>`, and keep the id it prints. Check `jj diff -r <id> --git` holds only your lines.
- `jj git fetch`, `jj rebase -s <id> -o main@origin` (`-s`, not `-r`, or the commit stays behind; with a stack, `<id>` is its first commit), `jj bookmark set main -r <id>`, and check `jj log -r 'main@origin..@'` holds every commit in the stack before `jj git push`. If SSH is refused, push over HTTPS with the GitHub CLI login.
- Local `main` can hold someone else's unpushed commit, one `main@origin` doesn't have. It's not yours to land, move or wait on: rebase onto `main@origin` as always, never onto local `main`, and `jj bookmark set main` then refuses as sideways. Check `jj log -r 'main@origin..<id>'` lists only your commits, then repeat the set with `--allow-backwards`; that's its one use. Their commit stays where it is, visible. Push, and name it (change id and subject) in your report.
- Before moving `main`, check `jj show --stat` of your commit lists the files you meant to change; an empty commit or a "no path matched" warning means stop.
- A refused push ("stale info", a conflicted bookmark) means main moved: fetch, rebase onto `main@origin`, set the bookmark, push again. Never `--allow-backwards` otherwise, nor `--ignore-immutable` or a forced push; that's how main has lost commits before. If it won't converge because of a real conflict, stop and report.
- Fixed a failed example? Rerun `pnpm examples` unfiltered and wait for its success summary before pushing; fixing it in isolation and moving on is how a broken one survives on main. A change to how runners connect also runs the large-catalog example on its own.
- Then bring Oskar's checkout up, unless its `@-` is that other commit, which leaves it alone: in `~/sites/arbe2`, `jj rebase -s default@ -o main`, and `jj workspace update-stale` if it says stale. Conflicts in files you didn't touch are his. Finally `jj workspace forget` yours and delete its folder.
- A long run can leave your workspace stale when main moves; copy your changed files aside before `jj workspace update-stale`, and check `jj status` still has them.

## A scratch server: try.js

Run `node scripts/try.js --detach` from the checkout. A new `checkout: "own"` can run it straight away when the main checkout has matching pnpm packages in its cache. Each scratch house gets its own ports and log, even when several start in the same folder. It prints its address, Serve port, `export ARBE_SERVER=…`, log path, and the stop command for that house. Run that command from the same folder; it leaves the other houses running. If startup fails, read the log it names and stop there.

In a second it has bots and director on, three bots (bot1, bot2, bot3) that answer with their name, persona and what they were handed, a real runner on the scripted model `echo/try@bot`, and one answered thread. A guest comes in on the Serve port with an invite’s key as a bearer, from `POST /api/invites`; who gets in is in SECURITY.md. Its store is deleted when it stops. To restart on the same data, run `server/server.js` directly with your own `DB_PATH` and `XDG_CONFIG_HOME` (see “Real data” below). Wait for that one's port before using it (`for i in $(seq 20); do ss -ltn | grep -q ':<port> ' && break; sleep 0.5; done`), and stop it, as Ctrl-C would, by the pid on its port (`ss -ltnp | grep '127.0.0.1:<port> '`), not `$!`, which can be a wrapper shell's; its own runner is that pid's child (`ps --ppid <pid>`). Never find either with `pgrep -f` on a pattern your own command line contains: it matches your shell.

`MODULES=+web-search node scripts/try.js --detach` layers module changes on its own list; try.js locks module switches, so the settings panel's Save can only be exercised through memory's compact-at field. A shell started from a server's runner inherits `SERVE_PORT` and `MODULES`: start a scratch server with `env -u SERVE_PORT -u MODULES …` or it takes the real one's. try.js drops every provider key (`*_API_KEY`, `*_TOKEN`, `ANTHROPIC_*`, `AWS_*` and the like) from what its server and runner see, so a scratch run never reaches a paid model; a real model goes through the runner under "Real data" below.

Every runner or server you start by hand, outside try.js, `pnpm perf` and the examples, runs with `XDG_CONFIG_HOME` and `XDG_DATA_HOME` in a scratch folder under your `.work/`: otherwise its key, log and settings land in Oskar's real `~/.config/arbe` and `~/.local/share/arbe`, and a key under a name he uses replaces his. The commands below already do.

To take a runner offline mid-work, kill its node process (`pgrep -f "^node [^ ]*runner/runner.js --server <url> --name <name> "`), not the wrapper shell.

What a message to `echo/try@bot` makes it do:

- `slow` runs a 5-second tool; `send` asks another thread (`send to 12` follows up in thread 12, `send titled <title>` and `send untitled` choose the new one's title), `slow send` carries `slow` over, and `send show <path>` has the asked thread answer with that image, `send own` starts it in a checkout of its own (`+checkouts`); `think <text>` is a turn that only thinks; `fail` fails the run, `fail <error>` with that provider error; a first line of `sleep 30` holds the answer back that long, a live turn that has shown nothing yet, and the lines after it run as usual (`sleep 5` then `think hmm` on the next line thinks after the wait).
- `shell <command>` runs it in bash and answers with what it printed.
- `ask <question>` calls `ask_person` (one-person threads only); `search <words>` calls `search` (`+search`); `note <line>` adds a line to tick to the thread's notes and `tick <line>` ticks one (`+notes`).
- `schedule 5m …`, `schedule every 1h …`, `schedule daily 09:00 …` and `schedule mon,fri 09:00,17:30 …` set tasks; `schedule on hook …` answers with its `/hooks/<id>` path (`+hooks`); `GET /api/threads/N/hooks?task=<id>` gives its secret.
- `bot <instructions>` and `bot append <line>`, in a bot's home.

Only the model is scripted; skills, AGENTS.md and modules load as usual. To catch an agent mid-run, send `slow` to `echo/try@bot` (a named bot answers before its tool runs) and act while the tool shows as running.

A change to how transcript rows, sidebar dots or reply labels render gets checked in more than one plain thread: a solo worker thread, a bot home with an unread child, a group of two people and two bots, a thread with cross-thread asks and a worker report, and one with a scheduled task above its composer. New UI that shows a list (cards, sidebars, pickers) gets its screenshot taken against a copy of Oskar's real data, not try.js's handful of threads — see "Real data" below; a bot card that listed hundreds of threads looked fine on try.js and wasn't.

To share a scratch house on the same tailnet without changing Serve, start `server/server.js` directly with `HOST=$(tailscale ip -4)` and share its key link at `http://<tailnet-ip>:<port>`; `try.js` binds to localhost only.

## What Sentry has seen

Only Oskar's house sends, to `oskarrough/arbe`, server, runner and page alike, each event tagged with the commit it ran as its release. Name the project every time: from a checkout the CLI guesses the whole org and mixes in slaytheweb.

- Recent issues, busiest first: `sentry issue list oskarrough/arbe --period 7d --sort freq`. Add `--query is:unresolved`, or a word from the error (`--query held`); `--json --fields shortId,title,count,lastSeen,substatus` to read it in a script.
- One issue, with its stack, browser and the commit it came from: `sentry issue view ARBE-6`. The `Release` row is the git commit; `jj log -r <release>` shows it, and the stack's `[in-app]` frames name the file and line. `sentry issue tags ARBE-6 release` says which commits it fired on.
- After landing a fix, `sentry issue resolve ARBE-6`. The house runs the old commit until Oskar presses Update, so a few more events from it can reopen the issue as regressed; what counts is whether any came from your commit: `sentry issue list oskarrough/arbe --query "release:<your full commit id>"` lists what fired on it, and `sentry issue tags ARBE-6 release` should never show it. Say in your report which it is, or that the house hasn't run your commit yet.

## The CLI

`node bin.js send --to bot1 --to bot2 "hi"` starts a thread and prints the answers; `send --thread N "@bot3 …"` writes and waits; `--no-wait` then `wait N`; `read N --after id`; `threads`. Naming a bot invites it.

## In the browser: agent-browser

- `agent-browser --session <yours> open <url>`; `/welcome` is the welcome page. `--headers` doesn't reach the app on `open`: run `set headers` first.
- `fill` sets text without key events; anything that reacts to typing, like the @mention list, needs `keyboard type`.
- Read back with `node bin.js wait N`, `snapshot`, or one `eval` of `document.querySelector('.thread').innerText`. `eval` takes no top-level `await`; return the promise.
- Give it absolute paths. Never put `agent-browser screenshot` and the `read` of its png in the same batch of tool calls: the read runs first and shows the previous image or ENOENT. A stale or missing screenshot means you raced it, not that the compositor lagged; read it in the next step.
- Headless it reports no mouse, so `@media (hover: hover)` rules and hover cards never show. Launch the session with `--args "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"` and they do; `hover @ref` (a ref from `snapshot -i`) then opens a row's card after its 400ms delay.
- `--init-script <repo>/scripts/page-spy.js` records what a page fetches and hears (read `spy` with `eval`); `--init-script <repo>/scripts/solid-attribution.js` attributes Solid cost warnings.
- To fake the Arbe app, set `window.mygo = {call: () => Promise.reject(new Error('fake')), on: () => () => {}}` and the CSS vars `desktop.js` reads, `--mygo-titlebar-height: 48px; --mygo-titlebar-inset-right: 138px` (Windows values), on `:root`; put both in an `--init-script` so they're there again after a reload.

## Real data, a real model, measuring

- Real data: copy it with SQLite's `.backup`, never a plain file copy (`sqlite3 ${XDG_DATA_HOME:-~/.local/share}/arbe/arbe.sqlite ".backup <copy>"`), one at a time (each is most of a gigabyte), and delete it once the check is done, and run `PORT=<free> DB_PATH=<copy> node bin.js start --no-runner` (without the flag it starts a runner called "oskar" that competes with the real one). `DB_PATH` doesn't move settings; point `XDG_CONFIG_HOME` at a scratch folder for that. For a UI check, default to a fresh try.js house instead; reach for real data only when the check needs its scale or shape.
- A real model: `POST /api/runners {"name":"oskar"}` for a key, then `ARBE_KEY=<key> XDG_CONFIG_HOME=$PWD/.work/<your-name>/rcfg XDG_DATA_HOME=$PWD/.work/<your-name>/rcfg node bin.js runner --server <url> --name oskar --dir <folder>`, and use `gpt-6-luna:low@oskar`.
- A run's tool calls and token usage: `GET /api/conversations/:id`, the agent's `conversation` from `GET /api/threads/N`.
- An agent's first request: on try.js, with the real runner above in the folder you compare, `node bin.js send --to claude-code/claude-haiku-5-5@oskar "Say ok."`. Its size is `input + cacheRead + cacheWrite` in that conversation's `docs["pi.usage"].models`, and its exact prompt and tools are the `pi.system` entry. The baseline is the same message, model and folder in plain pi: `pi -p --no-session --mode json --model claude-code/claude-haiku-5-5 "Say ok."`, the same three from the last assistant `message_end`. A figure from another route, model or folder isn't a baseline: on Dec 1 this gave 13,655 against pi's 15,062 here, and `claude-code` adds a prefix OpenRouter doesn't.
- `pnpm perf` copies the real store into `.work/perf/` and times the lists, the biggest thread, the socket and page load; `--why` names the costly statements. Its `typing in N meanwhile` line is the one for drafts and typing. Its client table is the five moments Oskar feels: cold start, restart, a long thread's first and second open, and switching. To profile startup or a read, run the real `server/server.js` on `.work/perf/arbe.sqlite` with `XDG_CONFIG_HOME` and `XDG_DATA_HOME` at `.work/perf/config`, the live modules' copy, and `--cpu-prof`; a bare config leaves the canvas, pi sessions and the rest off and hides what they cost.
- `pnpm fuzz [3m]` lets Bombadil click, type and reload around a fresh try.js for that long, one headless Chrome at the lowest priority, and prints `nothing broke`, or one screen with the broken property, the browser's last actions and the server's last lines on one clock, and a `pnpm fuzz --replay <trace>` line that runs as is from anywhere, on its own scratch server. Replay before you bisect or hand a failure on, and hand on that line, not prose. `--repeat N` runs again until one breaks; flags after `--` go to Bombadil (`-- --width 390 --height 844`) and a wrong one is refused before anything starts. One run per machine: a second refuses and names the first, so don't run two side by side. Each run's log, trace and stamped `server.log` (everything the server and runner printed; try.js writes it wherever it starts) go in `.work/fuzz/<time>/`, and `node_modules/.bin/bombadil browser inspect <trace>` shows it step by step. What it holds the client to is `scripts/fuzz-spec.js`: no errors, drafts that survive leaving and reloading, sends that land or come back, each thread once in the sidebar. A property's bookkeeping lives in an extractor and sessionStorage, not module variables, which Bombadil doesn't keep across states. Bombadil clicks a point, not an element, so a control that restarts the server carries `data-fuzz-skip` and the spec disables it; give any new one the marker. Restarts and crashes are the crash mode's to cover. It's on demand, not part of `pnpm check`. Bombadil stops dead on a lone surrogate in any text it reads (`decoding response for Debugger.evaluateOnCallFrame`): that's a string cut mid-character, an arbe bug to fix where it's cut.
- Bombadil's npm package holds only a binary and `.d.ts` files; its source, default actions and properties included, is github.com/antithesishq/bombadil at the tag of its version in package.json (`lib/bombadil/src/specification/` for the spec library, `lib/bombadil-cli/src/browser.rs` for flags). Its origin and `--allow-url` take only `http`, `https` and `file` (`*://` means either of the first two, `<all_urls>` anything); `chrome-error://` and `about:` are refused.
- `pnpm fuzz --crash [--seed n] [--kills 100]` holds the server to "a restart or a crash loses nothing": it keeps a scratch house busy (slow turns, side questions, scheduled tasks, drafts, forks), kills it with SIGKILL 100 times, and after each restart checks nothing is lost, doubled or answered twice; every 20 kills it lets the house settle and checks everything was answered or failed with an error, and every task ran once. About three minutes on one core. It prints `nothing broke` or the first violation with its seed; the store and its log stay in `.work/fuzz/crash-<time>/` to open with sqlite3 or a server of your own. A replay repeats the moves, not the timing.

## The Docker box

Check `arbe runner --docker`'s box with plain `docker` commands, never a pty harness or a fresh `--no-cache` build.

- Rebuild the image from your `runner/box.js`; past the first build Docker's cache makes a script change take about a second:
  ``node -e "process.stdout.write(require('fs').readFileSync('runner/box.js','utf8').match(/dockerfile = String.raw\`([^\`]*)\`/)[1])" | docker build -q -t arbe-runner -``
- Give it a scratch home, never a real runner's `arbe-runner-<name>` volume, which holds that runner's logins: `docker volume create arbe-runner-scratch`.
- The box's home is your home path and its user your uid, so each `docker run` below takes `A="-e HOME=$HOME -e ARBE_USER=$(id -un) -e ARBE_UID=$(id -u) -e ARBE_GID=$(id -g) -w $HOME"`, the volume at `$HOME`, and starts with `docker run --rm --network none --entrypoint settle -v arbe-runner-scratch:$HOME $A arbe-runner`, which hands a fresh volume to you and moves an old `/home/node` one over.
- Tools and files, as the agents' user, skipping the firewall: `docker run --rm --entrypoint sh -u $(id -u) -v arbe-runner-scratch:$HOME $A arbe-runner -c 'id; which pi claude agy git'`.
- Through the firewall, as the box really starts: `docker run --rm --cap-add NET_ADMIN -v arbe-runner-scratch:$HOME $A arbe-runner sh -c 'curl -sS -m 3 http://host.docker.internal:3000 || echo blocked'`.
- After changing the image, start every CLI it advertises in a fresh scratch volume (`docker volume rm arbe-runner-scratch; docker volume create arbe-runner-scratch`). `--version` passes with a native part missing; started for real, each of the first four should still be up after 8 seconds (`124`), and agent-browser should read a page:
  `docker run --rm --cap-add NET_ADMIN -v arbe-runner-scratch:$HOME $A arbe-runner sh -c 'for c in claude codex agy pi; do timeout 8 script -qec $c /dev/null >/dev/null 2>&1; echo "$c $?"; done; gh >/dev/null && echo gh ok; agent-browser open https://example.com >/dev/null && agent-browser get title; agent-browser close >/dev/null'`
- Then the start command itself, until it prints `as boxy, in a box`. A box can't reach a house on this machine, so the scratch house runs in a container, and its address is pointed back at the published port (`10.255.255.254` is this WSL's loopback; `127.0.0.1` doesn't take). From your workspace:
  ```sh
  S=$(realpath ..)/<your-name>-box; mkdir -p $S/data $S/proj
  docker run -d --name arbe-scratch-house -p 27400:27400 --entrypoint sh -u $(id -u) -v $PWD:$PWD -v $S:$S -w $PWD -e HOME=$S -e HOST=0.0.0.0 -e PORT=27400 -e DB_PATH=$S/data/arbe.sqlite -e XDG_CONFIG_HOME=$S -e XDG_DATA_HOME=$S/data arbe-runner -c 'node bin.js start --no-runner'; sleep 6
  IP=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' arbe-scratch-house); sudo -n iptables -t nat -A OUTPUT -d $IP -p tcp --dport 27400 -j DNAT --to-destination 10.255.255.254:27400
  K=$(docker exec arbe-scratch-house curl -s -XPOST localhost:27400/api/runners -H 'content-type: application/json' -d '{"name":"boxy"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).key')
  docker run --rm --network none --entrypoint settle -v arbe-runner-boxy:$HOME $A arbe-runner   # a fresh volume is root's until settled
  docker run --rm --entrypoint sh -u $(id -u) -e HOME=$HOME -v arbe-runner-boxy:$HOME arbe-runner -c 'mkdir -p ~/.pi/agent && echo "{\"fake\":1}" > ~/.pi/agent/auth.json'   # passes the login check
  ARBE_KEY=$K XDG_CONFIG_HOME=$S/rcfg XDG_DATA_HOME=$S/rcfg timeout 90 node bin.js runner --docker --server http://$IP:27400 --name boxy --dir $S/proj
  ```
  Clean up with `docker rm -f arbe-scratch-house; docker volume rm arbe-runner-boxy`, the same `iptables` line with `-D` for `-A`, and `rm -rf $S`.
- A change to how any runner connects or keeps its keys also runs one name on two houses, with a fresh explicit key, then a switch, then the saved one; each `up` must print `Connected to … as twin.`:
  ```sh
  S=$(realpath ..)/<your-name>-twin; for p in 27410 27420; do mkdir -p $S/h$p; PORT=$p DB_PATH=$S/h$p/arbe.sqlite XDG_CONFIG_HOME=$S/h$p XDG_DATA_HOME=$S/h$p env -u SERVE_PORT -u MODULES node bin.js start --no-runner > $S/h$p/log 2>&1 & done; sleep 5
  key() { curl -s -XPOST localhost:$1/api/runners -H 'content-type: application/json' -d '{"name":"twin"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).key'; }
  up() { XDG_CONFIG_HOME=$S/rcfg XDG_DATA_HOME=$S/rcfg timeout 20 node bin.js runner --name twin "$@" 2>&1 | grep -m1 .; }
  ARBE_KEY=$(key 27410) up --server http://127.0.0.1:27410 --dir $S; ARBE_KEY=$(key 27420) up --server http://127.0.0.1:27420; up
  ```
  Then stop both houses by the pids on their ports, and `rm -rf $S`.
- A model sign-in needs a human, and it's the only step left to Oskar: hand him the exact line, `arbe runner --docker --name <name> --login`, then `pi` and `/login`, and wait for him.
- A change to the box's home also runs those checks on a copy of a real runner's volume (`cp -a` between two mounts), with `--network none` for the four model CLIs so a token refresh can't rotate the real volume's login away.
- Done: `docker volume rm arbe-runner-scratch`.

## Packaging

For the desktop app, run Go here as `mise x go@1.27.4 -- go …` from `desktop/`; this machine intentionally has no default Go version. The Windows build produces `Arbe.exe` only: the installer needs NSIS (`makensis`), which isn’t installed here.

After packaging changes, prove npm and npx installs; Chord's optional `ws` peer must fit the root range.
