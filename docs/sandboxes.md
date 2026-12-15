# Lend a runner without lending your machine

An agent on a runner can do anything that runner's OS user can, and everyone in your house can use every runner ([SECURITY.md](../SECURITY.md)). To share a runner but not your files, run it in a Docker box. In Runners, tick In a Docker box under Get command, or add `--docker` to the line it gives you:

```sh
curl -fsSL https://<machine>.ts.net/connect-runner | ARBE_KEY=air_… sh -s -- --name box --dir ~/code/project --docker
```

or, with arbe installed, `ARBE_KEY=air_… arbe runner --docker --server https://<machine>.ts.net --name box --dir ~/code/project`. After the installed runner first connects, `arbe runner --name box` is enough. With the `curl` installer, use the restart command it prints.

The box sees only the folders you name, at the same paths, and has a home of its own at your home's path, so `~/code/project` means the same in it, and its agents are your user, so what they write is yours. Agents in it find no `~/.ssh`, no other projects and no Windows drives. It has git, gh, neovim, ripgrep (`rg`), jq, node, pnpm, pi, Claude Code, Codex and agy, plus agent-browser with a headless Chrome, and portless. The box installs missing pi packages from npm and git, and fills in model and thinking defaults you haven't set there. It doesn't copy your logins.

## Its first start

The first start builds the image, which takes a few minutes. If it finds no pi or Claude Code login, it stops. To open a shell in the box, add `--login` to your `arbe runner` command or, after the `curl` install, to the “Next time, without curl” command. Run it in your terminal. Sign in to the provider you use: `claude` for Claude Code, or `pi` then `/login` for ChatGPT (OpenAI Codex) or another provider. Codex's own `codex login` isn't one arbe uses. For Antigravity, sign in with `agy` and connect it in pi with `/login`; the box doesn't check agy's login by itself.

To push, also run `gh auth login` with a fine-grained token scoped to just that repo, `gh auth setup-git`, and `git config --global user.name` and `user.email`. Type `exit` and start the box again without `--login`. The login stays in a Docker volume named after the runner, here `arbe-runner-box`, so it survives restarts. It survives a new username too: on a machine set up again, the box moves its home to your new home's path. `docker volume rm arbe-runner-box` throws it away.

Whoever uses the box spends that login. A subscription works, but it's yours they're spending; an API key with a spending cap puts a ceiling on it. Likewise, whoever uses the box pushes as its GitHub login.

## What it needs

- Docker running on the box's machine. Docker Desktop works, and so does plain Docker on Linux.
- On the house's own Linux machine, run `arbe runner --docker` from the project folder (add `--house team-a` for a named house). Start Docker before the house so the house can listen on Docker’s bridge. The box connects to the house's Serve port there and signs in with its runner key, not through the owner's localhost port. Without that bridge, or from another machine, pass `--server` with the house's tailnet address as shown in Runners.
- The house started with `arbe server run --no-runner`, if it shares a machine you're protecting. Then the house lends no runner there.

Ctrl+C stops the box and removes its container. The volume, with its logins, stays.

## What it doesn't keep out

The box can reach the internet, your LAN and your tailnet. Its agents can read the runner key inside it. That key opens nothing in the house, but someone holding it could connect as `box` while the real one is offline; `arbe runner key box` gives it a fresh one, its line still ending in `--docker`.

The folders you name are writable from the box, so code an agent plants there, a git hook, an `.envrc`, a package script, runs as you the next time you use the folder. `--docker` refuses your home folder, and any folder holding arbe's own, where the owner key lives.

On Docker Desktop, `host.docker.internal` and its neighbours in 192.168.65.0/24, among them a proxy at `http.docker.internal:3128`, reach your machine's localhost, where the house would take a request for its owner's. The box blocks that whole range with a firewall that the runner and its agents can't take down. [runner/box.js](../runner/box.js) holds the whole recipe.

agent-browser runs its Chrome with `--no-sandbox`, as it must in a container without extra privileges. A page that breaks out of Chrome lands in the box as its agents' user, with the runner key, the logins and the folders you named. Keep untrusted sites to a browser outside the box.

If you build a box of your own, never give it `--privileged` or the Docker socket (`/var/run/docker.sock`). Either one hands it your machine.

## Other ways

| Option                                                                      | Keeps out                                         | Still open                                                                                                               |
| --------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `--docker`                                                                  | your files, your logins, your machine's localhost | the internet, your LAN and tailnet                                                                                       |
| A VPS                                                                       | everything you don't put there                    | whatever you put there                                                                                                   |
| `--read-only`                                                               | writes and commands                               | reading: agents still read any file, `~/.ssh` included                                                                   |
| A separate OS user                                                          | your home folder                                  | localhost, so the house takes it for you ([known gaps](../SECURITY.md#known-gaps)); under WSL, `/mnt/c` and `/mnt/d` too |
| A locked-down WSL distro (`automount` and `interop` off in `/etc/wsl.conf`) | Windows drives and programs                       | localhost, with WSL's mirrored networking                                                                                |

Only `--docker` has been tried, on Docker Desktop under WSL.
