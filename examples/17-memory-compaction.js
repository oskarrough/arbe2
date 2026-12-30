/** Automatic and manual compaction use the thread's memory, bounded even with a million-token window, and write only
 * the lines its cut shows; an agent past 70% of `memory.compactAt` gets its seen messages' lines ahead of time; a cut inside a turn
 * that called tools is left to Pi's summary. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import {
	createThread,
	sendEntry,
	answered,
	call,
	api,
	base,
	check,
	conversationOf,
	configDir,
	done,
	kill,
	linesOf,
	say,
	scriptedRunner,
	server,
	text,
	until,
} from './lib.js'

/** What a page with `thread` open first hears of `agent` on `agents/<thread>`: its newest compaction's cut; `from`, a view reaching back to that message */
const firstCut = (thread, agent, from = undefined) =>
	new Promise((resolve) => {
		const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
		const name = `agents/${thread}${from === undefined ? '' : `?from=${from}`}`
		socket.onopen = () => socket.send(JSON.stringify({ sub: name }))
		socket.onmessage = ({ data }) => {
			const row = JSON.parse(String(data)).put?.find((item) => item.key === `${agent}/cut`)?.row
			if (!row) return
			socket.close()
			resolve(row.cut)
		}
	})

const COMPACT_AT = 40000,
	LONGS = 56
let srv = await server({ MODULES: '+memory' })
/** Each in a thread and on a runner of its own, so both run at once */
async function compaction(
	/** @type {string} */ runner,
	/** @type {number} */ contextWindow,
	/** @type {number} */ count,
	/** @type {number} */ half,
	/** @type {number} */ lineSize,
) {
	const requests = []
	await scriptedRunner(
		runner,
		(request) => {
			requests.push(request.messages.map(text).join('\n'))
			const first = text(request.messages.find((message) => message.role === 'user'))
			if (!first.includes('<input>')) return say('ok')
			const input = first.slice(
				first.lastIndexOf('<input>') + '<input>\n'.length,
				first.lastIndexOf('\n</input>'),
			)
			// A line in its source's words, as a real writer's would be: its first real word, repeated
			const line = (source) =>
				`L ${`${source.match(/[\p{L}\p{N}]{4,}/u)?.[0] ?? 'line'} `.repeat(lineSize)}`.slice(
					0,
					lineSize,
				)
			if (first.includes('without numbering')) return say(line(input))
			return say(
				[...input.matchAll(/^(\d+)\| (.*)$/gm)]
					.map((item) => `${item[1]}| ${line(item[2])}`)
					.join('\n'),
			)
		},
		{ model: { contextWindow } },
	)
	const agent = { runner, model: 'echo/echo' }
	const id = await createThread(runner)
	await api('POST', `/api/threads/${id}/memory`, { on: true })
	const post = (body, to = null) => sendEntry(id, body, to)
	let position = 0
	// Every ninth filler is long, so the cut needs written lines as well as merges
	const longFiller = (at) => at % 9 === 4
	const fill = async (end) => {
		for (; position < end; position++) {
			const head = `filler ${position} `
			await post(head + 'z'.repeat((longFiller(position) ? 2000 : 500) - head.length))
		}
	}
	await fill(half)
	await post('go A', agent)
	await answered(id, 1, 20000)
	await fill(count)
	const longs = Array.from({ length: count }, (_, at) => at).filter(longFiller).length
	await until(async () => (await linesOf(id)).length === count + 2 - longs, 60000, 500)
	check(
		(await linesOf(id)).every((line) => line.l === 0) &&
			!requests.some((request) => request.includes('<input>')),
		`${runner}: before a compaction, short messages are their own lines and no line is summarized`,
	)
	await post('go B', agent)
	const view = await answered(id, 2, 60000)
	check(
		view.agents[0].contextWindow === contextWindow,
		`${runner}: the thread reports its context window`,
	)
	const conversation = () => conversationOf(view, `echo/echo@${runner}`)
	if (runner === 'manual') {
		check(
			!(await conversation()).entries.some((entry) => entry.kind === 'pi.compaction'),
			'with room to spare, nothing is compacted',
		)
		const { status, json } = await api('POST', `/api/threads/${id}/compact`, {})
		check(
			status < 300 && json.compacted?.length === 1,
			'compacting by hand answers for the thread’s agent',
		)
	}
	const compaction = (await conversation()).entries.find((entry) => entry.kind === 'pi.compaction')
	const summary = text(compaction?.model?.[0] ?? {})
	check(
		summary.includes('<chat>'),
		`${runner}: the conversation is compacted with memory as its summary`,
	)
	const kept = (await conversation()).entries.find(
		(entry) => entry.kind === 'arbe.delivery' && entry.id >= compaction.head,
	)
	const cut = await firstCut(id, view.agents[0].conversation)
	check(
		cut?.id === compaction.id &&
			cut.first === Math.min(...kept.data.held) &&
			text(cut.model[0]).includes('<chat>'),
		`${runner}: a page with the thread open gets the newest compaction's cut, and where it falls`,
		JSON.stringify(cut && { id: cut.id, first: cut.first }),
	)
	// A long summary above the messages a view holds comes as its start, whole once a view reaches it or by its entry
	const above = await firstCut(id, view.agents[0].conversation, cut.first + 1)
	const reached = await firstCut(id, view.agents[0].conversation, 0)
	const fetched = (
		await api('GET', `/api/conversations/${view.agents[0].conversation}?entry=${cut.id}`)
	).json?.model?.[0]
	check(
		summary.length > 2000 &&
			above?.model[0].length === summary.length &&
			text(above.model[0]).length <= 200 &&
			text(reached?.model[0]) === summary &&
			text(fetched) === summary,
		`${runner}: a summary above the view comes as its start, and whole once a view reaches it or it's fetched`,
		JSON.stringify({
			summary: summary.length,
			above: above?.model[0].length,
			reached: text(reached?.model?.[0]).length,
		}),
	)
	const chat = summary.slice(summary.indexOf('<chat>\n') + 7, summary.indexOf('\n</chat>'))
	const heads = chat
		.split('\n')
		.map((line) => line.match(/^(\d+)\+(\d+)\|/))
		.filter(Boolean)
		.map((match) => [Number(match[1]), Number(match[2])])
	check(
		heads.length > 0 &&
			heads.every(
				([at, size], index) => at === (index ? heads[index - 1][0] + heads[index - 1][1] : 0),
			) &&
			heads.reduce((sum, [, size]) => sum + size, 0) === half + 1,
		`${runner}: memory covers the cut exactly, from position 0`,
		JSON.stringify(heads),
	)
	check(
		heads[0]?.[1] > 1 && heads.at(-1)?.[1] === 1,
		`${runner}: old lines are merged, recent messages stay whole`,
		JSON.stringify(heads),
	)
	check(
		Buffer.byteLength(chat) <= Math.min(contextWindow, 64 * 1024),
		`${runner}: memory fits its budget, capped at 64 KiB`,
		Buffer.byteLength(chat),
	)
	check(
		!summary.includes('not summarized yet'),
		`${runner}: the compaction waited for every line its cut shows`,
	)
	const T = half + 1
	const written = await linesOf(id)
	const start = (line) => line.i * 2 ** line.l,
		end = (line) => (line.i + 1) * 2 ** line.l
	check(
		written.some((line) => line.l > 0) &&
			written
				.filter((line) => line.l > 0)
				.every((line) => heads.some(([at, size]) => at <= start(line) && end(line) <= at + size)),
		`${runner}: the only merges written are those under the cut's lines`,
		JSON.stringify(written.filter((line) => line.l > 0).map((line) => `${line.l}:${line.i}`)),
	)
	const summarized = written.filter((line) => line.l === 0 && line.text.startsWith('L '))
	check(
		summarized.length > 0 && summarized.every((line) => line.i < T),
		`${runner}: long messages before the cut got lines, and none after it`,
		JSON.stringify(summarized.map((line) => line.i)),
	)
	check(
		!requests.some((request) => request.includes('context summarization assistant')),
		`${runner}: Pi's summariser never ran`,
	)
}
await Promise.all([
	compaction('automatic', 40000, 310, 140, 300),
	compaction('manual', 1000000, 330, 160, 492),
])

// Past 70% of compactAt, but short of it, the messages the agent has seen get their lines, and nothing is merged
await kill(srv)
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ memory: { compactAt: COMPACT_AT } }),
)
srv = await server({ MODULES: '+memory,+insights' })
const early = []
await scriptedRunner(
	'early',
	(request) => {
		const first = text(request.messages.find((message) => message.role === 'user'))
		if (!first.includes('<input>')) return say('ok')
		early.push(first)
		const line = `L ${'early '.repeat(50)}`
		if (first.includes('without numbering')) return say(line)
		const input = first.slice(first.lastIndexOf('<input>'))
		return say([...input.matchAll(/^(\d+)\| /gm)].map((item) => `${item[1]}| ${line}`).join('\n'))
	},
	{ model: { contextWindow: 1000000 } },
)
const busy = await createThread('early')
await api('POST', `/api/threads/${busy}/memory`, { on: true })
// A catch-up gives at most compactAt bytes word for word, so the agent fills its context over a few turns
const ROUNDS = 4
let answer
for (let round = 1; round <= ROUNDS; round++) {
	for (let k = 0; k < LONGS / ROUNDS; k++)
		await sendEntry(busy, `early ${round}.${k} ${'q'.repeat(2000)}`, null)
	await sendEntry(busy, 'go', { runner: 'early', model: 'echo/echo' })
	answer = await answered(busy, round, 20000)
}
const agentEntries = (await conversationOf(answer, 'echo/echo@early')).entries
const used = agentEntries.flatMap((entry) => entry.model ?? []).findLast((message) => message.usage)
	?.usage.totalTokens
check(
	used >= 0.7 * COMPACT_AT && used < COMPACT_AT,
	'the agent’s context is past 70% of compactAt, short of it',
	used,
)
check(
	Boolean(await until(async () => (await linesOf(busy)).length === LONGS + 2 * ROUNDS, 30000)),
	'past 70% of compactAt, every message the agent has seen gets its line',
	JSON.stringify((await linesOf(busy)).map((line) => `${line.l}:${line.i}`)),
)
check(
	(await linesOf(busy)).every((line) => line.l === 0) &&
		!agentEntries.some((entry) => entry.kind === 'pi.compaction'),
	'before its compaction, nothing is merged',
)

// A compaction inside a turn that called tools keeps that work in Pi's summary: no line holds it yet
const summarised = []
let calls = 0
await scriptedRunner(
	'tooled',
	(request) => {
		const all = request.messages.map(text).join('\n')
		if (all.includes('<input>')) return say('L tooled line')
		if (all.includes('context summarization assistant')) {
			summarised.push(all)
			return say('the turn read 12 findings so far')
		}
		return ++calls <= 12
			? call('bash', { command: 'yes finding | head -c 16000' })
			: say('reviewed')
	},
	{ model: { contextWindow: 1000000 } },
)
const tooled = await createThread('tooled')
await api('POST', `/api/threads/${tooled}/memory`, { on: true })
await sendEntry(tooled, 'an earlier word', null)
await sendEntry(tooled, 'review everything', { runner: 'tooled', model: 'echo/echo' })
const reviewed = await answered(tooled, 1, 30000)
const compacted = (await conversationOf(reviewed, 'echo/echo@tooled')).entries.find(
	(entry) => entry.kind === 'pi.compaction',
)
check(
	Boolean(compacted) &&
		summarised.length > 0 &&
		!text(compacted.model?.[0] ?? {}).includes('<chat>'),
	'a compaction mid-turn, after tool calls, is summarised by Pi, not replaced by memory lines',
	JSON.stringify([Boolean(compacted), summarised.length, calls]),
)
const usage = (await api('GET', `/api/threads/${tooled}/insights`)).json
const summary = usage.models.find((row) => row.agent === 'compaction')
const sql = `select sum(calls), sum(output) from arbe_spend where thread_id = ${tooled} and purpose = 'compaction'`
const [callsSpent, output] = (await api('GET', `/api/insights?sql=${encodeURIComponent(sql)}`)).json
	.rows[0]
check(
	summary?.calls === summarised.length &&
		callsSpent === summary.calls &&
		output > 0 &&
		output === summary.output,
	'the house counts the same compaction calls and tokens as Usage',
	JSON.stringify({ usage, callsSpent, output }),
)
const compared = await until(async () => {
	const result = (await api('GET', '/api/read?check')).json
	return !result.moving && result
})
check(
	compared?.differences?.length === 0,
	'a rebuild agrees on memory and compaction',
	JSON.stringify(compared),
)
done()
