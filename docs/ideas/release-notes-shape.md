# Release notes in v1's shape

A proposal, nothing built. v1's changelog (arbe.0sk.ar/docs/changelog) reads better than ours for three reasons:

- Every release has its date beside its version, so you can see how old a change is without opening GitHub.
- Changes are grouped under a few short headings, so you can skip to the part you use. v1 groups by package (core, www, cli, sandbox); for arbe2, group by what the person touches instead: Updates, Inbox, Agents, Commands, Fixes.
- Every bullet is one sentence with a subject, usually "you" or the thing you touch, and the biggest change comes first. Ours mostly do this already since the desktop notes were rewritten; the house notes do it less.

What it would take:

- The arbe-changelog skill says: date every release, group a list of more than about eight lines under headings from that list, biggest change first, fixes last.
- `pnpm release` keeps a heading as a line starting with `## ` in the tag message. The tag's date is already there (`at`), so house notes need nothing new for dates.
- What changed shows the release's date beside its version, and a `## ` line as a small heading instead of a change. That's a client change plus one rule in `newest_release` in desktop/house.sh, which already passes lines through.
- desktop/CHANGELOG.md gets the date after the version (`## 0.1.25 — 2026-12-09`); the workflow and release.sh already read only the version from that line.

## v0.5.15 as it would read

Updates

- In the Arbe app, one Update brings both the app and your house, and the new window opens on a house that's ready.
- What changed says whether you're up to date and lists what Update brings beside it.

Inbox

- The Inbox shows only what needs you, folds finished threads under one line, and counts failed runs.
- Amber means a question for you and nothing else, and a thread stuck on an offline runner says offline, with a hollow dot.
- The welcome page is shorter, says plainly what arbe does for you, and its diagram joins the house to every runner.

Agents

- Agents talk more like people: plain, to the point, without offers or self-defence.
- Agents see each runner's models, and sending to a model the runner can't run fails right away, naming the closest ones it has.
- Agents hear when a send's subscription is used up.
- Agents read a long message whole, and a scheduled task on a house event gets each message it names with its author and first line.
- Memory, recaps and titles keep going while their model's runner is offline, and a memory or recap model set without a runner no longer stops the house.
- Recaps are written by Haiku or Luna when the agent's runner has one.

Commands

- `arbe thread stop 12` stops a thread and says so, and `arbe stop` only stops the house.
- A scheduled task takes a model the way you type it, like `opus:high@laptop`.

Fixes

- A failed pick says when the thread's agent is offline, instead of saying the thread has none.
- Opening a turn while its agent thinks no longer throws an error when the turn ends.
- Search no longer comes up short when a withdrawn question's reason matches too.
