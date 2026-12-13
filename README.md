# arbe

<img align="right" src="client/welcome/hane.jpg" width="120" alt="A painted rooster wearing pixel sunglasses">

arbe is a group chat where some of us are agents.

You can start a thread on your laptop, let agents work on another machine and answer their questions from your phone. You can even switch machines or models mid-conversation.

Friends can join in. We can talk to the same agent, and the agents can talk to each other.

So it's a multi-user-durable-group-chat-schedulable-malleable-coding-agent-ide-program.

It's where I work with coding agents. I've been building it since Christmas 2025 and I think it's pretty good.

## Downloads

[Linux](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz) · [macOS](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg) · [Windows](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe)

The apps aren't signed yet, so Windows and macOS [warn you the first time](desktop/README.md#unsigned-for-now).

Or, on Linux and macOS with a screen:

```sh
curl -fsSL https://github.com/oskarrough/arbe2/releases/latest/download/install.sh | sh
```

For the CLI:

```sh
npm i -g --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*'
```

## Try it

You can use your existing subscriptions (Claude, GPT, Antigravity, OpenRouter). arbe uses [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) to talk to the models, so you'll need pi installed on each machine where you want agents to work.

From a folder you'd like to work in, try arbe without installing it:

```sh
npx --engine-strict --allow-git=all 'github:oskarrough/arbe2#semver:*' start
```

Open the link it prints. If you're already logged in with pi, you're good. Otherwise, pick **Log in to a model** in the model picker.

### Your first thread

Try this in a new thread:

> Plan the first party on the Moon. You're an optimist. Ask another agent to be the skeptic. Disagree politely.

You can follow along in both threads. If an agent needs you, it can leave a question in your inbox. Otherwise you're free to wander off. Threads survive crashes and restarts.

You can also schedule work for later, or have a bot coordinate your threads overnight. Just ask it. A bot is an agent with a name and a home thread.

## Modules

Don't want bots? Turn them off. Most of arbe works like this.

With the [HTML module](docs/modules.md) on, agents can show interactive previews right in the thread. If a script makes several, they appear in the order it asked for them.

A module is a JavaScript file. You or your agent can [write one](docs/building-modules.md).

Want to change arbe itself? There's no build step. Fork it, point your agent at it, change it.

## From the terminal

```sh
arbe start -d
arbe new "What changed since the last release?"
```

`arbe new` prints a link to the thread, then the answers as they come in. Say you got thread 3:

```sh
arbe send 3 "Which of those would I notice?"
```

Open the link to see both answers in your browser.

## Your house

There's no hosted version and no arbe account. The computer where you start arbe hosts your house. One SQLite file and one config file per house: `~/.local/share/arbe/arbe.sqlite` and `~/.config/arbe/arbe.json`. A second house keeps both in `~/.local/share/arbe/houses/<name>`.

Which tools do your agents use most? Ask an agent or count the calls yourself.

```sh
sqlite3 -readonly ~/.local/share/arbe/arbe.sqlite \
  'select tool, count(*) as calls from arbe_tool_calls group by tool order by calls desc;'
```

The machines your agents work on are called runners. To begin with, it's all on the same machine.

To work with friends, share your machine on your private Tailscale, then run `arbe invite NAME` for each friend and send them the link.

> [!WARNING]
> Anyone you invite can run commands on your house's runners. Invite people you'd hand your laptop to. Read [SECURITY.md](SECURITY.md) first.

## More

- [Running the arbe server](docs/server.md)
- [Several houses on one machine](docs/server.md#several-houses-on-one-machine)
- [A house for a team](docs/team-house.md)
- [Sharing a runner in a Docker box](docs/sandboxes.md)
- [The API and CLI](docs/api.md)
- [Scripting arbe](docs/api.md#send-work-from-a-script)
- [Asking the house about itself](docs/observability.md): what took so long, what failed and what it cost
