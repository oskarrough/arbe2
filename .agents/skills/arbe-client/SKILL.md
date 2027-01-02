---
name: arbe-client
description: What bites in arbe's Solid 2 client. Load before editing anything under client/.
---

# Arbe client

Solid 2, no build step.

- Read `CHEATSHEET.md` and `skills/solid-2.0/SKILL.md` in node_modules/solid-js first, and fix `[CODE]` warnings with `skills/reactivity-diagnostics/SKILL.md`.
- A row looks its thread up with `threadOf` and never scans `threads`; what every row needs is one memo above the list, and a whole-list scan reads `threadRows()`.
- In templates wrap live values in `() =>`; a handler passed to a component takes a parameter (`onDone=${(_e) => …}`), since a component calls a zero-argument function on every read of it.
- `For` hands over the plain item unless `keyed=${false}`.
- An `innerHTML` element takes nothing live after it in the same template.
- Module-level effects and owned memos need a root; plain signals don't.
- Every bare import in the import map is a root dependency.
