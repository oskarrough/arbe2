import { spawn } from 'node:child_process'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import { AgentDoc, configure } from '@earendil-works/pi-durable'
import { collect } from '../lib/durable.js'
import { sha256 } from './auth.js'

/** Finds bun or Node, then hands over to the updater, which keeps the runner up to date with this server */
/** Its first two lines are how the Arbe app knows arbe, before it sends the owner key (desktop main.go arbeSays) */
export const runnerScript = (server) => `#!/bin/sh
# Connects a machine without arbe to the arbe server at ${server}, with a key from \`arbe runner key laptop\` there:
#   curl -fsSL ${server}/connect-runner | ARBE_KEY=air_… sh -s -- --dir ~/code [--name laptop] [--read-only] [--no-update]
set -e
if command -v bun >/dev/null 2>&1; then
  run=bun
elif node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >/dev/null 2>&1; then
  run=node
else
  echo "arbe's runner needs Node 24 or newer: https://nodejs.org/en/download" >&2
  exit 1
fi
data="\${XDG_DATA_HOME:-$HOME/.local/share}/arbe"
mkdir -p "$data"
if [ -n "$ARBE_KEY" ]; then
  config="\${XDG_CONFIG_HOME:-$HOME/.config}/arbe"
  name=
  named=
  next_name=
  for arg do
    if [ -n "$next_name" ]; then name=$arg; next_name=; continue; fi
    case "$arg" in
      --name) named=1; next_name=1 ;;
      --name=*) named=1; name=\${arg#--name=} ;;
    esac
  done
  if [ -z "$named" ]; then
    name=$("$run" -e "process.stdout.write(require('node:os').hostname())")
    set -- "$@" --name "$name"
  fi
  case "$name" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid runner name' >&2; exit 1 ;; esac
  mkdir -p "$config"
  keyfile="$config/key.$name"
  (umask 077 && printf %s "$ARBE_KEY" > "$keyfile")
  set -- "$@" --key-file "$keyfile"
fi
curl -fsSL "${server}/runner/updater.js" -o "$data/runner-updater.mjs"
printf "Next time, without curl: %s '%s' '%s'" "$run" "$data/runner-updater.mjs" '${server}'
for arg do printf " '%s'" "$(printf %s "$arg" | sed "s/'/'\\\\''/g")"; done
printf '\\n'
exec "$run" "$data/runner-updater.mjs" "${server}" "$@"
`

const RUNNER_PING = 15_000

function checkRunnerName(name) {
	if (!/^[\w.-]+$/.test(name))
		throw new Error('name the runner: letters, digits, dot, dash or underscore')
}

export function createHouseRunners({
	flags,
	owner,
	newKey,
	bundle,
	runners,
	harness,
	storage,
	sqlTables,
	commit,
	once,
	scopedKey,
	known,
	keys,
	work,
	busiest,
	provide,
	models,
	setOffers,
	houseName,
	tellRunner,
	getStopping,
	tilde,
	botAgent,
	renamedHooks,
	renamingHooks,
	Runners,
	Keys,
	Makers,
	Lent,
	Draft,
}) {
	let lent

	/** Settings lists keys. Catalogs list runners we've seen, even if an agent now waits for a revoked one. */
	async function runnerList({ only = undefined, everConnected = false } = {}) {
		const [all, last] = [await work(), await known()]
		const makers = (await harness.snapshot(Makers, context)) ?? {}
		const names = Object.keys(everConnected ? last : await keys())
		return (only ? names.filter((name) => only.includes(name)) : names).map((name) => {
			const { models, offers, levels, ...runner } = last[name] ?? {}
			const here = all.filter((job) => job.runner === name)
			/** Its agents' statuses, by row: a bot's name, or `provider/id@runner` whatever its thinking */
			const agents = {}
			for (const job of here)
				if (job.row) agents[job.row] = busiest([agents[job.row], job.status].filter(Boolean))
			return {
				name,
				...runner,
				...(lent?.name === name && { own: true }),
				/** The guest who made it; the owner's runners have none */
				...(makers[name] && { by: makers[name] }),
				offers: offers ?? [],
				models: Object.keys(models ?? {}),
				/** Each model's thinking levels, as pi cycles them: those it has run, then what it reports for its offers and default */
				levels: {
					...Object.fromEntries(
						Object.entries(models ?? {}).map(([ref, model]) => [
							ref,
							getSupportedThinkingLevels(model),
						]),
					),
					...levels,
				},
				online: runners.isOnline(name),
				calls: runners.working(name),
				status: busiest(here.map((job) => job.status)),
				agents,
				busy: new Set(here.filter((job) => job.status === 'working').map((job) => job.thread)).size,
				outdated: Boolean(runner.version) && runner.version !== bundle.version,
				/** Told to update, and gone to do it */
				updating: runners.updating(name),
			}
		})
	}

	/**
	 * A new key for a runner, replacing its old one, whose runner is cut off, and the commands that connect it to `server`.
	 */
	async function mintKey(name, server, requestKey, by = owner) {
		checkRunnerName(name)
		const key = newKey('air_', requestKey, name, by)
		const replaced = await commit(async (tx) => {
			const [all, makers] = [await tx.doc(Keys), await tx.doc(Makers)]
			const was = all[name]
			all[name] = sha256(key)
			// The owner's name can change, so a runner without a maker is theirs whatever they're called
			if (by === owner) delete makers[name]
			else makers[name] = by
			return was !== all[name]
		})
		if (replaced) runners.kick(name, 4001, `${name}'s key was replaced`)
		// A runner last seen in a Docker box gets its box back
		const box = Boolean((await known())[name]?.box)
		const docker = box ? ' --docker' : ''
		return {
			name,
			key,
			box,
			arbe: `ARBE_KEY=${key} arbe runner --server ${server} --name ${name}${docker}`,
			connect: `curl -fsSL ${server}/connect-runner | ARBE_KEY=${key} sh -s -- --name ${name} --dir .${docker}`,
		}
	}

	async function revoke(name, requestKey) {
		const result = await once(
			scopedKey(`revoke ${name}`, requestKey),
			`revoke ${name}`,
			async (tx) => {
				const all = await tx.doc(Keys)
				if (!all[name]) throw Object.assign(new Error(`No runner named ${name}`), { status: 404 })
				delete all[name]
				return { revoked: name }
			},
		)
		runners.kick(name, 4001, `${name} was revoked`)
		return result
	}

	/**
	 * A runner called something else from now on, as Tailscale renames a machine: in one commit its key and record, the
	 * agents and bots that run on it, the tasks and picks that ask it, and the server's own runner's name move to `to`.
	 * Connected, it keeps working under the new name; offline, it takes it on its next connect. Old messages keep theirs.
	 */
	async function renameRunner(from, to) {
		to = String(to ?? '').trim()
		checkRunnerName(to)
		if (to === from) return { name: to }
		if (await botAgent?.(to)) throw new Error(`${to} is a bot; pick another name`)
		const agents = await sqlTables.exact((all) =>
			all('select conversation_id as id from arbe_agents where runner = ?', from).map(
				(row) => row.id,
			),
		)
		const drafts = await collect((cursor) =>
			storage.scanDocuments(
				{
					scope: { kind: 'session' },
					at: 'current',
					kind: Draft.definition.kind,
				},
				200,
				cursor,
				context,
			),
		)
		/** A pick as the composer keeps it, with each runner it names moved */
		const moved = (value) =>
			Array.isArray(value)
				? value.map(moved)
				: value && typeof value === 'object'
					? Object.fromEntries(
							Object.entries(value).map(([key, one]) => [
								key,
								key === 'runner' && one === from ? to : moved(one),
							]),
						)
					: value
		// What modules read first, since a commit can't read a doc without making it: each answers its edit for the commit
		const edits = await Promise.all(renamingHooks.map((hook) => hook(from, to)))
		await commit(async (tx) => {
			const [keyed, all, makers, own] = [
				await tx.doc(Keys),
				await tx.doc(Runners),
				await tx.doc(Makers),
				await tx.doc(Lent),
			]
			if (!keyed[from] && !all[from])
				throw Object.assign(new Error(`No runner named ${from}`), {
					status: 404,
				})
			if (keyed[to] || all[to] || makers[to] || own.name === to)
				throw Object.assign(new Error(`${to} is already a runner; pick another name`), {
					status: 409,
				})
			// Modules first: a scheduled task takes its edit as a signal, which reads tasks before anything is written
			for (const hook of renamedHooks) await hook(tx, from, to)
			for (const edit of edits) await edit?.(tx)
			for (const doc of [keyed, all, makers])
				if (from in doc) {
					doc[to] = JSON.parse(JSON.stringify(doc[from]))
					delete doc[from]
				}
			if (own.name === from) own.name = to
			for (const id of new Set(agents)) {
				const { model } = await tx.doc(AgentDoc, id)
				if (model?.provider === `runner:${from}`)
					await configure(tx, id, {
						model: { ...model, provider: `runner:${to}` },
					})
			}
			for (const { key } of drafts) {
				const draft = await tx.doc(Draft, key, null)
				const pick = JSON.stringify(draft.pick ?? null)
				if (pick.includes(`"runner":${JSON.stringify(from)}`)) draft.pick = moved(JSON.parse(pick))
			}
		})
		provide(to, (await known())[to]?.models ?? {})
		runners.rename(from, to)
		runners.tell(to, { op: 'renamed', name: to })
		if (lent?.name === from) lent.name = to
		console.log(`runner ${from} is ${to} now`)
		return { name: to, from }
	}

	async function connectRunner(name, socket, params, given, onMessage) {
		const connection = runners.connection(
			name,
			(code, reason) => (code ? socket.close(code, reason) : socket.terminate()),
			{
				instance: params.get('instance') ?? '',
				updates: params.has('updates'),
			},
		)
		// A sleeping runner may miss a ping without ever closing its socket.
		let answered = true
		const pinging = setInterval(() => {
			if (!answered) return socket.terminate()
			answered = false
			socket.ping()
		}, RUNNER_PING)
		socket.on('pong', () => (answered = true))
		const close = () => {
			clearInterval(pinging)
			// Under the name it has now, which a rename while connected moves
			if (runners.disconnect(connection)) {
				console.log(`runner ${connection.name} offline`)
				tellRunner(connection.name, false)
			}
		}
		socket.on('close', close)
		socket.on('error', close)
		const held = (await keys())[name]
		if (connection.phase === 'closed') return
		if (!given || held !== sha256(given)) {
			console.log(`runner ${name} turned away: ${given ? 'wrong or revoked key' : 'no key'}`)
			return socket.close(
				4001,
				given ? `${name}'s key is wrong or was revoked` : `${name} needs a key`,
			)
		}
		if (!runners.register(connection)) return
		const query = (param) => params.get(param) || ''
		const resolved = (await known())[name]?.models ?? {}
		if (connection.phase === 'closed') return
		const dir = query('dir') || '/'
		const folders = params.getAll('folder')
		const runner = {
			host: query('host'),
			home: query('home'),
			dir,
			folders: folders.length ? folders : [dir],
			readOnly: query('readOnly') === '1',
			box: query('box') === '1',
			version: query('version'),
			model: query('model'),
			...(query('thinking') && { thinking: query('thinking') }),
			modelError: query('modelError'),
			models: resolved,
		}
		await commit(async (tx) => {
			const all = await tx.doc(Runners)
			if (connection.phase !== 'closed') all[name] = runner
		})
		if (connection.phase === 'closed') return
		if (!models.getProvider(`runner:${name}`)) provide(name, resolved)
		onMessage((text) => runners.receive(connection, text))
		const outdated = runner.version && runner.version !== bundle.version
		runners.connect(connection, (text) => socket.send(text), !outdated)
		// Its models come as a message, not in the URL, which a catalog of hundreds would overflow
		const offered = await runners
			.call(name, { op: 'models' }, { signal: AbortSignal.timeout(10_000) })
			.catch(() => null)
		// A house stopping meanwhile has closed its store
		if (offered && !getStopping())
			await commit(async (tx) => {
				const all = await tx.doc(Runners)
				if (connection.phase !== 'closed' && all[name]) setOffers(all[name], offered)
			})
		if (connection.phase === 'closed') return
		tellRunner(name, true)
		socket.send(JSON.stringify({ op: 'ready', house: houseName() }))
		if (outdated) runners.outdated(connection)
		console.log(
			[
				`  runner   ${name} online`,
				tilde(runner.dir) + (runner.readOnly ? ' (read-only)' : ''),
				runner.model || `no default model: ${runner.modelError || 'none set'}`,
			].join(' · '),
		)
		if (name === lent?.name) selfOnline()
	}

	let selfOnline = (_value = undefined) => {}
	/** Lends this machine as a runner, once it's online, gone, or 20s have passed */
	async function connectSelf(url) {
		if (flags['no-runner'] || lent) return
		lent = true
		// Its first name stays: macOS renames the machine when the network changes, and agents wait for the name they know
		const name = await commit(async (tx) => {
			const doc = await tx.doc(Lent)
			doc.name ||= os.hostname()
			return doc.name
		})
		const { key } = await mintKey(name, url)
		lent = spawn(
			process.execPath,
			[
				fileURLToPath(new URL('../runner/runner.js', import.meta.url)),
				'--server',
				url,
				'--name',
				name,
				...flags.dir.flatMap((dir) => ['--dir', dir]),
			],
			{
				windowsHide: true,
				// The Windows desktop's Stop pipe already has a reader. Sharing it can block the runner at startup.
				stdio: [
					process.platform === 'win32' && process.env.ARBE_DESKTOP_HOUSE ? 'ignore' : 'inherit',
					'pipe',
					'pipe',
				],
				env: { ...process.env, ARBE_KEY: key, ARBE_LENT: '1' },
			},
		)
		lent.name = name
		lent.stdout.on('data', (chunk) => process.stdout.write(chunk))
		lent.stderr.on('data', (chunk) => process.stderr.write(chunk))
		for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lent.kill(signal))
		await new Promise((resolve) => {
			selfOnline = resolve
			lent.once('exit', resolve)
			setTimeout(resolve, 20_000).unref()
		})
		if (!getStopping() && !runners.isOnline(lent.name)) {
			const exit = lent.exitCode ?? lent.signalCode
			console.error(
				`Local runner ${exit == null ? 'has not connected after 20 seconds' : `exited before connecting (${exit})`}.`,
			)
		}
	}

	const watchSelfExit = () =>
		lent?.kill && lent.exitCode === null && lent.signalCode === null
			? new Promise((resolve) => lent.once('exit', resolve))
			: undefined

	const killSelf = () => {
		if (lent?.kill) lent.kill()
	}

	return {
		runnerList,
		mintKey,
		revoke,
		renameRunner,
		connectRunner,
		connectSelf,
		watchSelfExit,
		killSelf,
	}
}
