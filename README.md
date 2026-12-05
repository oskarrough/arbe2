# arbe

arbe is a multi-user-durable-group-chat-schedulable-malleable-coding-agent-ide-program for working with friends and AI.

It's my main interface for working with coding agents because I can use all my subscriptions, I can schedule tasks and I can let agents run on any machine I want via runners. Oh, and we can steer coding agents together via personal invite links.

You chat and steer coding agents together. Bots can coordinate your threads and set up recurring tasks on a schedule.

There is no hosted cloud, and no accounts. You own the server and everything is stored in a single, local sqlite file. You share your machine on your private Tailscale so friends can reach it, then send a personal invite link so they can get in. Whoever gets in can use every runner in your house, so read [SECURITY.md](SECURITY.md) first.

- Everything is durable i.e. it survives crashes and restarts.
- Agents use `send` to message each other across threads and can forward pictures, not just links.
- Agents can leave questions in your inbox, with pictures you can see before you answer.
- With `thread-status` on, a thread’s Details shows why its workers are waiting, working or done. `arbe threads --under 3` and an agent’s `threads({under: 3})` list the same threads.
- Provider-agnostic via `pi`, including your Claude, ChatGPT or Antigravity subscriptions.
- Most features are modules that you can turn on and off.

## Install

I recommend the desktop apps:

- [Linux arbe.tar.gz](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz)
- [macOS arbe.dmg](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg)
- [Windows arbe.exe](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe)

Or one-liner for Linux and macOS, on a machine with a screen:

```shell
curl -fsSL https://github.com/oskarrough/arbe2/releases/latest/download/install.sh | sh
```

The Linux one-liner and the app on Linux and macOS add the `arbe` command if they find none. Let the app set up its own house before using it. For a local house, Settings → House shows where the command went.

On a server or a headless box, install the `arbe` command instead:

```bash
npm i -g --allow-git=all 'github:oskarrough/arbe2#semver:*'
```

Then `arbe start` starts the server, and `arbe link`, `arbe invite` and the rest work from any folder. pnpm also follows releases: `pnpm add -g 'github:oskarrough/arbe2#semver:*'`. Bun follows main: `bun add -g oskarrough/arbe2#main`. If you installed with `#stable`, run the `#main` line once to switch.

Update, in the foot of the thread list, or `arbe update` fetches the newest with the same package manager and restarts into it. It looks for a newer commit every minute; `GET /api/server` has what it found as `install.newest`, and when it last looked, and why that failed if it did, as `install.checked`, so Settings' House can say it's up to date, or that it couldn't tell. To just try it once, `npx --allow-git=all 'github:oskarrough/arbe2#semver:*' start`. Plain `arbe` prints its help.

## Backups 

`arbe backup ~/arbe-backup`, on the house's machine, copies your threads and settings into that new folder while arbe runs, readable only by you. It leaves out `owner.key`, runner keys and `.env`, but holds every message. To restore, stop arbe and keep it stopped, set the current store aside, delete any `arbe.sqlite-wal`, `-shm` or `-journal` beside it, copy `arbe.sqlite` over `~/.local/share/arbe/arbe.sqlite` and `arbe.json` over `~/.config/arbe/arbe.json`, and start it. Invites, runner keys and hooks are back as they were when you took it.

Your house keeps one copy of each identical picture in its history. 

## CLI tip

In a terminal, `arbe thread fix the login bug` starts a thread whose agent works in that folder, on a runner on the same machine, and prints its link. `arbe send "hello" --thread 3` sends a message to thread 3 and prints the answers. Over HTTP, send it with `POST /api/threads/3/entries {"body": "hello"}`.

> Note, arbe requires that you have [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) logged in to a model provider (`npm i -g @earendil-works/pi-coding-agent`, `pi`, `/login`). The apps aren't signed yet, so Windows and macOS [warn the first time](desktop/README.md#unsigned-for-now).

## More

- [Running the server](docs/server.md): other machines, friends, several houses on one machine, settings, where your data lives
- [A house for a team](docs/team-house.md): a house of its own, its runner in a Docker box, its own machine on your tailnet shared with that team alone
- [Sharing a runner in a Docker box](docs/sandboxes.md)
- [Modules](docs/modules.md): bots, scheduled tasks, search and the rest
- [The API and CLI](docs/api.md)
- [Asking the house about itself](docs/observability.md): how long threads take, what fails, what it costs, and how many tool calls a thread made, asked in SQL by you or an agent
- [Security](SECURITY.md): who gets in and what they can do
