/**
 * Agents can leave a question for a person; it waits on them while the agent goes on with its own work. A thread can
 * hold several at once, each open until a person answers it, with a message that names it in `re`, or dismisses it. A
 * person's other messages in the thread leave it open, and so does every agent's message, the asker's or another's,
 * and a scheduled task's run posted in a person's name. Every open question also lists in one inbox, answered from
 * there. On by default; MODULES=-inbox turns it off.
 *
 * `GET /api/inbox` answers the open questions, newest first, one item each: `{thread, kind: 'question', question,
 * asker}`, `question` being the `ask_person` message as the thread holds it and `asker` the conversation of the agent
 * that asked, whom an answer goes to. The agent that asked can also take one back (`ask_person {withdraw}`, once the
 * answer reached it another way). Everyone sees them; the trail says who answered, dismissed or withdrew each. The
 * failed runs and unread answers the inbox lists under them are the thread list's own, each row's `unread`.
 * `POST /api/threads/:id/inbox {dismiss: <message id>}` closes that question without answering it, if it's still open
 * (else it answers `{dismissed: null}`). The thread keeps its dismissed questions' ids, so every device agrees.
 */
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { writtenTo } from '../lib/util.js'
import { isReply } from '../client/reply.js'
import { addressed } from '../server/images.js'

export const on = true

export function server(core) {
	const askPerson = defineTool({
		name: 'ask_person',
		description:
			'Leave the person what only they can do: a decision, an approval, or a step like a login or a secret only they hold. Returns at once; their answer comes to this thread later, as a message naming the question. It waits in their inbox until answered or dismissed; if dismissed and it still matters, ask again.\n\n' +
			'They read it days later, alone, with no memory of this work. Write it to stand by itself:\n' +
			'- First line, its name: Do, Choose or Approve and one to three words, like "Choose: cache size".\n' +
			"- What's being decided, and what waits on it.\n" +
			'- The options or the exact change, shown: the words, command or setting as it would be, Before and After, a link.\n' +
			'- Your pick, and why, in a line.\n' +
			'No ids, paths, commit hashes, or anything that points back ("the above").\n' +
			'Put `![](path)` in the body to attach a picture from your runner, as in an answer.\n' +
			'Use links the person can open from their device, not localhost or a runner-only address.\n\n' +
			"If another thread already has this question open, a worker's say, don't ask again; point to that one.\n" +
			'If their answer is a question, answer it, and if the decision still waits, ask again with that answer in the body.\n' +
			'If the answer reached you another way, say in another thread, take the question back with `withdraw`.',
		parameters: obj({
			body: opt(
				str({
					description:
						'The question: its name on the first line, then what they need to answer it cold',
				}),
			),
			withdraw: opt(
				str({
					description:
						'Instead of a body: why you take your open question back, like "answered in thread 12". Only the asker can.',
				}),
			),
			question: opt(
				num({
					description:
						'With withdraw, which open question, by the number asking gave; else your newest',
				}),
			),
		}),
		replay: 'safe',
		execute: async ({ body, withdraw, question }, api, context) => {
			if (withdraw !== undefined && body !== undefined)
				throw new Error('Give a body to ask, or withdraw to take a question back, not both')
			if (withdraw !== undefined) return unask(withdraw, question, api)
			if (!body?.trim()) throw new Error('body is required')
			const request = `ask_person ${api.taskId}`
			const saved = await core.receipt(request, 'ask_person')
			if (saved) return saved.result
			const { thread, key } = await core.home(api.conversationId)
			const author = writtenTo(await core.agentOf(api.conversationId, key))
			/** The messages this turn answers, so a task its own turn set doesn't run on its question */
			const held = await core.heldNow(api.conversationId)
			const { words, images } = await core.shown(
				api.conversationId,
				body.trim(),
				context.abortSignal,
			)
			context.abortSignal.throwIfAborted()
			return core.once(request, 'ask_person', async (tx) => {
				const entry = await core.send(
					tx,
					thread,
					{
						author,
						body: words,
						...(images ? { images } : {}),
						waitingOnPerson: true,
						conversation: api.conversationId,
					},
					{ member: true },
				)
				await core.trailed(tx, thread, entry.entry, 'asked', {
					by: author,
					held,
				})
				return {
					output: [
						{
							type: 'text',
							text: `Asked (question ${entry.entry}). It waits in their inbox and in this thread until they answer or dismiss it. Go on with whatever does not depend on the answer, or end your turn; their answer arrives as a message that names it.`,
						},
					],
				}
			})
		},
	})

	/** A question's inbox item: it, and the conversation of the agent that asked, whom an answer from the inbox goes to */
	async function questionItem(thread, row, question) {
		const key = await core.writerKey(row, question.data)
		const asker = (key && row.agents[key]?.conversation) ?? null
		return {
			thread,
			kind: 'question',
			question: addressed(thread, question),
			asker,
		}
	}

	/**
	 * Takes back one of the thread's open questions the agent calling asked, `question` or else its newest: a message
	 * that `withdraws` it, which closes it as an answer would, and a trail step that says who withdrew it and why, never
	 * that it was answered.
	 */
	async function unask(why, question, api) {
		if (!why.trim()) throw new Error('withdraw says why, in a few words')
		const { thread, key } = await core.home(api.conversationId)
		const author = writtenTo(await core.agentOf(api.conversationId, key))
		const row = await core.thread(thread)
		const open = await openQuestions(thread, row)
		const mine = []
		for (const one of open) if ((await core.writerKey(row, one.data)) === key) mine.push(one)
		const found = question === undefined ? mine.at(-1) : mine.find((one) => one.id === question)
		return core.once(`ask_person ${api.taskId}`, 'ask_person', async (tx) => {
			if (!found)
				throw new Error(
					open.length
						? 'Only the agent that asked a question can withdraw it'
						: 'No question is open in this thread',
				)
			await core.send(
				tx,
				thread,
				{
					author,
					body: why.trim(),
					withdraws: found.id,
					conversation: api.conversationId,
				},
				{ member: true },
			)
			await core.trailed(tx, thread, found.id, 'question-withdrawn', {
				by: author,
				why: why.trim(),
			})
			return {
				output: [
					{
						type: 'text',
						text: 'Withdrawn. The thread no longer waits on them, and the question left their inbox.',
					},
				],
			}
		})
	}

	/** A thread's open questions, oldest first; an archived one holds none */
	async function itemsOf(thread) {
		const row = await core.thread(thread)
		if (!row || row.hidden) return []
		const facts = await core.factsOf(thread)
		const questions = !facts || facts.question ? await openQuestions(thread, row) : []
		return Promise.all(questions.map((question) => questionItem(thread, row, question)))
	}
	const time = (item) => item.question.data.createdAt ?? ''
	/** A question is its own row, in each thread that shows it, a fork too */
	const keyOf = (item) => `question ${item.thread} ${item.question.id}`

	/** Every thread's, newest first */
	const list = async () =>
		(await Promise.all(core.threadIds().map(itemsOf)))
			.flat()
			.sort((a, b) => (time(a) < time(b) ? 1 : -1))
	core.feed.define('inbox', {
		keyOf,
		all: list,
		/** A touched thread's items, and nothing under the keys it had before but those */
		rows: async (threads, _reader, _param, _query, state) => {
			const touched = new Set(threads)
			const items = (await Promise.all(threads.map(itemsOf))).flat()
			const now = new Map(items.map((item) => [keyOf(item), item]))
			const gone = [...state.rows.entries()]
				.filter(([key, { row }]) => touched.has(row.thread) && !now.has(key))
				.map(([key]) => [key, null])
			return [...now, ...gone]
		},
		match: core.threadMatch,
	})

	async function serve(threadId, _query, body, reader) {
		if (threadId === undefined) {
			if (body !== undefined) throw new Error('Dismiss a question in its thread')
			return list()
		}
		if (!Number.isInteger(body?.dismiss)) throw new Error('dismiss is the question message id')
		await core.conversation(threadId)
		const open = (await openQuestions(threadId, await core.thread(threadId))).some(
			(question) => question.id === body.dismiss,
		)
		return core.once(
			core.scopedKey(`dismiss ${threadId}`, body.key),
			`dismiss ${threadId}`,
			async (tx) => {
				const row = await core.threadIn(tx, threadId)
				if (!open || row.dismissed.includes(body.dismiss)) return { dismissed: null }
				row.dismissed.push(body.dismiss)
				await core.trailed(tx, threadId, body.dismiss, 'question-dismissed', {
					by: reader,
				})
				return { dismissed: body.dismiss }
			},
		)
	}

	/**
	 * The thread's open questions, oldest first: each `ask_person` message no person has answered (isReply, naming it in
	 * `re`), its asker didn't withdraw (`withdraws`), and none dismissed. Read from the thread's messages kept in
	 * memory, newest first, so an answer is seen before its question.
	 */
	async function openQuestions(id, row) {
		const answered = new Set()
		const open = []
		await core.latestMessage(id, (entry) => {
			if (entry.data.withdraws !== undefined) answered.add(entry.data.withdraws)
			else if (isReply(entry.data)) for (const asked of entry.data.re ?? []) answered.add(asked)
			else if (
				entry.data.waitingOnPerson === true &&
				!answered.has(entry.id) &&
				!row.dismissed.includes(entry.id)
			)
				open.push(entry)
			return false
		})
		return open.reverse()
	}
	/** Each thread with a question no person answered in it and its asker didn't withdraw, from the read model's
	 * tables; one dismissed counts, which `openQuestions` then reads */
	const unanswered = (all) =>
		all(
			`select distinct asked.thread_id as id from arbe_messages asked
			where asked.kind = 'question'
				and not exists (select 1 from arbe_replies reply join arbe_messages answer on answer.id = reply.message_id
					where reply.to_id = asked.id and answer.thread_id = asked.thread_id and answer.kind in ('said', 'withdrew'))`,
		).map((row) => row.id)

	/** A person's answer: the trail says who answered each question it names */
	async function posted(tx, threadId, entry) {
		if (!isReply(entry.data)) return
		for (const asked of entry.data.re ?? [])
			await core.trailed(tx, threadId, asked, 'question-answered', {
				by: entry.data.author,
			})
	}

	return {
		extension: defineExtension({
			name: 'arbe.inbox',
			tools: [askPerson],
			sections: [
				{
					key: 'inbox',
					tag: false,
					render: () =>
						"Use ask_person for any decision only the person can make, not only when you're stuck, never for what the code or thread already answers. The answer comes to this thread; don't repeat the question in your answer.",
				},
			],
		}),
		serve,
		openQuestions,
		unanswered,
		posted,
	}
}
