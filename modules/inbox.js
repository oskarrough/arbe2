/**
 * Agents can leave a question for a person; it waits on them while the agent goes on with its own work.
 * The `inbox` feed and `/api/inbox` list shared questions only. Failures and unread answers come from `threads`.
 */
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'
import { audioInText } from '../client/audio.js'
import { writtenTo } from '../client/to.js'
import { firstLine } from '../lib/messages.js'
import { isReply } from '../client/reply.js'
import { addressed } from '../server/images.js'

export const on = true

/** The most a question's words may hold, pictures aside, so it reads on a phone's lock screen */
const ASK_CAP = 400

/** A question as seen in each thread that shows it. Only replies visible there and dismissals in that thread count. */
export const THREAD_QUESTIONS = `select asked.shown_in_thread_id as thread_id, asked.thread_id as source_id, asked.id,
	exists (select 1 from arbe_dismissed where thread_id = asked.shown_in_thread_id and message_id = asked.id) as dismissed,
	(select min(reply.message_id) from arbe_replies reply join arbe_thread_messages answer on answer.id = reply.message_id
		where reply.to_id = asked.id and answer.shown_in_thread_id = asked.shown_in_thread_id
			and answer.kind in ('said', 'withdrew')) as reply_id
	from arbe_thread_messages asked where asked.kind = 'question'`
export const OPEN_QUESTIONS = `select thread_id, id from (${THREAD_QUESTIONS}) where not dismissed and reply_id is null`

export function server(core) {
	const askPerson = defineTool({
		name: 'ask_person',
		description:
			'Leave the person what only they can do: a decision, an approval, or a step like a login or a secret only they hold. Returns at once; their answer comes to this thread later, as a message naming the question. It waits in their inbox until answered or dismissed; if dismissed and it still matters, ask again.\n\n' +
			'Ask as you would in a text message. If something’s stuck, start with what’s wrong so they can spot it in the short sidebar preview. Ask directly for the step you need, with a link to do it. Don’t turn that step into a choice or recommend it back to them. For a real choice, ask about the trade-off in plain words. Skip what the options have in common. Say which you’d pick and why when it helps. For approval, make clear exactly what they’d be agreeing to.\n\n' +
			'Keep it short enough to answer on a phone. The inbox links back here, so leave the process, mocks, lists of changes, ids, paths and commit hashes in the thread.\n' +
			'Put `![](path)` in the body to attach a picture from your runner, as in an answer.\n' +
			'Use links the person can open from their device, not localhost or a runner-only address.\n\n' +
			'Something that is their call but easy to undo, and not one they asked you to ask about first, is no question: go ahead, and say in your answer "doing X unless you say otherwise", with a screenshot when it is visual.\n\n' +
			'Before asking about delegated work, read the worker’s thread with threads, even if their answer mentions no question. If any thread already has the question open, point to it instead of asking again.\n' +
			"An approval that rests on a review waits for the reviewer's verdict on the version you're asking about.\n" +
			'If they say no and suggest edits, show the revision in chat. Don’t proceed with what they declined or ask again unless they request it.\n' +
			'If their answer is a question, answer it. If they ask what you mean, explain what changes for them without introducing technical names. If the decision still waits, ask again with that answer in the body.\n' +
			'If the person answers without replying to the question, even with a plain yes in this thread, use `withdraw` on that question before acting on the answer.',
		parameters: obj({
			body: opt(
				str({
					description: `The message itself, no heading or greeting. Make the problem or decision clear in the first few words. At most ${ASK_CAP} characters besides pictures`,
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
			const questionLength = words.replace(audioInText, '').trim().length
			if (!questionLength) throw new Error('Not asked: ask in words, not just a picture')
			if (questionLength > ASK_CAP)
				throw new Error(
					`Not asked: ${questionLength} characters, and a question holds ${ASK_CAP}, pictures aside. Keep only what they need to act or decide. Leave the detail in this thread, which their inbox links to, or attach a picture with ![](path). To approve a long command or link, put it whole in your answer and ask a short question that names it.`,
				)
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
					{ member: true, origin: { held, callId: api.callId } },
				)
				await core.trailed(tx, thread, entry.entry, 'asked', {
					by: author,
					held,
				})
				return {
					output: [
						{
							type: 'text',
							text: `Asked (question ${entry.entry}). They see it here and in their inbox. Continue any independent work. Report only what’s new, not the question or that you’re waiting for an answer. If there’s nothing else, end with no text. Their answer comes here naming the question.`,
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
		const held = await core.heldNow(api.conversationId)
		return core.once(`ask_person ${api.taskId}`, 'ask_person', async (tx) => {
			const row = await core.threadIn(tx, thread)
			const [candidate] = await questions(
				tx,
				thread,
				row,
				question === undefined ? undefined : [question],
				key,
			)
			if (!candidate)
				throw new Error(
					question === undefined
						? 'No question is open in this thread'
						: `No question ${question} in this thread`,
				)
			if (candidate.outcome)
				return {
					output: [
						{ type: 'text', text: `Question ${question} was already ${candidate.outcome}.` },
					],
				}
			const found = candidate.entry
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
				held,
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

	/** The open questions of `threads`, or of every thread, as inbox rows: one read of the tables, from their questions */
	async function questionItems(threads = undefined) {
		const asked = await core.exact((all) =>
			threads?.length === 1 ? open(all, threads[0]) : open(all),
		)
		const wanted = threads && new Set(threads)
		const byThread = Map.groupBy(
			asked.filter((found) => !wanted || wanted.has(found.thread_id)),
			(found) => found.thread_id,
		)
		const items = await Promise.all(
			[...byThread].map(async ([thread, found]) => {
				const row = await core.thread(thread)
				if (!row || row.hidden) return []
				return Promise.all(
					found.map(async ({ id }) => {
						const question = await core.entry(id)
						const key = core.writerKey(row, question.data)
						return {
							thread,
							kind: 'question',
							question: addressed(thread, question),
							asker: (key && row.agents[key]?.conversation) ?? null,
						}
					}),
				)
			}),
		)
		return items.flat()
	}
	const time = (item) => item.question.data.createdAt ?? ''
	/** A fork has its own row for a question it inherited. */
	const keyOf = (item) => `question ${item.thread} ${item.question.id}`
	const listQuestions = async () =>
		(await questionItems()).sort((left, right) => (time(left) < time(right) ? 1 : -1))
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
		const request = `dismiss ${threadId}`
		return core.once(core.scopedKey(request, body.key), request, async (tx) => {
			const row = await core.threadIn(tx, threadId)
			const [question] = await questions(tx, threadId, row, [dismiss])
			if (!question || question.outcome) return { dismissed: null }
			await core.send(tx, threadId, {
				author: 'Inbox',
				posted: true,
				dismisses: dismiss,
				body: `Dismissed: “${firstLine(question.entry.data.body)}”`,
			})
			row.dismissed.push(dismiss)
			await core.trailed(tx, threadId, dismiss, 'question-dismissed', {
				by: reader,
			})
			return { dismissed: dismiss }
		})
	}

	/** In the commit that closes them, before its writes: the named questions, or the asker's newest open one. */
	async function questions(tx, id, row, numbers, asker = undefined) {
		const wanted = numbers && new Set(numbers)
		const oldest = numbers?.reduce((left, right) => Math.min(left, right)) ?? 0
		const closed = new Map()
		const found = []
		let another = false
		await core.latestMessage(
			id,
			(entry) => {
				if (entry.id < oldest) return true
				const { data } = entry
				if (data.withdraws !== undefined) closed.set(data.withdraws, 'withdrawn')
				else if (isReply(data)) for (const asked of data.re ?? []) closed.set(asked, 'answered')
				else if (data.waitingOnPerson) {
					const outcome = row.dismissed.includes(entry.id) ? 'dismissed' : closed.get(entry.id)
					if (wanted ? !wanted.has(entry.id) : outcome) return false
					if (asker !== undefined && core.writerKey(row, data) !== asker) {
						another = true
						return Boolean(wanted)
					}
					found.push({ entry, outcome })
					return !wanted || found.length === wanted.size
				}
				return false
			},
			undefined,
			tx,
		)
		if (another && !found.length)
			throw new Error('Only the agent that asked a question can withdraw it')
		return found
	}

	const ONE = `${OPEN_QUESTIONS} and thread_id = ? order by id`
	const EVERY = `${OPEN_QUESTIONS} order by thread_id, id`
	const open = (all, id = undefined) => (id === undefined ? all(EVERY) : all(ONE, id))

	/** A thread's open questions, oldest first */
	const openQuestions = async (id) => {
		const asked = await core.exact((all) => open(all, id))
		return Promise.all(asked.map((found) => core.entry(found.id)))
	}
	/** The threads where a question waits, or whether one waits in `id`, for `listFacts` in its own read */
	const unanswered = (all, id = undefined) => [
		...new Set(open(all, id).map((found) => found.thread_id)),
	]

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
						"Before asking, decide what you’d do. If the choice is obvious, low-risk and yours to make, do it. Use ask_person for decisions and approvals only the person can give, even when you're not stuck. Use it too if a lead needs their choice or a fact only they know. Never ask what the code or thread already answers. Before asking for access, check past threads or the docs for the least access that works, even if a worker named a role. If you need a step only the person can take, use ask_person, not chat. Keep invitations to try something and report back in chat unless the work depends on their answer. Keep optional advice and questions that explore an idea in chat unless asked to put them in the Inbox. The question shows in this thread as you wrote it, and the answer comes here; your answer doesn't restate, summarise or announce it.",
				},
			],
		}),
		serve,
		questions,
		listQuestions,
		openQuestions,
		unanswered,
		posted,
	}
}
