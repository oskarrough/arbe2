# Security

Letting someone into your house means they can use every runner in it, yours included, and their agents run as you on your machines. On any shared runner, a friend can read anything your user there can: your SSH private keys, API keys in `.env` files, the owner key, browser sessions, your notes.

That's on purpose. Steering agents together is the point.

Owner-only controls are about who runs the settings. They're not a security line.

There's no keeping a runner to yourself: whoever gets in uses every runner. A machine that holds things you won't share runs its runner as a separate OS user, lives on a VPS, or stays out of the house; `arbe runner --docker` puts one in a box ([docs/sandboxes.md](docs/sandboxes.md)).

Arbe has no accounts and no hosted platform. You run it yourself, as the desktop app or as a Node server, and it trusts how a request arrived, never a name the request gives. Arbe has no sandbox, short of a runner in a Docker box (`--docker`).

## Who gets in

Only invited people, and you:

- You, the owner, on the server's own machine, or anywhere with the owner key. The desktop app and the CLI on the server's machine send it for you, `ARBE_OWNER_KEY` carries it elsewhere, and `arbe link`, or Open on another device in Settings' Sharing, gives a link that brings a browser in with it, or a QR code of it to scan with `--qr` or the QR button.
- Anyone holding an invite key, as the name on it. `arbe invite sam` gives sam a key, in the message you send them, `arbe uninvite sam` takes it back, `arbe invites` lists them. To let Sam scan their link, use `arbe invite sam --qr` or the QR button next to Copy message in Sharing. The code admits whoever scans it as Sam.

Tailscale is how they reach the house, not how they get in: share the machine in Tailscale so they can reach it, then send the invite link so they can enter. Give the house Tailscale's share link once, in Settings' Sharing or with `arbe invite sam --share <link>`, and every invite's message carries both, in that order. A tailnet login alone opens nothing, yours included.

A public address, or a tunnel other than Tailscale, isn't built or supported.

## What they can do

Everyone in the house, owner and guests alike, shares every runner, the server's own included, and can read whatever that runner's user can, the owner key too.

Guests can't change settings, restart the server, remake the SQL tables, see invites or read a hook's secret. Anyone can make bots and scheduled tasks; only the owner or a bot's maker changes or forgets it, and only the owner or whoever a task runs as edits, cancels, pauses, resumes, moves or runs it early. Archiving a thread ends its tasks.

A guest can add a runner of their own, under a name no runner has had. It's shared like the rest and runs everyone's agents as that guest's user. Only its maker gives it a new key; its maker or the owner revokes it. Names never change hands, even once revoked, and the server's own runner and every runner the owner made are the owner's.

## Agents

An agent never writes as the owner, on any runner. It posts, asks and schedules through its tools; what its shell sends the house may read, and writes nothing as you.

- On the server's machine, a runner marks its agents' commands with `ARBE_AGENT_OF`, the server they work for. On Linux the server finds the process behind each write from this machine in `/proc`; one so marked may read but not write, owner key or not, and module sockets refuse it.
- Through Serve, Tailscale names a device's user, not the process, so an agent on your laptop would come in with your login. That's why a login opens nothing: a device shows the owner key, which a browser keeps as a cookie after opening the owner link once (Settings' Sharing, or `arbe link`), and the CLI sends as `ARBE_OWNER_KEY`.
- A runner strips `ARBE_KEY` and `ARBE_OWNER_KEY` from what its agents run.

A bot can change itself in its home thread, including when a guest asks it to.

## How the server decides

The rest is for whoever changes the code: `whoSent` and `answersTo` in server/server.js.

- A key decides first, on either port, as a bearer or the `HttpOnly`, `SameSite=Strict` cookie `POST /api/me` sets: the owner key is the owner, and an invite's key is `~` and the name on it.
- Otherwise the main port, 3000 unless taken, lets in the owner: a request straight from this machine, to a localhost name, with no `X-Forwarded-For`, `Forwarded` or `Tailscale-User-Login`. Anything through a proxy is nobody here. With `HOST` set to a network address, only a key gets past it.
- The Serve port, the next free one or `SERVE_PORT`, lets in no one without one, whatever `Tailscale-User-Login` says.
- Both refuse a `Host` they don't answer to (DNS rebinding) and a write whose `Origin` isn't their own page.

An invite link carries its key after `#key=`; the page trades it for the cookie and drops it from the address. A browser without a key, with a link whose key opens nothing, or whose invite was taken back, gets a page that says so, a field to paste an invite link into, and where one comes from, and nothing else. Inviting someone again replaces their key and closes what the old one opened. Uninviting works from the next request: the key opens nothing, their sockets close, their runners' keys go and the tasks that run as them end. An invite under the owner's name opens nothing.

Before invites were the only way in, arbe.json could hold `invites` and `ownerLogins`. The server drops both once as it starts, keeping the file as it was beside it as `arbe.json.before-invites-only`.

A runner shows its key, `air_…`, as a bearer, and keeps it in `~/.config/arbe/key.<name>` (mode 600). The installed `arbe runner` saves its server, folders and Docker setting there too; the server's own runner holds its key in memory only. A new key for a name cuts off the old one. Any runner takes work from anyone in the house; the runner itself enforces `--read-only`, which refuses writes and commands.

Hooks (`+hooks`, off by default) open a third listener, the only one meant for the internet: `POST /hooks/<task id>` and nothing else, with a secret per task and caps on size, time and load. Publishing it with `tailscale funnel` is yours to do; arbe never turns Funnel on. Matrix (`+matrix`, off by default) lets the Matrix accounts listed in Settings → Matrix invite its bot to a room and ask your bots from there; the bot's sign-in is kept in `arbe.json`, which only you can read.

## Where secrets live

- `owner.key`, beside the store (`~/.local/share/arbe/`), mode 600.
- Invite and runner keys, as SHA-256 only, in the store. An invite also keeps the seed that makes its key again with the owner key, so the owner can copy its link later. A retried request gets its key again by deriving it from the owner key.
- `~/.config/arbe/.env`: server secrets like `TYPESAFE_API_KEY`.
- `~/.config/arbe/key.<name>`: each runner's key, on its machine.
- Model logins stay where pi keeps them, on each runner's machine, and never pass through the server.

## Known gaps

- The check on the server's machine is skin-deep: `env -u ARBE_AGENT_OF curl -X POST …` from an agent's shell there writes as the owner.
- On Docker Desktop, any container reaches the server's machine's localhost through `host.docker.internal`, and with a `Host: localhost` header counts as the owner. A box from `arbe runner --docker` blocks that address and the rest of 192.168.65.0/24, Docker Desktop's proxy at `http.docker.internal:3128` included; other containers you run don't.
- It only exists on Linux; on macOS an agent's writes from the server's machine count as the owner's.
- An agent on a friend's machine comes through Serve as that friend.
- Stripping keys keeps them out of an agent's environment, not off the disk: an agent that reads `owner.key`, a browser's cookies or a shell profile exporting `ARBE_OWNER_KEY` can write as you.
