/**
 * Gives agents `send`, to ask another thread or answer one, and `threads`, to read any thread or any agent's work (experimental).
 * A `send` call does everything in one commit, with a receipt keyed by its task id, so a replay finds it.
 */
import { num, obj, opt, str, union } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { messageText } from '../runner/protocol.js'
import { AGENT, exactTo, writtenTo, said, mentioned } from '../lib/util.js'
import { defaultTitle } from '../client/title.js'
import { TITLE_RULES } from './auto-title.js'
import { addressOf } from '../client/address.js'
import { statusLine } from './thread-status/lines.js'

// The receipt namespace stays put so a replay still finds a completed send.
const sendReceipt = 'post'

export const on = true

/** A long message's page, in characters */
const PAGE = 16 * 1024

export function server(core) {
	const { agentOf, home } = core
	/** Numbers and digit strings are ids; other strings are exact titles. */
	async function resolveThread(thread) {
		if (typeof thread !== 'string') return thread
		if (/^\d+$/.test(thread)) return Number(thread)
		const rows = (await Promise.all([core.threadList(), core.threadList(undefined, true)])).flat()
		const matches = rows.filter((row) => row.title === thread)
		if (matches.length !== 1)
			throw new Error(
				matches.length
					? `Several threads have title ${JSON.stringify(thread)}: ${matches.map((row) => row.id).join(', ')}`
					: `No thread has title ${JSON.stringify(thread)}`,
			)
		return matches[0].id
	}
	/** Which of `messages`, questions from `thread`, thread `by` answered there: an answer comes after its question, so it reads back only that far */
	const answered = async (thread, by, messages, since = undefined) =>
		new Set(
			messages.length
				? (
						await core.messages(thread, {
							since:
								since ??
								messages.reduce(
									(first, message) =>
										message.data.createdAt < first ? message.data.createdAt : first,
									messages[0].data.createdAt,
								) ??
								'',
							matches: (entry) => entry.data.from === by,
						})
					).flatMap((entry) => entry.data.re ?? [])
				: [],
		)

	/**
	 * A thread answers the thread that started it on its own; anywhere else, an agent answers with `send`.
	 * A new thread's omitted or blank title is the first 60 characters of the trimmed body, or "An image" for an empty one, as in the client and CLI;
	 * it stays with auto-title off. With it on, that one and any title breaking its rules are redone as the thread starts.
	 */
	const send = defineTool({
		name: 'send',
		description:
			'Ask an agent. Do not use `send` for requests to restart or update the house, or change its settings. Those are for the owner, not another agent. ' +
			'Leave out `thread` to start a child thread that holds only what you write; a bot starting one for other bots is in it and speaks there as itself. ' +
			'Give a `thread` to ask whoever is there, with all they know there: with no `to`, whom it last asked, or its own agent if that was you. Sending to a thread that asked you something answers it. ' +
			"If you ask a thread you didn't start, its agent chooses whether to send you a reply. " +
			"A bot sending to a thread it's in speaks there as itself, and replies stay there. " +
			'Put `![](path)` in the body to attach a picture from your runner, as in an answer. The receiving agent sees the picture too. ' +
			'People see messages sent with `send` folded; anything a person must know or do, say in your own answer.',
		parameters: obj({
			thread: opt(
				union([num(), str()], {
					description:
						"The thread's id or exact title, never your own; a title several threads share fails and lists their ids. Leave out to start a new one.",
				}),
			),
			title: opt(
				str({
					description: core.modulesOn?.includes('auto-title')
						? `The new thread's title, to find it in a list weeks later: ${TITLE_RULES}. Optional; one that breaks these is redone for you`
						: "The new thread's title; optional, defaults to the first 60 characters of the body",
				}),
			),
			body: str(),
			to: opt(
				str({
					description:
						"Who answers: a bot's name; 12 for thread 12's agent and 12/ada for a bot there, either also picking the thread; " +
						'model@runner, where model is anything `pi --model` takes (provider/model:thinking@runner), or a runner alone for its default model, which starts or switches the thread\'s agent and keeps its conversation; or "nobody". ' +
						"Leave out for whom the thread last asked or its director's pick; a new thread needs it, or a bot @mentioned in the body.",
				}),
			),
			...(core.modulesOn?.includes('checkouts')
				? {
						checkout: opt(
							str({
								description:
									'"own" starts a new thread\'s agent in its own checkout of the repo it works in, so its edits stay apart from yours; "main", the default, works in the folder itself',
							}),
						),
					}
				: {}),
		}),
		replay: 'safe',
		execute: async (args, api, context) => {
			const saved = await core.receipt(`${sendReceipt} ${api.taskId}`, sendReceipt)
			if (saved) return saved.result
			const signal = context.abortSignal
			const { thread: from, key, name } = await home(api.conversationId)
			const thread =
				(await resolveThread(args.thread)) ??
				(Number(args.to?.match(/^(\d+)(?:\/|$)/)?.[1]) || undefined)
			if (thread === from)
				throw new Error(
					'That is your own thread: answer here, or leave out `thread` to ask someone in a new one',
				)
			const fresh = thread === undefined
			if (/^\$\s/.test(args.body))
				throw new Error('Run commands with your own bash tool, not with send')
			if (!fresh) await core.conversation(thread)
			const row = fresh ? undefined : await core.thread(thread)
			const { words, images, routing } = await core.shown(api.conversationId, args.body, signal)
			/** A new thread says who should answer, by `to` or by @mentioning bots */
			const asks =
				fresh && args.to === undefined
					? mentioned(routing, await core.botNames()).filter((bot) => bot !== name)
					: []
			if (fresh && args.to === undefined && !asks.length)
				throw new Error(
					'Say who should answer: a bot by name, or model@runner (e.g. provider/model:level@runner).',
				)
			// A model id several providers offer is asked of this agent's own provider, so the bill stays where it is
			const prefer = (await agentOf(api.conversationId, key))?.model?.split('/')[0]
			const ask = (bots) =>
				Promise.all([...new Set(bots)].map((bot) => core.whom(undefined, bot, signal)))
			/** A bot that's in the thread speaks there as itself, like a person in the room: no question from home, no answer back */
			const member = key !== AGENT && Boolean(row?.agents[key]) && !row.agents[key].visiting
			/**
			 * A bot that starts a thread for two or more other bots, named by `to` or @mention, is in it from the first
			 * message, as someone opening a group chat; a side question to one bot, a model or itself still asks from home.
			 */
			const bots = fresh && key !== AGENT ? await core.botNames() : []
			const botNamed = (text) =>
				bots.find(
					(bot) => bot.toLowerCase() === text.replace(/^@/, '').replace(/\.+$/, '').toLowerCase(),
				)
			const named = [
				...(args.to !== undefined ? [botNamed(args.to)] : []),
				...mentioned(routing, bots),
			].filter((bot) => bot && bot !== name)
			const opening = new Set(named).size > 1 && (args.to === undefined || botNamed(args.to))
			const opener = opening ? await core.botAgent(name) : undefined
			// What that thread asked here and wasn't answered yet, none of it older than the thread
			const questions =
				fresh || member
					? []
					: await core.messages(from, {
							since: row.createdAt,
							matches: (entry) => entry.data.from === thread && !entry.data.re,
						})
			const done = await answered(thread, from, questions)
			const asked = questions.findLast((entry) => !done.has(entry.id))
			const askerKey = asked && (await core.writerKey(row, asked.data))
			const asker = askerKey && (await agentOf(row.agents[askerKey].conversation, askerKey))
			/** An answer goes back to its asker; any other message to a thread asks the bots it @mentions there, or with no `to`, whom the director picks */
			const {
				to,
				picked,
				direct,
				visitors = [],
			} = opening
				? { to: await ask(named) }
				: await core.recipients(
						thread,
						{ author: name, body: routing },
						{
							director: member || (!fresh && !asked),
							explicit: asks.length
								? () => ask(asks)
								: args.to === undefined
									? undefined
									: async () =>
											args.to === 'nobody'
												? []
												: [await core.whom(thread, args.to, signal, prefer)],
							fallback: async () => {
								if (asker) return [asker]
								const last = (await core.lastAsked(thread)).filter(Boolean)
								const others =
									key === AGENT ? last : last.filter((agent) => String(agent.home) !== key)
								// Last asked there yourself, from outside, you mean whoever works there: its own agent
								if (others.length || !last.length || member || !row.agents[AGENT]) return others
								return [await agentOf(row.agents[AGENT].conversation, AGENT)].filter(Boolean)
							},
						},
					)
			/** Only a thread you started answers you on its own */
			const child = fresh || row.parent === from
			const placing = await checkout(args.checkout, fresh, to, api.conversationId, key, signal)
			const content = { body: words, ...(images ? { images } : {}) }
			const title = fresh ? args.title?.trim() || defaultTitle(words) : ''
			/** The messages this turn answers, on the new thread's `created` step, so a task its turns serve never runs on it */
			const held = fresh ? await core.heldNow(api.conversationId) : []
			return core.once(`${sendReceipt} ${api.taskId}`, sendReceipt, async (tx) => {
				signal?.throwIfAborted()
				const id = thread ?? (await core.startThread(tx, title, from, null, { held }))
				const before = new Set(Object.keys((await core.threadIn(tx, id)).agents))
				if (placing) to[placing.at] = await placing.place(tx, id, title)
				if (fresh)
					await core.agentTitled?.(
						tx,
						id,
						title,
						args.title?.trim() || undefined,
						api.conversationId,
					)
				await core.send(
					tx,
					id,
					{
						author: name,
						...content,
						// It speaks there as its agent in that thread, else as itself here
						conversation: member ? row.agents[key].conversation : api.conversationId,
						...(to.length ? { to } : {}),
						...(member || opening ? {} : { from }),
						...(asked ? { re: [asked.id] } : {}),
						...(picked ? { picked } : {}),
					},
					// Like a person's Enter, a message joins the run its agent is in, as answers coming back do
					{ empty: fresh, steer: true, direct, member, opener },
				)
				await core.seat(tx, id, before, visitors)
				// An answer was said here too: its own thread shows it, and its agent never reads it back
				if (asked)
					await core.send(tx, from, {
						author: name,
						...content,
						re: [asked.id],
						conversation: api.conversationId,
					})
				const who = direct ? 'whom the director picks' : to.map(exactTo).join(', ') || 'nobody'
				const text =
					member || opening
						? `${member ? 'Said in' : 'Started'} thread ${id}, where you're a member${to.length ? `, for ${to.map(exactTo).join(', ')}` : ''}. Replies stay there, with your run in that thread; read it when you need them.`
						: asked
							? `Answered thread ${id}'s question, for ${who}.`
							: `Sent to thread ${id} for ${who}.${!to.length && !direct ? '' : child ? ' The answer will come to you here on its own; carry on, or end your turn with no text: any text you end with is sent.' : ' Its agent chooses whether to send you a reply.'}`
				return { output: [{ type: 'text', text }], details: { thread: id } }
			})
		},
	})

	/** A new thread's agent in a checkout of its own: on the asker's runner, of the folder the asker works in unless `to` names one */
	async function checkout(asked, fresh, to, asker, key, signal) {
		if (asked === undefined || asked === 'main') return undefined
		if (asked !== 'own') throw new Error('checkout is "own" or "main"')
		const at = to.findIndex((one) => !one.name)
		if (!fresh || at < 0)
			throw new Error(
				"A checkout of its own is for a new thread's agent: send with to model@runner",
			)
		const mine = await agentOf(asker, key)
		const agent =
			!to[at].dir && mine?.runner === to[at].runner && mine.dir
				? { ...to[at], dir: mine.dir }
				: to[at]
		return { at, place: await core.ownCheckout(agent, signal) }
	}

	const threadStatus = core.modulesOn.includes('thread-status')
	const threads = defineTool({
		name: 'threads',
		description:
			"Read a thread's latest entries, or those containing `query`, or list every thread by leaving out both. " +
			"With `agent`, read that agent's own work there instead: what it was handed, its tool calls and what they printed, word for word. " +
			'With `message`, read one message whole. A message is `#141700` in these lines and `141238/141700` (thread/message) in an address.',
		parameters: obj({
			...(threadStatus && {
				under: opt(
					num({
						description:
							'List the open threads below this thread (children and deeper), one line each with why they are waiting, working, or done. Use on its own.',
					}),
				),
			}),
			thread: opt(
				union([num(), str()], {
					description:
						"The thread's id or exact title; with `query` or `agent`, your own by default.",
				}),
			),
			agent: opt(
				str({
					description:
						"An agent in that thread: a bot by its name, the thread's agent as model@runner or `agent`, any unique part of either, or thread/name",
				}),
			),
			message: opt(
				union([num(), str()], {
					description:
						"A message's address: thread/message like 141238/141700, the message's number alone, or a link to it",
				}),
			),
			at: opt(
				num({ description: "With `message`, the character a long one's next page starts at" }),
			),
			last: opt(num({ description: 'How many entries, 20 by default' })),
			query: opt(str({ description: 'Only entries containing this text, ignoring case' })),
		}),
		replay: 'safe',
		execute: async (input, api) => {
			const args = /** @type {any} */ (input)
			if (threadStatus && args.under !== undefined) {
				if (Object.keys(args).some((key) => key !== 'under'))
					throw new Error('Use under on its own')
				const text =
					(await core.threadStatusList(args.under)).map(statusLine).join('\n') ||
					'No open threads below it.'
				return { output: [{ type: 'text', text }] }
			}
			if (args.message !== undefined) {
				const parsed = addressOf(String(args.message))
				if (!parsed) throw new Error(`${args.message} is no message address`)
				const thread =
					parsed.thread ??
					(args.thread === undefined ? undefined : await resolveThread(args.thread))
				const address =
					thread === undefined ? String(parsed.message) : `${thread}/${parsed.message}`
				return { output: [{ type: 'text', text: await opened(address, args.at ?? 0) }] }
			}
			const { thread: mine, name } = await home(api.conversationId)
			const thread = await resolveThread(args.thread)
			if (args.agent !== undefined) {
				const [, at, agent = args.agent] = args.agent.match(/^(\d+)\/(.+)$/) ?? []
				const text = await work(Number(at) || thread || mine, { ...args, agent })
				return { output: [{ type: 'text', text }] }
			}
			const query = args.query?.toLowerCase()
			const listing = args.thread === undefined && args.query === undefined
			const lines = listing
				? (await core.threadList(name)).map((row) =>
						[
							`#${row.id} ${row.title}`,
							row.parent && `child of #${row.parent}`,
							row.agents.map((agent) => agent.name).join(' '),
							row.status,
							row.id === mine && '(yours)',
						]
							.filter(Boolean)
							.join(', '),
					)
				: await Promise.all(
						(
							await core.messages(thread ?? mine, {
								last: args.last ?? 20,
								matches: query ? (entry) => said(entry).toLowerCase().includes(query) : undefined,
							})
						).map(
							async ({ id, data: message }) =>
								`#${id} ${message.author}${message.from ? ` from thread ${message.from}` : ''}${message.to ? ` to ${(await core.toNames(message.to)).join(', ')}` : ''}: ${message.body.slice(0, 2000)}`,
						),
					)
			const text =
				lines.join('\n') ||
				(listing
					? 'No threads to list.'
					: query
						? 'No entry contains it.'
						: 'No messages in this thread yet.')
			return { output: [{ type: 'text', text }] }
		},
	})

	/** One message whole, a long one a page at a time from character `at` */
	async function opened(address, at) {
		const { thread, title, entry } = await core.messageAt(address)
		const { data: message } = entry
		const to = message.to ? ` to ${(await core.toNames(message.to)).join(', ')}` : ''
		const head = `#${entry.id} in thread ${thread} "${title}", ${message.author}${message.from ? ` from thread ${message.from}` : ''}${to}, ${message.createdAt}:`
		if (message.withdrawn) return `${head}\n(taken back by ${message.author})`
		const body = message.body ?? ''
		if (!Number.isInteger(at) || at < 0 || (at && at >= body.length))
			throw new Error(`Message ${entry.id} has ${body.length} characters; no page at ${at}`)
		const end = Math.min(body.length, at + PAGE)
		return `${head}\n${body.slice(at, end)}${end < body.length ? `\n\n[characters ${at} to ${end} of ${body.length}: threads({message: "${thread}/${entry.id}", at: ${end}}) goes on]` : ''}`
	}

	async function work(threadId, { agent, query, last = 20 }) {
		const { agents } = await core.thread(threadId)
		/** The thread's agent goes by its key and by the model it runs as now */
		const candidates = await Promise.all(
			Object.entries(agents).map(async ([key, { conversation }]) => {
				const one = await agentOf(conversation, key)
				return [one ? writtenTo(one) : key, key, conversation]
			}),
		)
		const exact = candidates.filter(([name, key]) => name === agent || key === agent)
		const found = exact.length ? exact : candidates.filter(([name]) => name.includes(agent))
		if (found.length !== 1)
			throw new Error(
				`${found.length ? 'Several' : 'No'} agents in thread ${threadId} match ${agent}: ${(found.length ? found : candidates).map(([name]) => name).join(', ') || 'none'}`,
			)
		const [[shownName, , conversation]] = found
		const lines = []
		// Its newest work first, read back only as far as `last` lines that match
		for (let cursor; lines.length < last;) {
			const page = await core.commit((tx) =>
				tx.scanEntries({ conversationId: conversation, order: 'descending' }, 100, cursor),
			)
			const own = []
			for (const { id, model = [] } of page.items.toReversed())
				for (const message of model) {
					if (message.role === 'user') own.push(`#${id} handed: ${messageText(message)}`)
					if (message.role === 'toolResult')
						own.push(
							`#${id} ${message.toolName}${message.isError ? ' failed' : ''}: ${messageText(message)}`,
						)
					if (message.role === 'assistant')
						for (const part of message.content) {
							if (part.type === 'text' && part.text) own.push(`#${id} said: ${part.text}`)
							if (part.type === 'toolCall')
								own.push(`#${id} called ${part.name} ${JSON.stringify(part.arguments)}`)
						}
				}
			lines.unshift(
				...own.filter((line) => !query || line.toLowerCase().includes(query.toLowerCase())),
			)
			if (!(cursor = page.next)) break
		}
		const shown = lines
			.slice(-last)
			.map((line) =>
				line.length > 4000
					? `${line.slice(0, 4000)}… (${line.length - 4000} more characters; narrow it with query)`
					: line,
			)
		return (
			shown.join('\n') ||
			(query ? 'Nothing in its work contains it.' : `${shownName} has done nothing here yet.`)
		)
	}

	const section = {
		key: 'talk',
		tag: false,
		render: () =>
			[
				"Answers to messages you send with `send` wake you, even mid-turn: while you wait, end your turn with no text, or with a line saying whom you asked when a person is waiting on you; don't sleep, poll or read the thread to check. Call work done only once you've seen it done, and send a correction to the thread already doing the work, not to a new one.",
				'Write @"its exact title" to link to a thread by name. For a thread whose title isn’t unique, use [words](/?thread=12). Link to a specific message with [words](/?thread=12&message=34).',
			].join('\n'),
	}

	/**
	 * What `agent`, the conversation that answered as `name` in thread `answeredIn`, says back to the threads that sent a message
	 * there; with `since`, a message answered before then is answered again, as work it set going finished
	 */
	async function reply(messages, answeredIn, agent, name, body, images, since = undefined) {
		const replies = []
		for (const from of new Set(messages.map((message) => message.data.from))) {
			const theirs = messages.filter((message) => message.data.from === from)
			const done = await answered(from, answeredIn, theirs, since)
			const mine = theirs.filter((message) => !done.has(message.id))
			if (!mine.length) continue
			const row = await core.thread(from)
			const keys = await Promise.all(mine.map((message) => core.writerKey(row, message.data)))
			const askers = (
				await Promise.all(
					[...new Set(keys.filter(Boolean))].map((key) =>
						agentOf(row.agents[key].conversation, key),
					),
				)
			).filter(Boolean)
			replies.push({
				thread: from,
				data: {
					author: name,
					conversation: agent,
					body: body.slice(0, 8000),
					...(images ? { images } : {}),
					...(askers.length ? { to: askers } : {}),
					from: answeredIn,
					re: mine.map((message) => message.id),
				},
			})
		}
		return replies
	}

	return {
		extension: defineExtension({
			name: 'arbe.talk',
			tools: [send, threads],
			sections: [section],
		}),
		reply,
	}
}
