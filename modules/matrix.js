// Mention arbe's Matrix bot in any room you invite it to, and a bot in your house answers there. A mention from an
// allowed person asks the default bot, or the bot it names first (`@arbe Trevor …`), in a new thread. Replies in that
// Matrix thread continue it, and what the arbe thread answers goes back to the room, the first answer with a link to
// the thread. Every message posts once, even across restarts, and answers go out in order; a fork sends nothing.
//
// Setting it up, in Settings → Matrix: the bot's account (`@name:server`, made on any homeserver), its password or an
// access token, and the Matrix accounts allowed to invite and ask it. The password is used once, to sign in, and never
// kept. The bot joins rooms those people invite it to, and ignores everyone else's invites. It can't read rooms with
// end-to-end encryption, and says so when invited to one.
import { createHash } from 'node:crypto'
import { defineDoc, defineExtension, defineTask } from '@earendil-works/pi-durable'
import { authorLine, errorLine, finished, background } from '../lib/util.js'
import { defaultTitle } from '../client/title.js'

/** The bot a plain mention asks, unless Settings picks another */
const DEFAULT_BOT = 'Arbe'
/** The most of an answer one Matrix message carries */
const LONGEST = 30000
/** How long the bridge remembers a Matrix thread nothing was said or answered in */
const KEPT = 30 * 24 * 60 * 60 * 1000

// `threads` keys each bridged Matrix thread by its room and root event (`at`): its arbe thread, the room's id, `name`
// and the bot's `server` (where matrix.to finds the room), the link its first answer carries, and when it was last `used`; `events` the bot's own messages, by room and event, by the Matrix thread they're in, so a plain reply
// to one continues it; `asked` the Matrix thread each arbe message from Matrix came from, so what answers it goes back
// there; `last` each room's newest send; `account` the bot's, user and homeserver, all of it belongs to.
const emptyBridge = () => ({
	account: '',
	since: '',
	threads: {},
	events: {},
	asked: {},
	last: {},
	salt: '',
})
const MatrixBridge = defineDoc({
	kind: 'arbe.matrix.bridge',
	version: 4,
	scope: 'session',
	checkpointWhen: () => true,
	initial: emptyBridge,
	// Version 2 didn't say when a Matrix thread was used, each counting from the upgrade; version 3 didn't say the
	// bot's server, which is the account's
	migrate: (/** @type {any} */ bridge, /** @type {number} */ from) => ({
		...bridge,
		threads: Object.fromEntries(
			Object.entries(bridge.threads).map(([key, bridged]) => [
				key,
				{
					...bridged,
					...(from < 3 ? { used: Date.now() } : {}),
					server: serverOf((bridge.account ?? '').split(' ')[0]),
				},
			]),
		),
	}),
})
/** A bridged Matrix thread by its key, unless it went unused for `KEPT` and is as good as forgotten */
const bridgedAt = (bridge, key) => {
	const bridged = bridge.threads[key]
	return bridged && Date.now() - bridged.used <= KEPT ? bridged : undefined
}
/**
 * Forgets the Matrix threads unused for `KEPT`, with the bot's messages in them and the arbe messages they asked. A
 * reply there afterwards reaches the house only if it mentions the bot, as a new thread; an answer to what one asked
 * stays in arbe. Neither says anything in the room.
 */
function forgetOld(bridge) {
	for (const key of Object.keys(bridge.threads))
		if (!bridgedAt(bridge, key)) delete bridge.threads[key]
	for (const [event, root] of Object.entries(bridge.events))
		if (!bridge.threads[at(event.split(' ')[0], root)]) delete bridge.events[event]
	for (const [entry, key] of Object.entries(bridge.asked))
		if (!bridge.threads[key]) delete bridge.asked[entry]
}
/** A no that asking again won't change */
const refused = (error) => error.status >= 400 && error.status < 500 && error.status !== 429
/** Anyone in a room can write */
const clean = (text) =>
	text
		// oxlint-disable-next-line no-control-regex -- strip ANSI terminal escapes
		.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
		// oxlint-disable-next-line no-control-regex -- strip invisible control characters
		.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '')
const MATRIX_ID = /^@[^:\s]+:[^\s,]+$/
/** The server part of a Matrix ID, `@name:server` */
const serverOf = (id) => id.slice(id.indexOf(':') + 1)
/** A Matrix event, room-scoped: an event id alone is anyone's to claim from another room */
const at = (room, event) => `${room} ${event}`
const roomPath = (room) => `/v3/rooms/${encodeURIComponent(room)}`
/** A send that no retry can deliver */
const undeliverable = (message) => Object.assign(new Error(message), { status: 409 })
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)

/**
 * How a message mentions the bot: `anywhere`, its whole address, never the start of a longer one; `opening` a message,
 * that address or its name or display name, where `@bot` and `bot: hi` mention it but `@bottle` and
 * `@bot:elsewhere` don't.
 */
function mentionsOf(me, display) {
	const address = String.raw`${escaped(me)}(?![\w.:-])`
	const names = [me.split(':')[0].slice(1), display]
		.filter(Boolean)
		.sort((a, b) => b.length - a.length)
		.map(escaped)
		.join('|')
	return {
		anywhere: new RegExp(String.raw`(?<![\w@])${address}`),
		opening: new RegExp(String.raw`^\s*(?:${address}|@?(?:${names})(?![\w.-]|:\S))[:,]?\s*`, 'i'),
	}
}

async function call(base, token, method, route, body, signal) {
	const res = await fetch(`${base}/_matrix/client${route}`, {
		method,
		signal: signal ?? AbortSignal.timeout(30000),
		headers: {
			...(token ? { authorization: `Bearer ${token}` } : {}),
			'content-type': 'application/json',
		},
		body: body && JSON.stringify(body),
	})
	if (!res.ok) {
		const text = await res.text()
		let parsed = {}
		try {
			parsed = JSON.parse(text)
		} catch {}
		throw Object.assign(
			new Error(
				`Matrix ${method} ${route.split('?')[0]}: ${res.status} ${parsed.error ?? text.slice(0, 200)}`,
			),
			{ status: res.status, retryAfter: parsed.retry_after_ms },
		)
	}
	return res.json()
}

/** The client API's base URL: the one given, else where the account's server says it lives, else that server itself */
async function homeserverOf(given, user) {
	const named = given || user.split(':').slice(1).join(':')
	const url = /^https?:\/\//.test(named) ? named : `https://${named}`
	if (given) return url.replace(/\/+$/, '')
	const known = await fetch(`${url}/.well-known/matrix/client`, {
		signal: AbortSignal.timeout(10000),
	})
		.then((res) => (res.ok ? res.json() : null))
		.catch(() => null)
	return String(known?.['m.homeserver']?.base_url ?? url).replace(/\/+$/, '')
}

/**
 * Settings → Matrix, as saved: what changed, merged onto arbe.json's `matrix`, and with a new password or token, a
 * sign-in. Only the token it signs in with is kept.
 */
export async function configure(/** @type {any} */ given, /** @type {any} */ saved = {}) {
	if (typeof given !== 'object' || given === null) throw new Error('matrix takes settings')
	/** @type {any} */
	const next = { ...saved }
	const text = (value) => (typeof value === 'string' ? value.trim() : '')
	if (given.user !== undefined) {
		const user = text(given.user)
		if (user && !MATRIX_ID.test(user))
			throw new Error("Write the bot's account as @name:server, like @arbe:matrix.org")
		next.user = user
	}
	if (given.homeserver !== undefined) next.homeserver = text(given.homeserver)
	if (given.bot !== undefined) next.bot = text(given.bot)
	if (given.users !== undefined) {
		const users = (Array.isArray(given.users) ? given.users : String(given.users).split(/[\s,]+/))
			.map(text)
			.filter(Boolean)
		const wrong = users.find((user) => !MATRIX_ID.test(user))
		if (wrong) throw new Error(`${wrong} isn't a Matrix account: write it as @name:server`)
		next.users = [...new Set(users)]
	}
	const password = text(given.password)
	// Another account's server is found again from its address
	if (given.user !== undefined && next.user !== saved.user && given.homeserver === undefined)
		delete next.homeserver
	const moved =
		(given.user !== undefined && next.user !== saved.user) ||
		(given.homeserver !== undefined && next.homeserver !== saved.homeserver)
	if (moved && next.user && !password)
		throw new Error("Enter the bot's password to sign it in to its new account")
	if (password) {
		if (!next.user) throw new Error("Enter the bot's account first, like @arbe:matrix.org")
		const base = await homeserverOf(next.homeserver, next.user)
		// What was given may be an access token already; a password isn't one
		const own = await call(base, password, 'GET', '/v3/account/whoami').catch(() => null)
		if (own && own.user_id !== next.user)
			throw new Error(`That token is ${own.user_id}'s, not ${next.user}'s`)
		const signedIn = own
			? { token: password, ours: false }
			: await call(base, '', 'POST', '/v3/login', {
					type: 'm.login.password',
					identifier: { type: 'm.id.user', user: next.user },
					password,
					initial_device_display_name: 'arbe',
				}).then(
					(answer) => ({ token: answer.access_token, ours: true }),
					(error) => {
						// Nothing answered where the account's address points: the one case for Homeserver
						if (!error.status && !next.homeserver)
							throw new Error(
								`Couldn't find the homeserver for ${next.user}; enter it under Homeserver`,
							)
						throw new Error(`${base} didn't sign ${next.user} in: ${errorLine(error)}`)
					},
				)
		// The device arbe signed in before is let go; a token someone pasted stays theirs
		if (saved.token && saved.ours && saved.token !== signedIn.token)
			await call(saved.homeserver || base, saved.token, 'POST', '/v3/logout', {}).catch(() => {})
		Object.assign(next, { homeserver: base, ...signedIn })
	} else if (moved || (given.user !== undefined && !next.user)) {
		delete next.token
		delete next.ours
	}
	for (const key of ['user', 'homeserver', 'bot']) if (!next[key]) delete next[key]
	if (!next.users?.length) delete next.users
	return next
}

export function server(core) {
	const config = core.config.matrix ?? {}
	const { homeserver: home, token, user } = config
	const users = new Set(config.users ?? [])
	const chosen = config.bot || DEFAULT_BOT
	/** How the bot stands, for Settings: who it's signed in as, or why it isn't */
	const status = {
		me: '',
		error: token ? '' : 'Not signed in',
		/** The rooms it's in, by id: their names */
		rooms: /** @type {Record<string, string>} */ ({}),
		/** The arbe threads mentions started, newest last */
		threads: /** @type {number[]} */ ([]),
	}
	/** Settings shows the status as it changes */
	const setStatus = (change) => {
		Object.assign(status, change)
		core.feed.touch('server')
	}
	const settings = {
		user: user ?? '',
		users: [...users].join(', '),
		bot: chosen,
		signedIn: Boolean(token),
		get me() {
			return status.me
		},
		get error() {
			return status.error
		},
		get rooms() {
			return Object.values(status.rooms)
		},
		get threads() {
			return status.threads.slice(-5).reverse()
		},
	}

	const request = (method, route, body, signal) => call(home, token, method, route, body, signal)
	const encrypted = (room) =>
		request('GET', `${roomPath(room)}/state/m.room.encryption/`).then(
			() => true,
			(error) => {
				if (error.status === 404) return false
				throw error
			},
		)
	/** The account the bot is signed in to, on its homeserver: what sync state belongs to */
	const account = `${user} ${home}`
	/** The sign-in a send went out under: Matrix drops a repeated send only within one, so a send is retried only by it */
	const credential = token
		? createHash('sha256').update(`${account} ${token}`).digest('hex').slice(0, 16)
		: ''

	const MatrixSend = defineTask({
		name: 'arbe.matrix.send',
		version: 1,
		initial:
			/** @returns {{ phase: 'wait', wait?: number } | { phase: 'send', wait?: number }} */
			({ after }) => ({ phase: after ? 'wait' : 'send' }),
		phases: {
			wait: ({ input: { after } }, rt, ctx) =>
				rt.commit(
					() => ({
						status: 'waiting',
						checkpoint: { phase: 'send' },
						on: [after],
						policy: 'allSettled',
					}),
					ctx,
				),
			/** One try; a failure that may pass sleeps in Pi, twice as long each time up to a minute, and tries again */
			async send(
				{ input: { room, root, reply, credential: from, txn, body, entry }, state: { checkpoint } },
				rt,
				ctx,
			) {
				const content = {
					msgtype: 'm.text',
					body: body.slice(0, LONGEST),
					...(root
						? {
								// A root that's itself in another thread can only be replied to
								'm.relates_to': reply
									? { 'm.in_reply_to': { event_id: root } }
									: {
											rel_type: 'm.thread',
											event_id: root,
											is_falling_back: true,
											'm.in_reply_to': { event_id: root },
										},
							}
						: {}),
				}
				const wait = checkpoint.wait ?? 1000
				let sent
				try {
					// Queued under another sign-in, or for a room that has turned on encryption since: not sent
					if (from !== credential) throw undeliverable('the Matrix bot signed in again since')
					if (await encrypted(room))
						throw undeliverable('the room turned on encryption, so arbe can’t write there')
					sent = await request(
						'PUT',
						`${roomPath(room)}/send/m.room.message/${txn}`,
						content,
						AbortSignal.any([rt.signal, AbortSignal.timeout(60000)]),
					)
				} catch (error) {
					if (rt.signal.aborted) return
					console.error('matrix send:', error)
					if (refused(error))
						return rt.commit(async (tx) => {
							await core.send(tx, rt.conversationId, {
								author: 'matrix',
								body: `Could not deliver to Matrix room ${room}: ${errorLine(error)}`,
								re: [entry],
								error: true,
							})
							return {
								status: 'terminal',
								outcome: { status: 'failed', error: { message: errorLine(error) } },
							}
						}, ctx)
					return rt.sleepUntil(
						Date.now() + (error.retryAfter ?? wait),
						{ phase: 'send', wait: Math.min(wait * 2, 60000) },
						ctx,
					)
				}
				await rt.commit(async (tx) => {
					const bridge = await tx.doc(MatrixBridge)
					// A reply to it continues the thread only while the bridge still holds it
					if (
						root &&
						sent?.event_id &&
						bridge.threads[at(room, root)]?.thread === rt.conversationId
					)
						bridge.events[at(room, sent.event_id)] = root
					return finished()
				}, ctx)
			},
		},
		abort: (task, rt, ctx) => rt.commit(() => finished('aborted'), ctx),
	})

	/** An answer, or a failure, to messages that came from Matrix goes back to the Matrix threads they came from */
	async function posted(tx, threadId, { id, data }) {
		if (!data.answer && (!data.error || data.author === 'matrix')) return
		const bridge = await tx.doc(MatrixBridge)
		// Until this sign-in has taken the bridge over, what it holds is another account's
		if (bridge.account !== account) return
		const answers = (data.re ?? []).map((asked) => bridge.asked[asked])
		// An answer to someone in arbe, or to two Matrix threads at once, is more than one room's to read, so it stays in arbe
		if (!answers.length || !answers.every(Boolean) || new Set(answers).size > 1) return
		const bridged = bridgedAt(bridge, answers[0])
		if (bridged?.thread !== threadId) return
		const { room, root, reply, link } = bridged
		delete bridged.link
		bridged.used = Date.now()
		bridge.salt ||= crypto.randomUUID()
		bridge.last[room] = await tx.createTask(
			MatrixSend,
			{
				room,
				root,
				...(reply ? { reply } : {}),
				txn: `arbe-${bridge.salt}-${threadId}-${id}-${root}`,
				entry: id,
				credential,
				body: link ? `${data.body.slice(0, LONGEST - link.length - 2)}\n\n${link}` : data.body,
				after: bridge.last[room],
			},
			background(threadId),
		)
	}

	/** The bot's own Matrix ID and how a message mentions it, once it's signed in */
	let me, mention
	const readBridge = () =>
		core.commit(async (tx) => JSON.parse(JSON.stringify(await tx.doc(MatrixBridge))))

	/**
	 * A message someone else wrote: its own `root` if it starts a Matrix thread, else the root of the thread it's in
	 * or replies to; whether it mentions the bot, and its words without that mention.
	 */
	function messageOf(room, event) {
		const content = event.content ?? {}
		const relation = content['m.relates_to']
		if (
			event.type !== 'm.room.message' ||
			event.sender === me ||
			typeof content.body !== 'string' ||
			relation?.rel_type === 'm.replace'
		)
			return null
		// A reply quotes what it answers in `> ` lines first, which aren't what it says
		const body = clean(content.body.replace(/^(?:>.*\n)+\n?/, ''))
		const listed = content['m.mentions']?.user_ids
		// Its name opening the message, its whole address anywhere, or a client's pill, which lists it
		const mentions =
			mention.opening.test(body) ||
			mention.anywhere.test(body) ||
			(Array.isArray(listed) && listed.includes(me))
		const id = (value) => (typeof value === 'string' ? value : undefined)
		return {
			id: event.event_id,
			room,
			author: authorLine(event.sender),
			sender: event.sender,
			body: mentions ? body.replace(mention.opening, '').trim() : body,
			mentions,
			root: (relation?.rel_type === 'm.thread' && id(relation.event_id)) || event.event_id,
			replyTo: id(relation?.['m.in_reply_to']?.event_id),
		}
	}

	/**
	 * The messages a sync brought, a room's gap since the last one fetched; a room that turned on encryption is left
	 */
	async function readBatch(batch, since) {
		const messages = []
		for (const [room, { timeline = {} }] of Object.entries(batch.rooms?.join ?? {})) {
			const events = [...(timeline.events ?? [])]
			for (let from = timeline.limited && timeline.prev_batch; from;) {
				const page = await request(
					'GET',
					`${roomPath(room)}/messages?dir=b&limit=100&from=${encodeURIComponent(from)}&to=${encodeURIComponent(since)}`,
				)
				events.unshift(...page.chunk.reverse())
				from = page.chunk.length && page.end
			}
			if (events.some((event) => /^m\.room\.encrypt/.test(event.type))) {
				await leaveEncrypted(room)
				continue
			}
			for (const event of events) {
				try {
					const message = messageOf(room, event)
					if (message) messages.push(message)
				} catch (error) {
					// One odd event from someone's client never holds up the room
					console.error(`matrix: skipped ${event?.event_id}: ${error.message}`)
				}
			}
		}
		return messages
	}

	async function leaveEncrypted(room) {
		await request('PUT', `${roomPath(room)}/send/m.room.message/arbe-encrypted`, {
			msgtype: 'm.notice',
			body: "I can't read rooms with end-to-end encryption, so I'm leaving. Invite me to one without it.",
		}).catch(() => {})
		await request('POST', `${roomPath(room)}/leave`, {})
	}

	/** Invites from allowed people are taken, in rooms the bot can read; everyone else's are left alone */
	async function answerInvites(batch) {
		for (const [room, { invite_state: { events = [] } = {} }] of Object.entries(
			batch.rooms?.invite ?? {},
		)) {
			const invite = events.find(
				(event) => event.type === 'm.room.member' && event.state_key === me,
			)
			if (!invite || !users.has(invite.sender)) continue
			await request('POST', `/v3/join/${encodeURIComponent(room)}`, {})
			// What the invite showed of the room may leave its encryption out; the room itself doesn't
			if (await encrypted(room)) await leaveEncrypted(room)
		}
	}

	/** The message that opened a Matrix thread, if the bot may read it */
	const rootMessage = ({ room, root }) =>
		request('GET', `${roomPath(room)}/event/${encodeURIComponent(root)}`).then(
			(event) => messageOf(room, event),
			(error) => {
				if (refused(error)) return null
				throw error
			},
		)

	const roomName = (room) =>
		request('GET', `${roomPath(room)}/state/m.room.name/`).then(
			(answer) => answer.name || room,
			() => room,
		)

	/** The bot a message names first, `Trevor …` or `@Trevor …`, and its words after the name */
	async function botNamed(body) {
		const [, first, rest] = /^@?([\w.-]+)[:,]?(?:\s+([\s\S]*))?$/.exec(body) ?? []
		const bot =
			first && (await core.botNames()).find((name) => name.toLowerCase() === first.toLowerCase())
		return bot ? { bot, body: rest ?? '' } : { body }
	}

	async function relay(message) {
		const { id, room, root, replyTo, author, sender, mentions } = message
		// Only the people Settings lists reach the house at all, not even as context
		if (!users.has(sender)) return
		const bridge = await readBridge()
		const key = [root, replyTo && bridge.events[at(room, replyTo)], replyTo]
			.map((event) => event && at(room, event))
			.find((key) => key && bridgedAt(bridge, key))
		if (!key && !mentions) return
		const { bot, body } = mentions ? await botNamed(message.body) : { body: message.body }
		if (!body.trim()) return
		// The house's address as a phone on the tailnet opens it, when it has one
		const house = key ? null : await core.houseAddress()
		const ask = async () => {
			if (bot) return [await core.whom(undefined, bot)]
			const last = key ? await core.lastAsked(bridge.threads[key].thread) : []
			if (last.length) return last
			if (!(await core.botAgent(chosen)))
				throw new Error(
					`There's no bot named ${chosen} in this house; pick one in Settings → Matrix`,
				)
			return [await core.whom(undefined, chosen)]
		}
		const asked = await ask()
		// A Matrix thread this room doesn't hold is no thread to answer in: the message starts its own
		const opened = !key && root !== id && (await rootMessage(message))
		const start = opened ? root : id
		const first = opened && users.has(opened.sender) && opened
		const fresh = !key && { name: await roomName(room) }
		await core.once(`matrix ${id}`, 'matrix', async (tx) => {
			const bridge = await tx.doc(MatrixBridge)
			let thread = key && bridge.threads[key].thread
			if (fresh) {
				thread = await core.startThread(tx, defaultTitle(first ? first.body : body), null)
				if (first) await core.send(tx, thread, { author: first.author, body: first.body })
				bridge.threads[at(room, start)] = {
					thread,
					room,
					name: fresh.name,
					server: serverOf(user),
					root: start,
					...(start === id && root !== id ? { reply: true } : {}),
					...(house ? { link: `${house}/?thread=${thread}` } : {}),
				}
			}
			bridge.threads[key || at(room, start)].used = Date.now()
			const { entry } = await core.send(tx, thread, { author, body, to: asked }, { steer: true })
			// What answers it goes back to this Matrix thread
			bridge.asked[entry] = key || at(room, start)
			if (fresh) core.afterCommit(tx, () => setStatus({ threads: [...status.threads, thread] }))
			return thread
		})
	}

	/** The rooms it joined and left in a sync, so Settings shows where an invite took it */
	async function roomsIn(batch) {
		const rooms = { ...status.rooms }
		for (const room of Object.keys(batch.rooms?.join ?? {})) rooms[room] ??= await roomName(room)
		for (const room of Object.keys(batch.rooms?.leave ?? {})) delete rooms[room]
		if (JSON.stringify(rooms) !== JSON.stringify(status.rooms)) setStatus({ rooms })
	}

	async function retry(what, fn) {
		for (;;) {
			try {
				return await fn()
			} catch (error) {
				console.error(`matrix ${what}: ${error.message}`)
				if (error.status === 401) {
					setStatus({ error: 'Matrix signed the bot out: enter its password again' })
					throw error
				}
				setStatus({ error: `Can't reach ${home}: ${errorLine(error)}` })
				await new Promise((resolve) => setTimeout(resolve, 5000))
			}
		}
	}

	async function sync() {
		me = (await retry('whoami', () => request('GET', '/v3/account/whoami'))).user_id
		// Another account's place in the sync, rooms and threads aren't this one's
		const saved = await core.commit(async (tx) => {
			const bridge = await tx.doc(MatrixBridge)
			if (bridge.account !== account)
				Object.assign(bridge, { account, since: '', threads: {}, events: {}, asked: {} })
			return {
				threads: [...new Set(Object.values(bridge.threads).map((bridged) => bridged.thread))],
				since: bridge.since,
			}
		})
		const { joined_rooms: joined = [] } = await retry('rooms', () =>
			request('GET', '/v3/joined_rooms'),
		)
		const rooms = {}
		for (const room of joined) rooms[room] = await roomName(room)
		// Threads bridged before their room's name was kept learn it now
		await core.commit(async (tx) => {
			for (const bridged of Object.values((await tx.doc(MatrixBridge)).threads))
				// A name that failed to load comes back as the room's id; the next start asks again
				if (!bridged.name && rooms[bridged.room] && rooms[bridged.room] !== bridged.room)
					bridged.name = rooms[bridged.room]
		})
		setStatus({
			me,
			rooms,
			threads: saved.threads,
			error: users.size ? '' : 'No one may ask it yet',
		})
		const display = await request('GET', `/v3/profile/${encodeURIComponent(me)}/displayname`).then(
			(answer) => answer.displayname,
			() => '',
		)
		mention = mentionsOf(me, display)
		let { since } = saved
		const filter = encodeURIComponent(
			JSON.stringify({
				presence: { types: [] },
				account_data: { types: [] },
				room: {
					timeline: { types: ['m.room.message', 'm.room.encrypted', 'm.room.encryption'] },
					state: { types: [] },
					ephemeral: { types: [] },
				},
			}),
		)
		for (;;)
			since = await retry('sync', async () => {
				const batch = await request(
					'GET',
					`/v3/sync?timeout=30000&filter=${filter}${since ? `&since=${encodeURIComponent(since)}` : ''}`,
					undefined,
					AbortSignal.timeout(40000),
				)
				await answerInvites(batch)
				await roomsIn(batch)
				const messages = since ? await readBatch(batch, since) : []
				for (const message of messages) {
					try {
						await relay(message)
					} catch (error) {
						// Matrix failing for now is tried again; anything else is said in the room once
						if (error.status && !refused(error)) throw error
						console.error(`matrix: ${error.message}`)
						await request(
							'PUT',
							`${roomPath(message.room)}/send/m.room.message/arbe-error-${encodeURIComponent(message.id)}`,
							{ msgtype: 'm.notice', body: errorLine(error) },
						).catch(() => {})
					}
				}
				if (!since || messages.length)
					await core.commit(async (tx) => {
						const bridge = await tx.doc(MatrixBridge)
						bridge.since = batch.next_batch
						forgetOld(bridge)
					})
				return batch.next_batch
			})
	}
	if (token && home) sync().catch(() => {})

	/** The Matrix rooms a thread talks to: each one's id, name and the bot's server */
	const roomsOf = async (thread) => {
		const rooms = new Map()
		for (const { thread: of, room, name, server } of Object.values(
			(await core.snapshot(MatrixBridge))?.threads ?? {},
		))
			if (of === thread) rooms.set(room, { room, name: name ?? room, server })
		return [...rooms.values()]
	}

	/** An agent in a thread a Matrix thread talks to knows it, and that the Matrix IDs writing are people in that room */
	const section = {
		key: 'matrix',
		render: async (input) => {
			const home = await core.home(input.conversationId)
			if (!home) return undefined
			const rooms = await roomsOf(home.thread)
			if (!rooms.length) return undefined
			return `This thread is a conversation in the Matrix room ${rooms.map(({ name }) => `"${name}"`).join(' and ')}: messages from a Matrix ID, like ${[...users][0] ?? '@name:server'}, are that person writing there, and your answers to them are posted back to the room as plain text.`
		},
	}

	return {
		extension: defineExtension({ name: 'arbe.matrix', tasks: [MatrixSend], sections: [section] }),
		posted,
		settings,
		/** GET /api/threads/:id/matrix: the rooms its answers go to, so the thread can say so */
		serve: async (thread) => {
			if (thread === undefined) throw Object.assign(new Error('Ask for a thread'), { status: 404 })
			return { rooms: await roomsOf(Number(thread)) }
		},
	}
}
