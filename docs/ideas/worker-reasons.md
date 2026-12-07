# Why workers wait

Turn on `thread-status` to see why each open thread below a lead is where it is. Start with `threads({under: 12})` or `arbe threads --under 12`, or open the lead's Details and look under Threads. Nothing changes in the unscoped list or in the Inbox.

```text
#14 Check the draft — Waiting on a person: Ship the release notes? (14/91)
#16 Run the tests — Working · 2m
#17 Review the results — Waiting for #16
#20 Check Windows — Offline: laptop
#23 Build the preview — Failed: No space left on device (23/106)
#28 Check the copy — Done: The wording is ready. (28/115)
```

Walk the same descendants as house events, through any depth, but leave out the lead itself and archived rows. Use the existing question, live work, `schedule({after})` wait, and most recent settled run, in that order. A question doesn't hide that work continues. An unscheduled silence isn't evidence of waiting for another thread. A stopped thread or a turn that ended without a report is idle if there is no open question or wait; reading a report doesn't make it idle. Follow the first line to its message where there is one. The Inbox still answers and dismisses questions; the worker list only points to them.
