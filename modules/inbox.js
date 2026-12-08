/**
 * Agents can leave a question for a person; it waits on them while the agent goes on with its own work.
 * The `inbox` feed and `/api/inbox` list shared questions only. Failures and unread answers come from `threads`.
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
			'The question is a message in this thread, and their inbox shows it with a link here, so the thread keeps the context. Keep it to what they need to answer from a phone, a few lines:\n' +
			'- First line, a plain subject saying what you need, the way a person titles an email: "Pick the cache size", "Can I push the house name?".\n' +
			'- The options or the exact change, shown: the words, command or setting as it would be, a link.\n' +
			'- Your pick, and why, in a line.\n' +
			'What you did, found or tested goes in your answer, not the question; no ids, paths or commit hashes.\n' +
			'Put `![](path)` in the body to attach a picture from your runner, as in an answer.\n' +
			'Use links the person can open from their device, not localhost or a runner-only address.\n\n' +
			"If another thread already has this question open, a worker's say, don't ask again; point to that one.\n" +
			"An approval that rests on a review waits for the reviewer's verdict on the version you're asking about.\n" +
			'If their answer is a question, answer it, and if the decision still waits, ask again with that answer in the body.\n' +
			'If the person answers without replying to the question, even with a plain yes in this thread, use `withdraw` on that question before acting on the answer.',
		parameters: obj({
			body: opt(
				str({
					description:
						'The question: its subject on the first line, then the options and your pick',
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
			if (withdraw !== undefined) return withdrawQuestion(withdraw, question, api)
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
							text: `Asked (question ${entry.entry}). It shows in this thread as you wrote it and waits in their inbox until they answer or dismiss it, so your answer doesn't restate or announce it. Go on with whatever does not depend on the answer, or end your turn; their answer arrives as a message that names it.`,
						},
					],
				}
			})
		},
	})

	async function withdrawQuestion(why, question, api) {
		const reason = why.trim()
		if (!reason) throw new Error('withdraw says why, in a few words')
		const { thread, key } = await core.home(api.conversationId)
		const author = writtenTo(await core.agentOf(api.conversationId, key))
		return core.once(`ask_person ${api.taskId}`, 'ask_person', async (tx) => {
			const row = await core.threadIn(tx, thread)
			const candidates = await questions(thread, row, question, tx)
			let found
			for (const candidate of candidates) {
				if ((await core.writerKey(row, candidate.entry.data)) !== key) continue
				if (candidate.outcome)
					return {
						output: [
							{ type: 'text', text: `Question ${question} was already ${candidate.outcome}.` },
						],
					}
				found = candidate.entry
				break
			}
			if (!found) {
				if (candidates.length)
					throw new Error('Only the agent that asked a question can withdraw it')
				throw new Error(
					question === undefined
						? 'No question is open in this thread'
						: `No question ${question} in this thread`,
				)
			}
			await core.send(
				tx,
				thread,
				{
					author,
					body: reason,
					withdraws: found.id,
					conversation: api.conversationId,
				},
				{ member: true },
			)
			await core.trailed(tx, thread, found.id, 'question-withdrawn', {
				by: author,
				why: reason,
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

	async function questionItemsOf(thread) {
		const row = await core.thread(thread)
		if (!row || row.hidden) return []
		const facts = await core.factsOf(thread)
		if (facts && !facts.question) return []
		const questions = await openQuestions(thread, row)
		return Promise.all(
			questions.map(async (question) => {
				const key = await core.writerKey(row, question.data)
				return {
					thread,
					kind: 'question',
					question: addressed(thread, question),
					asker: (key && row.agents[key]?.conversation) ?? null,
				}
			}),
		)
	}
	const questionItems = async (threads) => (await Promise.all(threads.map(questionItemsOf))).flat()
	const time = (item) => item.question.data.createdAt ?? ''
	/** A fork has its own row for a question it inherited. */
	const keyOf = (item) => `question ${item.thread} ${item.question.id}`
	const listQuestions = async () =>
		(await questionItems(core.threadIds())).sort((left, right) =>
			time(left) < time(right) ? 1 : -1,
		)
	core.feed.define('inbox', {
		keyOf,
		all: listQuestions,
		rows: async (threads, _reader, _param, _query, state) => {
			const touched = new Set(threads)
			const rows = new Map((await questionItems(threads)).map((item) => [keyOf(item), item]))
			for (const [key, { row }] of state.rows)
				if (touched.has(row.thread) && !rows.has(key)) rows.set(key, null)
			return rows
		},
		match: core.threadMatch,
	})

	async function serve(threadId, _query, body, reader) {
		if (threadId === undefined) {
			if (body !== undefined) throw new Error('Dismiss a question in its thread')
			return listQuestions()
		}
		const dismiss = body?.dismiss
		if (!Number.isInteger(dismiss)) throw new Error('dismiss is the question message id')
		await core.conversation(threadId)
		const open = (await openQuestions(threadId, await core.thread(threadId))).some(
			(question) => question.id === dismiss,
		)
		const request = `dismiss ${threadId}`
		return core.once(core.scopedKey(request, body.key), request, async (tx) => {
			const row = await core.threadIn(tx, threadId)
			if (!open || row.dismissed.includes(dismiss)) return { dismissed: null }
			row.dismissed.push(dismiss)
			await core.trailed(tx, threadId, dismiss, 'question-dismissed', { by: reader })
			return { dismissed: dismiss }
		})
	}

	/** Open questions newest first, or one numbered question with its outcome in this thread. */
	async function questions(id, row, number = undefined, tx = undefined) {
		const closed = new Map()
		const found = []
		await core.latestMessage(
			id,
			(entry) => {
				const { data } = entry
				if (data.withdraws !== undefined) closed.set(data.withdraws, 'withdrawn')
				else if (isReply(data)) for (const asked of data.re ?? []) closed.set(asked, 'answered')
				else if (data.waitingOnPerson) {
					const outcome = row.dismissed.includes(entry.id) ? 'dismissed' : closed.get(entry.id)
					if (number === undefined ? !outcome : entry.id === number) found.push({ entry, outcome })
					if (entry.id === number) return true
				}
				return false
			},
			undefined,
			tx,
		)
		return found
	}

	const openQuestions = async (id, row) =>
		(await questions(id, row)).reverse().map(({ entry }) => entry)
	/** Each thread with a question no person answered in it and its asker didn't withdraw, from the read model's
	 * tables; one dismissed counts, which `openQuestions` then reads */
	const unanswered = (all) =>
		all(
			`select distinct asked.thread_id as id from arbe_messages asked
			where asked.kind = 'question'
				and not exists (select 1 from arbe_replies reply join arbe_messages answer on answer.id = reply.message_id
					where reply.to_id = asked.id and answer.thread_id = asked.thread_id and answer.kind in ('said', 'withdrew'))`,
		).map((row) => row.id)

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
						"Use ask_person for any decision only the person can make, not only when you're stuck, never for what the code or thread already answers. If a lead asks you to post a question only the person can answer, use ask_person, not a chat message. The question shows in this thread as you wrote it, and the answer comes here; your answer doesn't restate, summarise or announce it.",
				},
			],
		}),
		serve,
		openQuestions,
		unanswered,
		posted,
	}
}
