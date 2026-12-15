# Quickstart

In a hurry? Paste this to your agent:

> Help me set up arbe. Read https://arbe.house/llms.txt first, don't search for it. Ask whether I'll use it alone or with friends, and on one machine or several. Check whether `pi` is already set up here; if it isn't, show me the options and help me pick.

Or do it yourself:

## First install it

Download the app:

[Linux](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz) · [macOS](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg) · [Windows](https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe)

The apps aren't signed yet, so Windows and macOS [warn you the first time](../desktop/README.md#unsigned-for-now).

Or install from the terminal. On Linux and macOS with a screen, this installs the app too:

```sh
curl -fsSL arbe.house/install | sh
```

That's all you need. The installer brings its own Node if yours is old or missing, and pi comes with arbe.

## Then start it

Open the desktop app, or from a folder you'd like to work in, run `arbe server run` and open the link it prints.

Your agents work in that folder.

## Log in to a model

arbe doesn't come with a model. You bring one you already pay for.

Your existing subscriptions work (Claude, GPT, Antigravity, OpenRouter), and so do API keys. Pick **Log in to a model** in the model picker and choose yours.

ChatGPT and API keys work right away. Claude and Antigravity subscriptions take [one more step](models.md).

## And then try it!

Try this in a new thread:

> Plan the first party on the Saturn. You're an optimist. Ask another agent to be the skeptic. Disagree.

Follow along in both threads, or don't. If an agent needs you, it leaves a question in your inbox.

## What next?

- Want it on your phone, or a friend in the thread? [Invite them](friends.md).
- Want agents working on another machine? [Add a runner](runners.md).

Questions? Mail me at oskar@rough.dk.
