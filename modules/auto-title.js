/** Polishes a default thread title once after its first answer, leaving chosen titles alone;
 * a thread an agent starts is titled at once, its own title kept when it keeps the rules.
 *
 * `auto-title.model` in arbe.json picks the model, as `provider/model:thinking`, optionally `@runner`. Left empty,
 * it's Sonnet at low thinking, then Luna low, then the thread's own model.
 */
import { defineDoc, defineExtension, defineTask } from '@earendil-works/pi-durable'
import { messageText } from '../client/message-text.js'
import { complete, addressOnline, configuredModel, smallModels } from '../lib/side-models.js'
import { AGENT } from '../client/to.js'
import { background, finished } from '../lib/durable.js'
import { defaultTitle } from '../client/title.js'
import { messagesAt } from './memory.js'

export const on = true

/** The rules, as the send tool tells agents where they pick a title; SYSTEM_PROMPT holds them in full */
export const TITLE_RULES =
	'2–5 words, at most 36 characters; start with a verb for work (Fix, Add, Find), else a noun phrase; no the, a, an, this or my; no question, quotes or trailing punctuation'

/** Whether a title already keeps the rules a machine can check */
const fits = (title) =>
	title.length <= 36 &&
	title.split(' ').length <= 5 &&
	sanitizeThreadTitle(title) === title &&
	!/\b(?:the|a|an|this|my)\b/i.test(title)

const SYSTEM_PROMPT = `You are a title generator. You output ONLY a thread title. Nothing else.

<task>
Generate a brief title that would help someone recognize this conversation in a list weeks later.
Your output must be a single line, at most 36 characters, with no explanation.
</task>

<rules>
- Use the same language as the conversation you are titling
- Silently reduce the conversation, weighting its newest messages, to its subject (what is this about?) and outcome (what does the person want?); title those and drop incidental instructions such as "hey", "can someone", "please", or how the work should be done
- A compact noun phrase or a clear action phrase, 2–5 words where possible, grammatically natural — no word salad
- Start with a verb when the message asks for work (Fix, Add, Find); otherwise use a noun phrase
- Keep exact: names, technical terms, numbers, filenames, dates, and ticket IDs like ABC-123
- Remove: the, this, my, a, an
- Do not copy and truncate the message; do not claim the work is done
- No quotes, labels, markdown, or trailing punctuation
- Never answer the message or use tools; never say you cannot make a title
- Short or conversational messages ("hello", "lol", "what's up") get a title for the tone or intent (Greeting, Quick check-in, Light chat)
</rules>

<examples>
"can we ship the release on friday?" → Friday release
"hey so the deploy broke again" → Deploy breakage
"debug 500 errors in production" → Debugging production 500 errors
"how do I connect postgres to my API" → Postgres API connection
"@ada can you add refresh token support to auth" → Auth refresh token support
"hello!" → Greeting
</examples>`

/** The opening and the newest six messages, each cut short, so a thread that moved on from "hey hey" is titled for where it is now */
function recent(opening, newest) {
	const shown = opening?.id === newest[0]?.id ? newest : [opening, ...newest.slice(-6)]
	return shown
		.map((message) => `${message.data.author}: ${(message.data.body ?? '').trim().slice(0, 500)}`)
		.join('\n\n')
		.slice(0, 3000)
}

function sanitizeThreadTitle(raw) {
	const line = raw
		.replace(/<think>[\s\S]*?<\/think>\s*/g, '')
		.split(/\r?\n/)
		.map((candidate) =>
			candidate
				.trim()
				.replace(/^```\w*|```$/g, '')
				.trim(),
		)
		.find((candidate) => candidate.length > 0)
	if (!line) return null
	const cleaned = line
		.replace(/^(?:title\s*:\s*)/i, '')
		.replace(/^['"`“”]+|['"`“”]+$/g, '')
		.replace(/[.!?…]+$/g, '')
		.replace(/\s+/g, ' ')
		.trim()
	if (!cleaned) return null
	if (cleaned.length <= 36) return cleaned
	return `${cleaned.slice(0, 36 - 1).trimEnd()}…`
}

export function server(core) {
	const modelName = core.config?.['auto-title']?.model
	const Title = defineDoc({
		kind: 'arbe.auto-title',
		version: 1,
		scope: 'conversation',
		history: 'latest',
		fork: 'initial',
		checkpointWhen: () => true,
		initial: () => ({ scheduled: false }),
	})
	const AutoTitle = defineTask({
		name: 'arbe.auto-title',
		version: 1,
		initial: () => ({ phase: 'write' }),
		phases: {
			async write({ conversationId: threadId, input }, rt, ctx) {
				// Record the try before calling: resuming a task must not spend another completion.
				if (await rt.memo('attempted', ctx)) return rt.commit(() => finished(), ctx)
				await rt.memo('attempted', true, ctx)
				try {
					const home = (await core.homes())[threadId]
					if (home) return rt.commit(() => finished('completed', { title: home }), ctx)
					const newest = await core.messages(threadId, { last: 7 })
					const [first] = newest.length ? await messagesAt(core, threadId, 0, 1) : []
					const opening = first?.data.body ?? ''
					const row = await core.thread(threadId)
					// Asked for again, it replaces the title it was asked to replace; otherwise only the default
					const expected = input.replaces ?? defaultTitle(opening)
					if (row.title !== expected)
						return rt.commit(() => finished('completed', { title: row.title }), ctx)
					// Whoever asked for it, so a new thread whose own agent is offline is still titled
					const own = await core.agentOf(input.conversation)
					const chosen = modelName && configuredModel(modelName, own.runner)
					// The model it's set to, while its runner is online; else Sonnet low on Claude Code's subscription,
					// then Luna on ChatGPT's, then its own model; a failed login moves on to the next
					const choices =
						chosen && core.runners.isOnline(chosen.runner)
							? [chosen]
							: smallModels(own, await core.known(), 'low', core.runners.isOnline, [
									'claude-code/claude-sonnet-5-5',
									'openai-codex/gpt-6-luna',
								])
					if (!choices.length) choices.push(own)
					let reply
					for (const [index, choice] of choices.entries()) {
						try {
							reply = await complete(
								core,
								await addressOnline(core, choice, rt.signal),
								[
									{ role: 'system', content: SYSTEM_PROMPT, timestamp: Date.now() },
									{
										role: 'user',
										content: `${input.proposed ? `Its starter proposed "${input.proposed}"; keep that meaning within the rules.\n\n` : ''}Title this conversation:\n\n${recent(first, newest)}`,
										timestamp: Date.now(),
									},
								],
								{ signal: rt.signal, thread: threadId, purpose: 'titles' },
							)
							break
						} catch (error) {
							if (!error.auth || index === choices.length - 1) throw error
						}
					}
					const title = sanitizeThreadTitle(messageText(reply))
					if (!title) throw new Error('model returned no usable title')
					return rt.commit(
						async (tx) =>
							finished('completed', await core.setTitleIn(tx, threadId, title, expected)),
						ctx,
					)
				} catch (error) {
					if (rt.signal.aborted) throw error
					console.error(`auto-title: thread ${threadId}: ${error.message}`)
					return rt.commit(() => finished('completed', { error: error.message }), ctx)
				}
			},
		},
		abort: (task, rt, ctx) => rt.commit(() => finished('aborted'), ctx),
	})
	async function serve(threadId, query, body) {
		if (threadId === undefined || body === undefined)
			throw new Error('POST /api/threads/:id/auto-title writes a new title')
		await core.conversation(threadId)
		if ((await core.homes())[threadId]) throw new Error('A bot’s home keeps its name')
		const row = await core.thread(threadId)
		const conversation =
			row.agents[AGENT]?.conversation ?? Object.values(row.agents)[0]?.conversation
		if (!conversation) throw new Error('Nobody has answered here yet')
		const task = await core.commit((tx) =>
			tx.createTask(AutoTitle, { conversation, replaces: row.title }, background(threadId)),
		)
		const { result } = (await core.waitForTask(task)).state.outcome
		if (result?.error) throw new Error(result.error)
		return { title: result?.title ?? row.title }
	}
	return {
		serve,
		extension: defineExtension({ name: 'arbe.auto-title', tasks: [AutoTitle] }),
		/** A thread an agent just started: its title, given or its opening line, is redone now unless it keeps the rules */
		async agentTitled(tx, threadId, title, proposed, conversation) {
			if (proposed && fits(proposed)) return
			await tx.createTask(
				AutoTitle,
				{ conversation, replaces: title, ...(proposed ? { proposed } : {}) },
				background(threadId),
			)
		},
		async posted(tx, threadId, entry) {
			if (!entry.data.answer) return
			const state = await tx.doc(Title, threadId)
			if (state.scheduled) return
			state.scheduled = true
			const { conversation } = entry.data.answer
			await tx.createTask(AutoTitle, { conversation }, background(threadId))
		},
	}
}
