# arbe

arbe is a multi-user-durable-group-chat-schedulable-malleable-coding-agent-ide-program for working with friends and AI across computers and LLM providers.

This is my main interface for working with (coding) agents, and I'm sharing it so you can try it, too. It's pretty good.

I can use my subscriptions (Claude, GPT, Antigravity, OpenRouter), I can schedule tasks and I can let agents run on any machine I want (via runners). Oh, and we can chat and steer coding agents together. Bots can coordinate your threads, dream over night and I don't want to go on and on but it feels pretty stable!

There is no hosted cloud, and no accounts. Your data is stored on the computer where you start arbe. Everything is in `~/.local/share/arbe/arbe.sqlite` with settings in `~/.config/arbe/arbe.json`. You share your machine on your private Tailscale so friends can reach it, then send a personal invite link so they can get in.

> [!WARNING]
> Whoever you invite to your house can run commands on connected runners, please read [SECURITY.md](SECURITY.md) first.

- Everything is durable i.e. it survives crashes and restarts.
- Agents use `send` to message each other across threads and can forward pictures, not just links.
- Agents can leave questions in your inbox, short enough to read on a phone (400 characters at most), with pictures you can see before you answer. Failed runs wait there too, up to three lines per thread, each a line you can tap to open its message. Unread answers fold away under Finished, one line per thread; open it when you want to catch up.
- Most features are modules that you can turn on and off.

## Downloads

- [Linux arbe.tar.gz](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz)
- [macOS arbe.dmg](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg)
- [Windows arbe.exe](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe)

Or one-liner for Linux and macOS, on a machine with a screen:

```shell
curl -fsSL https://github.com/oskarrough/arbe2/releases/latest/download/install.sh | sh
# or npm i -g --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*'
```

## Try without installing

```bash
npx --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*' start
```

Then `arbe start` starts the server, and `arbe invite` and the rest work from any folder.

> [!IMPORTANT]
> Arbe requires the [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) installed where your runners are. That's how we access inference. You connect your pi to what you want, and arbe uses it.

## A second house on the same machine

Want a fresh house next to your main one, say for a side project or a team? Give it a name:

```shell
arbe house new side -d      # makes it and starts it in the background, with this machine as
                            # its runner, and prints the link that gets you in
arbe start --house side -d  # starts it again after a stop
arbe house ls               # which houses are up, and where
```

It has its own threads, settings and invites, and doesn't see your main house. Add `--no-runner` to `start` if you're lending it to others and they should bring their own runners. To get rid of it, stop it, then remove it (it asks you to type its name, and deletes everything in it):

```shell
arbe stop --house side
arbe house remove side
```

More in [several houses on one machine](docs/server.md#several-houses-on-one-machine).

## More

- [Running the server](docs/server.md): other machines, friends, several houses on one machine, settings, where your data lives
- [A house for a team](docs/team-house.md): a house of its own, its runner in a Docker box, its own machine on your tailnet shared with that team alone
- [Sharing a runner in a Docker box](docs/sandboxes.md)
- [Modules](docs/modules.md): bots, scheduled tasks, search and the rest
- [The API and CLI](docs/api.md)
- [Asking the house about itself](docs/observability.md): how long threads take, what fails, what it costs, and how many tool calls a thread made, asked in SQL by you or an agent
- [Security](SECURITY.md): who gets in and what they can do

<details>
  <summary>Tips for using the `arbe` CLI</summary>

In a terminal, `arbe t n fix the login bug` starts a thread whose agent works in that folder, on a runner on the same machine, and prints its link. `arbe send "hello" --thread 3` sends a message to thread 3 and prints the answers. Over HTTP, send it with `POST /api/threads/3/entries {"body": "hello"}`.

The commands typed most have short names, as in jj: `arbe s`, `t`, `r`, `w` and `arbe h ls`. `arbe t l` lists the open threads, each with a code of eight letters, and a thread goes by its number or by the start of its code shown in bold, `arbe r kq` as jj takes a change id; a start two codes share is an error naming both. Runners, invites and pi sessions go by the start of their names or ids, `arbe import desk 019a` for a session. Lists take `--json` and `-q`.

> Note, arbe's agents need a model login on each runner. Log in to a model, in the model picker or Settings → Runners, takes a subscription's sign-in or an API key and saves it where [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) keeps its own; `pi`, then `/login`, does the same in a terminal. The apps aren't signed yet, so Windows and macOS [warn the first time](desktop/README.md#unsigned-for-now).

On a house with a runner called `desk`, this script sends work, prints the thread link, then waits up to ten minutes for the answer:

```bash
set -eo pipefail
sent=$(arbe send --json --to desk 'Reply with just the word ready.')
jq -r '.link' <<<"$sent"
arbe wait "$(jq -r '.thread' <<<"$sent")" --for 10m --json | jq -r '.data.body'
```

`send --json` returns immediately with `thread`, `link` and `address`, including when you send to an existing `--thread`. Pass the address (`thread/message`) to `arbe read --json` to read exactly what you sent. `read --json` and `wait --json` print one message per line as `{id, data}`, with the author in `data.author` and text in `data.body`.

If the agent delegates, `arbe wait 3` can return while its workers are still busy. With thread 3 open, `arbe wait 3 --under` waits until thread 3 and every open thread below it have stopped, then prints only thread 3's answers.

These, and every other command that talks to the house, exit 0 on success, 3 for a missing thread, message or runner, and 4 if the house is unreachable or refuses access. `wait --for` exits 124 when time runs out; the work continues. Without `--for`, it waits indefinitely. Other errors exit 1.
</details>
