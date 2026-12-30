/** Insights is on by default. Agents and people can query arbe's tables, never Pi's records.
 * Queries are read-only and a slow one stops without holding up the house. */
import {
	answered,
	api,
	call,
	check,
	createThread,
	done,
	sendEntry,
	say,
	scriptedRunner,
	server,
	text,
	until,
} from './lib.js'

await server({ MODULES: '' })
check(
	(await api('GET', '/api/server')).json.modules.includes('insights'),
	'Insights is on by default',
)
const sql = `select 1 as n, 'a' || char(10) || 'b' as body, null as missing union all select 2, '', null`
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	if (last.role === 'user' && text(last).includes('script'))
		return call('codemode', {
			code: `return JSON.stringify(await tools.insights({sql: ${JSON.stringify(sql)}, limit: 1}))`,
		})
	const thread = /thread (\d+)/.exec(JSON.stringify(request.messages))?.[1]
	if (last.role !== 'toolResult') return call('bash', { command: 'true' })
	if (last.toolName === 'bash')
		return call('insights', {
			sql: `select tool_calls, tool_errors from insights_threads where id = ${thread}`,
		})
	return say(text(last))
})
const insights = async (sql) => api('GET', `/api/insights?sql=${encodeURIComponent(sql)}`)

const id = await createThread('counting')
await sendEntry(id, `how many tool calls has thread ${id} made?`, {
	runner: 'laptop',
	model: 'echo/echo',
})
const answer = (await answered(id)).entries.at(-1).data.body
check(
	answer.split('\n')[0] === 'tool_calls\ttool_errors' && answer.split('\n')[1] === '1\t0',
	"an agent's insights tool counts the thread's tool calls so far, as a table",
	answer,
)

const tools = await until(async () => {
	const { json } = await insights(
		`select tool, error from insights_tool_calls where thread_id = ${id} order by id`,
	)
	return json.rows?.length === 2 && json
})
check(
	JSON.stringify(tools?.columns) === '["tool","error"]' &&
		JSON.stringify(tools?.rows) === '[["bash",0],["insights",0]]',
	'a person asks the same through the API, and every tool call is there, the insights one too',
	JSON.stringify(tools),
)

const runs = (
	await insights(
		`select status, model, tool_calls, model_calls from insights_runs where thread_id = ${id}`,
	)
).json
check(
	JSON.stringify(runs.rows) === '[["answered","echo",2,3]]',
	'a run knows its model, its tool calls and its model calls',
	JSON.stringify(runs),
)

const { views } = (await api('GET', '/api/insights?schema')).json
const listed = views.map(([name]) => name)
check(
	[
		'insights_threads',
		'insights_runs',
		'insights_questions',
		'insights_tool_calls',
		'insights_days',
	].every((name) => listed.includes(name)) && listed.includes('arbe_tool_calls'),
	'GET /api/insights?schema lists the views and tables it can ask',
	JSON.stringify(listed),
)

const schema = (await insights('schema')).json
check(
	schema.columns?.join() === 'name,columns' &&
		JSON.stringify(schema.rows) === JSON.stringify(views) &&
		listed.includes('arbe_steps') &&
		listed.includes('arbe_trail') &&
		(await insights('select id from arbe_steps join arbe_trail using (id) limit 1')).json.rows
			?.length,
	'Insights lists and reads steps alongside the stored table',
)
const script = await createThread('SQL rows')
await sendEntry(script, 'run a script', 'echo/echo@laptop')
const result = (await answered(script)).entries.at(-1).data.body
const limited = (await api('GET', `/api/insights?sql=${encodeURIComponent(sql)}&limit=1`)).json
check(
	limited.more &&
		JSON.stringify(limited.rows) === JSON.stringify([[1, 'a\nb', null]]) &&
		result.includes(JSON.stringify(limited)),
	'Code Mode and the API limit the same rows, keeping numbers, line breaks and nulls',
	JSON.stringify({ result, limited }),
)

const pi = await insights('select record from entries limit 1')
const keys = await insights(`select record from documents where kind = 'arbe.keys'`)
const counted = await insights('select count(*) from entries')
const index = await insights('select block from arbe_messages_fts_data')
const write = await insights(`delete from arbe_threads where id = ${id}`)
const attach = await insights(`attach '/tmp/elsewhere.sqlite' as elsewhere`)
check(
	[pi, keys, counted, index, write, attach].every(
		({ status, json }) => status === 400 && json.error,
	),
	"it can't read or count Pi's records or the search index, delete, or open another file",
	JSON.stringify([pi, keys, counted, index, write, attach].map(({ json }) => json.error)),
)

const started = Date.now()
const slow = insights(
	'with recursive n(x) as (select 1 union all select x + 1 from n) select count(*) from n',
)
const meanwhile = await api('GET', `/api/threads/${id}`)
check(
	meanwhile.status === 200 && Date.now() - started < 1000,
	'the house answers while a slow query runs',
)
const stopped = await slow
check(
	stopped.status === 400 && /stopped after 5s/.test(stopped.json.error),
	'a query past five seconds is stopped',
	JSON.stringify(stopped.json),
)
check(
	(await insights('select count(*) from insights_threads')).json.rows?.[0]?.[0] >= 1,
	'the next query is answered as usual',
)

done()
