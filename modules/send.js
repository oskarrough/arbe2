/**
 * Agents `send` requests and answers, `stop` work they requested and read `threads`.
 * A `send` call does everything in one commit, with a receipt keyed by its task id, so a replay finds it.
 */
import {
	arr,
	bool,
	lit,
	nullable,
	num,
	obj,
	opt,
	str,
	union,
	unknown,
} from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { workLine } from '../lib/agent-work.js'
import { AGENT, agentKeyFor, exactTo } from '../client/to.js'
import { mentioned, pictureAddress } from '../lib/messages.js'
import { defaultTitle } from '../client/title.js'
import { TITLE_RULES } from './auto-title.js'
import { addressOf } from '../client/address.js'
import { statusLine } from './thread-status/lines.js'

// The receipt namespace stays put so a replay still finds a completed send.
const sendReceipt = 'post'

export const on = true

const MESSAGE_PAGE = 16 * 1024

// The HTTP views have extra fields for the page. Describe the data scripts read without dropping those fields.
const entrySchema = obj(
	{
		id: num(),
		kind: str(),
		data: obj(
			{
				author: str(),
				body: str(),
				createdAt: opt(str()),
				from: opt(num()),
				to: opt(arr(str())),
				re: opt(arr(num())),
				withdrawn: opt(bool()),
			},
			{ open: true },
		),
	},
	{ open: true },
)
const rowFields = {
	id: num(),
	title: str(),
	parent: opt(nullable(num())),
	archived: bool(),
	status: str(),
	busy: bool(),
	latest: num(),
	agents: arr(obj({ name: str() }, { open: true })),
}
const reads = union([
	arr(obj(rowFields, { open: true })),
	arr(
		obj({
			id: num(),
			title: str(),
			unread: obj({
				answers: arr(
					obj({ id: num(), author: str(), createdAt: opt(str()), opening: str(), failed: bool() }),
				),
				more: num(),
				toPerson: bool(),
			}),
		}),
	),
	arr(obj({ id: num(), title: str(), reason: obj({ kind: str() }, { open: true }) })),
	obj(
		{ ...rowFields, people: arr(str()), earlier: opt(bool()), entries: arr(entrySchema) },
		{ open: true },
	),
	obj({ thread: num(), title: str(), entry: entrySchema }),
	obj({ type: lit('image'), mimeType: str(), data: str() }),
	obj({
		thread: num(),
		agent: str(),
		entries: arr(
			obj({
				id: num(),
				kind: str(),
				role: str(),
				text: opt(str()),
				tool: opt(str()),
				arguments: opt(unknown()),
				isError: opt(bool()),
			}),
		),
	}),
	arr(
		obj(
			{
				id: num(),
				thread: num(),
				entry: opt(num()),
				run: opt(num()),
				at: num(),
				kind: str(),
				text: str(),
			},
			{ open: true },
		),
	),
])

export function server(core) {
	const { agentOf, home } = core
	/** Numbers and digit strings are ids; other strings are exact titles. */
	async function resolveThread(thread) {
		if (typeof thread !== 'string') return thread
		if (/^\d+$/.test(thread)) return Number(thread)
		const rows = await core.readThreads(undefined, { all: true })
		const matches = rows.filter((row) => row.title === thread)
		if (matches.length !== 1)
			throw new Error(
				matches.length
					? `Several threads have title ${JSON.stringify(thread)}: ${matches.map((row) => row.id).join(', ')}`
					: `No thread has title ${JSON.stringify(thread)}`,
			)
		return matches[0].id
	}
	// An answer comes after its question, so read back only as far as the oldest question.
	async function answeredQuestions(thread, by, questions, since = undefined) {
		if (!questions.length) return new Set()
		const answers = await core.messages(thread, {
			since:
				since ??
				questions.reduce(
					(oldest, { data }) => (data.createdAt < oldest ? data.createdAt : oldest),
					questions[0].data.createdAt,
				) ??
				'',
			matches: (entry) => entry.data.from === by,
		})
		return new Set(answers.flatMap(({ data }) => data.re ?? []))
	}

	const send = defineTool({
		name: 'send',
		description:
			'Ask an agent. Do not use `send` for requests to restart or update the house, or change its settings. Those are for the owner, not another agent. ' +
			'Leave out `thread` to start a child thread that holds only what you write. Ask one bot by name in `to` and its reply comes back to you. A bot starting a thread for several other bots joins it. ' +
			'Give a `thread` to ask whoever is there, with all they know there: with no `to`, whom it last asked, or its own agent if that was you. Sending to a thread that asked you something counts as your answer. Don’t send progress: it can take the place of your final answer. ' +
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
						'When choosing a model, keep the version requested. Otherwise use `runners({model})` to pick the newest available version, not one from an earlier job. ' +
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
			const requestId = `${sendReceipt} ${api.taskId}`
			const saved = await core.receipt(requestId, sendReceipt)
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
			const botNames =
				fresh && (args.to === undefined || key !== AGENT) ? await core.botNames() : []
			const mentionedBots = mentioned(routing, botNames).filter((bot) => bot !== name)
			const asks = fresh && args.to === undefined ? mentionedBots : []
			if (fresh && args.to === undefined && !asks.length)
				throw new Error(
					'Say who should answer: a bot by name, or model@runner (e.g. provider/model:level@runner).',
				)
			// A model id several providers offer is asked of this agent's own provider, so the bill stays where it is
			const mine = await agentOf(api.conversationId, key)
			const prefer = mine?.model?.split('/')[0]
			const askBots = (bots) =>
				Promise.all(Array.from(bots, (bot) => core.resolveIn(undefined, bot, signal)))
			const memberAgent = key !== AGENT && row?.agents[key]
			const member = Boolean(memberAgent && !memberAgent.visiting && !memberAgent.removed)
			// A bot opening a group chat joins it. A side question to one bot or a model asks from home.
			const namedTo = args.to?.replace(/^@/, '').replace(/\.+$/, '').toLowerCase()
			const namedBot = botNames.find((bot) => bot.toLowerCase() === namedTo)
			const openingBots = new Set([namedBot, ...mentionedBots].filter((bot) => bot && bot !== name))
			const opening =
				fresh && key !== AGENT && openingBots.size > 1 && (args.to === undefined || namedBot)
			const opener = opening ? await core.botAgent(name) : undefined
			// Once the latest request is answered, earlier posts don't become open requests again.
			const questions =
				fresh || member
					? []
					: await core.messages(from, {
							since: row.createdAt,
							last: 1,
							matches: (entry) => entry.data.from === thread && !entry.data.re,
						})
			const done = await answeredQuestions(thread, from, questions)
			const asked = questions.find((entry) => !done.has(entry.id))
			const askerKey = asked && (await core.writerKey(row, asked.data))
			const asker = askerKey && (await agentOf(row.agents[askerKey].conversation, askerKey))
			/** An answer goes back to its asker; any other message to a thread asks the bots it @mentions there, or with no `to`, whom the director picks */
			const {
				to,
				picked,
				direct,
				visitors = [],
			} = opening
				? { to: await askBots(openingBots) }
				: await core.recipients(
						thread,
						{ author: name, body: routing },
						{
							director: member || (!fresh && !asked),
							explicit: asks.length
								? () => askBots(asks)
								: args.to === undefined
									? undefined
									: async () =>
											args.to === 'nobody'
												? []
												: [await core.resolveIn(thread, args.to, signal, prefer)],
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
			if (args.to && to.some((one) => row?.agents[one.home]?.removed))
				throw new Error(`That bot was removed from thread ${thread}. Ask in a separate thread.`)
			const blocked = await core.checkModelAccess(to, { person: false, reply: Boolean(asked) })
			if (blocked) throw new Error(blocked.reason)
			const child = fresh || row.parent === from
			const placing = await checkoutOf(args.checkout, fresh, to, mine, signal)
			const content = { body: words, ...(images ? { images } : {}) }
			const givenTitle = fresh ? args.title?.trim() || undefined : undefined
			const title = fresh ? givenTitle || defaultTitle(words) : ''
			// A task can be set alongside this send. Neither the post nor a thread it starts should wake it.
			const held = await core.heldNow(api.conversationId)
			const origin = { held, callId: api.callId }
			const limits = await core.limitsOut(to)
			return core.once(requestId, sendReceipt, async (tx) => {
				signal?.throwIfAborted()
				const id = thread ?? (await core.startThread(tx, title, from, null, { held }))
				const before = new Set(Object.keys((await core.threadIn(tx, id)).agents))
				if (placing) to[placing.at] = await placing.place(tx, id, title)
				if (fresh) await core.agentTitled?.(tx, id, title, givenTitle, api.conversationId)
				const sent = await core.send(
					tx,
					id,
					{
						author: name,
						...content,
						// It speaks there as its agent in that thread, else as itself here
						conversation: member ? memberAgent.conversation : api.conversationId,
						...(to.length ? { to } : {}),
						...(member || opening ? {} : { from }),
						...(asked ? { re: [asked.id] } : {}),
						...(picked ? { picked } : {}),
					},
					// Like a person's Enter, a message joins the run its agent is in, as answers coming back do
					{ empty: fresh, steer: true, direct, member, opener, origin },
				)
				await core.seat(tx, id, before, visitors)
				// An answer was said here too: its own thread shows it, and its agent never reads it back
				if (asked)
					await core.send(
						tx,
						from,
						{
							author: name,
							...content,
							re: [asked.id],
							conversation: api.conversationId,
						},
						{ origin },
					)
				const names = to.map(exactTo).join(', ')
				const run =
					!asked && !member && !opening && to.length === 1 && sent.to.length
						? (await core.threadIn(tx, id)).agents[agentKeyFor(to[0])]?.admission?.deliver
						: undefined
				const who = direct ? 'whom the director picks' : names || 'nobody'
				const text =
					member || opening
						? `${member ? 'Said in' : 'Started'} thread ${id}, where you're a member${to.length ? `, for ${names}` : ''}. Replies stay there, with your run in that thread; read it when you need them.`
						: asked
							? `Answered thread ${id}'s question, for ${who}. Your answer is already in both threads. Don’t repeat or announce it. If you’re done, end with no text.`
							: `Sent to thread ${id} for ${who}${run ? ` (run ${run})` : ''}.${!to.length && !direct ? '' : child ? ' A reply wakes you here. Carry on, or end your turn with no text while you wait.' : ' Its agent chooses whether to send you a reply.'}`
				return {
					output: [{ type: 'text', text: limits ? `${text} ${limits}` : text }],
					details: { thread: id, ...(run ? { run } : {}) },
				}
			})
		},
	})

	/** A new agent on the asker's runner starts in the same folder unless `to` names one. */
	async function checkoutOf(checkout, fresh, to, mine, signal) {
		const at = fresh ? to.findIndex((one) => !one.name) : -1
		const target = to[at]
		if (target && !target.dir && mine?.dir && mine.runner === target.runner) target.dir = mine.dir
		if (checkout === undefined || checkout === 'main') return undefined
		if (checkout !== 'own') throw new Error('checkout is "own" or "main"')
		if (!target)
			throw new Error(
				"A checkout of its own is for a new thread's agent: send with to model@runner",
			)
		return { at, place: await core.ownCheckout(target, signal) }
	}

	const stop = defineTool({
		name: 'stop',
		description:
			'Interrupt work you asked another thread to do with `send`, including your follow-ups. Refuses if anyone else’s work is mixed in. Read where it stopped with `threads({thread, agent: "agent"})` (or the bot’s name) before asking again with `send`.',
		parameters: obj({
			run: num({
				description:
					'Your latest run number from `send` or `threads({thread, steps: true})`, not the thread number',
			}),
		}),
		execute: async ({ run }, api, context) => {
			if (!Number.isSafeInteger(run) || run < 1) throw new Error('Give the run number')
			const { name } = await home(api.conversationId)
			const thread = await core.stopRun(
				run,
				{ author: name, conversation: api.conversationId },
				context,
			)
			return { output: [{ type: 'text', text: `Stopped run ${run} in thread ${thread}.` }] }
		},
	})

	const threadStatus = core.modulesOn.includes('thread-status')
	const threads = defineTool({
		name: 'threads',
		description:
			"Read a thread's latest entries, or those containing `query`, or list open threads by leaving out both. " +
			"With `agent`, read that agent's own work there instead: what it was handed, its tool calls and what they printed, word for word. " +
			'With `message`, read one message whole. With `steps`, follow what happened in a thread or to one message. A message is `#141700` in these lines and `141238/141700` (thread/message) in an address.',
		parameters: obj({
			unread: opt(
				lit('owner', {
					description:
						"List open threads with answers or failures the house owner hasn't read, newest first. Doesn't mark them read. Use alone or with last or all.",
				}),
			),
			...(threadStatus && {
				under: opt(
					num({
						description:
							'List the status of each open thread below this one (children and deeper), one per line. Answered (`done` in Code Mode) means the agent replied, not that the work is finished. Use last for more or all for every open descendant.',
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
			picture: opt(
				num({
					description:
						'With `message`, open one attached picture, numbered from 1. In Code Mode, show it with image(await tools.threads({message, picture: 1})).',
				}),
			),
			at: opt(
				num({ description: "With `message`, the character a long one's next page starts at" }),
			),
			steps: opt(
				bool({
					description:
						'What happened in the thread, step by step; message limits it to one message',
				}),
			),
			last: opt(num({ description: 'Newest matching entries, threads or steps, 20 by default' })),
			all: opt(
				bool({ description: 'All matches; a plain thread list includes archived threads too' }),
			),
			before: opt(num({ description: 'Entries before this id' })),
			after: opt(num({ description: 'All entries after this id unless limited by last' })),
			query: opt(str({ description: 'Only entries containing this text, ignoring case' })),
		}),
		structuredOutputSchema: reads,
		replay: 'safe',
		execute: async (input, api) => {
			const args = /** @type {any} */ (input)
			if (args.unread !== undefined) {
				const { last, all } = args
				if (
					Object.keys(args).some((key) => !['unread', 'last', 'all'].includes(key)) ||
					(all && last !== undefined)
				)
					throw new Error('Use unread alone or with last or all')
				if (last !== undefined && (!Number.isSafeInteger(last) || last < 1))
					throw new Error('last needs a positive integer')
				const rows = (await core.threadList(core.owner))
					.filter((row) => row.unread)
					.sort((left, right) => right.unread.answers[0].id - left.unread.answers[0].id)
					.slice(0, all ? undefined : (last ?? 20))
					.map(({ id, title, unread }) => ({ id, title, unread }))
				const lines = []
				for (const { id, title, unread } of rows) {
					lines.push(`#${id} ${title}`)
					for (const answer of unread.answers)
						lines.push(
							`  #${answer.id} ${answer.author}${answer.failed ? ' failed' : ''}: ${answer.opening}`,
						)
					if (unread.more) lines.push(`  ${unread.more} more`)
				}
				return result(rows, lines.join('\n') || 'No unread answers or failures for the owner.')
			}
			const { thread: mine, name } = await home(api.conversationId)
			const address = args.message === undefined ? undefined : addressOf(String(args.message))
			if (args.message !== undefined && !address)
				throw new Error(`${args.message} is no message address`)
			const [, prefix, agent = args.agent] = args.agent?.match(/^(\d+)\/(.+)$/) ?? []
			const thread = address?.thread ?? (prefix ? Number(prefix) : await resolveThread(args.thread))
			if (args.picture !== undefined && (!address || args.steps || args.at !== undefined))
				throw new Error('Use picture with just message and optionally thread')
			if (address && !args.steps) {
				if (
					Object.keys(args).some(
						(key) => !['message', 'thread', 'at', 'steps', 'picture'].includes(key),
					)
				)
					throw new Error('Read one message with just message, thread and at or picture')
				const at = thread === undefined ? String(address.message) : `${thread}/${address.message}`
				if (args.picture !== undefined) {
					const { entry } = await core.messageEntry(at)
					const pictures = entry.data.images ?? []
					const number = args.picture
					if (!Number.isInteger(number) || number < 1 || number > pictures.length)
						throw new Error(`Message ${at} has ${pictures.length} pictures; no picture ${number}`)
					const image = { ...pictures[number - 1] }
					return { output: [image], structuredOutput: image }
				}
				const value = await core.messageAt(at, name)
				return result(value, openMessage(value, args.at ?? 0))
			}
			if (args.at !== undefined) throw new Error('Use at to read one long message')
			const id = thread ?? (agent !== undefined || args.query !== undefined ? mine : undefined)
			const value = await core.readThreads(name, {
				...args,
				thread: id,
				agent,
				message: address?.message,
			})
			if (args.steps)
				return result(
					value,
					value
						.map(
							(step) =>
								`#${step.id} ${step.run ? `(run ${step.run}) ` : ''}${step.entry === undefined ? '' : `(entry #${step.entry}) `}${step.text}`,
						)
						.join('\n') || 'No steps.',
				)
			if (args.under !== undefined)
				return result(value, value.map(statusLine).join('\n') || 'No open threads below it.')
			if (id === undefined)
				return result(
					value,
					value
						.map((row) =>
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
						.join('\n') || 'No threads to list.',
				)
			if (agent !== undefined) {
				const lines = value.entries
					.map(workLine)
					.map((line) =>
						line.length > 4000
							? `${line.slice(0, 4000)}… (${line.length - 4000} more characters; narrow it with query)`
							: line,
					)
				return result(
					value,
					lines.join('\n') ||
						(args.query
							? 'Nothing in its work contains it.'
							: `${value.agent} has done nothing here yet.`),
				)
			}
			const lines = value.entries.map((entry) => {
				const { id: message, data } = entry
				const body = data.body ?? ''
				const preview =
					body.length > 2000
						? `${body.slice(0, 2000)}… (${body.length - 2000} more characters: threads({message: "${id}/${message}"}))`
						: body
				return `#${message} ${messageByline(data)}: ${preview}${pictureAddress(id, entry)}`
			})
			return result(
				value,
				lines.join('\n') ||
					(args.query ? 'No entry contains it.' : 'No messages in this thread yet.'),
			)
		},
	})

	/** Drop undefined fields exactly as the HTTP response does. */
	function result(value, text) {
		return {
			output: [{ type: /** @type {const} */ ('text'), text }],
			structuredOutput: JSON.parse(JSON.stringify(value)),
		}
	}

	function messageByline({ author, from, to }) {
		return `${author}${from ? ` from thread ${from}` : ''}${to ? ` to ${to.join(', ')}` : ''}`
	}

	function openMessage({ thread, title, entry }, at) {
		const { data: message } = entry
		const head = `#${entry.id} in thread ${thread} "${title}", ${messageByline(message)}, ${message.createdAt}:${pictureAddress(thread, entry)}`
		if (message.withdrawn) return `${head}\n(taken back by ${message.author})`
		const body = message.body ?? ''
		if (!Number.isInteger(at) || at < 0 || (at && at >= body.length))
			throw new Error(`Message ${entry.id} has ${body.length} characters; no page at ${at}`)
		let end = Math.min(body.length, at + MESSAGE_PAGE)
		// Offsets are UTF-16 indices, but an emoji belongs to just one page.
		if (body.codePointAt(end - 1) > 0xffff) end--
		return `${head}\n${body.slice(at, end)}${end < body.length ? `\n\n[characters ${at} to ${end} of ${body.length}: threads({message: "${thread}/${entry.id}", at: ${end}}) goes on]` : ''}`
	}

	const section = {
		key: 'send',
		tag: false,
		render: () =>
			[
				"Answers to messages you send with `send` wake you, even mid-turn: if another agent asked you for the work, end with no text while waiting, even after a partial reply. A waiting person can get a line saying whom you asked; don't sleep, poll or read the thread to check. Call work done only once you've seen it done, and send a correction to the thread already doing the work, not to a new one.",
				'Write @"its exact title" to link to a thread by name. For a thread whose title isn’t unique, use [words](/?thread=12). Link to a specific message with [words](/?thread=12&message=34).',
				'For a visual decision, link straight to the preview or picture, not just the message. For picture 1 at 12/34 write [view picture](/api/threads/12/images/34-0) without `!`, which is for local files.',
			].join('\n'),
	}

	/**
	 * What `agent`, the conversation that answered as `name` in thread `answeredIn`, says back to the threads that sent a message
	 * there; with `since`, a message answered before then is answered again, as work it set going finished
	 */
	async function reply(messages, answeredIn, agent, name, body, images, since = undefined) {
		const replies = []
		for (const [from, theirs] of Map.groupBy(messages, (message) => message.data.from)) {
			const done = await answeredQuestions(from, answeredIn, theirs, since)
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
			name: 'arbe.send',
			tools: [send, stop, threads],
			sections: [section],
		}),
		reply,
	}
}
