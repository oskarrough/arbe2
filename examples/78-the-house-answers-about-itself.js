/** MODULES=+house: an agent asks the house about itself in SQL, how many tool calls a thread made and which, and so
 * does a person through the API; it reads only arbe's own tables, never Pi's records, and writes nothing; and a query
 * that runs too long is stopped while the house goes on answering. An arbe.json from when it was briefly called `sql`
 * is converted when the house starts, a copy of it kept beside it */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	call,
	check,
	configDir,
	createThread,
	done,
	sendEntry,
	say,
	scriptedRunner,
	server,
	text,
	until,
} from './lib.js'

const settings = path.join(configDir, 'arbe.json')
writeFileSync(settings, JSON.stringify({ modules: ['+sql', '+bots'] }))
await server({ MODULES: '' })
check(
	(await api('GET', '/api/server')).json.modules.includes('house') &&
		JSON.parse(readFileSync(settings, 'utf8')).modules.join() === '+house,+bots' &&
		JSON.parse(readFileSync(`${settings}.before-module-list`, 'utf8')).modules.join() ===
			'+sql,+bots',
	'an arbe.json that turned on the sql module turns on house instead, and keeps the old file beside it',
	readFileSync(settings, 'utf8'),
)
const sql = `select 1 as n, 'a' || char(10) || 'b' as body, null as missing union all select 2, '', null`
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	if (last.role === 'user' && text(last).includes('script'))
		return call('codemode', {
			code: `return JSON.stringify(await tools.house({sql: ${JSON.stringify(sql)}, limit: 1}))`,
		})
	const thread = /thread (\d+)/.exec(JSON.stringify(request.messages))?.[1]
	if (last.role !== 'toolResult') return call('bash', { command: 'true' })
	if (last.toolName === 'bash')
		return call('house', {
			sql: `select tool_calls, tool_errors from house_threads where id = ${thread}`,
		})
	return say(text(last))
})
const house = async (sql) => api('GET', `/api/house?sql=${encodeURIComponent(sql)}`)

const id = await createThread('counting')
await sendEntry(id, `how many tool calls has thread ${id} made?`, {
	runner: 'laptop',
	model: 'echo/echo',
})
const answer = (await answered(id)).entries.at(-1).data.body
check(
	answer.split('\n')[0] === 'tool_calls\ttool_errors' && answer.split('\n')[1] === '1\t0',
	"an agent's house tool counts the thread's tool calls so far, as a table",
	answer,
)

const tools = await until(async () => {
	const { json } = await house(
		`select tool, error from house_tool_calls where thread_id = ${id} order by id`,
	)
	return json.rows?.length === 2 && json
})
check(
	JSON.stringify(tools?.columns) === '["tool","error"]' &&
		JSON.stringify(tools?.rows) === '[["bash",0],["house",0]]',
	'a person asks the same through the API, and every tool call is there, the house one too',
	JSON.stringify(tools),
)

const runs = (
	await house(
		`select status, model, tool_calls, model_calls from house_runs where thread_id = ${id}`,
	)
).json
check(
	JSON.stringify(runs.rows) === '[["answered","echo",2,3]]',
	'a run knows its model, its tool calls and its model calls',
	JSON.stringify(runs),
)

const { views } = (await api('GET', '/api/house')).json
const listed = views.map(([name]) => name)
check(
	['house_threads', 'house_runs', 'house_questions', 'house_tool_calls', 'house_days'].every(
		(name) => listed.includes(name),
	) && listed.includes('arbe_tool_calls'),
	'GET /api/house lists the views and tables it can ask',
	JSON.stringify(listed),
)

const schema = (await house('schema')).json
check(
	schema.columns?.join() === 'name,columns' &&
		JSON.stringify(schema.rows) === JSON.stringify(views) &&
		listed.includes('arbe_steps') &&
		listed.includes('arbe_trail') &&
		(await house('select id from arbe_steps join arbe_trail using (id) limit 1')).json.rows?.length,
	'house SQL lists and reads steps alongside the stored table',
)
const script = await createThread('SQL rows')
await sendEntry(script, 'run a script', 'echo/echo@laptop')
const result = (await answered(script)).entries.at(-1).data.body
const limited = (await api('GET', `/api/house?sql=${encodeURIComponent(sql)}&limit=1`)).json
check(
	limited.more &&
		JSON.stringify(limited.rows) === JSON.stringify([[1, 'a\nb', null]]) &&
		result.includes(JSON.stringify(limited)),
	'Code Mode and the API limit the same rows, keeping numbers, line breaks and nulls',
	JSON.stringify({ result, limited }),
)

const pi = await house('select record from entries limit 1')
const keys = await house(`select record from documents where kind = 'arbe.keys'`)
const counted = await house('select count(*) from entries')
const index = await house('select block from arbe_messages_fts_data')
const write = await house(`delete from arbe_threads where id = ${id}`)
const attach = await house(`attach '/tmp/elsewhere.sqlite' as elsewhere`)
check(
	[pi, keys, counted, index, write, attach].every(
		({ status, json }) => status === 400 && json.error,
	),
	"it can't read or count Pi's records or the search index, delete, or open another file",
	JSON.stringify([pi, keys, counted, index, write, attach].map(({ json }) => json.error)),
)

const started = Date.now()
const slow = house(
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
	(await house('select count(*) from house_threads')).json.rows?.[0]?.[0] >= 1,
	'the next query is answered as usual',
)

done()
