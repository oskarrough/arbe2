# The CLI

Everything works from a terminal too.

## Your house

```sh
arbe server run    # in this terminal, until Ctrl-C
arbe server start  # in the background
arbe server stop
```

Both print the link that opens your house. Agents work in the folder you start it from.

## Threads

```sh
arbe new "Plan the first party on the Moon. Ask another agent to be the skeptic."
```

It prints the thread's link, then the answers as they come in. The link uses your house's `--address` or Tailscale address if it has one. Reply by the thread's number:

```sh
arbe send 3 "The skeptic has a point. Revise the plan."
```

`arbe thread ls` lists the 20 newest, and `--all` every one, archived too.

`--to` picks who answers: an agent like `opus:high@laptop`, a runner, or a bot's name.

With `arbe new --to neon:high "Review this folder"`, a unique local match starts right away. Exact bot and runner names come first. If there's a choice or the match is on another machine or in a box, pick a model and runner by number. Scripts and `--json` never prompt: use the full `model:thinking@runner` they suggest.

Ctrl+C stops waiting for answers. The agents keep working.

`arbe read 3` prints the newest 20 entries. Try `arbe read 3 --query "the Moon" --last 5` for the latest five matches, or `arbe read 3 --agent agent` for the agent’s work, including tool calls and results. `arbe steps 3` shows what happened in the thread, step by step.

## In scripts

`arbe new` and `arbe send` return at once with `--no-wait` (the thread link) or `--json` (a receipt). The receipt has the thread number, the message number (`message`), the thread link and the message address, like `3/7`.

```sh
sent=$(arbe new --json "Review this folder")
thread=$(echo "$sent" | jq -r .thread)
message=$(echo "$sent" | jq -r .message)
arbe wait "$thread" --after "$message" --json | jq -r .data.body
arbe steps "$thread" --message "$message" --json | jq -r .kind
```

`wait` prints the answers once the agents are done. With `--json`, it prints one object per entry, just like `read`. Listings, `steps` and `events` also print one object per line. Use `-q` on listings for just the names or numbers.

Commands that create something print one JSON object. Keep the output of `invite` and `runner key` private: it contains keys.

Agents use the same commands, so anything you script an agent can do too.

## The rest

`arbe --help` shows every command, and `arbe COMMAND --help` its options.
