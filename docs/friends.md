# Inviting friends

Your house, also known as the arbe server, lives on your machine and has no accounts. So a friend needs a way to reach it and a key to the door. Tailscale is the way, an invite is the key.

Install [Tailscale](https://tailscale.com/download) on the machine your house runs on, then:

```sh
arbe invite       # says what's missing, if nobody can reach your house yet
arbe invite --qr  # you, on your phone
arbe invite bob   # a friend: prints the message to send him
```

Tailscale is all Bob installs. Your house is not public on the internet: only people you share the machine with on your tailnet can reach it.

## What they can do

Nearly everything you can: every thread, every agent, every runner, yours included. Only a few things stay the owner's, like backups and updates. Their agents run as you on your machines and spend your model logins.

> Invite people you'd hand your machine to. Read [SECURITY.md](../SECURITY.md) first.

When that's more than you want to share, see [A house for a team](team.md).

`arbe invite rm bob` removes his invite. Remember to stop sharing in Tailscale too.
