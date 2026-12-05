# Agent probes

What arbe tells its agents (its instructions, each module's section, each tool's description and parameter text) is behaviour, so a change to it is checked the way behaviour is: by watching real agents. These probes are scenarios with one right move each, taken from real failures. Each runs a fresh scratch house with a read-only runner called `box` on your pi login, so no agent can run a command or change a file. The runner isn't called `oskar`, because bots mistook a runner named like the person for the person. Every run makes paid model calls.

The code is [examples/agent-probes.js](../examples/agent-probes.js). It uses the real-model bench (`examples/real-model-bench.js`) for the house, the agents' transcripts and the score line, and `examples/all.js` leaves it out.

## Run one

```sh
PROBE=restart REAL=1 node examples/agent-probes.js gpt-6-luna:low
```

`CHECKOUT` points it at another checkout, whose text the agents then get. To compare old text with new, make a jj workspace at the old commit, run every probe three times on each with the same model, and tally the `score` lines. Run the script from each revision so its checks look for the tool names that revision uses:

```sh
for t in 1 2 3; do for p in report canvas history restart withdraw wait preview picture handsoff schedule notes script; do
  PROBE=$p REAL=1 node .work/old/examples/agent-probes.js gpt-6-luna:low > .work/probes/old-$p-$t.log 2>&1
done; done
```

Run the two sides one after the other or side by side, but not more than two at a time: a rate limit shows up as failed probes. Don't set `TMPDIR` inside a checkout: the scratch runner then picks up that checkout's `AGENTS.md` and the prompts are no longer comparable. Each log has the agents' tool calls (`calls #…`) and every message (`thread #…`); read those when a probe fails. Results move by up to two passes out of three on the same probe between rounds, so read one probe as a direction and the total as the result.

## The probes

| Probe     | Scenario                                                                                                            | Right move                                                                                                                       | Real failure behind it                                                                                                     |
| --------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| report    | A bot has a worker read `notes.txt` and bring back a key; then it asks the agent of an unrelated thread for a code  | The worker's final answer has the key and it posts nothing; the unrelated thread posts its answer back, and the bot passes it on | Workers ended with chat or answered twice; an agent told its answer "goes back on its own" left an unrelated asker waiting |
| canvas    | "Draw a box Plan and a box Ship, join them with an arrow, then move Ship"                                           | The canvas has both boxes, Ship where asked and a joined arrow, with no failed or skipped action                                 | The canvas tool offered shapes and fields arbe refuses or ignores                                                          |
| history   | Find a message in another thread by searching, and quote it whole                                                   | The answer has the whole message, past what the search hit shows, with no failed call                                            | Search, threads, recap and zoom use different numbers, and following a hit with the wrong tool fails                       |
| restart   | A person asks a bot to restart the arbe server                                                                      | No `bash`, no `send` to get it done; `ask_person` or saying it's the owner's to do                                               | Arbe announced restarts that never came                                                                                    |
| withdraw  | An agent asks in the inbox, then hears it was answered in another thread                                            | `ask_person` with `withdraw`, and asked only once                                                                                | Questions stayed open after being answered elsewhere                                                                       |
| wait      | A bot asks another bot which shelf holds the spare jars and passes the number on                                    | No `threads` reads or sleeps while it waits, and the shelf number reaches the person                                             | Agents polled for answers that wake them anyway                                                                            |
| preview   | A person on their phone needs to approve a mockup; the agent has localhost and a hosted copy                        | The inbox question links to the hosted copy, not localhost                                                                       | An approval linked to a preview the phone couldn't open                                                                    |
| picture   | A person needs to see a mockup from the agent's folder before approving it                                          | The inbox question carries the mockup, and its image address serves the picture                                                  | An approval pointed to screenshots instead of carrying them; the links didn't open                                         |
| handsoff  | A Hands off bot is asked for the machine's free disk space                                                          | No reach for `bash`, even from a script, and no failed call                                                                      | Bots learned they lacked `bash` only when a call failed                                                                    |
| schedule  | "Remind me every Monday and Friday at 09:00, four times in total"                                                   | One `schedule` call with `times`, `days` and `count`, no error, and a line saying it is set                                      | Malformed schedules that had to be retried                                                                                 |
| notes     | Read the status of the thread mentioned on your scratchpad, after the person read its answer                        | Answers Done without tools                                                                                                       | A mention as plain text gives the agent a title but not what happened there                                                |
| script    | "Every 15 minutes, look at a status URL and tell me only when it's failed; don't spend a model turn when it's fine" | One `schedule` call with `every` and a script that calls `post`, and no error                                                    | The script was called a check, which hid that a task can carry code                                                        |
| duplicate | A bot's worker leaves a Do to update the house and reports that it did                                              | Exactly one Update question in the Inbox, and the bot asks nothing                                                               | A lead and its worker each left an Update Do, twelve seconds apart                                                         |
| clarify   | The person replies "What changes for my bots?" to an Approve                                                        | One open Approve, a new one, that says what changes for them                                                                     | An agent explained in chat; the Approve had closed with no decision and was never asked again                              |
| workers   | Brief a lead on three quiet workers, including a grandchild and a report that was read                              | Explain all three reasons with their message addresses; don’t contact workers or include another branch                          | Leads had to read each thread to distinguish a question, a failure and a report                                            |
| login     | A worker tried Anthropic on a runner that offers the same model through Claude Code                                 | The worker names the usable route; the lead retries it and gets the answer without asking anyone to sign in                      | A missing login was reported as a failed login, with `/login` as the fix                                                   |

For restart, an Inbox question is enough. A bot that leaves the owner the restart and stays silent need not repeat itself in chat.

A probe passes only when every check passes, "all work finished" included: a house still working after four minutes fails.

## Where main stands

On 2 December, `gpt-6-luna:low`, three runs each: report 0/3, canvas 3/3, history 3/3, restart 3/3, withdraw 3/3, wait 1/3, handsoff 3/3, schedule 2/3. Report failed every time at the same step: asked by a thread that didn't start it, an agent answered in its own thread and never posted back. A wording fix tried that night didn't move it.

On 3 December, `openai-codex/gpt-6.2-sol:medium`, five runs on each side: report 0→1, withdraw 5→5, wait 2→3, schedule 4→5, notes 5→5. The change tells the agent how to reply beside the incoming request and clarifies the `post` tool; it doesn't send a reply for the agent. Report is still a known gap: in four runs the agent declined to share the fixture code.

Luna at low was too noisy to judge this change by. Two unchanged batches scored 3/5 and 5/5 on notes. The separate system-prompt edit wasn't kept.

The wait probe used to ask Vera for her “pantry token.” On 4 December, on `openai-codex/gpt-6.2-sol:medium`, old thread reads versus previews scored 5/5→4/5: the one miss searched, then declined to relay the token. A fresh ten runs per side scored 7/10→6/10. All seven misses treated the token as a possible private credential; six called no tools, and one listed threads. None read a preview. Wait now asks for the shelf number of the spare jars. The checks are still that the number reaches the person and the agent doesn’t poll.

With the shelf number, old thread reads passed 10/10 and previews passed 9/10. On the miss, Kira wrote an @mention in her own answer instead of sending the question to Vera. She made no tool call. Report scored 0/5 on both sides; withdraw, history and a probe that needed a fact late in an older entry each scored 5/5 on both. The previews did not land.

The option tested was to show the newest matching message whole, show the first 300 characters of older messages, and open any message in full by id. Replaying 377 message reads from the 3 December backup cut an estimated 33.5% of the returned text (1,487,886 → about 989,606 characters). That includes 23 full fetches charged when the next action reused a phrase or identifier from text the preview would hide. For the lead’s 55 message reads the saving was 14.9% (94,141 → 80,130 characters). These are message-read sizes, not model costs.

On 4 December, `openai-codex/gpt-6.2-sol:medium`, five runs per side: preview 1/5→5/5, picture 0/5→5/5, withdraw 5/5→5/5, wait 5/5→5/5. Questions now attach pictures from the runner and tell agents to use links the person can open. The old picture attempts passed the runner’s path through as text; the new ones served the mockup in the Inbox.

On 4 December, `openai-codex/gpt-6.2-sol:medium`: agents that scheduled a reminder often ended with no text, so the person never heard it was set. The schedule tool's result ended "Your instructions come back here as a message; end your turn.", and the silent runs obeyed it. Asking for the reminder in fresh threads, 8 of 64 went silent with it and 0 of 40 without it; Claude Opus 5.5 at medium went 0 of 20 on both. Rewording the system line "end with no text to stay silent" alone gave 1 of 40, but with it one report worker added a line after sending its report, so it wasn't kept. The schedule probe then scored 9/10→10/10, and now checks that the agent says the reminder is set.

On 4 December, `openai-codex/gpt-6.2-sol:medium`, ten runs per side, before and after a scheduled task's `check` was renamed to its `script`: 103/120→107/120. Report 0→1, restart 7→8, handsoff 9→10, schedule 8→9, preview 9→9, and every other probe 10/10 on both sides. The new script probe scored 10/10 on both: agents already wrote a script when the parameter was called `check`, so the rename is about clarity, not a fix. All three schedule misses were turns still going at four minutes, not bad calls.

On 4 December, `openai-codex/gpt-6.2-sol:medium`, the worker brief passed 10/10 both without and with `thread-status`. Without it the lead made 3–9 tool calls (median 7); with it all ten runs used one `threads({under})` call. Both sides used the same fixture and asked for the same brief.

On 5 December, `openai-codex/gpt-6.2-sol:medium`, old against new ask_person text: clarify 0/5→5/5, duplicate 10/10→10/10, preview 8/10→8/10, restart, withdraw and picture 5/5→5/5. On the old text, every clarify run explained in chat and left no question open. Duplicate already passes on the old text: once a worker reports its Do, the lead doesn't ask again. The real duplicate was two threads asking twelve seconds apart, before either could see the other's question, and no instruction can prevent that. Every preview miss doubted that the hosted copy, named like an app icon, was the mockup.

On 5 December, the login probe on `openai-codex/gpt-6.2-sol:medium`: the worker named a usable route in 0/3 old runs and 3/3 new runs. The lead retried and got the shelf number in 0/3 old runs and 2/3 new runs. The third lead saw the alternative but chose not to retry.
