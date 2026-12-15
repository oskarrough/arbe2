# A house for a team

Anyone you invite is in the house with you. Their agents run as you, on your machine, with your logins. Fine for a friend, too much for a client's team.

Two things fix that, and a team needs both:

- A house of their own, so they don't see your threads. On its own it protects nothing on your machine.
- A runner in a Docker box, so agents get one folder and not your machine. On its own it protects nothing either: everyone in a house can use every runner in it, yours included.

You need Linux with Docker and Tailscale. This is the least tried part of arbe, so tell us how it goes.

## A house of their own

One machine can run several houses. None sees another. Start Docker before the house, so the box can reach it.

```sh
arbe house new acme -d --no-runner --address https://acme.example.ts.net
```

`--no-runner` keeps your own machine out of it. The flag isn't remembered, so after a stop, start it the same way: `arbe server start --house acme --no-runner`.

Every arbe command takes `--house`, and `arbe house ls` shows which are up.

## A runner in a Docker box

```sh
cd ~/code/acme-app
arbe runner --house acme --docker --name acme-box --dir . --login
```

The first start builds the image, which takes a few minutes. `--login` then opens a shell in the box. Sign in to a model there, as on [Models](models.md). If its agents should push, `gh auth login` with a fine-grained token for just that repo. Then `exit` and run the same line without `--login`.

The box sees only the folders you name and keeps logins of its own. Whoever uses it spends that model login and pushes as that token.

It still reaches the internet, your LAN and your tailnet. And the folders you name are writable, so a git hook an agent leaves there runs as you the next time you use the folder.

The runner keeps its terminal while it runs. Give each house's box a name of its own: a box's logins are kept by its name, so two boxes with one name would share them.

[runner/box.js](../runner/box.js) holds the whole recipe.

## Its own address

Give the house a small machine of its own on your tailnet, so you can share that with the team and nothing else of yours. They stay on their own tailnets.

Once, in Tailscale's Access controls:

```json
"tagOwners": { "tag:arbe": ["you@github"] },
"grants": [{ "src": ["autogroup:shared"], "dst": ["tag:arbe"], "ip": ["tcp:443"] }]
```

Per house, a Tailscale node in a container. `arbe invite --house acme` prints the port to use in the last line, 23011 here:

```sh
docker run -d --name arbe-acme --restart unless-stopped --network host -v arbe-acme-tailscale:/var/lib/tailscale \
  --entrypoint tailscaled tailscale/tailscale --statedir=/var/lib/tailscale --socket=/var/lib/tailscale/tailscaled.sock --tun=userspace-networking --port=0
docker exec arbe-acme tailscale --socket=/var/lib/tailscale/tailscaled.sock up --hostname=acme --advertise-tags=tag:arbe --timeout=30m
docker exec arbe-acme tailscale --socket=/var/lib/tailscale/tailscaled.sock serve --bg --https=443 http://127.0.0.1:23011
```

Then share the `acme` machine with Alice in Tailscale's Machines and, from another terminal, make her invite and send it:

```sh
arbe invite alice --house acme
```

To take her out again, unshare the machine and `arbe invite rm alice --house acme`.
