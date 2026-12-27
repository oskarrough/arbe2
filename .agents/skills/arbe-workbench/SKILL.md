---
name: arbe-workbench
description: Run a scratch house, check it in the browser, and measure or fuzz when a concrete risk calls for it. Load before starting a server or opening a browser.
---

# Arbe workbench

Always give Oskar a verified Tailscale link for a preview, never localhost. If Tailscale is unavailable, stop and say so.

## Public site and docs

Run `pnpm site --detach --tailscale` in your checkout for Oskar. It listens only on the Tailscale IPv4 address, checks the homepage and docs, then prints both links and a stop command. Refresh after edits; run the stop command when done. For private checks, `pnpm site --detach` stays on loopback. Omit `--detach` to run until Ctrl-C.

## A scratch server: try.js

For one check, run `node scripts/try.js exec -- node bin.js thread ls` from the checkout. The command gets `ARBE_SERVER` and `ARBE_THREAD_URL` (the answered thread), with scratch Arbe and Pi settings and no inherited keys. It keeps your working directory, home and temp paths so installed tools like `agent-browser` still work. Pass arguments directly; use `sh -c 'curl -fsS "$ARBE_SERVER/api/threads"'` after `exec --` if you need shell expansion. The command's status comes back unchanged, and the house and store go away when it finishes or you interrupt it.

For an interactive check, run `node scripts/try.js --detach` from the checkout. A new `checkout: "own"` can run it straight away when the main checkout has matching pnpm packages in its cache. Each scratch house gets its own ports and log, even when several start in the same folder. It prints its address, Serve port, `export ARBE_SERVER=…`, log path, and the stop command for that house. Run that command from the same folder; it leaves the other houses running. If startup fails, read the log it names and stop there.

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

Routine UI needs one look on a fresh try.js house, then stop. Check several thread shapes — such as a solo worker thread, a bot home with an unread child, a group, cross-thread asks, or a scheduled task — only when the change carries a concrete risk that differs across them. Use a copy of Oskar's real data when a list's layout depends on scale (see "Real data" below); a bot card that listed hundreds of threads looked fine on try.js and wasn't.

To share a scratch house on the same tailnet without changing Serve, start `server/server.js` directly with `HOST=$(tailscale ip -4)` and share its key link at `http://<tailnet-ip>:<port>`; `try.js` binds to localhost only.

## Run examples

`pnpm examples 64 81 83` runs just those examples together. If a number names more than one, use the exact filename, with or without `.js` (for example, `pnpm examples 68-a-restart-is-quiet`). With no arguments, `pnpm examples` runs the full suite; examples that use a real model still need `REAL=1`.

## The CLI

`node bin.js new --to bot1 --to bot2 "hi"` starts a thread and prints the answers; `send N "@bot3 …"` writes and waits; `--no-wait` then `wait N`; `read N --after id`; `thread ls`. Naming a bot invites it.

## In the browser: agent-browser

- `agent-browser --session <yours> open <url>`; `/welcome` is the welcome page. `--headers` doesn't reach the app on `open`: run `set headers` first.
- `fill` sets text without key events; anything that reacts to typing, like the @mention list, needs `keyboard type`.
- Read back with `node bin.js wait N`, `snapshot`, or one `eval` of `document.querySelector('.thread').innerText`. `eval` takes no top-level `await`; return the promise.
- Keep screenshots outside the disposable workspace, in `~/sites/arbe2/.work/<name>-shots/`. Give agent-browser absolute paths. Never put `agent-browser screenshot` and the `read` of its png in the same batch of tool calls: the read runs first and shows the previous image or ENOENT. A stale or missing screenshot means you raced it, not that the compositor lagged; read it in the next step.
- Headless it reports no mouse, so `@media (hover: hover)` rules and hover cards never show. Launch the session with `--args "--blink-settings=primaryPointerType=4,availablePointerTypes=4,primaryHoverType=2,availableHoverTypes=2"` and they do; `hover @ref` (a ref from `snapshot -i`) then opens a row's card after its 400ms delay.
- `--init-script <repo>/scripts/page-spy.js` records what a page fetches and hears (read `spy` with `eval`); `--init-script <repo>/scripts/solid-attribution.js` attributes Solid cost warnings.
- To fake the Arbe app, set `window.mygo = {call: () => Promise.reject(new Error('fake')), on: () => () => {}}` and the CSS vars `desktop.js` reads, `--mygo-titlebar-height: 48px; --mygo-titlebar-inset-right: 138px` (Windows values), on `:root`; put both in an `--init-script` so they're there again after a reload.

## Real data, a real model, measuring

Reach for these when a concrete risk calls for them, not by default.

- Real data: copy it into a scratch destination under `.work/<name>/` with Node's built-in SQLite backup, never `sqlite3 .backup` or a plain file copy: `mkdir -p .work/<name> && node --input-type=module -e "import { backup, DatabaseSync } from 'node:sqlite'; const src = new DatabaseSync(process.argv[1], { readOnly: true }); await backup(src, process.argv[2], { rate: 1e9 }); src.close()" "${XDG_DATA_HOME:-~/.local/share}/arbe/arbe.sqlite" ".work/<name>/arbe.sqlite"`. Copy one at a time (each is most of a gigabyte), delete it once the check is done, and run `PORT=<free> DB_PATH=<copy> node bin.js server run --no-runner` (without the flag it starts a runner called "oskar" that competes with the real one). `DB_PATH` doesn't move settings; point `XDG_CONFIG_HOME` at a scratch folder for that. For a UI check, default to a fresh try.js house instead; reach for real data only when the check needs its scale or shape.
- A real model: `POST /api/runners {"name":"oskar"}` for a key, then `ARBE_KEY=<key> XDG_CONFIG_HOME=$PWD/.work/<your-name>/rcfg XDG_DATA_HOME=$PWD/.work/<your-name>/rcfg node bin.js runner --server <url> --name oskar --dir <folder>`, and use `gpt-6-luna:low@oskar`.
- A run's tool calls and token usage: `GET /api/conversations/:id`, the agent's `conversation` from `GET /api/threads/N`.
- An agent's first request: on try.js, with the real runner above in the folder you compare, `node bin.js new --to claude-code/claude-haiku-5-5@oskar "Say ok."`. Its size is `input + cacheRead + cacheWrite` in that conversation's `docs["pi.usage"].models`, and its exact prompt and tools are the `pi.system` entry. The baseline is the same message, model and folder in plain pi: `pi -p --no-session --mode json --model claude-code/claude-haiku-5-5 "Say ok."`, the same three from the last assistant `message_end`. A figure from another route, model or folder isn't a baseline: on Dec 1 this gave 13,655 against pi's 15,062 here, and `claude-code` adds a prefix OpenRouter doesn't.
- `pnpm perf` copies the real store into `.work/perf/`; run only one at a time. By default it times the API, socket load, and five client moments. Use `--why` for costly SQL statements or `--client` to run only the client table: cold start, reload, a long thread's first and second open, and five switches between two already visited threads. The `typing in N meanwhile` line in a full run is the one for drafts and typing.
- `Shown` is when message rows enter the DOM; `painted` is after the next paint opportunity. Reload and sidebar clicks wait for 200 ms without network or DOM activity, and fail if the page never settles. Older runs used different waits, a different sidebar mark, and mixed a first visit into warm switches; use this same benchmark and the same `DB_PATH` snapshot outside `.work/perf/` on both revisions. Copy and read-table preparation are timed separately from clean startup.
- `pnpm perf --client --solid` also replays the warmed switches with Solid attribution, separate from the timings. Tracked dependencies are distinct within each scope run, not raw read calls. Unchanged reruns are candidates to inspect, not proof of waste: a run can do useful work without changing its output. Use the scope creates, reruns and self time together.
- To profile startup or a read, run the real `server/server.js` on `.work/perf/arbe.sqlite` with `XDG_CONFIG_HOME` and `XDG_DATA_HOME` at `.work/perf/config`, the live modules' copy, and `--cpu-prof`; a bare config leaves the canvas, pi sessions and the rest off and hides what they cost.
- `pnpm fuzz [3m]` lets Bombadil click, type and reload around a fresh try.js for that long, one headless Chrome at the lowest priority, and prints `nothing broke`, or one screen with the broken property, the browser's last actions and the server's last lines on one clock, and a `pnpm fuzz --replay <trace>` line that runs as is from anywhere, on its own scratch server. Replay before you bisect or hand a failure on, and hand on that line, not prose. `--repeat N` runs again until one breaks; flags after `--` go to Bombadil (`-- --width 390 --height 844`) and a wrong one is refused before anything starts. One run per machine: a second refuses and names the first, so don't run two side by side. Each run's log, trace and stamped `server.log` (everything the server and runner printed; try.js writes it wherever it starts) go in `.work/fuzz/<time>/`, and `node_modules/.bin/bombadil browser inspect <trace>` shows it step by step. What it holds the client to is `scripts/fuzz-spec.js`: no errors, drafts that survive leaving and reloading, sends that land or come back, each thread once in the sidebar. A property's bookkeeping lives in an extractor and sessionStorage, not module variables, which Bombadil doesn't keep across states. Bombadil clicks a point, not an element, so a control that restarts the server carries `data-fuzz-skip` and the spec disables it; give any new one the marker. Restarts and crashes are the crash mode's to cover. It's on demand, not part of `pnpm check`. Bombadil stops dead on a lone surrogate in any text it reads (`decoding response for Debugger.evaluateOnCallFrame`): that's a string cut mid-character, an arbe bug to fix where it's cut.
- Bombadil's npm package holds only a binary and `.d.ts` files; its source, default actions and properties included, is github.com/antithesishq/bombadil at the tag of its version in package.json (`lib/bombadil/src/specification/` for the spec library, `lib/bombadil-cli/src/browser.rs` for flags). Its origin and `--allow-url` take only `http`, `https` and `file` (`*://` means either of the first two, `<all_urls>` anything); `chrome-error://` and `about:` are refused.
- `pnpm fuzz --crash [--seed n] [--kills 100]` holds the server to "a restart or a crash loses nothing": it keeps a scratch house busy (slow turns, side questions, scheduled tasks, drafts, forks), kills it with SIGKILL 100 times, and after each restart checks nothing is lost, doubled or answered twice; every 20 kills it lets the house settle and checks everything was answered or failed with an error, and every task ran once. About three minutes on one core. It prints `nothing broke` or the first violation with its seed; the store and its log stay in `.work/fuzz/crash-<time>/` to open with sqlite3 or a server of your own. A replay repeats the moves, not the timing.
