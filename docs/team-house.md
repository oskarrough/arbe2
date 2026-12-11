# A house for a team

One machine, a house per team, each with its own runner in a Docker box and its own small machine on your tailnet, shared with that team alone. Teammates stay on their own tailnets; they reach their house and nothing else of yours. Linux with Docker and Tailscale.

## Once

Start the Docker engine before creating a house. `docker version --format '{{.Server.Version}}'` should print a server version, not an error.

As the tailnet admin, open the admin console's Access controls, add the tag the houses' machines wear, and let people you share one with reach it over HTTPS:

```json
"tagOwners": { "tag:arbe": ["you@github"] },
"grants": [{ "src": ["autogroup:shared"], "dst": ["tag:arbe"], "ip": ["tcp:443"] }]
```

## Per team

```sh
arbe start --house acme -d --no-runner
arbe invite --house acme
```

Until something serves the house, `arbe invite` ends with a `tailscale serve` line: its last number is the house's Serve port, 3101 below. Then give the house a machine of its own, a Tailscale node in a container, named after the house. The tailnet admin opens the sign-in link that `tailscale up` prints:

```sh
docker run -d --name arbe-acme --restart unless-stopped --network host -v arbe-acme-tailscale:/var/lib/tailscale \
  --entrypoint tailscaled tailscale/tailscale --statedir=/var/lib/tailscale --socket=/var/lib/tailscale/tailscaled.sock --tun=userspace-networking --port=0
docker exec arbe-acme tailscale --socket=/var/lib/tailscale/tailscaled.sock up --hostname=acme --advertise-tags=tag:arbe --timeout=30m
docker exec arbe-acme tailscale --socket=/var/lib/tailscale/tailscaled.sock serve --bg --https=443 http://127.0.0.1:3101
```

Start the house again with that machine's address, so its links use it:

```sh
arbe stop --house acme
arbe start --house acme -d --no-runner --address https://acme.<tailnet>.ts.net
```

The runner, in the folder the team works in:

```sh
cd ~/code/acme-app
arbe runner --house acme --docker --name acme-box --dir . --login
```

Sign in to a model in the box's shell. For the team to push, give it a fine-grained GitHub token for just that repo, with Contents read and write:

```sh
gh auth login --with-token   # paste the token, Enter, Ctrl+D
gh auth setup-git
```

Then `exit`, and run the same line without `--login`. `arbe invite --house acme` brings you in.

## Bringing someone in

1. In Machines, share `acme` with her. She accepts it in her own tailnet, without leaving it. If she's also a member of yours, suspend her there first, or the share lands in your tailnet and she can't reach the house.
2. `arbe invite alice --house acme`, and send her the message it prints. Its link is hers alone.

`arbe invite ls --house acme` lists who holds one. To take someone out, unshare the machine and `arbe invite rm alice --house acme`.

## What the team can and can't reach

Their agents work in the folder you named and can change anything in it, git hooks included. They spend the login you signed the box in with. The box can reach the internet, your LAN and your tailnet, including services you expose on this machine's network addresses. Don't invite guests if those services rely on being reachable only from your network. The box doesn't get your home folder or your keys, and reaching another house's guest address doesn't sign anyone into it. [Sharing a runner in a Docker box](sandboxes.md) has the details.
