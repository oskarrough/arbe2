import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { getCurrentSystemMessage } from '@earendil-works/pi-ai/utils/transcript'
import { LiveDoc } from '@earendil-works/pi-durable'
import { firstIn } from '../lib/durable.js'

/** Text longer than this comes to a page as its first OUTPUT_START characters, with `length` its whole length */
const OUTPUT_LONG = 2000
const OUTPUT_START = 200
/** Tools whose arguments a page only shows, inside the step, so a long one can come cut */
const SHOWN_ARGS = new Set(['bash', 'read', 'write', 'edit', 'codemode'])

const textOf = (content) =>
	typeof content === 'string'
		? content
		: content.map((block) => (block.type === 'text' ? block.text : '')).join('')

/** Content whose text runs long, as its start in one text block, and its whole length; null when it's short */
const cutContent = (content) => {
	const text = textOf(content)
	if (text.length <= OUTPUT_LONG) return null
	return {
		content: [
			{ type: 'text', text: text.slice(0, OUTPUT_START) },
			...(Array.isArray(content) ? content.filter((block) => block.type !== 'text') : []),
		],
		length: text.length,
	}
}

/** A tool call with each long string argument cut to its start, and the whole arguments' length; as is when none is */
const cutCall = (block) => {
	if (!SHOWN_ARGS.has(block.name) || !block.arguments) return block
	let cut = false
	const args = Object.fromEntries(
		Object.entries(block.arguments).map(([key, value]) => {
			if (typeof value !== 'string' || value.length <= OUTPUT_LONG) return [key, value]
			cut = true
			return [key, value.slice(0, OUTPUT_START)]
		}),
	)
	return cut ? { ...block, arguments: args, length: JSON.stringify(block.arguments).length } : block
}

/**
 * A model message as a page shows it: without the provider's diagnostics, the signatures that let it check its own
 * thinking and the bytes of its images, which are most of a turn's bytes and nothing a person reads there; an image
 * someone sent is in the thread's message
 */
const visible = (message) => {
	const { diagnostics: _, ...shown } = message
	if (!Array.isArray(shown.content)) return shown
	return {
		...shown,
		content: shown.content.map(({ thinkingSignature: _, textSignature: __, data, ...block }) =>
			block.type === 'image' ? block : { ...block, ...(data !== undefined && { data }) },
		),
	}
}

/**
 * An entry as a thread's first open sends it, which shows its long parts only once a step or summary is opened: a tool's
 * output, a thought, a call's long arguments and an old compaction's summary come as their start, and an answer
 * without what a page never reads (its provider's ids, its usage beyond the total). The page fetches an entry whole when
 * someone opens it.
 */
const shortened = (message, kind) => {
	if (kind === 'pi.compaction' || message.role === 'toolResult')
		return Array.isArray(message.content) || typeof message.content === 'string'
			? { ...message, ...cutContent(message.content) }
			: message
	if (message.role !== 'assistant') return message
	const {
		api: _api,
		responseId: _responseId,
		rawStopReason: _rawStopReason,
		providerThinkingLevel: _providerThinkingLevel,
		durationMs: _durationMs,
		usage,
		...kept
	} = message
	return {
		...kept,
		...(usage && {
			usage: {
				totalTokens:
					usage.totalTokens ||
					(usage.input ?? 0) +
						(usage.output ?? 0) +
						(usage.cacheRead ?? 0) +
						(usage.cacheWrite ?? 0),
			},
		}),
		content: Array.isArray(message.content)
			? message.content.map((block) =>
					block.type === 'thinking' && block.thinking?.length > OUTPUT_LONG
						? {
								...block,
								thinking: block.thinking.slice(0, OUTPUT_START),
								length: block.thinking.length,
							}
						: block.type === 'toolCall'
							? cutCall(block)
							: block,
				)
			: message.content,
	}
}

/** An agent's entry as a page shows it, keyed by its agent; with `cut`, a long tool result keeps only its start */
const agentEntry = (
	agent,
	/** @type {import("@earendil-works/pi-durable").EntryRecord} */ { id, kind, model, data, head },
	cut = false,
) => ({
	key: `${agent}/${id}`,
	agent,
	id,
	kind,
	model: model?.map((message) => (cut ? shortened(visible(message), kind) : visible(message))),
	data,
	head,
})

/** Agent conversation inspection (whole entries, last prompt, full view) and the `agents/<id>` live feed. */
export function createConversations({
	harness,
	commit,
	entries,
	placed,
	thread,
	conversation,
	windowOf,
	feed,
	modules,
	DELIVERY,
	FIRST,
	SHARED_INSTRUCTIONS_SECTION,
}) {
	/** Pi's view of a conversation, with every entry instead of its window of the newest */
	async function conversationView(id) {
		const watch = await (await harness.conversation(id, context))?.watch(context, { min: 1 })
		if (!watch) throw Object.assign(new Error('Conversation not found'), { status: 404 })
		await watch.stop()
		const { before: _before, ...view } = watch.value
		return { ...view, entries: await entries(id) }
	}

	/** One entry of an agent's conversation, whole, as `agents/<id>` rows are shaped: a step's output it sent cut */
	async function wholeEntry(agent, id) {
		if (!Number.isSafeInteger(id))
			throw Object.assign(new Error('?entry= takes an entry id'), { status: 400 })
		const handle = await harness.conversation(agent, context)
		const [entry] = handle
			? (await handle.entries({ minEntryId: id, order: 'ascending' }, 1, undefined, context)).items
			: []
		if (entry?.id !== id || entry.kind === 'pi.system')
			throw Object.assign(new Error('Entry not found'), { status: 404 })
		return agentEntry(agent, entry)
	}

	/**
	 * The instructions and tools an agent's last request ran on, as Pi handed them to its provider: its system prompt's
	 * sections in order, each with who adds it and, for one changed mid-thread, when; read from the context as it stood at
	 * the newest answer in this conversation, so a later turn, compaction or fork's inheritance doesn't change it. How the
	 * provider places a mid-thread change (a named update where it happened, or the new text up top) is its own.
	 */
	async function promptOf(id) {
		const handle = await harness.conversation(id, context)
		if (!handle) throw Object.assign(new Error('Conversation not found'), { status: 404 })
		let answer
		// Newest first; a fork's source's entries come after its own, and only its own answers are its turns
		scan: for (let cursor; ;) {
			const page = await handle.entries({ order: 'descending' }, 200, cursor, context)
			for (const entry of page.items) {
				if (entry.conversationId !== id) break scan
				// A failed or stopped request is no answer
				if (
					entry.kind === 'pi.assistant' &&
					!['error', 'aborted'].includes(
						/** @type {import('@earendil-works/pi-ai').AssistantMessage} */ (entry.model[0])
							.stopReason,
					)
				) {
					answer = entry
					break scan
				}
			}
			cursor = page.next
			if (!cursor) break
		}
		if (!answer) return { at: null, sections: [], tools: [] }
		const { messages } = await handle.context(context, { at: answer.id })
		const asked = messages.slice(
			0,
			messages.findLastIndex((message) => message.role === 'assistant'),
		)
		const system = getCurrentSystemMessage(asked)
		const updates = asked.filter((message) => message.role === 'system')
		/** When each section last changed after the first prompt, by its key */
		const since = new Map()
		for (const message of updates.slice(1))
			for (const key of Object.keys(message.sections ?? {})) since.set(key, message.timestamp)
		const from = new Map([
			['instructions', 'arbe'],
			['codemode', 'arbe'],
			[SHARED_INSTRUCTIONS_SECTION, 'arbe'],
			...modules.flatMap((module) =>
				(module.extension?.sections ?? []).map((section) => [section.key, module.name]),
			),
		])
		return {
			at: answer.model[0].timestamp,
			sections: [
				...(system?.content ? [{ key: null, from: 'pi', text: system.content }] : []),
				...Object.entries(system?.sections ?? {}).map(([key, text]) => ({
					key,
					// null: a module that's off now added it
					from: from.get(key) ?? null,
					text,
					...(since.has(key) && { updated: since.get(key) }),
				})),
				// An empty section keeps its place for later, but the model reads nothing of it
			].filter((section) => section.text),
			tools: (system?.toolsAdded ?? []).map(({ name, description }) => ({ name, description })),
		}
	}

	/** Where an agent's conversation reaches far enough back for the messages from `from` on: a turn before them */
	const covers = (list, from) =>
		list.some(
			(entry) =>
				entry.kind === DELIVERY && entry.data?.held?.length && Math.max(...entry.data.held) < from,
		)

	/**
	 * Where an agent's newest compaction cuts the thread: the summary, and `first`, the first message of the first
	 * delivery it still reads whole; `null` before any compaction. Found by its head, so its turns needn't be sent.
	 */
	async function cutOf(handle, agent) {
		const marker = await commit((tx) => tx.latestHeadMarker(agent))
		if (marker?.kind !== 'pi.compaction') return null
		const kept = await firstIn(
			(cursor) =>
				handle.entries({ minEntryId: marker.head, order: 'ascending' }, 20, cursor, context),
			(entry) => entry.kind === DELIVERY,
		)
		const held = /** @type {any} */ (kept?.data)?.held ?? []
		return held.length
			? { id: marker.id, model: marker.model?.map(visible), first: Math.min(...held) }
			: null
	}

	/**
	 * What an agent does now, from its `pi.live`: whether it runs, the message it's writing, its tools with their
	 * arguments, and the delivery it answers, its run's newest, a steer's once it steered
	 */
	async function liveOf(handle, { run = undefined, generation = undefined, tools = [] } = {}) {
		const recent =
			run || tools.length
				? (await handle.entries({ order: 'descending' }, 20, undefined, context)).items
				: []
		const calls = recent
			.flatMap((entry) => (entry.model?.[0]?.role === 'assistant' ? entry.model[0].content : []))
			.filter((block) => block.type === 'toolCall')
		const first = run?.first ?? 0
		const delivery =
			run &&
			(recent.find((entry) => entry.kind === DELIVERY && entry.id >= first) ??
				(await firstIn(
					(cursor) =>
						handle.entries({ minEntryId: first, order: 'descending' }, 100, cursor, context),
					(entry) => entry.kind === DELIVERY,
				)))
		return {
			run: Boolean(run),
			message: generation?.message ?? null,
			tools: tools.map(({ callId, name, status }) => ({
				callId,
				name,
				status,
				args: calls.find((call) => call.id === callId)?.arguments,
			})),
			...(delivery && { delivery: { id: delivery.id, held: delivery.data.held } }),
		}
	}

	/**
	 * An agent's newest cut as a page gets it: its summary whole once the thread's messages on screen reach it, where it
	 * becomes the memory lines or summary row; above them, only its start, and a wider view sends it whole
	 */
	async function cutRow(handle, agent, from) {
		const cut = await cutOf(handle, agent)
		if (!cut || cut.first >= from) return cut
		return { ...cut, model: cut.model?.map((message) => shortened(message, 'pi.compaction')) }
	}

	/** One of an agent's rows, by key: `<agent>/live`, `<agent>/cut`, or `<agent>/<entry>`, null if it shows none */
	async function agentRow(key, state) {
		const [agent, what] = key.split('/').map(Number)
		const handle = await harness.conversation(agent, context)
		if (!handle) return null
		if (key.endsWith('/live'))
			return { key, agent, live: await liveOf(handle, state.lives.get(agent)) }
		if (key.endsWith('/cut')) return { key, agent, cut: await cutRow(handle, agent, state.from) }
		const [entry] = (
			await handle.entries({ minEntryId: what, order: 'ascending' }, 1, undefined, context)
		).items
		return entry?.id === what && entry.kind !== 'pi.system' ? agentEntry(agent, entry, true) : null
	}

	/** An agent's live work, its cut, and its conversation newest first, back to the delivery before `from`, then oldest first */
	async function agentRows(agent, from, live) {
		const handle = await harness.conversation(agent, context)
		if (!handle) return []
		const list = []
		for (let cursor; ;) {
			const page = await handle.entries({ order: 'descending' }, 50, cursor, context)
			list.push(...page.items)
			if (!page.next || covers(page.items, from)) break
			cursor = page.next
		}
		return [
			{ key: `${agent}/live`, agent, live: await liveOf(handle, live) },
			{ key: `${agent}/cut`, agent, cut: await cutRow(handle, agent, from) },
			...list
				.reverse()
				.filter((entry) => entry.kind !== 'pi.system')
				.map((entry) => agentEntry(agent, entry, true)),
		]
	}

	/**
	 * An agent's `pi.live` for a view to read, as Pi adopts each change: its streamed progress is stored, and so reaches
	 * commit publications, only about a second later, too late for words coming in
	 */
	async function followLive(state, agent) {
		if (state.lives.has(agent)) return
		state.lives.set(agent, {})
		const watch = await harness.watchDoc(LiveDoc, agent, context)
		if (!watch) return
		if (state.dropped) return void watch.stop()
		state.watches.push(watch)
		state.lives.set(agent, watch.value)
		watch.start(async (call) => {
			if (call.kind !== 'value') return
			state.lives.set(agent, call.value)
			state.touch([`${agent}/live`])
		})
	}

	/**
	 * A thread's agents, by conversation, which stays as an agent switches model or runner: each one's turns as far back
	 * as the thread's newest page, or as message `?from=`, its newest compaction's cut, and what it does now
	 */
	function defineFeed() {
		feed.define('agents/', {
			keyOf: (row) => row.key,
			all: async (_viewer, param, query, state) => {
				const id = Number(param)
				const agents = placed.has(id)
					? Object.values((await thread(id))?.agents ?? {}).map((agent) => agent.conversation)
					: []
				state.agents = new Set(agents)
				state.lives ??= new Map()
				state.watches ??= []
				let from = Number(query.get('from'))
				if (!query.has('from')) {
					const { entries: pageEntries, earlier } = await windowOf(await conversation(id), {
						last: FIRST,
					})
					from = earlier ? (pageEntries[0]?.id ?? 0) : 0
				}
				state.from = from
				return (
					await Promise.all(
						agents.map(async (agent) => {
							await followLive(state, agent)
							return agentRows(agent, from, state.lives.get(agent))
						}),
					)
				).flat()
			},
			rows: (keys, _viewer, _param, _query, state) =>
				Promise.all(keys.map(async (key) => [key, await agentRow(key, state)])),
			match: (change, param, state) => {
				if (change.type === 'document' && change.record.kind === 'arbe.thread')
					return (
						change.conversationId === Number(param) &&
						Object.values(change.value?.agents ?? {}).some(
							(agent) => !state.agents.has(agent.conversation),
						)
					)
				if (change.type !== 'entry' || !state.agents.has(change.value.conversationId)) return false
				const { conversationId: agent, id, kind } = change.value
				return [
					`${agent}/${id}`,
					`${agent}/live`,
					...(kind === 'pi.compaction' ? [`${agent}/cut`] : []),
				]
			},
			drop: (state) => {
				state.dropped = true
				for (const watch of state.watches ?? []) void watch.stop()
			},
		})
	}

	return { conversationView, wholeEntry, promptOf, defineFeed }
}
