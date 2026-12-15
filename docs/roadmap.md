# Roadmap

## What we believe

A house is one server and the runners connected to it. Everyone inside is trusted. That one rule is what keeps everything else simple: no locks inside, no per-person permissions. A [Docker box](sandboxes.md) limits what a runner sees, not who can use it. Anyone in the house can ask any agent to run commands on any runner, same as you.

[SECURITY.md](../SECURITY.md) says who gets in and what they can do.

The rest follows:

- arbe is `arbe server run` on your own box: a laptop, a laptop with a tunnel, or a VPS. We never hold anyone's stuff. If arbe ever offers a service, it's a door, never a house: a relay that gives your laptop a public address, or a button that puts arbe on your own server.
- No accounts, not even for whoever pays.
- One server is one house. Want two? Run two servers. Moving a server moves the house: stop, copy, start. Nothing syncs between places.
- Owner-only controls are about who runs the settings, not safety. Bots and scheduled tasks belong to whoever made them: anyone can make one, but only its creator or the owner changes, moves or forgets it.
- It's for someone who runs a server and the friends they bring. That's a choice of audience, and it's not free: a team that just wants it to work isn't served.

## Steps

Each step is who's there, the question it answers, and the smallest thing that makes it possible.

### 1. Me

What we have. I live in it.

### 2. Others

Friends in my house. The question: does steering agents together in one thread work when several people are in it, who's talking, who the director answers, nobody stepping on anyone?

The server knows who's talking: a message's author comes from how the request arrived (the owner key, an invite's key, or localhost), never from a name the client sends. Friends reach the house through the tailnet, where Tailscale's node sharing lets me add people from outside my own, and get in by invite: `arbe invite sam` prints sam's link and `arbe invite rm sam` takes it back. Done apart from the test with a real friend, not a simulation.

Whoever gets in uses every runner, full stop. Guests can add runners of their own, shared like the rest; only whoever made a runner gives it a new key. Still to come: inviting someone shows every runner in the house and whose machine each one is, and guests see the same list. No runner-side setting: a runner only joins a house its owner gave it the key to.

Later, once a second person's machine is in the house: when someone new joins, that machine's owner gets a note with one click to take their machine out.

### 3. Not me

Someone else runs their own, without my help. The question: is it really portable?

A public address is planned, not built.

The test: a friend gets the install instructions and their data file and gets running without my help. It passes only if they can also leave: export, shut the server down, and still have their threads.

No hosted pilot. Hosting versus audience comes back up only if people still won't set up a server once it's easy.

## Parts bin

From the earlier arbe's docs, each as a module when a step misses it, not before: limits per thread ([capabilities](https://arbe.0sk.ar/docs/thinking/capabilities/)), shared files ([files](https://arbe.0sk.ar/docs/files/)), secrets kept out of the model's context ([secrets](https://arbe.0sk.ar/docs/system/access/secrets/)), rented sandboxes as runners ([environments](https://arbe.0sk.ar/docs/system/sandboxes/environments/)), teams ([teams](https://arbe.0sk.ar/docs/system/access/teams/)), and the CLI's best commands ([CLI](https://arbe.0sk.ar/docs/cli/)).
