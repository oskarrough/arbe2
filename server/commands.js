import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { configure, InboxDoc } from '@earendil-works/pi-durable'
import { byAgent, MENTIONS_ONLY, summoned } from '../lib/messages.js'
import { collect, firstIn } from '../lib/durable.js'
import { requiredText } from '../lib/util.js'
import { storedAgentKey, storedTo } from '../client/to.js'
import { IMAGE_BYTES } from './http.js'

/**
 * A caller's own key, namespaced by its scope so two scopes' keys never share a receipt: a message's `post {id}/{key}`
 * is reused by a retry or Matrix's event id; a hook's `hook {task}/{digest}` is its own; a thread's `create thread/{key}` by nothing else.
 */
export function scopedKey(scope, key) {
	if (key === undefined) return undefined
	if (typeof key !== 'string' || !key || key.length > 100)
		throw new Error('key must be a string of 1 to 100 characters')
	return `${scope}/${key}`
}

const sendScope = (id) => `post ${id}`

/** A person's draft in a thread, or `new`, the one for a thread they haven't started yet */
export const draftOf = (id, person) => `${id}/${person}`
export const NEW = 'new'
/** Where a draft's key is spent: posting its message, or for the new-thread draft, creating the thread */
const spentUnder = (id, key) => scopedKey(id === NEW ? 'create thread' : sendScope(id), key)
/** A draft as its pages take it: null once it holds nothing */
export const shownDraft = ({ key, text, images, pick }) =>
	text || images.length || pick ? JSON.parse(JSON.stringify({ key, text, images, pick })) : null

/** A post's answer as soon as its message is saved: with `direct`, the director's pick for it comes after, as its route */
const answerOf = ({ pick, ...result }) => (pick ? { ...result, direct: true } : result)

export const keyed = (to) => storedAgentKey(storedTo(to))

/** Images as pi's ImageContent, which models take inline; the composer shrinks them to fit */
function imageList(images) {
	if (images === undefined || images === null) return null
	const fits = (image) =>
		image?.type === 'image' &&
		/^image\/[\w.+-]+$/.test(image.mimeType) &&
		typeof image.data === 'string' &&
		image.data.length <= IMAGE_BYTES &&
		/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
	if (!Array.isArray(images) || images.length > 8 || !images.every(fits))
		throw new Error("images is a list of up to 8 of pi's ImageContent, base64, 4.5 MB each")
	return images.length
		? images.map(({ mimeType, data }) => ({ type: /** @type {const} */ ('image'), mimeType, data }))
		: null
}

/** A message as it was sent: its images and its body */
function written(input) {
	const images = imageList(input.images)
	const body = images ? (input.body ?? '').trim() : requiredText(input.body, 'body')
	return { images, body }
}

/** Whether a message may ask whom it asks: a thread has one agent */
function mayAsk(to) {
	if (to.filter((one) => !one.name).length > 1)
		throw new Error('A thread has one agent: ask one model here, plus any bots')
}

/** Whether a thread's tools are changes, `+name` and `-name`, rather than the only names it may use */
const isChangeList = (tools) => tools.every((tool) => /^[+-]/.test(tool))

/** A pick as the composer keeps it, `{agent, bots}`: any small object, or null */
function pickOf(pick) {
	if (pick === null) return null
	if (typeof pick !== 'object' || Array.isArray(pick) || JSON.stringify(pick).length > 10000)
		throw new Error('pick is an object of at most 10 kB, or null')
	return pick
}

/** Thread mutation commands: sending, drafts, withdrawal, creating, forking, moving agents, tools, title, compaction, archive, read. */
export function createCommands({
	harness,
	commit,
	models,
	registry,
	runners,
	thread,
	threadIds,
	conversation,
	latestMessage,
	lastAsked,
	agentsHere,
	addresses,
	whom,
	address,
	agentOf,
	send,
	append,
	ask,
	reconfigure,
	newAgent,
	setUp,
	instructions,
	routed,
	fresh,
	ownAnswer,
	agentKey,
	memberKey,
	unseen,
	listed,
	waits,
	restore,
	nameIn,
	trailed,
	now,
	ownerless,
	Thread,
	Receipts,
	Draft,
	KIND,
	WITHDRAWAL,
	WITHDRAWN,
	DELIVERY,
	getHooks,
}) {
	/** The name of the bot whose home thread `id` is, if any */
	const homeOwner = async (id) => ((await getHooks().homesOf?.()) ?? {})[id]

	const registered = () =>
		registry
			.snapshot()
			.tools()
			.map(({ tool }) => tool)

	/** A draft whose message went out under `key` empties, so it never comes back; `fields` are what else it loses */
	const emptySent = (draft, key, fields = {}) => {
		Object.assign(draft, { key: '', text: '', images: [], sent: key }, fields)
		delete draft.page
	}

	const usedFor = (saved, requestId, command) => {
		if (saved && saved.command !== command)
			throw new Error(`requestId ${requestId} was used for ${saved.command}`)
		return saved
	}

	/** A known request returns before anything tries to resolve its recipients. */
	async function receipt(requestId, command) {
		if (requestId === undefined) return undefined
		return usedFor(
			(await harness.snapshot(Receipts, requestId, context))?.receipt,
			requestId,
			command,
		)
	}

	/** Does `work` once per request id, or every time without one; a retry gets the first result */
	const once = (requestId, command, work) =>
		commit(async (tx) => {
			if (requestId === undefined) return work(tx)
			if (typeof requestId !== 'string' || !requestId || requestId.length > 128)
				throw new Error('requestId must be a string of 1 to 128 characters')
			const doc = await tx.doc(Receipts, requestId, null)
			if (usedFor(doc.receipt, requestId, command))
				return JSON.parse(JSON.stringify(doc.receipt.result))
			const result = await work(tx)
			doc.receipt = { command, result }
			return result
		})

	/** The known bots a message's opening @s ask that aren't members of the thread: each answers as a visitor, without
	 * joining. Never in a bot's home, which is hers alone. */
	async function invited(id, body) {
		if (await homeOwner(id)) return []
		const { agents } = await thread(id)
		const bots = await Promise.all(
			summoned(body, (await getHooks().botNames?.()) ?? []).map((name) => whom(id, name)),
		)
		return bots.filter((bot) => !agents[bot.home] || agents[bot.home].visiting)
	}

	async function decide(
		id,
		message,
		joining,
		{ explicit, fallback = () => lastAsked(id), director = true } = {},
	) {
		const { direct } = getHooks()
		const and = (to) => [
			...to,
			...joining.filter((bot) => !to.some((one) => one.home === bot.home)),
		]
		const directed = director && (await direct?.(id, message, explicit === undefined))
		if (directed?.mention) return { ...directed, to: and(directed.to) }
		// Mentions-only: only @mentions and named recipients get an answer
		if (director && !explicit && !joining.length && (await thread(id)).mentionsOnly)
			return { to: [], picked: MENTIONS_ONLY }
		// Naming a bot that isn't here asks it, so the message isn't free for the director to pick for
		if (directed?.direct) return joining.length ? { to: joining } : { to: [], direct: true }
		if (directed) return { ...directed, to: and(directed.to) }
		// Opening @s ask those bots alone, whomever `to` names, as they would a member
		if (joining.length) return { to: joining }
		if (explicit) return { to: await explicit() }
		if (director) {
			const here = await agentsHere(id)
			if (here.length > 1) {
				const agent = here.find((one) => !one.name)
				return {
					to: agent ? [agent] : [],
					picked: `Pick failed: the director is unavailable. ${agent ? "The thread's agent answers." : 'No thread agent to answer; @mention a bot.'}`,
				}
			}
		}
		return { to: await fallback(), solo: director && !explicit }
	}

	/**
	 * The director first, then an explicit recipient. Only solo chats reuse the last recipient. `direct`
	 * means the director picks once the message is saved: send it with `{direct}`.
	 */
	async function recipients(id, message, options = {}) {
		const joining = options.director === false ? [] : await invited(id, message.body)
		return { ...(await decide(id, message, joining, options)), visitors: joining.map(keyed) }
	}

	/**
	 * Inside the commit that asked them, after the message: the `visitors` it asked by @mention and that weren't in the
	 * thread `before` answer there without joining it, and the bots it names in `to` without one (`members`) join, a
	 * visitor included. Only an ask on purpose, by the picker or Details, makes a bot a member.
	 */
	async function seat(tx, id, before, visitors, members = []) {
		const { agents } = await tx.doc(Thread, id)
		for (const key of visitors) if (!before.has(key) && agents[key]) agents[key].visiting = true
		for (const key of members)
			if (!visitors.includes(key) && agents[key]?.visiting) delete agents[key].visiting
	}

	/** The questions a person's message answers, as its `re` names them: each one still open in this thread */
	async function answering(id, re) {
		if (re === undefined) return undefined
		if (!Array.isArray(re) || !re.length || !re.every(Number.isSafeInteger))
			throw new Error('re is the ids of the questions it answers')
		const open = new Set((await getHooks().openQuestions?.(id))?.map((entry) => entry.id))
		for (const asked of re)
			if (!open.has(asked)) throw new Error(`Question ${asked} isn't open in this thread`)
		return [...new Set(re)]
	}

	/** The questions people's `messages` answer, each by its id to its first line, which the agent reads with the answer */
	async function questionsAnswered(id, messages) {
		const ids = new Set(messages.flatMap(({ data }) => (byAgent(data) ? [] : (data.re ?? []))))
		const asked = new Map()
		for (const question of ids) {
			const found = await latestMessage(id, (entry) => entry.id === question)
			asked.set(question, (found?.data.body ?? '').trim().split('\n')[0])
		}
		return asked
	}

	/** No `to` asks the director in a group, or the last recipient in a solo chat. */
	async function sendEntry(id, author, input) {
		const requestId = scopedKey(sendScope(id), input.key)
		const saved = await receipt(requestId, sendScope(id))
		if (saved) return answerOf(saved.result)
		await conversation(id)
		const { images, body } = written(input)
		const { to, picked, direct, solo, visitors } = await recipients(
			id,
			{ author, body },
			{ explicit: 'to' in input ? () => addresses(input.to, id) : undefined },
		)
		mayAsk(to)
		const re = await answering(id, input.re)
		const result = await once(requestId, sendScope(id), async (tx) => {
			// The draft this message was written in goes with its send, so a reload or another device never brings it back
			const draft = requestId && (await tx.doc(Draft, draftOf(id, author), null))
			const before = new Set(Object.keys((await tx.doc(Thread, id)).agents))
			const sent = await send(
				tx,
				id,
				{
					author,
					body,
					...(input.key ? { key: input.key } : {}),
					...(images ? { images } : {}),
					...(to.length ? { to } : {}),
					...(picked ? { picked } : {}),
					...(re ? { re } : {}),
				},
				{ steer: input.steer === true, direct, unlessMentionsOnly: solo },
			)
			await seat(
				tx,
				id,
				before,
				visitors,
				'to' in input ? to.filter((one) => one.name).map(keyed) : [],
			)
			if (draft && draft.key === input.key) emptySent(draft, input.key, { pick: null })
			return sent
		})
		return answerOf(result)
	}

	/** The asker's draft in a thread, or with `new` the one for their next thread */
	async function draftIn(id, person) {
		if (id !== NEW) await conversation(id)
		const draft = await harness.snapshot(Draft, draftOf(id, person), context)
		return { draft: draft ? shownDraft(draft) : null }
	}

	/**
	 * Saves what a person is writing as they type: the fields given replace those kept, under the draft's `key`. A save
	 * under a key whose message was already sent changes nothing and says `sent`, so a late save never brings it back.
	 * Their pages hear it on `draft/<id>`; `page` names the one that saved, which ignores its own.
	 */
	async function saveDraft(id, person, input) {
		if (id !== NEW) await conversation(id)
		if (input.key === undefined)
			throw new Error('key is required: the key its message will be posted with')
		const sentKey = spentUnder(id, input.key)
		if ('text' in input && (typeof input.text !== 'string' || input.text.length > 100000))
			throw new Error('text is a string of at most 100,000 characters')
		const changes = {
			...('text' in input && { text: input.text }),
			...('images' in input && { images: imageList(input.images) ?? [] }),
			...('pick' in input && { pick: pickOf(input.pick) }),
		}
		const page = typeof input.page === 'string' ? input.page.slice(0, 100) : undefined
		return commit(async (tx) => {
			if ((await tx.doc(Receipts, sentKey, null)).receipt) return { draft: null, sent: true }
			const draft = await tx.doc(Draft, draftOf(id, person), null)
			Object.assign(draft, changes, { key: input.key })
			delete draft.sent
			if (page) draft.page = page
			else delete draft.page
			return { draft: shownDraft(draft) }
		})
	}

	/**
	 * A turn held up by the runner its agent left stops, as Stop would. What it held is asked again where it runs now,
	 * unless the turn had called a tool: that may have done its work, so the thread says so, and asking again is the person's.
	 */
	async function askAgain(threadId, key, from, to, { admit, deliver }) {
		const task = await harness.getTask(deliver, context)
		if (!task || task.state.status === 'terminal') return
		const agent = (await thread(threadId)).agents[key].conversation
		await harness.abortTask(admit, context)
		const handle = await harness.conversation(agent, context)
		await handle?.abort(context)
		await harness.waitForTask(deliver, context)
		const held = /** @type {any} */ ((await harness.getTask(admit, context))?.state.outcome?.result)
			?.held
		const placed =
			held && (await commit((tx) => tx.submissionByRequest(agent, String(admit))))?.entry
		const called =
			placed !== undefined &&
			(await firstIn(
				(cursor) => handle.entries({ minEntryId: placed }, 100, cursor, context),
				(entry) =>
					entry.model?.[0]?.role === 'assistant' &&
					entry.model[0].content.some((block) => block.type === 'toolCall'),
			))
		if (called)
			return commit(async (tx) =>
				append(tx, threadId, {
					author: await nameIn(tx, await tx.doc(Thread, threadId), agent),
					body: `gave no answer: ${from} went offline after this turn had called tools, which may have run, so it isn't asked again on ${to.runner}. Ask again to go on there.`,
					error: true,
					conversation: agent,
				}),
			)
		await commit(async (tx) => {
			if (held) await restore(tx, threadId, agent, { held, note: undefined })
			const row = await tx.doc(Thread, threadId)
			const behind = { [key]: await waits(tx, threadId, row.agents[key]) }
			await ask(tx, row, threadId, /** @type {any} */ (task.input).upTo, [to], {
				steer: false,
				behind,
			})
		})
	}

	/**
	 * An agent in a thread moved in place to another runner, as asking it there would move it: its model and thinking,
	 * its folder starting over there. What it waits to answer, and a turn held up by the runner it leaves, go with it.
	 */
	async function moveAgent(threadId, input) {
		const runner = requiredText(input.runner, 'runner')
		await conversation(threadId)
		const { agents } = await thread(threadId)
		const key = Object.keys(agents).find((one) => agents[one].conversation === input.conversation)
		if (!key)
			throw Object.assign(new Error(`No agent ${input.conversation} in thread ${threadId}`), {
				status: 404,
			})
		const { dir: _, ...was } = await agentOf(agents[key].conversation, key)
		const to = await address({ ...was, runner }, undefined, !was.thinking)
		await commit(async (tx) =>
			reconfigure(tx, (await tx.doc(Thread, threadId)).agents[key], to, threadId),
		)
		const { admission } = agents[key]
		if (was.runner !== runner && !runners.isOnline(was.runner) && admission)
			await askAgain(threadId, key, was.runner, to, admission)
		return { conversation: input.conversation, to }
	}

	/**
	 * Takes back a message its author wrote while no agent has read it yet: each agent that still has it unseen, or queued
	 * in an input it hasn't picked up, loses it, and the thread keeps only that it was withdrawn. One commit, so an agent picks
	 * it up or never sees it. A queued input is withdrawn as Pi's own Submission.abort does, settled and out of its inbox, and
	 * whatever else it held is unseen again.
	 */
	async function withdraw(threadId, author, messageId) {
		await conversation(threadId)
		if (!Number.isSafeInteger(messageId)) throw new Error('entry is the id of your message')
		return commit(async (tx) => {
			const entry = await tx.entry(messageId)
			if (entry?.kind !== KIND || entry.conversationId !== threadId)
				throw new Error(`No message ${messageId} in this thread`)
			if (entry.data.author !== author || !fresh(entry))
				throw new Error('Only its author can take a message back')
			if (entry.data.re) throw new Error("An answer can't be taken back; answer the question again")
			const row = await tx.doc(Thread, threadId)
			const taken = []
			for (const recipient of Object.values(row.agents)) {
				if (unseen(recipient, messageId)) {
					taken.push({ recipient })
					continue
				}
				const inbox = await tx.doc(InboxDoc, recipient.conversation)
				const item = inbox.items.find(
					(one) => one.entry?.kind === DELIVERY && one.entry.data?.held?.includes(messageId),
				)
				if (!item) throw new Error('Already read: an agent has picked it up')
				taken.push({ recipient, inbox, item })
			}
			for (const { recipient, inbox, item } of taken) {
				const others = item ? item.entry.data.held.filter((id) => id !== messageId) : []
				if (item) {
					tx.settleSubmission(item.id, { status: 'unanswered', reason: WITHDRAWN })
					inbox.items.splice(inbox.items.indexOf(item), 1)
				}
				listed(
					recipient,
					'earlier',
					[...(recipient.earlier ?? []), ...others].filter((id) => id !== messageId),
				)
				if (messageId > recipient.after)
					listed(recipient, 'skip', [...(recipient.skip ?? []), messageId])
			}
			row.unpicked = (row.unpicked ?? []).filter((id) => id !== messageId)
			await tx.appendEntry(threadId, { kind: WITHDRAWAL, data: { message: messageId } })
			await trailed(tx, threadId, messageId, 'withdrawn')
			for (const hook of getHooks().withdrawn) await hook(tx, threadId, messageId)
			return { withdrawn: messageId }
		})
	}

	/** `turn`, when an agent's turn makes it: `{held}`, the messages that turn answers; its thread is the `parent` */
	async function startThread(tx, title, parent, tools = null, turn = undefined) {
		const { id } = await tx.createConversation(ownerless)
		Object.assign(await tx.doc(Thread, id), { title, parent, createdAt: now(), tools })
		await trailed(tx, id, undefined, 'created', {
			title,
			...(parent === null ? {} : { parent }),
			...(turn ?? {}),
		})
		return id
	}

	/** With `checkout: 'own'`, what puts the thread's agent, among `to`, in a checkout of its own: the checkouts module's */
	async function checkoutOf(checkout, to, message) {
		const { ownCheckout } = getHooks()
		if (checkout === undefined || checkout === 'main') return undefined
		if (checkout !== 'own') throw new Error("checkout is 'main' or 'own'")
		if (!ownCheckout) throw new Error('A checkout of its own needs the checkouts module on')
		const at = to.findIndex((one) => !one.name)
		if (!message || at < 0)
			throw new Error("A checkout of its own is for the thread's agent: ask a model@runner")
		return { at, place: await ownCheckout(to[at]) }
	}

	/** A thread's tools, as `pi --tools` takes them */
	function toolList(tools) {
		if (tools === null || tools === undefined) return null
		if (!Array.isArray(tools) || !tools.length || tools.some((tool) => typeof tool !== 'string'))
			throw new Error('tools is a list of tool names')
		const names = new Set(registered().map((tool) => tool.name))
		if (!isChangeList(tools) && tools.some((tool) => /^[+-]/.test(tool)))
			throw new Error('tool names cannot be mixed with +name or -name entries')
		const unknown = tools
			.map((tool) => tool.replace(/^[+-]/, ''))
			.filter((tool) => !names.has(tool))
		if (unknown.length)
			throw new Error(`No tool ${unknown.join(', ')}; there are ${[...names].join(', ')}`)
		return tools
	}

	/** What Pi Durable takes for a thread's tools */
	function toolsOf(tools) {
		if (!tools) return null
		const named = (list) => registered().filter((tool) => list.includes(tool.name))
		return isChangeList(tools)
			? { remove: named(tools.filter((tool) => tool.startsWith('-')).map((tool) => tool.slice(1))) }
			: named(tools)
	}

	/** Only what both lists allow */
	function narrower(one, other) {
		if (!one || !other) return one ?? other
		if (isChangeList(one) && isChangeList(other))
			return [...new Set([...one, ...other].filter((tool) => tool.startsWith('-')))]
		const all = registered().map((tool) => tool.name)
		const allows = (list) =>
			isChangeList(list) ? all.filter((name) => !list.includes(`-${name}`)) : list
		return allows(one).filter((name) => allows(other).includes(name))
	}

	/** What an agent in a thread may use: the thread's tools, narrowed for a bot by its home's */
	async function toolsFor(tx, threadId, key) {
		const { tools } = await tx.doc(Thread, threadId)
		const homeId = /^\d+$/.test(key) && Number(key)
		return homeId && homeId !== threadId
			? narrower(tools, (await tx.doc(Thread, homeId)).tools)
			: tools
	}

	/** Gives the agent under `key` the tools it may use now, and the instructions that say which it lacks */
	async function retool(tx, threadId, key, agent) {
		const allowed = await toolsFor(tx, threadId, key)
		await configure(tx, agent, {
			tools: toolsOf(allowed),
			instructions: instructions(key, threadId, allowed),
		})
	}

	/**
	 * A thread, and with a `body` its first message, in one commit: never a thread without the message it was made for.
	 * The message asks whom `to` names, or only the bots its opening @s name, a model in `to` then becoming the thread's agent
	 * unasked. Made under the
	 * key of its author's new-thread draft, the same commit empties that draft but for its pick, kept for the next one.
	 */
	async function createThread(
		{ title, parent = null, tools = null, key, ...first },
		person = undefined,
	) {
		if (parent !== null) await conversation((parent = Number(parent)))
		title = requiredText(title, 'title')
		tools = toolList(tools)
		const requestId = scopedKey('create thread', key)
		const posting = 'body' in first || 'images' in first
		if (posting) {
			const saved = await receipt(requestId, 'create thread')
			if (saved) return saved.result
		}
		const message = posting && person && written(first)
		const visitors = message
			? await Promise.all(
					summoned(message.body, (await getHooks().botNames?.()) ?? []).map((name) =>
						whom(undefined, name),
					),
				)
			: []
		const named = message
			? [...(await addresses(first.to ?? null, undefined)), ...visitors].filter(
					(one, at, all) => !one.name || all.findIndex((other) => other.name === one.name) === at,
				)
			: []
		if (message) mayAsk(named)
		const placing = await checkoutOf(first.checkout, named, message)
		return once(requestId, 'create thread', async (tx) => {
			const draft =
				message && key !== undefined && (await tx.doc(Draft, draftOf(NEW, person), null))
			const id = await startThread(tx, title, parent, tools)
			if (!message) return { id }
			if (placing) named[placing.at] = await placing.place(tx, id, title)
			// Opening @s ask those bots alone; a model `to` names becomes the thread's agent, there for later, without being asked
			const to = visitors.length
				? named.filter((one) => visitors.some((bot) => bot.name === one.name))
				: named
			if (visitors.length)
				for (const one of named.filter((item) => !item.name)) {
					const { agents } = await tx.doc(Thread, id)
					agents[keyed(one)] = await newAgent(tx, id, { after: 0 })
					await setUp(tx, agents[keyed(one)].conversation, id, one)
				}
			const { images, body } = message
			const result = await send(
				tx,
				id,
				{
					author: person,
					body,
					...(key ? { key } : {}),
					...(images ? { images } : {}),
					...(to.length ? { to } : {}),
				},
				{ steer: first.steer === true },
			)
			await seat(tx, id, new Set(), visitors.map(keyed))
			// Its pick stays, for the next new thread
			if (draft && draft.key === key) emptySent(draft, key)
			return { id, ...result }
		})
	}

	/** The thread messages an agent's current turn answers: those its newest delivery held */
	async function heldNow(conversationId) {
		const handle = await harness.conversation(conversationId, context)
		const delivery =
			handle &&
			(await firstIn(
				(cursor) => handle.entries({ order: 'descending' }, 100, cursor, context),
				(entry) => entry.kind === DELIVERY,
			))
		return /** @type {number[]} */ (delivery?.data.held ?? [])
	}

	/**
	 * An agent's position in a fork at `at`, its conversation forked at its `answer`: the thread messages up to `at` it
	 * still hasn't seen, and those it was handed since, placed or still queued, are unseen again. Only its own
	 * conversation's few newest entries are read, not all it ever saw. Among `shown`, the thread up to `at`, it skips its
	 * own answers, which in the fork are another conversation's, and what it skipped as withdrawn by then; one withdrawn
	 * later still stands in the fork.
	 */
	async function positionInFork(agent, answer, at, shown) {
		const handle = await harness.conversation(answer.conversation, context)
		const since = await collect((cursor) =>
			handle.entries({ minEntryId: answer.entry + 1, order: 'ascending' }, 200, cursor, context),
		)
		const queued = (await harness.snapshot(InboxDoc, answer.conversation, context))?.items ?? []
		const handed = [...since, ...queued.map((item) => item.entry)]
			.filter((entry) => entry?.kind === DELIVERY)
			.flatMap((entry) => entry.data.held)
		const position = { after: Math.min(agent.after, at) }
		listed(
			position,
			'earlier',
			[...(agent.earlier ?? []), ...handed].filter((id) => id <= position.after),
		)
		listed(
			position,
			'skip',
			shown
				.filter(
					(entry) =>
						entry.id > position.after &&
						(ownAnswer(entry, agent) ||
							(entry.data.withdrawn && (agent.skip ?? []).includes(entry.id))),
				)
				.map((entry) => entry.id),
		)
		return position
	}

	/** The title's one write path; an automatic title must still match its default. */
	async function setTitleIn(tx, id, title, expected) {
		const row = await tx.doc(Thread, id)
		if ((expected === undefined || row.title === expected) && row.title !== title) {
			await trailed(tx, id, undefined, 'renamed', { from: row.title, to: title })
			row.title = title
		}
		return { title: row.title }
	}

	async function setTitle(id, { title, key }) {
		await conversation(id)
		title = requiredText(title, 'title')
		const bot = await homeOwner(id)
		if (bot) throw new Error(`Thread ${id} is ${bot}'s home; it shows ${bot}'s name`)
		return once(scopedKey(`title ${id}`, key), `title ${id}`, (tx) => setTitleIn(tx, id, title))
	}

	async function setTools(id, { tools }) {
		await conversation(id)
		tools = toolList(tools)
		// A bot's home sets what the bot may use in every thread it's in
		const ids = (await homeOwner(id)) ? threadIds() : [id]
		return commit(async (tx) => {
			const row = await tx.doc(Thread, id)
			row.tools = tools
			for (const threadId of ids) {
				const { agents } = await tx.doc(Thread, threadId)
				for (const [key, agent] of Object.entries(agents))
					if (threadId === id || key === String(id))
						await retool(tx, threadId, key, agent.conversation)
			}
			await trailed(tx, id, undefined, 'tools', { tools })
			return { tools }
		})
	}

	/** Has a thread answer only @mentions and named recipients, or everyone again */
	async function setMentionsOnly(id, { mentionsOnly }) {
		if (typeof mentionsOnly !== 'boolean') throw new Error('mentionsOnly is true or false')
		await conversation(id)
		return commit(async (tx) => {
			const row = await tx.doc(Thread, id)
			if (Boolean(row.mentionsOnly) !== mentionsOnly)
				await trailed(tx, id, undefined, 'mentions-only', { mentionsOnly })
			row.mentionsOnly = mentionsOnly
			return { mentionsOnly }
		})
	}

	/** Forks history, the agent and bots at `at`, but keeps the source's current thread-wide tools */
	async function forkThread(id, { at, title }, person) {
		const handle = await conversation(id)
		const pick = (await harness.snapshot(Draft, draftOf(id, person), context))?.pick
		const source = await thread(id)
		const point = /** @type {import("@earendil-works/pi-durable").EntryId} */ (Number(at))
		// Read back from the fork point until each agent's newest answer, given in the conversation it has now, and its
		// place before it, so its own answers past that place are found too. One that never answered hears the whole thread
		// anew, so then all of it is read.
		const keys = Object.keys(source.agents)
		const reach = Math.min(...keys.map((key) => source.agents[key].after))
		const read = []
		const answers = {}
		for (let cursor; ;) {
			const page = await handle.entries(
				{ order: 'descending', maxEntryId: point },
				200,
				cursor,
				context,
			)
			for (const entry of page.items) {
				read.push(entry)
				const { answer } = /** @type {any} */ (entry.data)
				// An answer from a conversation it doesn't have now, a fork's source's, counts as none
				const key = entry.kind === KIND && answer && agentKey(source, answer.conversation)
				if (key) answers[key] ??= answer
			}
			if (keys.every((key) => answers[key]) && read.at(-1)?.id <= reach) break
			if (!(cursor = page.next)) break
		}
		// Picks made after the fork point stay behind with it
		const shown = routed(read.reverse())
		const asked = new Set(
			shown.flatMap(({ data }) => (data.to ?? []).map((stored) => memberKey(source, stored))),
		)
		// Each that answered by then is forked at its answer
		const forked = await Promise.all(
			Object.entries(answers).map(async ([key, answer]) => ({
				key,
				answer,
				position: await positionInFork(source.agents[key], answer, point, shown),
			})),
		)
		// Each asked but not answered by then is made anew, as the source's is now
		const freshAgents = await Promise.all(
			[...asked]
				.filter((key) => !answers[key] && source.agents[key])
				.map(async (key) => ({ key, to: await agentOf(source.agents[key].conversation, key) })),
		)
		const forkTitle = title?.trim() || `${source.title} (fork)`
		const fork = await handle.fork(
			point,
			{
				...ownerless,
				init: async (tx, forkId) => {
					const doc = await tx.doc(Thread, forkId)
					Object.assign(doc, {
						tools: source.tools,
						aliases: source.aliases ?? null,
						memory: source.memory ?? null,
					})
					const row = {}
					for (const { key, answer, position } of forked) {
						row[key] = await newAgent(tx, forkId, position, answer)
						await retool(tx, forkId, key, row[key].conversation)
					}
					for (const { key, to } of freshAgents) {
						row[key] = await newAgent(tx, forkId, { after: 0 })
						await setUp(tx, row[key].conversation, forkId, to)
					}
					// A visitor is still only visiting in the fork
					for (const key of Object.keys(row))
						if (source.agents[key].visiting) row[key].visiting = true
					Object.assign(doc, { title: forkTitle, createdAt: now(), agents: row })
					await trailed(tx, forkId, undefined, 'forked', {
						from: id,
						at: point,
						title: forkTitle,
					})
					// What the forker had picked to ask next, they still have
					if (pick)
						(await tx.doc(Draft, draftOf(forkId, person), null)).pick = JSON.parse(
							JSON.stringify(pick),
						)
				},
			},
			context,
		)
		return { id: fork.id }
	}

	/**
	 * Pi's own compaction, started early: each model's background compaction begins once its context passes `tokens`,
	 * between model calls and never between a call and its result, keeping about the last 25k word for word.
	 */
	function compactingAt(tokens) {
		// Pi's default room for the answer, set here too so the start lands at `tokens` whatever Pi's default becomes
		const reserveTokens = 16384
		const modelOverrides = {}
		for (const model of models.getModels())
			if (model.provider.startsWith('runner:') && model.contextWindow > tokens + reserveTokens)
				modelOverrides[`${model.provider}/${model.id}`] = {
					reserveTokens,
					keepRecentTokens: 25000,
					backgroundTokens: model.contextWindow - reserveTokens - tokens,
				}
		return { modelOverrides }
	}

	async function compact(id) {
		const { agents } = await thread(id)
		return Promise.all(
			Object.values(agents).map(async ({ conversation: agent }) => {
				const taskId = await (
					await harness.conversation(agent, context)
				).compact(undefined, context)
				const { outcome } = (await harness.waitForTask(taskId, context)).state
				return outcome.status
			}),
		)
	}

	/** Archives a thread inside the commit `tx`, ending what modules keep running in it; one may refuse by throwing */
	async function archiveIn(tx, id) {
		for (const hook of getHooks().archiving) await hook(tx, id)
		const row = await tx.doc(Thread, id)
		if (!row.hidden) await trailed(tx, id, undefined, 'archived')
		row.hidden = true
	}

	async function archiveThread(id, archived, requestKey) {
		await conversation(id)
		return once(scopedKey(`archive ${id}`, requestKey), `archive ${id}`, async (tx) => {
			if (archived) await archiveIn(tx, id)
			else {
				const row = await tx.doc(Thread, id)
				if (row.hidden) await trailed(tx, id, undefined, 'unarchived')
				row.hidden = false
			}
			return { id, archived: Boolean(archived) }
		})
	}

	async function markRead(id, reader) {
		const newest = (await (await conversation(id)).entries({}, 1, undefined, context)).items[0]?.id
		if (newest && (await thread(id)).reads[reader] !== newest)
			await commit(async (tx) => {
				;(await tx.doc(Thread, id)).reads[reader] = newest
			})
		return { read: newest ?? null }
	}

	return {
		receipt,
		once,
		recipients,
		seat,
		sendEntry,
		questionsAnswered,
		draftIn,
		saveDraft,
		moveAgent,
		withdraw,
		startThread,
		createThread,
		toolsOf,
		toolsFor,
		heldNow,
		setTitle,
		setTitleIn,
		setTools,
		setMentionsOnly,
		forkThread,
		compactingAt,
		compact,
		archiveIn,
		archiveThread,
		markRead,
	}
}
