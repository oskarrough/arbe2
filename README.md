# arbe

arbe is a multi-user-durable-group-chat-schedulable-malleable-coding-agent-ide-program for working with friends and AI.

It's my main interface for working with coding agents because I can use all my subscriptions, I can schedule tasks and I can let agents run on any machine I want via runners. Oh, and we can steer coding agents together via personal invite links.

You chat and steer coding agents together. Bots can coordinate your threads and set up recurring tasks on a schedule.

There is no hosted cloud, and no accounts. You own the server. By default, threads live in `~/.local/share/arbe/arbe.sqlite` and settings in `~/.config/arbe/arbe.json`. You share your machine on your private Tailscale so friends can reach it, then send a personal invite link so they can get in. Whoever gets in can use every runner in your house, so read [SECURITY.md](SECURITY.md) first.

- Everything is durable i.e. it survives crashes and restarts.
- Agents use `send` to message each other across threads and can forward pictures, not just links.
- Agents can leave questions in your inbox, short enough to read on a phone (400 characters at most), with pictures you can see before you answer. Failed runs wait there too, up to three lines per thread, each a line you can tap to open its message. Unread answers fold away under Finished, one line per thread; open it when you want to catch up.
- Provider-agnostic via `pi`, including your Claude, ChatGPT or Antigravity subscriptions.
- Most features are modules that you can turn on and off.

## Install

I recommend the desktop apps:

- [Linux arbe.tar.gz](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz) (needs WebKitGTK 4.1)
- [macOS arbe.dmg](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg)
- [Windows arbe.exe](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe)

Or one-liner for Linux and macOS, on a machine with a screen:

```shell
curl -fsSL https://github.com/oskarrough/arbe2/releases/latest/download/install.sh | sh
```

The Linux one-liner and the app on Linux and macOS add the `arbe` command if they find none. Let the app set up its own house before using it.

On a server or a headless box, get [Node 24 or newer](https://nodejs.org/en/download) (`node -v` to check), then install the `arbe` command:

```bash
npm i -g --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*'
```

Then `arbe start` starts the server, and `arbe link`, `arbe invite` and the rest work from any folder.

Update, in the foot of the thread list, or `arbe update` fetches the newest with the same package manager and restarts into it. With these install lines, npm and pnpm follow releases (`pnpm add -g 'github:oskarrough/arbe2#semver:*'`), and Bun follows main (`bun add -g oskarrough/arbe2#main`). To just try it once, `npx --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*' start`.

## Backups

`arbe backup ~/arbe-backup`, on the house's machine, copies your threads and settings into that new folder while arbe runs, readable only by you. It leaves out `owner.key`, runner keys and `.env`, but holds every message. To restore, stop arbe with `arbe stop` and keep it stopped, set the current store aside, delete any `arbe.sqlite-wal`, `-shm` or `-journal` beside it, copy `arbe.sqlite` over `~/.local/share/arbe/arbe.sqlite` and `arbe.json` over `~/.config/arbe/arbe.json`, and start it. Invites, runner keys and hooks are back as they were when you took it.

## CLI tip

In a terminal, `arbe thread fix the login bug` starts a thread whose agent works in that folder, on a runner on the same machine, and prints its link. `arbe send "hello" --thread 3` sends a message to thread 3 and prints the answers. Over HTTP, send it with `POST /api/threads/3/entries {"body": "hello"}`.

> Note, arbe's agents need a model login on each runner. Log in to a model, in the model picker or Settings → Runners, takes a subscription's sign-in or an API key and saves it where [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) keeps its own; `pi`, then `/login`, does the same in a terminal. The apps aren't signed yet, so Windows and macOS [warn the first time](desktop/README.md#unsigned-for-now).

## Send work from a script

On a house with a runner called `desk`, this script sends work, prints the thread link, then waits up to ten minutes for the answer:

```bash
set -eo pipefail
sent=$(arbe send --json --to desk 'Reply with just the word ready.')
jq -r '.link' <<<"$sent"
arbe wait "$(jq -r '.thread' <<<"$sent")" --for 10m --json | jq -r '.data.body'
```

`send --json` returns immediately with `thread`, `link` and `address`, including when you send to an existing `--thread`. Pass the address (`thread/message`) to `arbe read --json` to read exactly what you sent. `read --json` and `wait --json` print one message per line as `{id, data}`, with the author in `data.author` and text in `data.body`.

These, and every other command that talks to the house, exit 0 on success, 3 for a missing thread, message or runner, and 4 if the house is unreachable or refuses access. `wait --for` exits 124 when time runs out; the work continues. Without `--for`, it waits indefinitely. Other errors exit 1.

In Settings → Shared instructions, you can add instructions for every agent in the house. They follow Arbe’s default, which you can switch off. Save applies to the next run without restarting the house. If you already replaced the default, Update keeps your text and leaves the default off.

## More

- [Running the server](docs/server.md): other machines, friends, several houses on one machine, settings, where your data lives
- [A house for a team](docs/team-house.md): a house of its own, its runner in a Docker box, its own machine on your tailnet shared with that team alone
- [Sharing a runner in a Docker box](docs/sandboxes.md)
- [Modules](docs/modules.md): bots, scheduled tasks, search and the rest
- [The API and CLI](docs/api.md)
- [Asking the house about itself](docs/observability.md): how long threads take, what fails, what it costs, and how many tool calls a thread made, asked in SQL by you or an agent
- [Security](SECURITY.md): who gets in and what they can do
