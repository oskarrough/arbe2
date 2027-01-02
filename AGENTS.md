# AGENTS.md

## Working here

- [FEATURE-MAP.md](FEATURE-MAP.md) says which file and function a task touches; update it when you add or move one. [GLOSSARY.md](GLOSSARY.md) defines the terms.
- Load `.agents/skills/arbe-workbench/SKILL.md` before starting a server or opening a browser. Keep scratch files under `.work/`, never `/tmp`.
- Your thread’s own checkout **is** your jj workspace: edit, commit and land there. Only from the shared checkout, if the thread has none, run `jj workspace add .work/<name> -r main@origin` before editing. Never nest workspaces. Install with `pnpm install --frozen-lockfile`. After landing, remove only a workspace you created yourself.
- To land Oskar's own uncommitted edits, commit only those paths as they are in `~/sites/arbe2`, subject in his voice, then `pnpm land --from-checkout <commit-id>` there.
- To land yours: `pnpm exec oxfmt <paths>`, `jj commit -m … -- <paths>`, then `pnpm land [commit-id]` from your workspace root with a clean `@`, never during a sprint hold. It checks, pushes main and updates Oskar’s checkout. If it stops, keep your workspace and report what it said; don't change his files or push again.
- Commit subjects are the changelog, shown in the app: one plain sentence for the person using arbe, benefit first; internal work says so. One commit per change the person would notice. Voice: `~/.agents/skills/arbe-changelog/SKILL.md`.
- Never abandon, restore or revert someone else's work. If you need lines someone else is changing, agree in their thread who goes first.
- Don't rerun unchanged hoping for a pass. Shift left, don't create workarounds
- When guidance changes what an agent should do, run the relevant [agent probe](examples/agent-probes.js) against old and new text. Skip probes for renames or rewording alone.
- Leave package.json and the lockfile alone unless the task is about dependencies.
- If only a user can decide or confirm something, @mention them
- End with the commit id and what you couldn't check.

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
- Before wording a UI string, ask whether it should exist; keep only what someone can't act without.

## Words and names

- Names say what the thing does, so `rg` finds it: `rebase-checkout-onto-main`, not `sync`.
- One word per concept, the README's.
- Don't coin terms, in code, UI or talk with Oskar. Before naming a thing, look it up in GLOSSARY.md, the README and the tool names (`send`, not "brief"; an answer, not "report"). If arbe has no word for it, describe it plainly, or ask before adding one to the glossary.
- Before proposing a name, `search` earlier threads for just the competing names: every word has to match. Don’t ask again about a settled choice unless something changed.
- A name stays the same in every layer, so `rg` finds the whole path (a `To` is `to`). No one-letter names but `_` and memory's stored `l`, `i` and `n`.

## Code

- `examples/` guards the twenty-odd promises users rely on, through the API, socket or CLI, never internals, wording or styling. Add one only for a new promise, and see it fail on the old code first. `examples/00-the-api.js` is the README's walkthrough: change both together. Examples wait for events, not the clock; a flaky one gets its cause fixed or is deleted.
- No unit or UI tests, build step, shims or backwards compatibility: rename outright. Stored data in an old shape is converted once at startup, never read both ways.
- Durability, ordering, retries and cancellation are Pi Durable's; use its primitives.
- The client is Solid 2 with no build step. Load `.agents/skills/arbe-client/SKILL.md` before editing `client/`.
