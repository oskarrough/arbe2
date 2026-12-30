/** One read of /api/insights per selection. Keep the overview (including each extra row for More)
 * under the house's 200-row limit. Group before limiting, even when exploring just one breakdown. */
export const pageSize = 40
export const rowLimit = (focus, field) => (focus ? pageSize : field === 'day' ? 8 : 5)
export const labels = {
	outcome: 'Outcome',
	reply: 'Status',
	asker: 'Asked by',
	questions: 'Longest waits',
	reason: 'Error starts with',
	branch: 'Threads',
	who: 'Agent or bot',
	provider: 'Provider',
	model: 'Model',
	runner: 'Runner',
	day: 'Day (UTC)',
	recent: 'Latest runs',
	direct: 'Individual threads',
}
export const RANGES = [
	{ key: 'today', label: 'Today', days: 1 },
	{ key: 'week', label: 'Last 7 days', days: 7 },
	{ key: 'fortnight', label: 'Last 14 days', days: 14 },
	{ key: 'month', label: 'Last 30 days', days: 30 },
	{ key: 'quarter', label: 'Last 90 days', days: 90 },
	{ key: 'all', label: 'All time' },
]

const common = ['branch', 'who', 'provider', 'model', 'runner', 'day']
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`
const positive = (value) =>
	Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0

export function selection(text, now = Date.now()) {
	const params = new URLSearchParams(text)
	const outcome = params.get('outcome')
	const measure =
		!outcome && ['tokens', 'cost', 'attention', 'usage'].includes(params.get('measure'))
			? params.get('measure')
			: 'runs'
	const runs = measure === 'runs'
	const attention = measure === 'attention'
	const tree = positive(params.get('tree'))
	const only = tree && params.has('only')
	const fields =
		measure === 'usage'
			? []
			: attention
				? ['reply', 'branch', 'asker', 'day']
				: [...(runs ? ['outcome'] : []), ...(outcome === 'failed' ? ['reason'] : []), ...common]
	const filters = fields.filter((field) => field !== 'branch' && params.has(field))
	const groups = fields.filter((field) => !filters.includes(field) && !(only && field === 'branch'))
	groups.push(runs ? 'recent' : attention ? 'questions' : 'direct')
	const range = RANGES.find(({ key }) => key === params.get('range'))?.key ?? 'week'
	const focus = groups.find((field) => field === params.get('focus'))
	return {
		params,
		tree,
		only,
		measure,
		runs,
		attention,
		filters,
		groups: focus ? [focus] : groups,
		focus,
		offset: focus ? positive(params.get('offset')) : 0,
		range,
		period: period(range, now),
	}
}

// Runs that never answered often have no turn. Use the same entry boundaries as insights_run_calls,
// never today's agent settings. A run with no recorded call stays unattributed.
const lastCall = `left join arbe_model_calls call on call.entry_id=(
 select entry_id from arbe_model_calls
 where conversation_id=source.conversation_id and entry_id>=source.first_entry_id
 and entry_id<coalesce((select min(n.first_entry_id) from arbe_runs n
 where n.conversation_id=source.conversation_id and n.first_entry_id>source.first_entry_id),1e18)
 order by entry_id desc limit 1)`
// Match only the start: many provider errors end with a different request id each time.
const reason = `coalesce(nullif(substr(case when instr(source.error,' failed: ')>0 then substr(source.error,instr(source.error,' failed: ')+9)
 else replace(source.error,'gave no answer: ','') end,1,64),''),'Unknown')`
const tokens = '(source.input+source.output+source.cache_read+source.cache_write)'
const threadTitle = (id) =>
	`(select coalesce(nullif(title,''),'Thread '||id) from arbe_threads where id=${id})`

/** Compare through the same local time, not against an extra afternoon or evening. */
function period(range, now) {
	const { days } = RANGES.find((entry) => entry.key === range)
	const back = (time, count) => {
		const date = new Date(time)
		return date.setDate(date.getDate() - count)
	}
	const start = days ? back(new Date(now).setHours(0, 0, 0, 0), days - 1) : 0
	return {
		start,
		now,
		previous: days ? back(start, days) : 0,
		until: days ? back(now, days) : 0,
		days,
	}
}

function records({ runs, attention, measure }) {
	if (attention)
		return {
			table: 'insights_questions',
			time: 'asked_at',
			joins: '',
			columns: `source.asker, source.outcome as reply, source.wait_ms as wait, source.id as question,source.name,1 as amount, 0 as missing`,
		}
	const from = runs ? 'call' : 'source'
	const attribution = ['provider', 'model', 'runner'].map(
		(field) =>
			`case when ${from}.provider like 'runner:%' then 'Unknown' else coalesce(nullif(${from}.${field},''),'Unknown') end as ${field}`,
	)
	const who = `case when agents.key='agent' then 'Thread agent' when agents.key is not null then coalesce(bots.name,'Former bot '||agents.key) else ${runs ? "'Unknown'" : 'source.purpose'} end`
	const usage =
		measure === 'cost'
			? `source.cost as amount, source.cost=0 and ${tokens}>0 as missing`
			: `${tokens} as amount, 0 as missing`
	const run = `source.id as run, source.status as outcome,source.status='failed' as failed,source.status not in ('running','waiting') as finished, ${reason} as reason,source.error,source.answer_id as answer,1 as amount,0 as missing`
	return {
		table: runs ? 'arbe_runs' : 'arbe_spend',
		time: runs ? 'started_at' : 'at',
		columns: `${who} as who, ${attribution.join(',')}, ${runs ? run : usage}`,
		joins: `left join arbe_agents agents on agents.conversation_id=source.conversation_id
 left join arbe_bots bots on bots.home_id=agents.key ${runs ? lastCall : ''}`,
	}
}
const instant = (time) => literal(new Date(time).toISOString())

/** All SQL identifiers come from the fixed lists above. Only literals and validated numbers come from the address. */
export function insightsSQL(view) {
	const { runs, attention, tree, only, filters, params, groups, focus, offset } = view
	const { table, time, joins, columns } = records(view)
	const { start, previous, until, now, days } = view.period
	const at = `source.${time}`
	// Keep error text out of browser history. The link names one run with that prefix.
	const prefix = filters.includes('reason')
		? `(select ${reason} from arbe_runs source where id=${positive(params.get('reason'))})`
		: 'null'
	const conditions = filters.map(
		(field) => `${field}=${field === 'reason' ? prefix : literal(params.get(field))}`,
	)
	// Only compare if this source was already recording before the earlier period.
	const compare = days && !filters.includes('reply')
	const history = compare
		? `exists(select 1 from ${table} where ${time}<=${instant(previous)})`
		: '0'
	// Group each direct child with its descendants; keep the selected thread itself separate.
	const source = `with recursive branches(tid,branch) as (
 select id, id+0 from arbe_threads where parent_id is ${tree || 'null'}
 union all select child.id, tree.branch from arbe_threads child join branches tree on child.parent_id=tree.tid
 ), tree as (select * from branches ${tree ? `union all select ${tree},${tree}` : ''}), facts as (
 select source.thread_id as tid, tree.branch, ${at} as moment,${at}>=${instant(start)} as present,
 case when ${at}>=${instant(start)} then substr(${at},1,10) else date(${at},'+${days || 0} days') end as day,
 ${columns} from ${table} source join tree on tree.tid=source.thread_id ${joins}
 where ${at} between ${instant(previous)} and ${instant(now)} and (${at}>=${instant(start)} or ${at}<=${instant(until)})
 ${only ? `and source.thread_id=${tree}` : ''}
 ), coverage as materialized (select ${history} as available),
 chosen as materialized (select * from facts where (present or (select available from coverage)) ${conditions.length ? 'and ' + conditions.join(' and ') : ''})`
	// The first row names the columns for every arm of the union. A single record (or finding)
	// only fills the cells it uses, in that same order.
	const metrics = {
		amount: 'sum(amount*present)',
		prior: 'sum(amount*(1-present))',
		threads: 'count(distinct iif(present,tid,null))',
		priorThreads: 'count(distinct iif(present,null,tid))',
		...(view.measure === 'cost'
			? { missing: 'max(missing*present)', priorMissing: 'max(missing*(1-present))' }
			: {}),
		...(runs
			? {
					failures: 'sum(present*failed)',
					priorFailures: 'sum((1-present)*failed)',
					finished: 'sum(present*finished)',
					priorFinished: 'sum((1-present)*finished)',
				}
			: {}),
		...(attention ? { longest: 'max(iif(present,wait,null))' } : {}),
	}
	const cells = (values) =>
		Object.keys(metrics)
			.map((name) => values[name] ?? 'null')
			.join(',')
	const totals = Object.entries(metrics)
		.map(([name, value]) => `${value} as ${name}`)
		.join(',')
	const queries = [
		`select 'total' as section,${prefix} as item,${threadTitle(tree)} as label,${totals},null as message,null as detail,null as moment,(select available from coverage) as comparable from chosen`,
	]
	for (const field of groups) {
		const limit = `limit ${1 + rowLimit(focus, field)} offset ${offset}`
		if (field === 'recent' || field === 'questions') {
			const link = attention
				? 'question'
				: `coalesce(answer,(select min(message_id) from arbe_run_messages where run_id=chosen.run))`
			const detail = attention
				? `reply||' · '||asker||' · '||name`
				: `coalesce(nullif(error,''),outcome||' · '||who||' · '||model)`
			queries.push(
				`select * from (select '${field}',tid,${threadTitle('tid')},${cells({ longest: 'wait' })},${link},${detail},moment,null from chosen where present order by ${attention ? 'wait desc,question' : 'moment desc,run'} desc ${limit})`,
			)
			continue
		}
		const key = field === 'direct' ? 'tid' : field
		const order = field === 'day' ? 'day desc' : '4 desc,5 desc,item'
		const item = field === 'reason' ? 'min(run) filter(where present)' : key
		const label = ['tid', 'branch'].includes(key) ? threadTitle(key) : key
		const currentOnly = field === 'reason'
		queries.push(
			`select * from (select '${field}',${item} as item,${label},${cells(metrics)},null,null,null,null from chosen ${field === 'reply' ? 'where present' : ''} group by ${key} ${currentOnly ? 'having max(present)' : ''} order by ${order} ${limit})`,
		)
	}
	// Findings count the exact set a click will open. Ignore singleton errors and isolated questions.
	const finding = (kind, item, label, values, from) =>
		queries.push(
			`select * from (select '${kind}',${item},${label},${cells(values)},null,null,null,null ${from})`,
		)
	if (
		!focus &&
		runs &&
		!filters.includes('reason') &&
		(!params.has('outcome') || params.get('outcome') === 'failed')
	) {
		finding(
			'pattern',
			'min(run)',
			'reason',
			{ amount: 'count(*)', threads: 'count(distinct tid)' },
			`from chosen where present and outcome='failed' group by reason having count(*)>=3 and count(distinct tid)>=2 order by 4 desc,reason limit 2`,
		)
	}
	if (!focus && attention && !filters.includes('reply')) {
		// A question stays open even after the day it was asked drops out of the selected period.
		const scope = [
			only && `tid=${tree}`,
			filters.includes('asker') && `asker=${literal(params.get('asker'))}`,
		].filter(Boolean)
		finding(
			'open',
			'null',
			'null',
			{ amount: 'count(*)', longest: 'max(wait_ms)' },
			`from insights_questions join tree on thread_id=tid where outcome='open' ${scope.map((test) => 'and ' + test).join(' ')} having max(wait_ms)>=3600000`,
		)
		if (!only && compare)
			finding(
				'repeat',
				'tid',
				threadTitle('tid'),
				{ amount: 'sum(present)', prior: 'sum(1-present)' },
				`from chosen group by tid having sum(present)>=5 and sum(present)>=2*sum(1-present) order by 4 desc,tid limit 1`,
			)
	}
	if (!focus && compare && !only && runs && !params.has('outcome')) {
		finding(
			'quiet',
			'branch',
			threadTitle('branch'),
			{ prior: 'count(*)' },
			'from chosen group by branch having not max(present) and count(*)>=25 order by 5 desc,branch limit 1',
		)
	}
	return source + ' ' + queries.join(' union all ')
}
