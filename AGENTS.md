# AGENTS.md

## Working here

- [FEATURE-MAP.md](FEATURE-MAP.md) says which file and function a task touches; update it when you add or move one. [GLOSSARY.md](GLOSSARY.md) defines the terms.
- Load `.agents/skills/arbe-workbench/SKILL.md` before starting a server or opening a browser. Keep scratch files under `.work/`, never `/tmp`; give a rehearsal repo no remote that can push to GitHub.
- Always share previews with Oskar over Tailscale, never localhost. For the public site and docs, run `pnpm site --detach --tailscale` in your checkout (`pnpm site --detach` for private checks). Refresh after edits and run the printed stop command when done.
- Your thread’s own checkout **is** your jj workspace: edit, commit and land there. Only from the shared checkout, if the thread has none, run `jj workspace add .work/<name> -r main@origin` before editing. Never nest workspaces. Fetch first; start on `main@origin` and install with `pnpm install --frozen-lockfile`. After landing, forget and remove only a workspace you created yourself.
- When Oskar asks to land his uncommitted edits, commit only those paths as they are in `~/sites/arbe2`, with a short subject in his voice, and squash any requested fixes into that commit. Run `pnpm land --from-checkout <commit-id>` there with a clean `@` and the commit directly on `main@origin`; leave unrelated work alone.
- Before committing, run `pnpm exec oxfmt <paths>` on just your files that it supports. Commit only your paths with `jj commit -m … -- <paths>` and check `jj diff -r @- --stat`. With a clean `@`, run `pnpm land [commit-id]` from your workspace root, never during a sprint hold. It rebases your commits, runs `pnpm check` and (unless every commit touches only `.md` files, `client/components/*.js`, `client/*.css` or `client/*.html`) the full example suite, pushes main and updates Oskar’s checkout. If it stops before pushing, keep your workspace. If it says checkout not synced, report the confirmed commit and the blocker; don't change his files or push again. To sync after a push, run `pnpm rebase-checkout-onto-main`.
- Commit subjects are the changelog, shown in the app: one plain sentence for the person using arbe, benefit first ("Forking a long thread is instant", not "fork: read only needed entries"); internal work says so ("Server code is simpler, nothing changes for you"). The why and how go in the body. One commit per change the person would notice: a run of fixes to one feature is squashed into one before pushing, so it reads as one entry. Voice: `~/.agents/skills/arbe-changelog/SKILL.md`.
- Never abandon, restore or revert someone else's work. If you need lines someone else is changing, agree in their thread who goes first.
- :3000 is Oskar's live house. Use it through its API or page as he would; never restart it (through the API, Settings or `arbe update`); ask Oskar. Never kill its process by hand or write to its SQLite file. A change to how data is stored converts it when the server starts, after a backup beside the store, in one transaction; rehearse that on a copy of the real data first, and tell Oskar what he should see once his house restarts. The running house respawns its runner from the paths on disk, so a change that moves or removes a file it loads (server, runner, bin) doesn't reach `~/sites/arbe2` until Oskar presses Update.
- Never `pkill` or `killall`; stop only the pid you started. Build no one-off proxies, harnesses or helper scripts; shared repo commands are fine. If arbe and agent-browser can't show it, ask.
- Routine changes need `pnpm check`; UI changes also get one look, at phone width only if the layout changed, then stop. Add extra checks only for a concrete risk: affected examples (`node examples/<file>.js`), `pnpm perf` before and after for reads, lists or rendering, a copy of real data when scale or shape matters, another model's review for stored data, security or contracts. `pnpm land` still runs `pnpm check` and the example suite.
- Fix clear errors in your work and rerun without asking. Don't rerun unchanged hoping for a pass. Stop and report if the same unexplained failure happens twice, or immediately if the environment blocks you.
- When guidance changes what an agent should do, run the relevant [agent probe](examples/agent-probes.js) against old and new text. Skip probes for renames or rewording alone.
- Leave package.json and the lockfile alone unless the task is about dependencies.
- If only Oskar can decide or confirm something, use ask_person before ending your turn; don't leave the ask in your report for the lead to relay. Anything the lead can decide stays in the report.
- End with a report Oskar can read as is: what changed from where he sits, one line each, the commit id, and what you couldn't check. Name threads by title. If the skill should have told you something about checking, say so in one line.

## What to build

- A change serves a promise in [client/client.html](client/client.html), or it needs a chat with Oskar. When an idea looks wrong, Oskar's included, argue before building.
- New features are modules, off by default; [modules/README.md](modules/README.md) says what to reuse.
- A thread's contract (its entries, their data, what the API returns) and how the client shows it are two decisions. Solve a UI wish in the client; change the contract only on purpose, in its own commit, with the README and an example.
- Don't over-fix. A rare failure that would need a new store, task layer or journal stays a known gap, written on its issue.
- Judge whether it should exist, how it feels to use, what to cut, then how it looks.
- After an hour away, can I see what needs me, what changed, what’s moving and where I can step in? Keep the reader’s place. Idle isn’t done.
- Use one design on phone and desktop. Let people close things where they opened them. Show the result of an instant action immediately.
- Apple restraint, Bret Victor directness: show the thing itself, make the invisible visible, keep people in control. New UI reuses its siblings' markup and styles.
- The README and client.html say what the code does, and read like a person talking.
- Before wording a UI string, ask whether it should exist: cut captions that repeat a label, hints that plant a worry nobody had, and notes left from a fixed bug; keep only what someone can't act without.

## Words and names

- Names say what the thing does, so `rg` finds it: `rebase-checkout-onto-main`, not `sync`.
- One word per concept, the README's. Only bots have names; a thread's one agent changes model, thinking and runner in place.
- Don't coin terms, in code, UI or talk with Oskar. Before naming a thing, look it up in GLOSSARY.md, the README and the tool names (`send`, not "brief"; an answer, not "report"). If arbe has no word for it, describe it plainly, or ask before adding one to the glossary.
- Before proposing a name, `search` earlier threads for just the competing names: every word has to match. Don’t ask again about a settled choice unless something changed.
- A name stays the same in every layer, so `rg` finds the whole path (a `To` is `to`). No one-letter names but `_` and memory's stored `l`, `i` and `n`.

## Code

- `examples/` guards the twenty-odd promises users rely on, through the API, socket or CLI, never internals, wording or styling. Add one only for a new promise, and see it fail on the old code first. `examples/00-the-api.js` is the README's walkthrough: change both together. Examples wait for events, not the clock; a flaky one gets its cause fixed or is deleted.
- No unit or UI tests, build step, shims or backwards compatibility: rename outright. Stored data in an old shape is converted once at startup, as above, never read both ways.
- Durability, ordering, retries and cancellation are Pi Durable's; use its primitives. A tool's cancellation is `execute`'s third argument's `abortSignal`; pass it through runner calls.
- In a Pi commit, `submit(tx, …)` comes before table writes, and a snapshot inside it deadlocks silently. A doc's value is a live proxy: copy it with `JSON.parse(JSON.stringify(…))` before it leaves the commit.
- Pi forks restore `pi.agent` at the fork entry, so the creating commit sets tools and identity without replacing the inherited model, thinking or folder.
- The client is Solid 2 with no build step. Read `CHEATSHEET.md` and `skills/solid-2.0/SKILL.md` in node_modules/solid-js first, and fix `[CODE]` warnings with `skills/reactivity-diagnostics/SKILL.md`. A row looks its thread up with `threadOf` and never scans `threads`; what every row needs is one memo above the list, and a whole-list scan reads `threadRows()`. In templates wrap live values in `() =>`; a handler passed to a component takes a parameter (`onDone=${(_e) => …}`), since a component calls a zero-argument function on every read of it. `For` hands over the plain item unless `keyed=${false}`. An `innerHTML` element takes nothing live after it in the same template. Module-level effects and owned memos need a root; plain signals don't. Every bare import in the import map is a root dependency.
- A runner message has no `id` of its own. An example needing two models uses a provider other than `echo`; one with its runner in-process calls the CLI with async `execFile`.
- Resolve packages with `import.meta.resolve`. Delete comments that restate the code.

## House

- Sharing a house means sharing its runners. Roles are a convenience, not a security line.
