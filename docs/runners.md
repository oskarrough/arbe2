# Runners

A runner is a machine your agents work on. It lends your house that machine's folders and model logins.

You start with one, on the same machine as your house. Add more when you want agents somewhere else: your laptop, a desktop, a VPS.

## Add a machine

The other machine has to reach your house, so [set up Tailscale](friends.md) first.

Then open Settings → House → Runners, name the runner, press Get command and run the line it gives you on the other machine. The line carries a key, so treat it like a password.

The runner now shows up in the model picker: `sonnet@laptop` is Sonnet working on the laptop. It needs [a model login of its own](models.md#logins-stay-on-the-runner).

## Folders

Agents start in the folder you start arbe from, but a thread can work in any folder on the machine: type its path in the folder picker.

arbe has no sandbox of its own: doing one properly is hard, and a half-baked one would only make you feel safe.

## When a runner is offline

Nothing moves to another runner on its own. A thread waiting for one says so, with a button for each online runner that has its model.

## Lend a runner without lending your machine

An agent on a runner can do anything that machine's user can, and everyone in your house can use every runner.

To share a runner but not your files, run it in a Docker box. [A house for a team](team.md) shows how.
