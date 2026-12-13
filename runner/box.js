import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAgentDir, VERSION as piVersion } from '@earendil-works/pi-coding-agent'

/**
 * The box: git, jj, gh, neovim, ripgrep, jq, node, pi, Claude Code, Codex, agy, agent-browser with a headless Chrome, and portless, and a firewall in
 * front of Docker Desktop's ways back to this machine's localhost (its whole 192.168.65.0/24: host.docker.internal, gateway.docker.internal and the proxy at
 * http.docker.internal:3128), where the house would take a request for its owner's. The runner and its agents run as this machine's user, at its home path, with every
 * capability dropped, so they can't take the firewall down. npm skips install scripts, so Claude Code's, which puts its
 * native binary in place, runs by hand. agent-browser's Chrome goes in /opt, outside root's home, where `node` can run it;
 * it and portless have a layer of their own, after the slow ones, so changing the script below still rebuilds in seconds.
 */
const dockerfile = String.raw`FROM node:26-trixie-slim
ARG PI_VERSION
LABEL arbe.pi=$PI_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends git curl ca-certificates iptables procps \
 && rm -rf /var/lib/apt/lists/* \
 && npm i -g --no-audit --no-fund npm@latest \
 && npm i -g --no-audit --no-fund @earendil-works/pi-coding-agent@"$PI_VERSION" @anthropic-ai/claude-code @openai/codex pnpm \
 && cd /usr/local/lib/node_modules/@anthropic-ai/claude-code && node install.cjs && cd / \
 && curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir /usr/local/bin
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli.gpg \
 && echo "deb [signed-by=/usr/share/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh neovim ripgrep jq \
 && rm -rf /var/lib/apt/lists/*
RUN case "$(uname -m)" in \
      x86_64) sha=8b9f6a597d9c06a6e12cc4462438ce0b19c8bf493344423f8d66a099601ffd2e ;; \
      aarch64) sha=70e76772b37f5ef6bab8f896958b9bff9c9ace880b7219f7ca22a31887603dd9 ;; \
      *) exit 1 ;; \
    esac \
 && curl -fsSL "https://github.com/jj-vcs/jj/releases/download/v0.48.0/jj-v0.48.0-$(uname -m)-unknown-linux-musl.tar.gz" -o /tmp/jj.tar.gz \
 && echo "$sha  /tmp/jj.tar.gz" | sha256sum -c - \
 && tar xzf /tmp/jj.tar.gz -C /usr/local/bin ./jj && rm /tmp/jj.tar.gz
RUN npm i -g --no-audit --no-fund --cache /tmp/npm agent-browser portless \
 && HOME=/opt/agent-browser agent-browser install --with-deps \
 && ln -s /opt/agent-browser/.agent-browser/browsers/chrome-*/chrome /usr/local/bin/chrome \
 && rm -rf /var/lib/apt/lists/* /tmp/npm
ENV AGENT_BROWSER_EXECUTABLE_PATH=/usr/local/bin/chrome
COPY --chmod=755 <<'SH' /usr/local/bin/box
#!/bin/sh
set -e
# Root's own PATH: the agents' ~/.local/bin is in the volume they write
agents=$PATH
PATH=/usr/sbin:/usr/bin:/sbin:/bin
iptables -I OUTPUT -d 192.168.65.0/24 -j REJECT
# but its DNS server lives there too
for ns in $(sed -n 's/^nameserver \([0-9.]*\)$/\1/p' /etc/resolv.conf); do
  for proto in udp tcp; do iptables -I OUTPUT -d $ns -p $proto --dport 53 -j ACCEPT; done
done
for ip in $(getent ahosts host.docker.internal gateway.docker.internal http.docker.internal | cut -d' ' -f1 | sort -u); do
  case $ip in *:*) ip6tables -I OUTPUT -d $ip -j REJECT ;; *) iptables -I OUTPUT -d $ip -j REJECT ;; esac
done
# The agents' user is the host's, with its name, ids and home, so ~ and file owners mean the same on both sides
sed -i '/^node:/d' /etc/passwd /etc/group /etc/shadow
echo "$ARBE_USER:x:$ARBE_UID:$ARBE_GID::$HOME:/bin/bash" >> /etc/passwd
echo "$ARBE_USER:x:$ARBE_GID:" >> /etc/group
exec setpriv --reuid="$ARBE_UID" --regid="$ARBE_GID" --init-groups --inh-caps=-all --bounding-set=-all env USER="$ARBE_USER" PATH="$HOME/.local/bin:$agents" "$@"
SH
COPY --chmod=755 <<'SH' /usr/local/bin/settle
#!/bin/sh
# As root, with only the box's home mounted: hands it to the host's user. Root only changes owners, which never follows
# a link; the rest is settle-home's, as the user, so a link an agent planted in the volume leads nowhere it can't go.
set -e
cd "$HOME"
as() { setpriv --reuid="$ARBE_UID" --regid="$ARBE_GID" --clear-groups "$@"; }
if ! as node /usr/local/lib/settle-home.cjs done; then
  chown -hR "$ARBE_UID:$ARBE_GID" .
  as node /usr/local/lib/settle-home.cjs move
fi
as node /usr/local/lib/settle-home.cjs dirs "$@"
SH
COPY <<'JS' /usr/local/lib/settle-home.cjs
// The box's home, as its user. done: the marker says it's this user's, at this path. move: a home made under another
// path, /home/node before, has that path rewritten in its text files and links, then gets the marker, last, so an
// interrupted move runs again. dirs: makes the mounts' parents, so they don't leave root-owned folders behind.
const fs = require('node:fs')
const path = require('node:path')
const home = process.env.HOME
const now = home + ' ' + process.env.ARBE_UID + ':' + process.env.ARBE_GID
const marker = '.config/arbe/box-home'
const fail = (why) => {
  console.error(why)
  process.exit(1)
}
/** Each folder on the way to rel, made if missing. A link on the way, as one left from a home at another path, becomes
 * a folder, since a mount takes its place; a file stops it. */
function folder(rel) {
  let at = ''
  for (const part of rel.split('/').filter(Boolean)) {
    at = path.join(at, part)
    let stat
    try {
      stat = fs.lstatSync(at)
    } catch {
      fs.mkdirSync(at)
      continue
    }
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(at)
      fs.mkdirSync(at)
    } else if (!stat.isDirectory()) fail(path.join(home, at) + ' is a file, not a folder')
  }
}
const isFolder = (rel) => {
  try {
    return fs.lstatSync(rel).isDirectory()
  } catch {
    return false
  }
}
/** The marker's text, or undefined when it's missing or reached through a link */
function marked() {
  if (!isFolder('.config') || !isFolder('.config/arbe')) return undefined
  try {
    return fs.lstatSync(marker).isFile() ? fs.readFileSync(marker, 'utf8').trim() : undefined
  } catch {
    return undefined
  }
}
/** old swapped for home where it is a path of its own: not inside a longer name, such as /home/node2 or /x/home/node */
function swap(text, old) {
  const name = /[A-Za-z0-9._-]/
  let out = ''
  let at = 0
  let i
  while ((i = text.indexOf(old, at)) !== -1) {
    const before = text[i - 1]
    const after = text[i + old.length]
    const own = !(before && name.test(before)) && !(after && name.test(after))
    out += text.slice(at, i) + (own ? Buffer.from(home).toString('latin1') : old)
    at = i + old.length
  }
  return out + text.slice(at)
}
function move() {
  const was = marked()
  const old = was ? was.slice(0, was.lastIndexOf(' ')) : '/home/node'
  if (old !== home) {
    const oldBytes = Buffer.from(old)
    const oldText = oldBytes.toString('latin1')
    const folders = ['.']
    while (folders.length) {
      const dir = folders.pop()
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name)
        if (entry.isDirectory()) folders.push(file)
        else if (entry.isSymbolicLink()) {
          const target = fs.readlinkSync(file)
          if (target !== old && !target.startsWith(old + '/')) continue
          const next = file + '.settle'
          fs.rmSync(next, { force: true })
          fs.symlinkSync(home + target.slice(old.length), next)
          fs.renameSync(next, file)
        } else if (entry.isFile() && file !== marker) {
          const bytes = fs.readFileSync(file)
          // Binary files, as grep -I tells them: a NUL near the start
          if (bytes.indexOf(oldBytes) === -1 || bytes.subarray(0, 32768).includes(0)) continue
          fs.writeFileSync(file, swap(bytes.toString('latin1'), oldText), 'latin1')
        }
      }
    }
  }
  if (!fs.existsSync('.profile')) fs.cpSync('/etc/skel', '.', { recursive: true, force: false })
  folder('.config/arbe')
  const next = marker + '.settle'
  fs.rmSync(next, { force: true })
  fs.writeFileSync(next, now + '\n', { flag: 'wx' })
  fs.renameSync(next, marker)
}
const [step, ...dirs] = process.argv.slice(2)
if (step === 'done') process.exit(marked() === now ? 0 : 1)
if (step === 'move') move()
if (step === 'dirs')
  for (const dir of dirs) {
    const rel = path.relative(home, path.dirname(dir))
    if (rel && !rel.startsWith('..')) folder(rel)
  }
JS
ENTRYPOINT ["box"]
`
const image = 'arbe-runner'

/** Who the box's agents are: this machine's user, home and ids, so `~/…` and the owner of what they write match it here */
const user = os.userInfo()
const [uid, gid] = [user.uid, user.gid].map((id) => (id < 0 ? 1000 : id))
const home = os.homedir()
const as = [
	'-e',
	`HOME=${home}`,
	'-e',
	`ARBE_USER=${user.username}`,
	'-e',
	`ARBE_UID=${uid}`,
	'-e',
	`ARBE_GID=${gid}`,
	'-w',
	home,
]
/** The box's home: a volume of its own, so logins and extensions outlast it */
const volume = (name) => ['-v', `arbe-runner-${name}:${home}`]

/** `docker run` for this runner's box */
const run = (name, ...more) => [
	'run',
	'--rm',
	'--cap-add',
	'NET_ADMIN',
	...volume(name),
	...as,
	...more,
]
/** A look into the box's home that reaches nothing, so it needs no firewall and no capabilities */
const peek = (name, command, input) =>
	docker(
		[
			'run',
			'-i',
			'--rm',
			'--network',
			'none',
			'--cap-drop',
			'ALL',
			'--user',
			`${uid}:${gid}`,
			'--entrypoint',
			'sh',
			...volume(name),
			...as,
			image,
			'-c',
			command,
		],
		{ input: input ?? '' },
	)
const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', ...options })

function piSettings(name = undefined) {
	try {
		return JSON.parse(
			name === undefined
				? readFileSync(path.join(getAgentDir(), 'settings.json'), 'utf8')
				: peek(name, 'cat ~/.pi/agent/settings.json 2>/dev/null || echo {}').stdout,
		)
	} catch {
		return undefined
	}
}

function packageSources(settings) {
	try {
		return (settings?.packages ?? []).map((item) => item.source ?? item)
	} catch {
		return []
	}
}

function carryDefaults(name) {
	const here = piSettings() ?? {}
	const there = piSettings(name)
	if (!there) return
	const missing = [
		'defaultProvider',
		'defaultModel',
		'defaultThinkingLevel',
		'enabledModels',
	].filter((key) => here[key] !== undefined && there[key] === undefined)
	if (!missing.length) return
	for (const key of missing) there[key] = here[key]
	peek(
		name,
		// Owner-only, through a new file, so a looser old one is replaced rather than kept
		'mkdir -p ~/.pi/agent && next=$(mktemp ~/.pi/agent/.settings.XXXXXX) && cat > "$next" && mv -f "$next" ~/.pi/agent/settings.json',
		JSON.stringify(there, null, 2),
	)
}

/** The box built, its home settled for this machine's user and `dirs`, with this machine's pi extensions added; false, and said why, when it can't be */
function ready(name, dirs = []) {
	if (docker(['info'], { stdio: 'ignore' }).status !== 0) {
		console.log("Docker isn't running here. Start it, then run this again.")
		return false
	}
	// Refresh Node and all the tools when Pi changes, without contacting Docker Hub on every start.
	const installed = docker(['image', 'inspect', '-f', '{{index .Config.Labels "arbe.pi"}}', image])
	const pull = installed.stdout.trim() === piVersion ? [] : ['--pull']
	console.log(
		installed.status !== 0
			? 'Building the box, a few minutes the first time…'
			: 'Building the box…',
	)
	const built = docker(
		['build', ...pull, '--build-arg', `PI_VERSION=${piVersion}`, '-q', '-t', image, '-'],
		{ input: dockerfile },
	)
	if (built.status !== 0) {
		console.log(`Building the box failed:\n${built.stderr}`)
		return false
	}
	const settled = docker([
		'run',
		'--rm',
		'--network',
		'none',
		'--entrypoint',
		'settle',
		...volume(name),
		...as,
		image,
		...dirs.filter((dir) => dir.startsWith(`${home}/`)),
	])
	if (settled.status !== 0) {
		console.log(`Setting up the box's home failed:\n${settled.stderr}`)
		return false
	}

	const there = packageSources(piSettings(name))
	const packages = packageSources(piSettings()).filter(
		(source) => /^(npm:|git:|https?:)/.test(source) && !there.includes(source),
	)
	if (packages.length)
		console.log(
			`Adding your pi extensions: ${packages.map((source) => source.replace(/^npm:/, '').split('/').at(-1)).join(', ')}`,
		)
	for (const source of packages) {
		const added = docker([...run(name, image), 'pi', 'install', source])
		if (added.status !== 0)
			console.log(`  couldn't add ${source}: ${added.stderr.trim().split('\n').at(-1)}`)
	}
	// Ones added before stay at the version they came with unless brought up to date; the box's own stay as they are
	const kept = packageSources(piSettings()).filter((source) => there.includes(source))
	if (kept.length) console.log('Updating your pi extensions…')
	for (const source of kept) {
		const updated = docker([...run(name, image), 'pi', 'update', '--extension', source])
		const said = `${updated.stdout}\n${updated.stderr}`.trim().split('\n').filter(Boolean)
		if (updated.status !== 0)
			console.log(`  couldn't update ${source}: ${said.at(-1) ?? 'no output'}`)
		else
			for (const line of said.filter((line) => !/already up to date$/.test(line)))
				console.log(`  ${line}`)
	}
	carryDefaults(name)

	return true
}

/** A shell in the box's home, as `arbe runner --docker --login`, to sign in to its models and GitHub. Answers its exit code. */
export function boxLogin(name) {
	if (!ready(name)) return 1
	console.log(
		[
			'',
			`This is ${name}'s box, with its own home. Sign in to any of these, skip the rest:`,
			'',
			'  claude                     Claude Code, with your subscription',
			'  agy                        Antigravity, with your Google account',
			'  pi                         then /login, for ChatGPT (OpenAI Codex) or another provider',
			'',
			'To push to GitHub, best with a fine-grained token for just the repo (github.com/settings/personal-access-tokens):',
			'',
			'  gh auth login              paste the token when asked',
			'  gh auth setup-git          so git pushes with it',
			'  git config --global user.name "Your Name"',
			'  git config --global user.email you@example.com',
			'',
			"Type exit when you're done, and start the box again without --login.",
			'Anyone using it spends these logins, and pushes as that GitHub login.',
			'',
		].join('\n'),
	)
	return docker([...run(name, '-it', image), 'bash'], { stdio: 'inherit' }).status ?? 1
}

/**
 * Runs this runner in a Docker box instead: the folders mounted at their own paths, its own logins, and the house
 * reached over the network with this runner's key, never through this machine's localhost. Without a login it stops
 * and prints `loginLine`, which opens a shell to sign in. Answers its exit code.
 */
export async function box({ server, name, key, dirs, flags, loginLine }) {
	if (!ready(name, dirs)) return 1
	const logins = peek(
		name,
		"grep -q '\"' ~/.pi/agent/auth.json 2>/dev/null || test -s ~/.claude/.credentials.json",
	)
	if (logins.status !== 0) {
		console.log(
			`\n${name}'s box needs a model login. Sign in to one in its shell, then start ${name} again:\n\n  ${loginLine}\n`,
		)
		return 1
	}

	console.log('Starting the box…')
	const container = `arbe-runner-${name}`
	const child = spawn(
		'docker',
		[
			...run(name, '--init', '--name', container, '--hostname', `${name}-box`),
			...dirs.flatMap((dir) => ['-v', `${dir}:${dir}`]),
			'-e',
			'ARBE_KEY',
			'-e',
			'ARBE_BOX=1',
			image,
			'sh',
			'-c',
			// connect-runner's steps, without its advice for a machine you'd run it on by hand
			String.raw`set -e; server=$1; name=$2; shift 2
mkdir -p ~/.config/arbe ~/.local/share/arbe
next=$(mktemp ~/.config/arbe/.key.XXXXXX); printf %s "$ARBE_KEY" > "$next"; mv -f "$next" ~/.config/arbe/key.$name
curl -fsSL "$server/runner/updater.js" -o ~/.local/share/arbe/runner-updater.mjs
exec node ~/.local/share/arbe/runner-updater.mjs "$server" --name "$name" --key-file ~/.config/arbe/key.$name "$@"`,
			'box',
			server,
			name,
			...dirs.flatMap((dir) => ['--dir', dir]),
			...flags,
		],
		{ stdio: 'inherit', env: { ...process.env, ARBE_KEY: key } },
	)
	for (const signal of ['SIGINT', 'SIGTERM'])
		process.on(signal, () => docker(['stop', '-t', '5', container], { stdio: 'ignore' }))
	return new Promise((resolve) => child.on('exit', (code) => resolve(code ?? 0)))
}
