/** The API from a terminal */
import { errorLine } from '../lib/util.js'
import { unreachable } from '../lib/sharing.js'
import { agentTo, exactTo } from '../client/to.js'
import { duration } from '../client/clock.js'
import { defaultTitle } from '../client/title.js'
import { addressOf } from '../client/address.js'
import { workLine } from '../lib/agent-work.js'
import { firstLine } from '../lib/messages.js'
import { statusLine } from '../modules/thread-status/lines.js'
import { parseArgs } from 'node:util'
import { on, once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import os from 'node:os'
import path from 'node:path'
import WebSocket from 'ws'
import { renderUnicodeCompact } from 'uqr'
import { serverFor, localServer, ownerKeyHere } from '../server/modules.js'
import { copyAt, fetchNewest, newestOf, versionOf } from '../server/install.js'
import { commandOf, helpFor } from './help.js'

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
const root = path.dirname(import.meta.dirname)
const thisCopy = () => copyAt(root)

/** A link as a QR code in half-height blocks, its light squares in the terminal's text colour, for a dark terminal */
const qr = (link) => renderUnicodeCompact(link, { border: 2 })

/** @template {import("node:util").ParseArgsOptionsConfig} T
 * @param {T} options */
const parse = (options) => {
	try {
		const { values, positionals } = parseArgs({ strict: false, options })
		const [verb] = positionals
		if (verb === 'events' && values.thread !== undefined)
			throw new Error('Use arbe events THREAD instead of --thread THREAD')
		if (typeof values.under === 'string')
			throw new Error('Use THREAD --under instead of --under=THREAD')
		const own = { ...options }
		delete own.thread
		if (values.under && !['wait', 'events', 'thread ls'].includes(commandOf(positionals)))
			throw new Error('--under is only for wait, events and thread ls')
		if (verb === 'send') {
			delete own.title
			delete own.dir
		} else delete own.steer
		return parseArgs({ allowPositionals: true, options: own })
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
	before: { type: 'string' },
	query: { type: 'string' },
	agent: { type: 'string' },
	for: { type: 'string' },
	message: { type: 'string' },
	under: { type: 'boolean' },
	json: { type: 'boolean' },
	quiet: { type: 'boolean', short: 'q' },
	share: { type: 'string' },
	qr: { type: 'boolean' },
	'dry-run': { type: 'boolean' },
	help: { type: 'boolean', short: 'h' },
})

const server = serverFor(flags.server)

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

/** Listen before subscribing so the first frame can't slip by. The command keeps the feed with `await using`. */
async function subscribe(view) {
	const socket = socketTo()
	const frames = on(socket, 'message', { close: ['close'] })
	await once(socket, 'open').catch(disconnected)
	socket.send(JSON.stringify({ sub: view }))
	return {
		view,
		frames,
		sync: (seq) => socket.send(JSON.stringify({ sync: view, seq })),
		async [Symbol.asyncDispose]() {
			await frames.return()
			socket.close()
		},
	}
}

/**
 * Asks the house for something that restarts it, and waits for it to answer again: what it answered, and `up`, what
 * `upOf` reads from the house that came back. The socket closing is the restart starting.
 */
async function restartInto(ask, upOf) {
	const socket = socketTo()
	await once(socket, 'open').catch(disconnected)
	const closed = once(socket, 'close')
	const answer = await ask().catch((error) => {
		socket.close()
		throw error
	})
	if (!answer.restarts) {
		socket.close()
		return answer
	}
	// A restart that has to install packages first takes a while; one whose install failed never closes the socket
	const late = sleep(11 * 60_000, undefined, { ref: false }).then(() => {
		throw new Error("the house didn't restart; its log says why")
	})
	await Promise.race([closed, late])
	for (let tries = 0; ; tries++) {
		const now = await api('GET', '/api/server').catch(() => null)
		if (now) return { ...answer, up: upOf(now, answer) }
		if (tries === 240) throw new Error("the house isn't back after two minutes")
		await sleep(500)
	}
}

/** A name or id as jj takes a change id: whole, or the start of one alone among them. More than one is an error that lists them;
 * none is left as typed, for the server to say it's missing */
function unique(input, wholes, what) {
	if (wholes.includes(input)) return input
	const starting = wholes.filter((whole) => whole.startsWith(input))
	if (starting.length > 1)
		throw new Error(
			`${input} could be any of ${starting.length} ${what}: ${starting.slice(0, 5).join(', ')}${starting.length > 5 ? ', …' : ''}`,
		)
	return starting[0] ?? input
}

/** A thread's number, with or without its # */
function threadNumber(value, error) {
	const id = Number(String(value ?? '').replace(/^#/, ''))
	if (!Number.isSafeInteger(id) || id < 1) throw new Error(error)
	return id
}

/** A thread's code: its number scrambled reversibly over 32 bits, so neighbours look unrelated, and spelled in hex
 * with the letters reversed from z, as jj spells a change id. Computed, never stored */
const letters = 'zyxwvutsrqponmlk'
/** The inverse of an odd number modulo 2^32, by Newton's iteration */
const inverse = (odd) => {
	let at = odd
	for (let step = 0; step < 5; step++) at = Math.imul(at, 2 - Math.imul(odd, at))
	return at
}
const MIX = [0x9e3779b1, 0x85ebca6b]
const UNMIX = MIX.map(inverse)
const codeOf = (id) => {
	let mixed = Math.imul(id, MIX[0])
	mixed ^= mixed >>> 16
	mixed = Math.imul(mixed, MIX[1])
	mixed ^= mixed >>> 16
	return [...(mixed >>> 0).toString(16).padStart(8, '0')]
		.map((digit) => letters[Number.parseInt(digit, 16)])
		.join('')
}
const idOfCode = (code) => {
	let mixed = Number.parseInt(
		[...code].map((letter) => letters.indexOf(letter).toString(16)).join(''),
		16,
	)
	mixed ^= mixed >>> 16
	mixed = Math.imul(mixed, UNMIX[1])
	mixed ^= mixed >>> 16
	return Math.imul(mixed, UNMIX[0]) >>> 0
}
/** The house's open threads, then its archived ones, each read once */
let every
const everyThread = () => (every ??= api('GET', '/api/threads?all'))
const openThreads = async () => (await everyThread()).filter((one) => !one.archived)
const archivedThreads = async () => (await everyThread()).filter((one) => one.archived)
/** How much of a code tells it apart from the others, as jj bolds a change id's start */
function uniqueLength(code, codes) {
	for (let length = 1; length < code.length; length++)
		if (codes.filter((other) => other.startsWith(code.slice(0, length))).length === 1) return length
	return code.length
}
const interactive =
	!flags.json && process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY
const color = process.stdout.isTTY && !process.env.NO_COLOR
/** A code with the start that picks it out in bold and the rest dim, on a terminal */
const shownCode = (code, codes) => {
	const length = uniqueLength(code, codes)
	return color
		? `\u001b[1m${code.slice(0, length)}\u001b[22m\u001b[2m${code.slice(length)}\u001b[22m`
		: code
}

/** A thread by its number or the start of its code: among the open threads, else the archived ones. More than one is an
 * error that lists them */
async function threadRef(value, missing) {
	const typed = String(value ?? '').replace(/^#/, '')
	if (/^\d+$/.test(typed)) return threadNumber(typed, missing)
	if (!typed) throw new Error(missing)
	if (!/^[k-z]{1,8}$/.test(typed))
		throw new Error(`${value} is neither a thread's number nor the start of its code`)
	if (typed.length === 8) return idOfCode(typed)
	for (const threads of [openThreads, archivedThreads]) {
		const matches = (await threads()).filter((one) => codeOf(one.id).startsWith(typed))
		if (matches.length === 1) return matches[0].id
		if (matches.length > 1)
			throw new Error(
				`${typed} could be any of ${matches.length} threads: ${matches
					.slice(0, 5)
					.map((one) => `${codeOf(one.id)} (${one.id})`)
					.join(', ')}${matches.length > 5 ? ', …' : ''}`,
			)
	}
	throw withExit(new Error(`No thread's code starts with ${typed}`), 3)
}

/** Each row as a JSON line, its name alone with -q, or as \`line\` writes it */
function list(rows, name, line) {
	for (const row of rows)
		console.log(flags.json ? JSON.stringify(row) : flags.quiet ? name(row) : line(row))
}

/** A runner by its name, or the start of one */
const runnerRef = async (name) =>
	name &&
	unique(
		name,
		(await api('GET', '/api/runners')).map((runner) => runner.name),
		'runners',
	)

/** A time to the minute on this machine's clock, from milliseconds or ISO text */
const localMinute = (at) => {
	const time = new Date(at)
	return minute(new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString())
}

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
				? `${message}. From another machine, set ARBE_OWNER_KEY to the key in the link \`arbe invite\` prints on the house's machine.`
				: message,
		),
		res.status === 404 ? 3 : [401, 403, 421].includes(res.status) ? 4 : 1,
	)
}

/** A --to as the API takes it: a runner, or a model on one, made an agent with --thinking and the folder `dirOf` gives
 * its runner; a bot's name, or one needing neither, as typed */
function agentFor(name, runners, dirOf = (_runner) => undefined) {
	const runner = runners.some((one) => one.name === name)
	if (!name.includes('@') && !runner) {
		if (flags.thinking || flags.dir)
			throw new Error('--thinking and --dir require a model@runner or a runner, not a bot name')
		return name
	}
	const to = runner ? { runner: name } : agentTo(name)
	const dir = dirOf(to.runner)
	if (!flags.thinking && !dir) return name
	return {
		...to,
		...(flags.thinking ? { thinking: flags.thinking } : {}),
		...(dir ? { dir } : {}),
	}
}

function show(entry) {
	if (flags.json) return console.log(JSON.stringify(entry))
	const { id, data } = entry
	console.log(
		`#${id} ${data.author}${data.to ? ` → ${data.to.join(', ')}` : ''}${data.from ? ` (from thread ${data.from})` : ''}\n${data.withdrawn ? `(taken back by ${data.author})` : data.body}\n`,
	)
}

async function nextFrame({ frames, view }) {
	for (;;) {
		const next = await frames.next().catch(disconnected)
		if (next.done) disconnected(new Error('Server disconnected while waiting'))
		const frame = JSON.parse(String(next.value[0]))
		if (frame.view === view) return frame
	}
}

/** A worker can finish and wake its parent in the same frame. Check only after applying it all. */
async function waitUnder(feed, id) {
	const threads = new Map()
	for (;;) {
		const frame = await nextFrame(feed)
		if (frame.reset) threads.clear()
		for (const { key, row } of frame.put) threads.set(key, row)
		for (const key of frame.del) threads.delete(key)
		if (!threads.has(id)) throw withExit(new Error('Open thread not found'), 3)
		const children = Map.groupBy(
			threads.values(),
			(row) => row.parent ?? row.conversation?.parent?.conversationId,
		)
		const branch = new Set([threads.get(id)])
		let busy = false
		for (const row of branch) {
			if (row.busy) {
				busy = true
				break
			}
			for (const child of children.get(row.id) ?? []) branch.add(child)
		}
		if (!busy) return
	}
}

/** Reads `thread/<id>` on the feed until its row reaches `minSeq` with `busy: false`, or `onFrame`, handed the row and the messages each frame brings, says it's done */
async function waitThread(feed, minSeq, onFrame = (_row, _messages) => false) {
	let row = null
	for (;;) {
		const frame = await nextFrame(feed)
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

/** A single `--to nobody` asks no one, even alongside other --to values. */
const recipients = flags.to?.includes('nobody') ? null : flags.to

/** A runner the house doesn't know: exit 3, naming those it does */
async function namingRunners(error) {
	if (error.message.startsWith('No runner named ')) {
		withExit(error, 3)
		const names = (await api('GET', '/api/runners')).map((runner) => runner.name)
		error.message += names.length
			? `. Runners: ${names.join(', ')}`
			: '. No runner has connected yet'
	}
	throw error
}

/** A thread's link. If the house can't give us its address, one we know works here. */
async function threadLink(thread) {
	const house = await api('GET', '/api/link').catch(() => null)
	return `${house?.address ?? new URL(server).origin}/?thread=${thread}`
}

/** What a sent message leaves on stdout: with --json the receipt and nothing more, else the thread's link */
async function sentLine(thread, { entry: message }) {
	const link = await threadLink(thread)
	console.log(
		flags.json ? JSON.stringify({ thread, message, link, address: `${thread}/${message}` }) : link,
	)
}

/** Prints the answers to `sent` as they land, until the thread's agents are idle; the director's pick comes after the
 * message, so waiting shows whomever it asks, or ends once it asks no one */
async function printAnswers(id, sent, feed, { catchUp = false } = {}) {
	const asked = sent.to?.length || sent.direct
	if (!asked && !flags.to)
		console.error('Asked nobody: name a model@runner, a runner or a bot with --to')
	if (!feed || !asked) return
	if (interactive)
		console.error('Waiting for answers. Ctrl+C stops waiting but leaves the work running.')
	let last = sent.entry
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
	// Subscribed after sending, answers may have come already, more than the feed's first frame holds
	if (catchUp) shows((await api('GET', `/api/threads/${id}?after=${last}`)).entries)
	feed.sync(sent.seq)
	await waitThread(feed, sent.seq, (row, messages) => {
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
}

/** `arbe send THREAD MESSAGE`: to a thread that exists, never a new one */
async function send() {
	const [target, ...words] = rest
	const body = words.join(' ')
	const usage = 'arbe send THREAD MESSAGE; arbe new MESSAGE starts a thread'
	if (!target) throw new Error(`send to which thread? ${usage}`)
	if (!body) throw new Error(`send what to ${target}? ${usage}`)
	const startInstead = (error) => {
		if (error.exitCode !== 4) error.message += `. ${usage}`
		throw error
	}
	if (flags.thinking && !flags.to) throw new Error('--thinking needs --to')
	const id = await threadRef(target, 'send to which thread?').catch(startInstead)
	await api('GET', `/api/threads/${id}?last=1`).catch(startInstead)
	const runners = flags.thinking ? await api('GET', '/api/runners') : []
	// Subscribed before sending, so even an immediate answer can't slip between sending and waiting
	await using feed = flags['no-wait'] || flags.json ? null : await subscribe(`thread/${id}`)
	const sent = await api('POST', `/api/threads/${id}/entries`, {
		body,
		...(flags.to ? { to: recipients?.map((name) => agentFor(name, runners)) ?? null } : {}),
		...(flags.steer ? { steer: true } : {}),
		key: crypto.randomUUID(),
	}).catch(namingRunners)
	await sentLine(id, sent)
	if (!flags.json) await printAnswers(id, sent, feed)
}

/** A model without @runner. As in pi, look among a runner's offers first, then its full catalog. */
async function shortModel(name, runners, local) {
	const { model, thinking } = agentTo(`${name}@`)
	const wanted = model?.toLowerCase()
	if (!wanted) throw new Error('Name a model with --to')
	const id = (ref) => ref.slice(ref.indexOf('/') + 1).toLowerCase()
	const exact = (ref) => id(ref) === wanted || ref.toLowerCase() === wanted
	const matches = async (runner) => {
		const find = (refs) => refs.filter((ref) => ref && (exact(ref) || id(ref).includes(wanted)))
		let refs = find([runner.model, ...runner.offers])
		if (!refs.length)
			refs = find(await api('GET', `/api/runners/${encodeURIComponent(runner.name)}/available`))
		return [...new Set(refs)].map((ref) => ({
			to: exactTo({ model: ref, thinking: flags.thinking ?? thinking, runner: runner.name }),
			exact: exact(ref),
			runner,
		}))
	}
	const online = runners.filter((runner) => runner.online)
	const choices = async (here) => {
		const group = online.filter((runner) => local(runner.name) === here)
		const all = (await Promise.all(group.map(matches))).flat()
		const full = all.filter((match) => match.exact)
		return full.length ? full : all
	}
	const here = await choices(true)
	if (here.length === 1) return here[0].to
	const shown = [...here, ...(here.length < 3 ? await choices(false) : [])].slice(0, 3)
	if (!shown.length)
		throw withExit(new Error(`No online runner offers ${model}. See arbe runner ls.`), 3)
	if (!interactive)
		throw withExit(new Error(`Choose with --to: ${shown.map(({ to }) => to).join(', ')}`), 3)
	for (const [index, { to, runner }] of shown.entries()) {
		const where = runner.box ? ' (box)' : local(runner.name) ? '' : ' (remote)'
		console.error(`${index + 1}. ${to}${where}`)
	}
	const lines = createInterface({ input: process.stdin, output: process.stderr })
	lines.setPrompt('Choose a number (Enter to cancel): ')
	lines.prompt()
	try {
		for await (const answer of lines) {
			const choice = shown.find((_, index) => String(index + 1) === answer.trim())
			if (choice) return choice.to
			break
		}
	} finally {
		lines.close()
	}
	throw new Error('No thread started.')
}

/**
 * `arbe new MESSAGE`, also `arbe thread new`. Without --to, a runner on this machine outside a box, so a path can't
 * mean another machine's folder: online first, then the one offering the deepest folder that holds this shell's, on
 * its default model, as `pi` would start there. A runner on this machine works in this shell's folder unless --dir
 * says otherwise; one elsewhere in its own default. Opening @s ask those bots, as in the page.
 */
async function startThread(words) {
	const body = words.join(' ')
	if (!body) throw new Error('arbe new MESSAGE: start with what?')
	const here = process.cwd()
	const runners = await api('GET', '/api/runners')
	const local = (name) =>
		runners.some((one) => one.name === name && one.host === os.hostname() && !one.box)
	const dirOf = (runner) => flags.dir ?? (local(runner) ? here : undefined)
	const agentHere = (name) => agentFor(name, runners, dirOf)
	const to = []
	let offline = ''
	if (flags.to) {
		let bots
		for (const name of recipients ?? []) {
			if (/[@=]/.test(name) || runners.some((runner) => runner.name === name)) {
				to.push(agentHere(name))
				continue
			}
			bots ??= await api('GET', '/api/bots?names').catch((error) => {
				if (error.exitCode === 3) return [] // Bots are off
				throw error
			})
			to.push(agentHere(bots.includes(name) ? name : await shortModel(name, runners, local)))
		}
	} else {
		const inside = (folder) =>
			here === folder || here.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
		const depth = (runner) =>
			Math.max(-1, ...(runner.folders ?? []).filter(inside).map((folder) => folder.length))
		const runner = runners
			.filter((one) => local(one.name))
			.sort((one, other) => other.online - one.online || depth(other) - depth(one))[0]
		if (!runner)
			throw withExit(
				new Error(
					`No runner on this machine (${os.hostname()}) to work in ${here}; start one with \`arbe runner --dir .\`, or name one with --to`,
				),
				3,
			)
		to.push(agentHere(runner.name))
		if (!runner.online) offline = `, once ${runner.name} is online`
	}
	const sent = await api('POST', '/api/threads', {
		title: flags.title ?? defaultTitle(body),
		body,
		to: to.length ? to : null,
		key: crypto.randomUUID(),
	}).catch(namingRunners)
	const id = sent.id
	await sentLine(id, sent)
	if (flags.json) return
	const dirs = [...new Set(to.map((one) => one.dir).filter(Boolean))]
	if (sent.to?.length)
		console.error(
			`${sent.to.join(', ')}${dirs.length ? ` in ${dirs.map((dir) => dir.replace(os.homedir(), '~')).join(', ')}` : ''}${offline}`,
		)
	if (flags['no-wait']) return
	await using feed = await subscribe(`thread/${id}`)
	await printAnswers(id, sent, feed, { catchUp: true })
}

/** The API selects the entries. JSON Lines and the text views print the same rows. */
function readOptions(...names) {
	const query = new URLSearchParams()
	for (const name of ['last', ...names]) if (flags[name] !== undefined) query.set(name, flags[name])
	if (flags.all) query.set('all', '')
	return query
}

async function listThreads() {
	const query = readOptions()
	if (rest.length > 2 || (rest.length === 2 && !flags.under))
		throw new Error('To list threads below one, use arbe thread ls THREAD --under')
	if (flags.under) {
		query.set(
			'under',
			String(await threadRef(rest[1], 'arbe thread ls THREAD --under: which thread?')),
		)
		return list(await api('GET', `/api/threads?${query}`), (row) => row.id, statusLine)
	}
	const shown = await api('GET', `/api/threads?${query}`)
	// A prefix has to be unique even among threads not on this page.
	const codes =
		color && !flags.json && !flags.quiet ? (flags.all ? shown : await everyThread()) : []
	const openCodes = codes.filter((one) => !one.archived).map((one) => codeOf(one.id))
	const everyCode = codes.map((one) => codeOf(one.id))
	const width = Math.max(0, ...shown.map((one) => String(one.id).length))
	list(
		shown.map((one) => ({ code: codeOf(one.id), ...one })),
		(one) => one.id,
		(one) =>
			`${shownCode(one.code, one.archived ? everyCode : openCodes)}  ${String(one.id).padStart(width)}  ${(one.archived ? 'archived' : one.status).padEnd(8)}  ${one.title}${one.agents.length ? '  ' + one.agents.map((agent) => agent.name).join(', ') : ''}`,
	)
}

/** A module's route, saying so when a 404 means the module is off */
const moduleApi = (name, method, route, body) =>
	api(method, route, body).catch((error) => {
		if (error.message !== 'Not found') throw error
		throw new Error(`The ${name} module is off. Turn it on in Settings → Modules.`)
	})

/** `arbe thread new`, `ls`, `read`, `stop`, `archive`, `unarchive`, `rename` and `fork` */
async function thread() {
	const verb = { n: 'new', l: 'ls', list: 'ls' }[rest[0]] ?? rest[0] ?? 'ls'
	if (verb === 'new') return startThread(rest.slice(1))
	if (verb === 'ls') return listThreads()
	if (verb === 'read') return commands.read(rest.slice(1))
	if (verb === 'stop') {
		const id = await threadRef(rest[1], 'arbe thread stop THREAD: which thread?')
		await api('POST', `/api/threads/${id}/stop`)
		return console.log(`thread ${id} stopped`)
	}
	if (verb === 'archive' || verb === 'unarchive') {
		const id = await threadRef(rest[1], `arbe thread ${verb} THREAD: which thread?`)
		const archived = await api('POST', `/api/threads/${id}/archive`, {
			archived: verb === 'archive',
		})
		return console.log(
			flags.json ? JSON.stringify({ id, archived: archived.archived }) : `thread ${id} ${verb}d`,
		)
	}
	if (verb === 'rename') {
		const id = await threadRef(rest[1], 'arbe thread rename THREAD TITLE: which thread?')
		const title = rest.slice(2).join(' ')
		if (!title.trim()) throw new Error('arbe thread rename THREAD TITLE: what should it be called?')
		await api('POST', `/api/threads/${id}/title`, { title })
		return console.log(flags.json ? JSON.stringify({ id, title }) : `thread ${id} is ${title}`)
	}
	if (verb === 'fork') {
		// A message's address forks there; a thread alone forks at its newest entry
		const address = /\D/.test(String(rest[1] ?? '').replace(/^#/, '')) && addressOf(rest[1])
		let id = address?.thread
		if (address && !id) id = (await api('GET', `/api/messages/${address.message}`)).thread
		id ??= await threadRef(rest[1], 'arbe thread fork THREAD or MESSAGE: which one?')
		const at =
			address?.message ?? (await api('GET', `/api/threads/${id}?last=1`)).entries.at(-1)?.id
		if (!at) throw new Error(`Thread ${id} has nothing to fork yet`)
		const fork = await api('POST', `/api/threads/${id}/fork`, {
			at,
			...(flags.title !== undefined && { title: flags.title }),
		})
		const made = { thread: fork.id, from: id, at, link: await threadLink(fork.id) }
		return console.log(flags.json ? JSON.stringify(made) : made.link)
	}
	throw new Error(
		`arbe thread has no command ${rest[0]}: new, ls, read, stop, archive, unarchive, rename or fork. See arbe thread --help.`,
	)
}

/** When a scheduled task runs next, in a few words */
function taskWhen(task) {
	if (task.paused) return 'paused'
	if (task.at === undefined) return 'on an event'
	return localMinute(task.at)
}

/** `arbe schedule ls`, and `cancel`, `pause`, `resume` or `run` by a task's id */
async function schedule() {
	const verb = { l: 'ls', list: 'ls' }[rest[0]] ?? rest[0] ?? 'ls'
	if (verb === 'ls') {
		const id = rest[1] === undefined ? undefined : await threadRef(rest[1], '')
		const tasks = await moduleApi(
			'schedule',
			'GET',
			id === undefined ? '/api/schedule' : `/api/threads/${id}/schedule`,
		)
		const width = Math.max(0, ...tasks.map((task) => String(task.id).length))
		return list(
			tasks,
			(task) => task.id,
			(task) =>
				`${String(task.id).padStart(width)}  ${taskWhen(task).padEnd(16)}  thread ${task.thread}  ${firstLine(task.instructions)}`,
		)
	}
	if (['cancel', 'pause', 'resume', 'run'].includes(verb)) {
		if (!/^\d+$/.test(rest[1] ?? ''))
			throw new Error(`arbe schedule ${verb} TASK: which task? arbe schedule ls shows their ids.`)
		const id = Number(rest[1])
		const answer = await moduleApi('schedule', 'POST', '/api/schedule', { [verb]: id })
		const done = { cancel: 'cancelled', pause: 'paused', resume: 'resumed', run: 'running now' }
		return console.log(flags.json ? JSON.stringify({ id, ...answer }) : `task ${id} ${done[verb]}`)
	}
	throw new Error(
		`arbe schedule has no command ${rest[0]}: ls, cancel, pause, resume or run. See arbe schedule --help.`,
	)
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

/** The message the owner sends a friend: join the machine on Tailscale, then open the invite link; `--share` keeps
 * the Tailscale share link for every invite after. Unreachable, the step that fixes it instead. */
async function inviteNamed(name) {
	const invite = await api('POST', '/api/invites', {
		name,
		...(flags.share !== undefined && { share: flags.share }),
	})
	if (flags.json) return console.log(JSON.stringify(invite))
	const { link, message, fix, serve, share, machine } = invite
	if (!message) {
		console.log(`${unreachable(fix, serve)}\nThen run \`arbe invite ${name}\` again.`)
		return
	}
	console.log(
		`${name} can use every runner in this house, yours included, and their agents run as you there. Send ${name} this:\n\n${message}`,
	)
	if (flags.qr) console.log(`\nOr have ${name} scan their link:\n${qr(link)}`)
	if (fix) console.log(`\n${unreachable(fix, serve)}`)
	if (!share && machine)
		console.log(
			`\nSo they can reach this machine, share it in Tailscale at ${machine}, then add its reusable link once with \`arbe invite ${name} --share <link>\`.`,
		)
}

const commands = {
	new: () => startThread(rest),
	send,
	thread,
	schedule,
	/** `arbe house sql`: the house asked about itself; bin.js keeps the other `house` verbs for cli/house.js */
	async house() {
		const sql = rest.slice(1).join(' ')
		if (!sql.trim())
			throw new Error(
				'arbe house sql "select …": ask what? arbe house sql schema lists the tables.',
			)
		const { columns, rows, more } = await moduleApi(
			'house',
			'GET',
			`/api/house?${new URLSearchParams({ sql })}`,
		)
		if (flags.json)
			for (const row of rows)
				console.log(JSON.stringify(Object.fromEntries(columns.map((name, at) => [name, row[at]]))))
		else {
			const cell = (value) => String(value ?? '').replace(/\s+/g, ' ')
			console.log(columns.join('\t'))
			for (const row of rows) console.log(row.map(cell).join('\t'))
		}
		if (more) console.error('More rows than shown; add a limit or narrow the where.')
	},
	/** Where something was said, in any thread */
	async search() {
		const words = rest.join(' ')
		if (!words.trim()) throw new Error('arbe search WORDS: search for what?')
		const found = await moduleApi(
			'search',
			'GET',
			`/api/search?${new URLSearchParams({ q: words })}`,
		)
		if (!found.length && !flags.json && !flags.quiet)
			return console.log('No messages match all those words.')
		list(
			found,
			(row) => `${row.thread}/${row.message}`,
			(row) =>
				`${row.thread}/${row.message}  ${row.title}${row.archived ? ' (archived)' : ''} · ${row.author}${row.createdAt ? ` · ${localMinute(row.createdAt)}` : ''}\n  ${row.snippet.replace(/\s+/g, ' ').replaceAll('\u0001', '[').replaceAll('\u0002', ']')}`,
		)
	},
	/** Every question an agent left open */
	async inbox() {
		const questions = await moduleApi('inbox', 'GET', '/api/inbox')
		if (!questions.length && !flags.json && !flags.quiet) return console.log('No open questions.')
		const titles = new Map(
			flags.json || flags.quiet ? [] : (await everyThread()).map((one) => [one.id, one.title]),
		)
		list(
			questions,
			(item) => `${item.thread}/${item.question.id}`,
			(item) =>
				`${item.thread}/${item.question.id}  ${titles.get(item.thread) ?? ''} · ${item.question.data.author}\n  ${firstLine(item.question.data.body)}`,
		)
	},
	async read([target] = rest) {
		const address = addressOf(target ?? '')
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
		if (address && (address.thread || !/^#?\d+$/.test(target))) return readMessage()
		const id = await threadRef(target, 'read which thread?')
		const query = readOptions('after', 'before', 'agent', 'query')
		const read = await api('GET', `/api/threads/${id}?${query}`).catch((error) => {
			if (address && error.exitCode === 3) return null
			throw error
		})
		if (!read) return readMessage()
		if (read.earlier && !flags.json) {
			const before = read.entries[0]?.id
			if (
				!Number.isSafeInteger(before) ||
				(flags.server && !/^https?:\/\/[\w.-]+(:\d+)?$/.test(server)) ||
				query.values().some((value) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value))
			) {
				console.log('There are earlier messages.')
			} else {
				query.set('before', before)
				if (flags.server) query.set('server', server)
				else if (process.env.ARBE_HOUSE && !process.env.ARBE_SERVER)
					query.set('house', process.env.ARBE_HOUSE)
				let command = `arbe read ${id}`
				for (const [name, value] of query) {
					const word = /^[\w.:/-]+$/.test(value)
						? value
						: `'${value.replaceAll("'", String.raw`'\''`)}'`
					command += ` --${name}${value.startsWith('-') ? '=' : ' '}${word}`
				}
				console.log(`Earlier messages: ${command}`)
			}
		}
		for (const entry of read.entries) {
			if (read.agent && !flags.json) console.log(workLine(entry))
			else show(entry)
		}
	},
	async steps() {
		const id = await threadRef(rest[0], 'steps needs a thread')
		const query = readOptions('message')
		for (const step of await api('GET', `/api/threads/${id}/steps?${query}`))
			console.log(
				flags.json
					? JSON.stringify(step)
					: `${new Date(step.at).toLocaleTimeString()}  ${step.entry === undefined ? '' : `#${step.entry} `}${step.text}`,
			)
	},
	/** Each event as it lands; the feed's first frame is what it kept from before, which isn't news here */
	async events() {
		if (rest.length > 1) throw new Error('arbe events takes only one thread')
		let scope = ''
		if (rest.length || flags.under) {
			const id = await threadRef(rest[0], 'arbe events THREAD: which thread?')
			if (!id) throw new Error('Invalid thread code')
			scope = `?${flags.under ? 'under' : 'thread'}=${id}`
		}
		await using feed = await subscribe(`events${scope}`)
		let first = true
		for await (const [data] of feed.frames) {
			const frame = JSON.parse(String(data))
			if (frame.view !== feed.view) continue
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
		if (rest.length > 1) throw new Error('arbe wait takes only one thread')
		const id = await threadRef(rest[0], 'wait needs a thread')
		let deadline
		if (flags.for !== undefined) {
			const ms = duration(flags.for, '--for')
			if (ms > 24 * 86_400_000) throw new Error('--for takes at most 24d')
			deadline = setTimeout(() => {
				console.error(`Thread ${id} did not finish within ${flags.for}`)
				process.exit(124)
			}, ms).unref()
		}
		await using feed = await subscribe(flags.under ? 'threads' : `thread/${id}`)
		try {
			if (flags.under) await waitUnder(feed, id)
			else await waitThread(feed, 0)
			// What came after the newest message that asked someone
			const after = flags.after ? Number(flags.after) : await lastAsk(id)
			;(await api('GET', `/api/threads/${id}?after=${after}`)).entries.forEach(show)
		} finally {
			clearTimeout(deadline)
		}
	},
	/**
	 * This terminal's arbe, updated with what installed it, then the house: a release or an install fetches its newest
	 * and restarts into it, a checkout restarts on its code on disk once that changed, and is never pulled
	 */
	async update() {
		const mine = thisCopy()
		const house = await api('GET', '/api/server').catch((error) => {
			if (error.exitCode === 4 || error.message === 'fetch failed') return null
			throw error
		})
		const short = (commit) => commit?.slice(0, 7) ?? 'an unknown commit'
		const lines = []
		let failed = false
		let moved = false

		if (mine.install) {
			const found = await newestOf(mine.install).catch(() => null)
			if (found && (!found.newest || found.newest === mine.commit))
				lines.push(['arbe', short(mine.commit), `the newest from ${mine.install.from}`])
			else {
				const now = await fetchNewest(mine.install).catch((error) => {
					failed = true
					lines.push(['arbe', short(mine.commit), error.message])
					return undefined
				})
				if (now === mine.commit)
					lines.push(['arbe', short(mine.commit), `the newest from ${mine.install.from}`])
				else if (now !== undefined) {
					moved = true
					lines.push([
						'arbe',
						`${short(mine.commit)} → ${short(now)}`,
						`updated with ${mine.install.by}`,
					])
				}
			}
		} else if (mine.release) {
			if (!house?.release) {
				const { fetchRelease, activateRelease } = await import('../server/update.js')
				const tag = activateRelease(root, await fetchRelease(root))
				if (tag) {
					moved = true
					lines.push(['arbe', `${mine.release} → ${tag}`, 'updated'])
				} else lines.push(['arbe', mine.release, 'the newest release'])
			}
		} else if (mine.checkout)
			lines.push(['arbe', short(mine.commit), 'your checkout, as it is on disk'])
		else lines.push(['arbe', short(mine.commit), mine.update])

		// What the house did, or why it didn't, comes after what this arbe did, which already happened
		const houseFailed = (error) => {
			failed = true
			lines.push(['house', errorLine(error)])
		}
		if (!house) lines.push(['house', 'not running', 'arbe server start runs the new code'])
		else if (house.release || house.install) {
			const brief = (version) => (house.release ? version : short(version))
			const running = house.release ?? house.commit
			const came = await restartInto(
				() => api('POST', '/api/update'),
				(now, { staged }) => {
					const up = house.release ? now.release : now.commit
					if (up !== staged)
						throw new Error(`${brief(staged)} didn't come up; back on ${brief(up)}`)
					return up
				},
			).catch(houseFailed)
			if (!came) {
				// houseFailed said why
			} else if (!came.staged)
				lines.push([
					'house',
					brief(running),
					house.release ? 'the newest release' : `the newest from ${house.install.from}`,
				])
			else if (!came.restarts) {
				moved = true
				lines.push([
					'house',
					`${brief(running)} → ${brief(came.staged)}`,
					'stopped; start it again to run it',
				])
			} else {
				moved = true
				lines.push(['house', `${brief(running)} → ${brief(came.up)}`, 'restarted'])
			}
		} else if (!house.stale)
			lines.push(['house', `on your checkout (${short(house.commit)})`, 'nothing new on disk'])
		else {
			const came = await restartInto(
				() => api('POST', '/api/restart'),
				(now) => now.commit,
			).catch(houseFailed)
			if (came) {
				moved = true
				lines.push(['house', `restarted on your checkout (${short(came.up)})`])
			}
		}

		if (!moved && !failed && house) {
			const said = lines.map(
				([what, middle]) => `${what === 'house' ? 'the house' : what} ${middle}`,
			)
			return console.log(`nothing newer: ${said.join(', ')}`)
		}
		const width = Math.max(...lines.map(([, middle, end]) => (end ? middle.length : 0)))
		for (const [what, middle, end] of lines)
			console.log(`${what.padEnd(5)}  ${end ? `${middle.padEnd(width)}   ${end}` : middle}`)
		if (failed) process.exitCode = 1
	},
	/** \`arbe runner ls\`, \`key\`, \`revoke\` and \`rename\`; \`arbe runner\` alone, or with flags, is the runner itself */
	async runner() {
		const verb = { l: 'ls', list: 'ls', rm: 'revoke' }[rest[0]] ?? rest[0]
		if (verb === 'ls') {
			const runners = await api('GET', '/api/runners')
			if (flags.json || flags.quiet) return list(runners, (runner) => runner.name)
			for (const runner of runners) {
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
			return
		}
		if (verb === 'key') {
			const name = rest[1]
			if (!name)
				throw new Error(
					'arbe runner key <name>: name the runner, as threads will address it, like\n  arbe runner key laptop',
				)
			const had =
				!flags.json && (await api('GET', '/api/runners')).find((runner) => runner.name === name)
			const runner = await api('POST', '/api/runners', { name })
			if (flags.json) return console.log(JSON.stringify(runner))
			const { arbe, connect } = runner
			const heading = had
				? `A new key for ${name}${had.online ? ', which is cut off until it runs this' : ''}; the old one stops working.`
				: `A key for ${name}.`
			console.log(
				`${heading} In the folder agents should use, run:\n  ${arbe}\nor, without arbe there:\n  ${connect}`,
			)
			return
		}
		if (verb === 'revoke') {
			const name = await runnerRef(rest[1] ?? '')
			await api('DELETE', `/api/runners/${encodeURIComponent(name)}`)
			return console.log(`${name} revoked`)
		}
		const [, typed, to] = rest
		if (verb !== 'rename' || !typed || !to)
			throw new Error('arbe runner ls, key <name>, revoke <name> or rename <old> <new>')
		const from = await runnerRef(typed)
		await api('POST', `/api/runners/${encodeURIComponent(from)}/rename`, { name: to })
		console.log(`${from} is ${to} now`)
	},
	/** `arbe invite`: the owner's key in a link's fragment, at the address another device opens: the page trades it for
	 * a cookie and drops it. Localhost's below it, or what to run when nothing else reaches the house. `arbe invite NAME`
	 * invites someone, `invite ls` and `invite rm NAME` list and take back invites */
	async invite() {
		if (flags.json && flags.qr)
			throw new Error('Choose either --qr or --json for an invite, not both')
		const verb = { l: 'ls', list: 'ls', rm: 'remove' }[rest[0]] ?? rest[0]
		if (verb === 'ls') {
			const { invites } = await api('GET', '/api/invites')
			return list(
				invites,
				(invite) => invite.name,
				(invite) => `${invite.name}  invited ${minute(invite.at)}`,
			)
		}
		if (verb === 'remove') {
			const { invites } = rest[1] ? await api('GET', '/api/invites') : { invites: [] }
			const name = unique(
				rest[1] ?? '',
				invites.map((invite) => invite.name),
				'invites',
			)
			await api('DELETE', `/api/invites/${encodeURIComponent(name)}`)
			return console.log(`${name}'s invite is taken back`)
		}
		if (verb) return inviteNamed(verb)
		if (!ownerKey) throw new Error('No owner key here: run this on the house’s machine')
		const invite = await api('POST', '/api/link')
		if (flags.json) return console.log(JSON.stringify(invite))
		const { link, local, fix, serve } = invite
		console.log(link)
		if (flags.qr) console.log(qr(link))
		if (fix) console.log(unreachable(fix, serve))
		else if (local !== link) console.log(`On this machine: ${local}`)
	},
	async checkouts() {
		if (rest[0] !== 'prune') throw new Error('arbe checkouts prune [--dry-run]')
		const result = await api('POST', '/api/checkouts', {
			prune: true,
			dryRun: flags['dry-run'] === true,
		})
		if (flags.json) return console.log(JSON.stringify(result))
		const { removed, discarded, kept, counts } = result
		const name = (one) => one.path.split('/').at(-1)
		for (const one of kept) console.log(`kept ${name(one)}: ${one.why}`)
		const verb = flags['dry-run'] ? 'would remove' : 'removed'
		for (const one of removed) console.log(`${verb} ${name(one)}`)
		const drops = flags['dry-run'] ? 'would discard' : 'discarded'
		const count = (n, one) => n && `${n} ${one}${n === 1 ? '' : 's'}`
		for (const one of discarded)
			console.log(
				`${drops} ${name(one)}: ${[count(one.dirty, 'uncommitted file'), count(one.unpushed, 'unpushed commit')].filter(Boolean).join(', ')}${one.commit ? `, last at ${one.commit}` : ''}`,
			)
		console.log(
			`${counts.removed} ${verb}, ${counts.discarded} ${drops}, ${counts.kept} kept${flags['dry-run'] ? ' (an estimate: a file touched since jj last looked counts as changed)' : ''}`,
		)
	},
	async backup() {
		if (!rest[0]) throw new Error('back up into which folder?')
		const backup = await api('POST', '/api/backup', {
			folder: path.resolve(rest[0]),
		})
		if (flags.json) return console.log(JSON.stringify(backup))
		const { files, ms } = backup
		for (const { file, bytes } of files) console.log(`wrote ${file} (${size(bytes)})`)
		console.log(`in ${(ms / 1000).toFixed(1)} s`)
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
		if (!session)
			return list(
				await sessions(),
				(found) => found.id,
				(found) =>
					`${found.id}  ${minute(found.modified)}  ${found.messageCount} messages  ${found.name ?? found.firstMessage.slice(0, 60)}`,
			)
		const { id } = await api('POST', '/api/pi-sessions', {
			runner,
			session,
			...(flags.dir ? { dir: flags.dir } : {}),
			...(flags.title ? { title: flags.title } : {}),
		})
		console.log(flags.json ? JSON.stringify({ thread: id }) : `thread ${id}`)
	},
}

if (flags.help || command === 'help') {
	console.log(helpFor(command === 'help' ? rest : [command, ...rest]))
	process.exit(0)
}
/** Commands that became another's verb, so an old habit or an agent's old notes find the new name */
const moved = {
	runners: 'runner ls',
	key: 'runner key',
	revoke: 'runner revoke',
	threads: 'thread ls',
}
if (Object.hasOwn(moved, command)) {
	console.error(`arbe ${command} is arbe ${moved[command]} now`)
	process.exit(1)
}
if (!Object.hasOwn(commands, command)) {
	const mine = thisCopy()
	console.error(
		`This arbe, ${versionOf(mine)}, ${mine.what}, has no command \`${command}\`. See arbe --help.`,
	)
	process.exit(1)
}
if (flags.json) {
	const words = commandOf([command, ...rest])
	if (
		['thread stop', 'runner revoke', 'runner rename', 'invite remove', 'update'].includes(words)
	) {
		console.error(`arbe ${words} takes no --json`)
		process.exit(1)
	}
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
