import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { InboxDoc } from '@earendil-works/pi-durable'
import { isReply } from '../client/reply.js'
import { MENTIONS_ONLY, summoned } from '../lib/messages.js'
import { collect, firstIn } from '../lib/durable.js'
import { requiredText, scopedKey } from '../lib/util.js'
import { AGENT, agentKeyFor } from '../client/to.js'
import { draftOf, emptySent, NEW, sendScope } from './drafts.js'
import { imageList } from './images.js'

/** A post's answer as soon as its message is saved: with `direct`, the director's pick for it comes after, as its route */
const answerOf = ({ pick, ...result }) => (pick ? { ...result, direct: true } : result)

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

/** Thread mutation commands: sending, withdrawal, creating, forking, moving agents, tools, title, compaction, archive, read. */
export function createCommands({
	harness,
	sqlTables,
	commit,
	models,
	toolList,
	retool,
	runners,
	thread,
	threadIds,
	conversation,
	latestMessage,
	lastAsked,
	agentsHere,
	resolveEach,
	resolveIn,
	resolveTo,
	agentOf,
	checkModelAccess,
	send,
	append,
	ask,
	reconfigure,
	newAgent,
	addAgent,
	setUp,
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
	hooks,
}) {
	/** The name of the bot whose home thread `id` is, if any */
	const homeOwner = async (id) => ((await hooks.homesOf?.()) ?? {})[id]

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
	async function invited(id, body, person = false) {
		if (await homeOwner(id)) return []
		const { agents } = await thread(id)
		const bots = await Promise.all(
			summoned(body, (await hooks.botNames?.()) ?? []).map((name) => resolveIn(id, name)),
		)
		return bots.filter(
			({ home }) => !agents[home] || agents[home].visiting || (person && agents[home].removed),
		)
	}

	/** Members and visitors a message's opening @s ask, one list in the order it names them */
	const inMentionOrder = (body, to) => {
		const order = summoned(
			body,
			to.flatMap((one) => (one.name ? [one.name] : [])),
		)
		return to.toSorted((one, other) => order.indexOf(one.name) - order.indexOf(other.name))
	}

	/**
	 * Whom a message asks: the bots its opening @s name, the director's pick, then an explicit recipient. Only solo chats
	 * reuse the last recipient. `direct` means the director picks once the message is saved: send it with `{direct}`.
	 * `visitors` are the bots its @s ask that aren't members, by their keys.
	 */
	async function recipients(
		id,
		message,
		{ explicit = undefined, fallback = () => lastAsked(id), director = true } = {},
	) {
		const joining = director ? await invited(id, message.body, message.person) : []
		const chosen = (picked) => ({ ...picked, visitors: joining.map(agentKeyFor) })
		const and = (to) =>
			inMentionOrder(message.body, [
				...to,
				...joining.filter((bot) => !to.some((one) => one.home === bot.home)),
			])
		const directed = director && (await hooks.direct?.(id, message, explicit === undefined))
		if (directed?.mention) return chosen({ ...directed, to: and(directed.to) })
		// Mentions-only: only @mentions and named recipients get an answer
		if (director && !explicit && !joining.length && (await thread(id)).mentionsOnly)
			return chosen({ to: [], picked: MENTIONS_ONLY })
		// Naming a bot that isn't here asks it, so the message isn't free for the director to pick for
		if (directed?.direct) return chosen(joining.length ? { to: joining } : { to: [], direct: true })
		if (directed) return chosen({ ...directed, to: and(directed.to) })
		// Opening @s ask those bots alone, whomever `to` names, as they would a member
		if (joining.length) return chosen({ to: joining })
		if (explicit) return chosen({ to: await explicit() })
		if (director) {
			const here = await agentsHere(id)
			if (here.length > 1) {
				const agent = here.find((one) => !one.name)
				return chosen({
					to: agent ? [agent] : [],
					picked: `Pick failed: the director is unavailable. ${agent ? "The thread's agent answers." : 'No thread agent to answer; @mention a bot.'}`,
				})
			}
		}
		return chosen({ to: await fallback(), solo: director && !explicit })
	}

	/**
	 * Whom a bot's answer asks, `{to, visitors}`: the bots its opening @s name, as the director allows, and those that
	 * aren't members answer as visitors, as they would for a person.
	 */
	async function handedOver(id, message) {
		const directed = await hooks.direct?.(id, { ...message, answer: true }, false)
		if (!directed) return { to: [], visitors: [] }
		const joining = (await invited(id, message.body)).filter(
			(bot) => bot.name !== message.author && !directed.to.some((one) => one.home === bot.home),
		)
		return {
			to: inMentionOrder(message.body, [...directed.to, ...joining]),
			visitors: joining.map(agentKeyFor),
		}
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
	async function answering(tx, id, row, re) {
		if (re === undefined) return undefined
		if (
			!Array.isArray(re) ||
			!re.length ||
			!re.every((asked) => Number.isSafeInteger(asked) && asked > 0)
		)
			throw new Error('re is the ids of the questions it answers')
		const questions = await hooks.questions?.(tx, id, row, re)
		const open = new Set(
			questions?.filter((question) => !question.outcome).map(({ entry }) => entry.id),
		)
		for (const asked of re)
			if (!open.has(asked)) throw new Error(`Question ${asked} isn't open in this thread`)
		return [...new Set(re)]
	}

	/** The questions people's `messages` answer, each by its id to its first line, which the agent reads with the answer */
	async function questionsAnswered(id, messages) {
		const ids = new Set(messages.flatMap(({ data }) => (isReply(data) ? (data.re ?? []) : [])))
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
			{ author, body, person: true },
			{ explicit: 'to' in input ? () => resolveEach(input.to, id) : undefined },
		)
		mayAsk(to)
		const blocked = await checkModelAccess(to, { person: true })
		if (blocked) throw Object.assign(new Error(blocked.reason), { status: 403 })
		const result = await once(requestId, sendScope(id), async (tx) => {
			const row = await tx.doc(Thread, id)
			const re = await answering(tx, id, row, input.re)
			if (row.hidden) await unarchiveIn(tx, id)
			// The draft this message was written in goes with its send, so a reload or another device never brings it back
			const draft = requestId && (await tx.doc(Draft, draftOf(id, author), null))
			const before = new Set(Object.keys(row.agents))
			// Only a person's new invitation can bring a removed bot back, not a reply or a delayed pick.
			for (const key of to.map(agentKeyFor)) {
				if (!row.agents[key]?.removed || !('to' in input || visitors.includes(key))) continue
				delete row.agents[key].removed
				before.delete(key)
			}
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
				'to' in input ? to.filter((one) => one.name).map(agentKeyFor) : [],
			)
			if (draft && draft.key === input.key) emptySent(draft, input.key, { pick: null })
			return sent
		})
		return answerOf(result)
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
		const to = await resolveTo({ ...was, runner }, undefined, !was.thinking)
		const blocked = await checkModelAccess([to], { person: true })
		if (blocked) throw Object.assign(new Error(blocked.reason), { status: 403 })
		const { admission } = agents[key]
		// Queued admissions follow the runner themselves. Only a turn already submitted needs restarting.
		const restart =
			was.runner !== runner &&
			!runners.isOnline(was.runner) &&
			admission &&
			(await harness.getTask(admission.admit, context))?.state.status === 'terminal'
		await commit(async (tx) =>
			reconfigure(tx, (await tx.doc(Thread, threadId)).agents[key], to, threadId),
		)
		if (restart) await askAgain(threadId, key, was.runner, to, admission)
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
			for (const [key, recipient] of Object.entries(row.agents)) {
				if (unseen(recipient, messageId)) {
					taken.push({ recipient })
					continue
				}
				const inbox = await tx.doc(InboxDoc, recipient.conversation)
				const item = inbox.items.find(
					(one) => one.entry?.kind === DELIVERY && one.entry.data?.held?.includes(messageId),
				)
				// A bot may have passed this message as a visitor without ever reading it.
				if (
					!item &&
					(key === AGENT ||
						(await firstIn(
							(cursor) =>
								tx.scanEntries(
									{ conversationId: recipient.conversation, minEntryId: messageId + 1 },
									50,
									cursor,
								),
							(entry) => entry.kind === DELIVERY && entry.data.held.includes(messageId),
						)))
				)
					throw new Error('Already read: an agent has picked it up')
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
			for (const hook of hooks.withdrawn) await hook(tx, threadId, messageId)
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
		const { ownCheckout } = hooks
		if (checkout === undefined || checkout === 'main') return undefined
		if (checkout !== 'own') throw new Error("checkout is 'main' or 'own'")
		if (!ownCheckout) throw new Error('A checkout of its own needs the checkouts module on')
		const at = to.findIndex((one) => !one.name)
		if (!message || at < 0)
			throw new Error("A checkout of its own is for the thread's agent: ask a model@runner")
		return { at, place: await ownCheckout(to[at]) }
	}

	/**
	 * A thread, and with a `body` its first message, in one commit: never a thread without the message it was made for.
	 * Opening @s ask only those bots. With a model in `to` they visit its thread; with bots alone in `to`, those bots
	 * join when asked. Under the author's new-thread draft key, the same commit empties that draft but for its pick.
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
		const fallback = !('to' in first) && 'fallback' in first && first.checkout !== 'own'
		let mentioned = []
		if (message && message.body.includes('@')) {
			// Resolve by home even if someone forgets a bot and reuses its name while Jev decides.
			const homes = Object.entries((await hooks.homesOf?.()) ?? {})
			const byName = new Map(homes.map(([home, name]) => [name, Number(home)]))
			const names = [...byName.keys()]
			const opening = summoned(message.body, names)
			const extra =
				fallback && hooks.firstBots ? await hooks.firstBots(message.body, names, opening) : []
			mentioned = await Promise.all(
				[...opening, ...extra].map((name) => resolveIn(undefined, { home: byName.get(name) })),
			)
		}
		// With no deliberate pick the invited bots start the thread as members instead of the default agent.
		const picked = 'to' in first ? first.to : first.fallback
		const explicit =
			fallback && mentioned.length
				? mentioned
				: await resolveEach(message ? (picked ?? null) : null, undefined)
		const named = [...explicit, ...mentioned].filter(
			(one, at, all) => !one.name || all.findIndex((other) => other.name === one.name) === at,
		)
		if (message) {
			mayAsk(named)
			const blocked = await checkModelAccess(named, { person: true })
			if (blocked) throw Object.assign(new Error(blocked.reason), { status: 403 })
		}
		const placing = await checkoutOf(first.checkout, named, message)
		return once(requestId, 'create thread', async (tx) => {
			const draft =
				message && key !== undefined && (await tx.doc(Draft, draftOf(NEW, person), null))
			const id = await startThread(tx, title, parent, tools)
			if (!message) return { id }
			if (placing) named[placing.at] = await placing.place(tx, id, title)
			// Opening @s ask those bots alone; a model `to` names becomes the thread's agent, there for later, without being asked
			const to = mentioned.length
				? named.filter((one) => mentioned.some((bot) => bot.name === one.name))
				: named
			if (mentioned.length)
				for (const one of named.filter((item) => !item.name)) await addAgent(tx, id, one)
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
			const members = explicit.every((one) => one.name) ? explicit.map(agentKeyFor) : []
			await seat(tx, id, new Set(members), mentioned.map(agentKeyFor))
			// Its pick stays, for the next new thread
			if (draft && draft.key === key) emptySent(draft, key)
			return { id, ...result }
		})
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

	/** Keep its conversation for history, including what it already read. */
	async function removeBot(id, { home }) {
		if (!Number.isSafeInteger(home) || home <= 0) throw new Error('Give the bot’s home thread id')
		await conversation(id)
		return commit(async (tx) => {
			if (id === home || (await hooks.rewritesItselfIn?.(tx, String(home), id)))
				throw new Error('You can’t remove a bot from its own home or dreams')
			const { agents } = await tx.doc(Thread, id)
			const agent = agents[home]
			if (!agent) throw new Error(`No bot with home ${home} in thread ${id}`)
			agent.removed = true
			delete agent.visiting
			return { home }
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

	/** A question dismissed here or inherited dismissed: the nearest thread that dismissed it has the newest
	 * thread id. Its trail step follows the notice, so a cut right on the notice includes that dismissal too. */
	async function dismissedAt(id, point, notice) {
		return sqlTables.exact((all) =>
			all(
				`select message_id as id from arbe_dismissed dismissed
			where thread_id = ? and (message_id = ? or (
				select step.id from arbe_trail step join arbe_ancestry a on a.ancestor_id = step.thread_id
				where step.message_id = dismissed.message_id and step.kind = 'question-dismissed' and a.thread_id = dismissed.thread_id
				order by step.thread_id desc limit 1) < ?)`,
				id,
				notice ?? null,
				point,
			).map((question) => question.id),
		)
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
		const dismissed = source.dismissed.length
			? await dismissedAt(id, point, shown.at(-1)?.data.dismisses)
			: []
		const forkTitle = title?.trim() || `${source.title} (fork)`
		const fork = await handle.fork(
			point,
			{
				...ownerless,
				init: async (tx, forkId) => {
					const doc = await tx.doc(Thread, forkId)
					Object.assign(doc, {
						tools: source.tools,
						dismissed,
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
					// Fork the work without bringing back a bot or making a visitor a member.
					for (const key of Object.keys(row)) {
						if (source.agents[key].visiting) row[key].visiting = true
						if (source.agents[key].removed) row[key].removed = true
					}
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
		for (const hook of hooks.archiving) await hook(tx, id)
		const row = await tx.doc(Thread, id)
		if (!row.hidden) await trailed(tx, id, undefined, 'archived')
		row.hidden = true
	}

	async function unarchiveIn(tx, id) {
		const row = await tx.doc(Thread, id)
		if (!row.hidden) return
		await trailed(tx, id, undefined, 'unarchived')
		row.hidden = false
	}

	async function archiveThread(id, archived, requestKey) {
		await conversation(id)
		return once(scopedKey(`archive ${id}`, requestKey), `archive ${id}`, async (tx) => {
			if (archived) await archiveIn(tx, id)
			else await unarchiveIn(tx, id)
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
		handedOver,
		seat,
		sendEntry,
		questionsAnswered,
		moveAgent,
		removeBot,
		withdraw,
		startThread,
		createThread,
		setTitle,
		setTitleIn,
		setTools,
		setMentionsOnly,
		forkThread,
		compactingAt,
		compact,
		archiveIn,
		unarchiveIn,
		archiveThread,
		markRead,
	}
}
