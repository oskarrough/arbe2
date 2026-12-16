/** See why threads are waiting, working, or done without opening each one. */
import { firstLine } from '../../lib/messages.js'
import { SCHEDULED_TASK } from '../schedule.js'

export const on = true

export function server(core) {
	async function threadStatusList(under, last = undefined) {
		if (!Number.isSafeInteger(under) || under < 1)
			throw Object.assign(new Error('under needs a thread number'), { status: 400 })
		await core.conversation(under)
		const children = core.descendants(under)
		const ids = new Set(last === undefined ? children : await core.mostRecent(children, last))
		if (!ids.size) return []
		const [jobs, homes, waits] = await Promise.all([
			core.work(ids),
			core.homes(),
			core.waitsAfter?.(ids),
		])
		const byThread = Map.groupBy(jobs, (job) => job.thread)
		return (
			await Promise.all(
				[...ids].map(async (id) => {
					const row = await core.thread(id)
					if (row.hidden) return
					const running = byThread.get(id) ?? []
					const since = Math.min(
						...running
							.filter((job) => job.status === 'working')
							.map((job) => job.since ?? Infinity),
					)
					const working = running.some((job) => job.status === 'working')
					const facts = await core.factsOf(id)
					const question = facts.question && (await core.openQuestions(id))?.at(-1)
					const runner = running.find((job) => job.status === 'offline')?.runner
					const after = waits?.get(id)
					const reason = question
						? {
								kind: 'question',
								address: `${id}/${question.id}`,
								text: firstLine(question.data.body),
								...(working && { working }),
							}
						: working
							? { kind: 'working', ...(Number.isFinite(since) && { since }) }
							: runner
								? { kind: 'offline', runner }
								: after !== undefined
									? { kind: 'thread', thread: after }
									: await outcome(id, row.trail)
					return { id, title: homes[id] ?? row.title, reason }
				}),
			)
		).filter(Boolean)
	}

	async function outcome(id, trail) {
		const step = (await core.latestRun(trail))?.data
		if (step?.kind === 'stopped') return { kind: 'idle' }
		const answer =
			step && step.answer === undefined
				? undefined
				: await core.latestMessage(id, ({ id, data }) =>
						step ? id === step.answer : Boolean(data.answer || data.error),
					)
		if (step?.kind === 'failed' || answer?.data.error)
			return {
				kind: 'failed',
				text: firstLine(step?.reason ?? answer?.data.body),
				...(answer && { address: `${id}/${answer.id}` }),
			}
		return answer
			? { kind: 'done', text: firstLine(answer.data.body), address: `${id}/${answer.id}` }
			: { kind: 'idle' }
	}

	core.feed.define('thread-status/', {
		all: (_viewer, param) => threadStatusList(Number(param)),
		match: (change, param, state) => {
			if (change.type === 'entry' && change.value.kind === 'arbe.trail')
				return state.rows.has(change.value.data.thread)
			if (change.type === 'task' && change.value.kind === SCHEDULED_TASK)
				return state.rows.has(change.value.conversationId)
			const under = Number(param)
			const hit = core.threadMatch(change)
			if (hit === true || (hit && hit.some((id) => state.rows.has(id)))) return true
			return (
				hit &&
				change.type === 'document' &&
				change.record.kind === 'arbe.thread' &&
				core.descendants(under).includes(change.conversationId)
			)
		},
		sources: [core.presence],
	})
	return {
		threadStatusList,
		serve: (id, _query, body) => {
			if (body !== undefined)
				throw Object.assign(new Error('Thread status is read-only'), { status: 405 })
			return threadStatusList(id)
		},
	}
}
