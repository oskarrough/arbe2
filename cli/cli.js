/** The API from a terminal */
import { errorLine } from '../lib/util.js'
import { unreachable } from '../lib/sharing.js'
import { agentTo } from '../client/to.js'
import { duration } from '../client/clock.js'
import { defaultTitle } from '../client/title.js'
import { addressOf } from '../client/address.js'
import { statusLine } from '../modules/thread-status/lines.js'
import { parseArgs } from 'node:util'
import { on, once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { renderUnicodeCompact } from 'uqr'
import { serverFor, localServer, ownerKeyHere } from '../server/modules.js'
import { copyAt, versionOf } from '../server/install.js'

const usage = `arbe [--server url | --house name] <command>

  You write as whoever the server takes you for: the owner on its own machine, by the key beside its
  store, your login through tailscale serve, or the owner anywhere with ARBE_OWNER_KEY set to the key
  \`link\` shows.

  send <message>   send to a new thread, or --thread N, and print the answers as they land
                   --to agent    model@runner, a runner, a bot's name, or nobody; repeat for bots
                                 (left out: whom the thread last asked)
                   --thinking t  how hard they think: off, minimal, low, medium, high, xhigh, max
                   --dir d       a folder inside the runner's
                                 --thinking and --dir require a model@runner, not a bot's name
                   --title t     the new thread's title (the message's start by default)
                   --steer       join the answer being written
                   --no-wait     send and return
                   --json        return immediately with {thread, link, address} for the sent message
  thread <message> start a thread whose agent works in this shell's folder, and print its link.
                   It runs on a runner on this machine, outside a box, on that runner's default model;
                   opening @s ask those bots instead, as in the page
  thread stop <N>  stop thread N's agents
  threads          every thread, with its status and agents; --under N shows why the open threads
                   below N are waiting, working, or done (thread-status module)
  read <thread>    a thread's newest 50 messages, or its --last N, those --after id, or --all;
                   read <thread/message>, a message's number alone or its link: that message whole
                   --json prints one {id, data} per message (data.author and data.body)
  trail <thread>   what happened in it, step by step, or only to one --message id
  events           what happens in the house from now, one line each, until Ctrl-C: a run failing, an
                   agent answering, a thread made or archived, a question asked or answered, a runner
                   coming online or going offline; --thread N in one thread, --under N in it and every
                   thread below it, --json one object a line
  wait <thread>    wait until its agents are done, then print the answers to the latest ask, or all --after id
                   --json as for read; --for 10m stops waiting after ten minutes, not the work
                   (90s, 5m, 1h30m or 2d; at most 24d)

  runners          every runner holding a key: online, offline, outdated or updating, its machine,
                   runner version and models. An outdated runner updates itself once it's idle
  update           the owner: fetch the newest release, or on a global install the newest of
                   what it was installed from, restart into it and say which one came up.
                   A checkout updates with a pull. A separate terminal copy stays as it is
  key <name>       a new key for the runner of that name, replacing its old one, and the line that
                   connects it; the name is yours to pick, and threads address that machine by it
  revoke <runner>  take its key away: it goes offline and leaves the list
  runner rename <old> <new>
                   call a runner something else: threads, bots and tasks that use it follow, and
                   a connected one keeps working under the new name
  link             on the house's machine: a link that brings a browser on another device in as the owner;
                   --qr prints it as a QR code to scan with a phone
  invite <name>    a key with their name on it, and the message to send them: join this machine on
                   Tailscale, then open the link that brings their browser in as them. --share <link>
                   keeps the Tailscale share link for every invite after. Inviting again replaces the
                   key. Invites are the only way in besides your own key. --qr adds their link as a
                   QR code
  uninvite <name>  take the invite back: its key opens nothing from the next request
  invites          who holds an invite
  checkouts prune  with checkouts on, prune now as the house does daily: remove its jj checkouts of threads
                   archived or idle a day, unless something in them is on no remote; after a week idle, save
                   that under a local bookmark archived/<thread> and remove it anyway. List each one kept and
                   why; --dry-run changes nothing and estimates
  backup <folder>  copy the store and arbe.json into a new folder on the house's machine, safe while it
                   runs, readable only by you; no owner key, runner keys or .env. To restore, see the README
  import <runner> [session]
                   with pi-sessions on: list the pi sessions in the runner's folder (--dir for another),
                   or start a new thread from one, by id or path, and print "thread N"; --title names it

  Every command exits 0 on success, 3 for a missing thread, message or runner, 4 if the house cannot
  be reached or refuses access, and wait 124 when --for expires; other errors exit 1`

/** \`arbe <command> --help\`: that command's lines of the usage, and the exit codes; the whole of it for anything else */
function helpFor(name) {
	const lines = usage.split('\n')
	const starts = (line) => /^ {2}[a-z]/.test(line)
	const own = lines.flatMap((line, at) => {
		if (line.split(/\s+/)[1] !== name || !starts(line)) return []
		const end = lines.findIndex((next, after) => after > at && (starts(next) || !next.trim()))
		return lines.slice(at, end < 0 ? undefined : end)
	})
	return own.length ? `${own.join('\n')}\n\n${lines.slice(-2).join('\n')}` : usage
}

/** Bytes as a person reads them: 1.4 GB, 12 KB */
const size = (bytes) => {
	for (const [unit, at] of /** @type {const} */ ([
		['GB', 1e9],
		['MB', 1e6],
		['KB', 1e3],
	]))
		if (bytes >= at) return `${(bytes / at).toFixed(1)} ${unit}`
	return `${bytes} B`
}

/** The arbe running this command, which needn't be the house's */
const thisCopy = () => copyAt(path.dirname(import.meta.dirname))

/** A link as a QR code in half-height blocks, its light squares in the terminal's text colour, for a dark terminal */
const qr = (link) => renderUnicodeCompact(link, { border: 2 })

/** @template {import("node:util").ParseArgsOptionsConfig} T
 * @param {T} options */
const parse = (options) => {
	try {
		return parseArgs({ allowPositionals: true, options })
	} catch (error) {
		console.error(
			`${errorLine(error).split('. To specify a positional argument')[0]}. See arbe --help.`,
		)
		process.exit(1)
	}
}
const {
	values: flags,
	positionals: [command, ...rest],
} = parse({
	server: { type: 'string' },
	thread: { type: 'string' },
	to: { type: 'string', multiple: true },
	thinking: { type: 'string' },
	dir: { type: 'string' },
	title: { type: 'string' },
	steer: { type: 'boolean' },
	'no-wait': { type: 'boolean' },
	last: { type: 'string' },
	all: { type: 'boolean' },
	after: { type: 'string' },
	for: { type: 'string' },
	message: { type: 'string' },
	under: { type: 'string' },
	json: { type: 'boolean' },
	share: { type: 'string' },
	qr: { type: 'boolean' },
	'dry-run': { type: 'boolean' },
	help: { type: 'boolean', short: 'h' },
})

const server = serverFor(flags.server)
const threadLink = (id) => `${server.replace(/\/$/, '')}/?thread=${id}`

/** The owner's key: ARBE_OWNER_KEY when given; on the server's own machine, the one beside its store */
const ownerKey = process.env.ARBE_OWNER_KEY || (localServer(server) ? ownerKeyHere() : '')
const auth = ownerKey ? { authorization: `Bearer ${ownerKey}` } : {}
const socketTo = () => new WebSocket(`${server.replace(/^http/, 'ws')}/ws`, { headers: auth })

/** An error with the exit code arbe leaves with: 3 for something missing, 4 for a house unreachable or refusing */
const withExit = (error, exitCode) => Object.assign(error, { exitCode })

/** @returns {never} */
function disconnected(error) {
	throw withExit(error, 4)
}

/** A socket subscribed to a feed view, and its frames */
async function subscribe(view) {
	const socket = socketTo()
	const frames = on(socket, 'message', { close: ['close'] })
	await once(socket, 'open').catch(disconnected)
	socket.send(JSON.stringify({ sub: view }))
	return { socket, frames }
}

/** A ref as jj takes a change id: whole, or the start of one alone among them. More than one is an error that lists them;
 * none is left as typed, for the server to say it's missing */
function unique(input, wholes, what, label = (one) => one) {
	if (wholes.includes(input)) return input
	const starting = wholes.filter((whole) => whole.startsWith(input))
	if (starting.length > 1)
		throw new Error(
			`${input} could be any of ${starting.length} ${what}: ${starting.slice(0, 5).map(label).join(', ')}${starting.length > 5 ? ', …' : ''}`,
		)
	return starting[0] ?? input
}

/** A thread's number from its whole number, or the start of it no other open thread shares. An archived thread, or one
 * whose number is itself such a start, goes by its whole number, which always wins */
async function threadRef(value, error) {
	const input = String(value ?? '').replace(/^#/, '')
	if (!/^[1-9]\d*$/.test(input)) throw new Error(error)
	const threads = await api('GET', '/api/threads')
	const open = threads.map((thread) => String(thread.id))
	if (open.includes(input) || !open.some((id) => id.startsWith(input))) return Number(input)
	const whole = await api('GET', `/api/threads/${input}?last=1`).then(
		() => true,
		(missing) => {
			if (missing.exitCode !== 3) throw missing
			return false
		},
	)
	const title = (id) => `${id} ${threads.find((thread) => String(thread.id) === id).title}`
	return Number(whole ? input : unique(input, open, 'open threads', title))
}

/** How much of each open thread's number `threadRef` needs: the shortest start no other open thread shares and no
 * thread is numbered, as jj shows a change id */
function shortest(open, archived) {
	const ids = open.map((thread) => String(thread.id))
	const taken = new Set(archived.map((thread) => String(thread.id)))
	return new Map(
		ids.map((id) => {
			let length = 1
			while (
				length < id.length &&
				(taken.has(id.slice(0, length)) ||
					ids.some((other) => other !== id && other.startsWith(id.slice(0, length))))
			)
				length++
			return [id, length]
		}),
	)
}

/** On a terminal, a thread's number with its short start in bold and the rest dim, as jj shows a change id */
const marked = (id, length) =>
	process.stdout.isTTY && !process.env.NO_COLOR
		? `\u001b[1m${id.slice(0, length)}\u001b[22;2m${id.slice(length)}\u001b[22m`
		: id

/** A runner by its name, or the start of one */
const runnerRef = async (name) =>
	name &&
	unique(
		name,
		(await api('GET', '/api/runners')).map((runner) => runner.name),
		'runners',
	)

/** An ISO time to the minute: 2026-12-07 16:15 */
const minute = (at) => at.slice(0, 16).replace('T', ' ')

async function api(method, route, body) {
	const res = await fetch(server + route, {
		method,
		headers: { 'content-type': 'application/json', ...auth },
		body: body && JSON.stringify(body),
	}).catch(disconnected)
	if (res.ok)
		return res.json().catch((error) => {
			if (error instanceof SyntaxError) throw error
			return disconnected(error)
		})
	const { error } = await res.json().catch(() => ({}))
	const message = error ?? res.statusText
	throw withExit(
		new Error(
			res.status === 401 && !ownerKey
				? `${message}. From another machine, set ARBE_OWNER_KEY to the key in the link \`arbe link\` prints on the house's machine.`
				: message,
		),
		res.status === 404 ? 3 : [401, 403, 421].includes(res.status) ? 4 : 1,
	)
}

/** A --to value as the API takes it: a name as is, or with --thinking or --dir an agent's model, runner and folder */
function parseTo(name) {
	if (!flags.thinking && !flags.dir) return name
	if (!name.includes('@'))
		throw new Error('--thinking and --dir require a model@runner, not a bot name')
	return {
		...agentTo(name),
		...(flags.thinking ? { thinking: flags.thinking } : {}),
		...(flags.dir ? { dir: flags.dir } : {}),
	}
}

function show({ id, data }) {
	if (flags.json) return console.log(JSON.stringify({ id, data }))
	console.log(
		`#${id} ${data.author}${data.to ? ` → ${data.to.join(', ')}` : ''}${data.from ? ` (from thread ${data.from})` : ''}\n${data.withdrawn ? `(taken back by ${data.author})` : data.body}\n`,
	)
}

/** Reads `thread/<id>` on the feed until its row reaches `minSeq` with `busy: false`, or `onFrame`, handed the row and the messages each frame brings, says it's done */
async function waitThread(frames, id, minSeq, onFrame = (_row, _messages) => false) {
	let row = null
	for (;;) {
		const next = await frames.next().catch(disconnected)
		if (next.done) disconnected(new Error('Server disconnected while waiting'))
		const frame = JSON.parse(String(next.value[0]))
		if (frame.view !== `thread/${id}`) continue
		const put = frame.put ?? []
		row = put.find((item) => item.key === 'thread')?.row ?? row
		if (frame.reset && !row) throw withExit(new Error('Thread not found'), 3)
		const enough =
			row &&
			onFrame(
				row,
				put.filter((item) => typeof item.key === 'number').map((item) => item.row),
			)
		if (enough || (frame.seq >= minSeq && row && !row.busy)) return row
	}
}

async function send() {
	const body = rest.join(' ')
	if (!body) throw new Error('send what?')
	const fresh = !flags.thread
	const id = fresh
		? (
				await api('POST', '/api/threads', {
					title: flags.title ?? defaultTitle(body),
				})
			).id
		: await threadRef(flags.thread, '--thread needs a thread number')
	const seen = (await api('GET', `/api/threads/${id}?last=1`)).entries.at(-1)?.id ?? 0
	const to = flags.to && (flags.to.includes('nobody') ? null : flags.to.map(parseTo))
	// Subscribed before sending, so even an immediate answer can't slip between sending and waiting
	const { socket, frames } = flags['no-wait'] || flags.json ? {} : await subscribe(`thread/${id}`)
	try {
		const sent = await api('POST', `/api/threads/${id}/entries`, {
			body,
			...(flags.to ? { to } : {}),
			...(flags.steer ? { steer: true } : {}),
			key: crypto.randomUUID(),
		}).catch(async (error) => {
			// A new thread that never got its message isn't worth keeping
			if (fresh)
				await api('POST', `/api/threads/${id}/archive`, {
					archived: true,
				}).catch(() => {})
			if (error.message.startsWith('No runner named ')) {
				withExit(error, 3)
				const names = (await api('GET', '/api/runners')).map((runner) => runner.name)
				error.message += names.length
					? `. Runners: ${names.join(', ')}`
					: '. No runner has connected yet'
			}
			throw error
		})
		if (flags.json)
			console.log(
				JSON.stringify({
					thread: id,
					link: threadLink(id),
					address: `${id}/${sent.entry}`,
				}),
			)
		else if (fresh) console.log(`thread ${id}`)
		// The director's pick comes after the message; waiting shows whomever it asks, or ends once it asks no one
		const asked = sent.to?.length || sent.direct
		if (!asked && !flags.to)
			console.error('Asked nobody: name a model@runner, a runner or a bot with --to')
		if (!socket || !asked) return
		let last = sent.entry ?? seen
		let waiting = ''
		// The director's route for this message, once it's on it; asking nobody, there's nothing to wait for
		let route
		// Each message once, as the feed brings it: a pick re-sends one already shown
		const shows = (messages) => {
			for (const entry of messages.sort((one, other) => one.id - other.id))
				if (entry.id > last) {
					show(entry)
					last = entry.id
				}
		}
		socket.send(JSON.stringify({ sync: `thread/${id}`, seq: sent.seq }))
		await waitThread(frames, id, sent.seq, (row, messages) => {
			const offline = (row.agents ?? [])
				.filter((agent) => agent.status === 'offline')
				.map((agent) => agent.to?.runner)
			if (offline.join() !== waiting && (waiting = offline.join()))
				console.error(`waiting for ${waiting}, offline…`)
			route = messages.find((entry) => entry.id === sent.entry && entry.data.picked)?.data ?? route
			shows(messages)
			return sent.direct && route && !route.to?.length
		})
		shows((await api('GET', `/api/threads/${id}?after=${last}`)).entries)
		// Its route is on the message itself, whatever else the thread said meanwhile
		if (sent.direct) {
			if (!route) {
				const { entries } = await api('GET', `/api/threads/${id}?after=${sent.entry - 1}`)
				route = entries.find((entry) => entry.id === sent.entry)?.data
			}
			if (!route?.to?.length)
				console.error(`The director asked nobody: ${route?.picked ?? 'no reason given'}`)
		}
	} finally {
		await frames?.return()
		socket?.close()
	}
}

/** `arbe thread`: a launcher, not a chat. Only a runner on this machine outside a box, so a path can't mean another
 * machine's folder: online first, then the one offering the deepest folder that holds this shell's. Its agent runs
 * on the runner's default model, as `pi` would there; opening @s ask those bots, as in the page */
async function thread() {
	// `arbe thread stop 12`, and nothing more: that thread's run. Anything else starts a thread
	if (
		rest[0] === 'stop' &&
		rest.length <= 2 &&
		(rest[1] === undefined || /^#?\d+$/.test(rest[1]))
	) {
		const id = await threadRef(rest[1], 'arbe thread stop <N>: which thread?')
		await api('POST', `/api/threads/${id}/stop`)
		return console.log(`thread ${id} stopped`)
	}
	const body = rest.join(' ')
	if (!body) throw new Error('start with what?')
	const here = process.cwd()
	const inside = (folder) =>
		here === folder || here.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
	const depth = (runner) =>
		Math.max(-1, ...(runner.folders ?? []).filter(inside).map((folder) => folder.length))
	const runner = (await api('GET', '/api/runners'))
		.filter((one) => one.host === os.hostname() && !one.box)
		.sort((one, other) => other.online - one.online || depth(other) - depth(one))[0]
	if (!runner)
		throw withExit(
			new Error(
				`No runner on this machine (${os.hostname()}) to work in ${here}; start one with \`arbe runner --dir .\``,
			),
			3,
		)
	const { id, to } = await api('POST', '/api/threads', {
		title: flags.title ?? defaultTitle(body),
		body,
		to: [{ runner: runner.name, dir: here }],
		key: crypto.randomUUID(),
	})
	console.error(
		`${to?.length ? to.join(', ') : 'nobody'} in ${here.replace(os.homedir(), '~')}${runner.online ? '' : `, once ${runner.name} is online`}`,
	)
	console.log(threadLink(id))
}

/** The newest message in a thread that asked someone, or 0 */
async function lastAsk(id) {
	for (let last = 50; ; last *= 2) {
		const { entries } = await api('GET', `/api/threads/${id}?last=${last}`)
		const asked = entries.findLast((entry) => entry.data.to?.length)
		if (asked) return asked.id
		if (entries.length < last) return 0
	}
}

const commands = {
	send,
	thread,
	async threads() {
		if (flags.under !== undefined) {
			const under = await threadRef(flags.under, '--under needs a thread number')
			const { modules } = await api('GET', '/api/server')
			if (!modules.includes('thread-status'))
				throw new Error('Turn on thread-status in Settings → Modules on this house')
			for (const row of await api('GET', `/api/threads/${under}/thread-status`))
				console.log(statusLine(row))
			return
		}
		const [open, archived] = await Promise.all([
			api('GET', '/api/threads'),
			process.stdout.isTTY ? api('GET', '/api/threads/archived') : [],
		])
		const short = shortest(open, archived)
		for (const thread of open)
			console.log(
				`#${marked(String(thread.id), short.get(String(thread.id)))} ${thread.title}  ${thread.status}${thread.agents.length ? `  ${thread.agents.map((agent) => agent.name).join(', ')}` : ''}${thread.parent ? `  child of #${thread.parent}` : ''}`,
			)
	},
	async read() {
		const address = addressOf(rest[0] ?? '')
		/** A message whole, by its address; a number alone is a thread's when one has it, ids being the house's */
		const readMessage = async () => {
			const { message, thread: id } = address
			const {
				thread: at,
				title,
				entry,
			} = await api('GET', `/api/messages/${message}${id ? `?thread=${id}` : ''}`)
			if (!flags.json) console.log(`thread ${at} ${title}`)
			show(entry)
		}
		if (address && (address.thread || !/^#?\d+$/.test(rest[0]))) return readMessage()
		const id = await threadRef(rest[0], 'read which thread?')
		const query = [
			flags.after !== undefined && `after=${Number(flags.after)}`,
			flags.last !== undefined && `last=${Number(flags.last)}`,
			flags.all && 'all',
		].filter(Boolean)
		const read = await api('GET', `/api/threads/${id}?${query.join('&')}`).catch((error) => {
			if (address && error.exitCode === 3) return null
			throw error
		})
		if (!read) return readMessage()
		const { entries } = read
		for (const entry of entries.slice(-(Number(flags.last) || entries.length))) show(entry)
	},
	async trail() {
		const message = flags.message === undefined ? '' : `?entry=${Number(flags.message)}`
		const id = await threadRef(rest[0], 'trail needs a thread number')
		for (const step of await api('GET', `/api/threads/${id}/trail${message}`))
			console.log(
				`${new Date(step.at).toLocaleTimeString()}  ${step.entry === undefined ? '' : `#${step.entry} `}${step.text}`,
			)
	},
	/** Each event as it lands; the feed's first frame is what it kept from before, which isn't news here */
	async events() {
		const scope = flags.thread
			? `?thread=${await threadRef(flags.thread, '--thread needs a thread number')}`
			: flags.under
				? `?under=${await threadRef(flags.under, '--under needs a thread number')}`
				: ''
		const view = `events${scope}`
		const { frames } = await subscribe(view)
		let first = true
		for await (const [data] of frames) {
			const frame = JSON.parse(String(data))
			if (frame.view !== view) continue
			if (first) {
				first = false
				if (frame.reset) continue
			}
			for (const { row } of (frame.put ?? []).sort((one, other) => one.row.at - other.row.at))
				console.log(
					flags.json
						? JSON.stringify(row)
						: `${new Date(row.at).toLocaleTimeString()}  ${row.text}`,
				)
		}
		disconnected(new Error('Server disconnected'))
	},
	async wait() {
		const id = await threadRef(rest[0], 'wait needs a thread number')
		let deadline
		if (flags.for !== undefined) {
			const ms = duration(flags.for, '--for')
			if (ms > 24 * 86_400_000) throw new Error('--for takes at most 24d')
			deadline = setTimeout(() => {
				console.error(`Thread ${id} did not finish within ${flags.for}`)
				process.exit(124)
			}, ms).unref()
		}
		const { socket, frames } = await subscribe(`thread/${id}`)
		try {
			await waitThread(frames, id, 0)
			// What came after the newest message that asked someone
			const after = flags.after ? Number(flags.after) : await lastAsk(id)
			;(await api('GET', `/api/threads/${id}?after=${after}`)).entries.forEach(show)
		} finally {
			clearTimeout(deadline)
			await frames.return()
			socket.close()
		}
	},
	async runners() {
		for (const runner of await api('GET', '/api/runners')) {
			const state = [
				runner.updating ? 'updating' : runner.online ? 'online' : 'offline',
				runner.outdated && !runner.updating && 'outdated',
				runner.busy && `busy in ${runner.busy}`,
			]
				.filter(Boolean)
				.join(', ')
			console.log(
				!runner.dir
					? `${runner.name} waiting for it to dial in`
					: `${runner.name} ${state}  on ${runner.host || 'an unknown machine'}  runner ${runner.version || 'unknown'}  ${runner.dir}${runner.readOnly ? ' (read-only)' : ''}  default ${runner.model || `none${runner.modelError ? `: ${runner.modelError}` : ''}`}`,
			)
			for (const folder of (runner.folders ?? []).slice(1)) console.log(`  folder ${folder}`)
			for (const model of runner.offers) console.log(`  ${model}@${runner.name}`)
		}
	},
	/**
	 * The newest release, or for a global install the newest of what it was installed from, and the server restarted
	 * into it; the socket closing is the restart starting
	 */
	async update() {
		const { release, commit, install } = await api('GET', '/api/server')
		// This terminal's arbe can be another copy than the house's, with commands the house's has and it lacks. Two
		// copies on one commit can't be told apart, so this only says what it sees, and never writes either
		const mine = thisCopy()
		const differs =
			mine.release || release
				? mine.release !== release
				: Boolean(mine.commit && commit && mine.commit !== commit)
		if (differs)
			console.log(
				`This terminal runs ${mine.what}, on ${versionOf(mine)}. The house is on ${versionOf({ release, commit })}.\narbe update leaves this terminal copy alone. To update it:\n  ${mine.update}`,
			)
		if (!release && !install)
			return console.log(
				`the house runs a checkout${commit ? `, on ${commit.slice(0, 7)}` : ''}: pull it to update`,
			)
		const brief = (version) => (release ? version : version.slice(0, 7))
		const running = release ?? commit
		console.log(
			release
				? `on ${release}; looking for a newer release…`
				: `on ${install.tag ? `${install.tag} (${brief(commit)})` : brief(commit)}, from ${install.from}; fetching the newest with ${install.by}…`,
		)
		const socket = socketTo()
		await once(socket, 'open').catch(disconnected)
		const closed = once(socket, 'close')
		const { staged, restarts } = await api('POST', '/api/update').catch((error) => {
			socket.close()
			throw error
		})
		if (!staged) {
			socket.close()
			return console.log(`${brief(running)} is the newest there is`)
		}
		if (!restarts)
			return console.log(`${brief(staged)} is ready; the server stopped, start it again to run it`)
		console.log(`restarting into ${brief(staged)}…`)
		await closed
		for (let tries = 0; ; tries++) {
			const now = await api('GET', '/api/server').catch(() => null)
			const up = now && (release ? now.release : now.commit)
			if (up === staged) return console.log(`now on ${brief(staged)}`)
			if (now) throw new Error(`${brief(staged)} didn't come up; back on ${brief(up)}`)
			if (tries === 240) throw new Error(`the server isn't back after two minutes`)
			await sleep(500)
		}
	},
	async key() {
		const name = rest[0]
		if (!name)
			throw new Error(
				'arbe key <name>: name the runner, as threads will address it, like\n  arbe key laptop',
			)
		const had = (await api('GET', '/api/runners')).find((runner) => runner.name === name)
		const { arbe, connect } = await api('POST', '/api/runners', { name })
		const heading = had
			? `A new key for ${name}${had.online ? ', which is cut off until it runs this' : ''}; the old one stops working.`
			: `A key for ${name}.`
		console.log(
			`${heading} In the folder agents should use, run:\n  ${arbe}\nor, without arbe there:\n  ${connect}`,
		)
	},
	async runner() {
		const [verb, typed, to] = rest
		if (verb !== 'rename' || !typed || !to)
			throw new Error('arbe runner rename <old> <new>, like\n  arbe runner rename osk1 hetzner')
		const from = await runnerRef(typed)
		await api('POST', `/api/runners/${encodeURIComponent(from)}/rename`, {
			name: to,
		})
		console.log(`${from} is ${to} now`)
	},
	async revoke() {
		const name = await runnerRef(rest[0] ?? '')
		await api('DELETE', `/api/runners/${encodeURIComponent(name)}`)
		console.log(`${name} revoked`)
	},
	/** The owner's key in a link's fragment, at the address another device opens: the page trades it for a cookie and
	 * drops it. Localhost's below it, or what to run when nothing else reaches the house */
	async link() {
		if (!ownerKey) throw new Error('No owner key here: run this on the house’s machine')
		const { link, local, fix, serve } = await api('POST', '/api/link')
		console.log(link)
		if (flags.qr) console.log(qr(link))
		if (fix) console.log(unreachable(fix, serve))
		else if (local !== link) console.log(`On this machine: ${local}`)
	},
	/** The message the owner sends a friend: join the machine on Tailscale, then open the invite link; `--share` keeps
	 * the Tailscale share link for every invite after. Unreachable, the step that fixes it instead. */
	async invite() {
		const name = rest[0]
		if (!name)
			throw new Error('arbe invite <name>: who you invite, as their messages will be signed')
		const { link, message, fix, serve, share, machine } = await api('POST', '/api/invites', {
			name,
			...(flags.share !== undefined && { share: flags.share }),
		})
		if (!message) {
			console.log(`${unreachable(fix, serve)}\nThen run \`arbe invite ${name}\` again.`)
			return
		}
		console.log(
			`${name} can use every runner in this house, yours included, and their agents run as you there. Send ${name} this:\n\n${message}`,
		)
		if (flags.qr) console.log(`\nOr have ${name} scan their link:\n${qr(link)}`)
		if (!share && machine)
			console.log(
				`\nSo they can reach this machine, share it in Tailscale at ${machine}, then add its reusable link once with \`arbe invite ${name} --share <link>\`.`,
			)
	},
	async uninvite() {
		const { invites } = rest[0] ? await api('GET', '/api/invites') : { invites: [] }
		const name = unique(
			rest[0] ?? '',
			invites.map((invite) => invite.name),
			'invites',
		)
		await api('DELETE', `/api/invites/${encodeURIComponent(name)}`)
		console.log(`${name}'s invite is taken back`)
	},
	async checkouts() {
		if (rest[0] !== 'prune') throw new Error('arbe checkouts prune [--dry-run]')
		const { removed, archived, kept, counts } = await api('POST', '/api/checkouts', {
			prune: true,
			dryRun: flags['dry-run'] === true,
		})
		const name = (one) => one.path.split('/').at(-1)
		for (const one of kept) console.log(`kept ${name(one)}: ${one.why}`)
		const verb = flags['dry-run'] ? 'would remove' : 'removed'
		for (const one of removed) console.log(`${verb} ${name(one)}`)
		const saves = flags['dry-run'] ? 'would archive' : 'archived'
		for (const one of archived)
			console.log(`${saves} ${name(one)} under ${one.bookmark}${one.tip ? ` at ${one.tip}` : ''}`)
		console.log(
			`${counts.removed} ${verb}, ${counts.archived} ${saves}, ${counts.kept} kept${flags['dry-run'] ? ' (an estimate: a file touched since jj last looked counts as changed)' : ''}`,
		)
	},
	async backup() {
		if (!rest[0]) throw new Error('back up into which folder?')
		const { files, ms } = await api('POST', '/api/backup', {
			folder: path.resolve(rest[0]),
		})
		for (const { file, bytes } of files) console.log(`wrote ${file} (${size(bytes)})`)
		console.log(`in ${(ms / 1000).toFixed(1)} s`)
	},
	async invites() {
		const { invites } = await api('GET', '/api/invites')
		for (const { name, at } of invites) console.log(`  ${name}  invited ${minute(at)}`)
	},
	async import() {
		if (!rest[0]) throw new Error('import from which runner?')
		const runner = await runnerRef(rest[0])
		const query = new URLSearchParams({
			runner,
			...(flags.dir ? { dir: flags.dir } : {}),
		})
		const sessions = () => api('GET', `/api/pi-sessions?${query}`)
		// A path is whole; an id can be the start of one
		const session =
			rest[1] && !rest[1].includes('/')
				? unique(
						rest[1],
						(await sessions()).map((found) => found.id),
						'pi sessions',
					)
				: rest[1]
		if (!session) {
			for (const found of await sessions())
				console.log(
					`${found.id}  ${minute(found.modified)}  ${found.messageCount} messages  ${found.name ?? found.firstMessage.slice(0, 60)}`,
				)
			return
		}
		const { id } = await api('POST', '/api/pi-sessions', {
			runner,
			session,
			...(flags.dir ? { dir: flags.dir } : {}),
			...(flags.title ? { title: flags.title } : {}),
		})
		console.log(`thread ${id}`)
	},
}

if (flags.help) {
	console.log(helpFor(command))
	process.exit(0)
}
if (!Object.hasOwn(commands, command)) {
	const mine = thisCopy()
	console.error(
		`This arbe, ${versionOf(mine)}, ${mine.what}, has no command \`${command}\`. A newer one may: ${mine.update}. See arbe --help.`,
	)
	process.exit(1)
}
if (flags.for !== undefined && command !== 'wait') {
	console.error('--for is only for wait')
	process.exit(1)
}
await commands[command]().catch((error) => {
	console.error(
		error.message === 'fetch failed'
			? `Cannot reach the arbe server. Check --server and that arbe is running.`
			: errorLine(error),
	)
	process.exit(error.exitCode ?? 1)
})
