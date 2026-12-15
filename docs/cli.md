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

`arbe read 3` prints the thread. `arbe thread ls` lists the 20 newest, and `--all` every one, archived too.

`--to` picks who answers: an agent like `opus:high@laptop`, a runner, or a bot's name.

## In scripts

`--no-wait` sends and returns at once. `arbe wait 3` waits until the thread's agents are done, then prints their answers. `--json` gives you JSON lines.

Agents use the same commands, so anything you script an agent can do too.

## The rest

`arbe --help` shows every command, and `arbe COMMAND --help` its options.
