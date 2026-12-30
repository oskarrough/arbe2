/** Same spans as insights_runs, restricted to this thread before counting calls. A turn can answer several runs. */
const spans = (thread) => `select *, lead(first_entry_id,1,1e18) over
(partition by conversation_id order by first_entry_id) as next from arbe_runs where thread_id=${thread}`
const within = `c.conversation_id=r.conversation_id and c.entry_id>=r.first_entry_id and c.entry_id<r.next`

/** The rows of a union take the same columns, so what one has no use for is null */
const nulls = (count) => Array(count).fill('null').join(',')

/** Each run says what it was asked: the newest message it took, or for one stopped before it took any, the one it held */
export const runSQL = (thread, order, offset) => `with spans as (${spans(thread)}),
runs as (select r.id,r.status,coalesce(sum(c.cost),0) as cost,r.started_at,r.ended_at,r.answer_id,r.error,
(select agent from arbe_trail where run_id=r.id and agent is not null order by kind='started' desc limit 1) as agent,
count(c.entry_id) as models, max(c.model) as model,
(select count(*) from arbe_tool_calls c where ${within}) as tools,
(select input+cache_read+cache_write from arbe_model_calls c where ${within} order by entry_id desc limit 1) as context,
coalesce((select max(message_id) from arbe_run_messages where run_id=r.id),
(select json_extract(data,'$.held[0]') from arbe_trail where run_id=r.id and kind='stopped' limit 1)) as ask_id
from spans r left join arbe_model_calls c on ${within} group by r.id),
page as (select *,count(*) over() as total,sum(cost) over() as spent from runs
order by ${order === 'cost' ? 'cost desc,' : order === 'time' ? "models>0 desc,julianday(coalesce(ended_at,'now'))-julianday(started_at) desc," : ''} id desc limit 10 offset ${offset})
select page.*,m.author as asker,m.kind as ask_kind,m.from_thread_id as ask_from,m.images,substr(m.body,1,300) as ask,
null as tool_id,null as tool,null as ms from page left join arbe_messages m on m.id=ask_id
union all select ${nulls(20)},entry_id,tool,ms
from (select entry_id,tool,ms from arbe_tool_calls where thread_id=${thread} and ms is not null order by ms desc limit 1)
union all select null,purpose,sum(cost),${nulls(20)}
from arbe_spend_buckets where thread_id=${thread} group by purpose`

/** What each agent's latest model calls read, oldest first */
export const contextSQL = (
	thread,
	agents,
) => `select * from (select entry_id,conversation_id,at,model,
input+cache_read+cache_write as context,cache_read,row_number() over (partition by conversation_id order by entry_id desc) as back
from arbe_model_calls where thread_id=${thread} and input+cache_read+cache_write>0)
where back<=${Math.min(100, Math.floor(200 / Math.max(1, agents)))} order by entry_id`

/** A model call's `at` is when it started, a tool call's when it ended */
export const callsSQL = (
	thread,
	run,
	offset,
) => `with span as (select * from (${spans(thread)}) where id=${run})
select entry_id, model, ms, at,cost,input+cache_read+cache_write as context,cache_read,output,null as tool,stop='error' as error
from span r join arbe_model_calls c on ${within}
union all select entry_id,null,ms,at,null,null,null,null,tool,c.error from span r join arbe_tool_calls c on ${within}
order by entry_id limit 101 offset ${offset}`

/** One run's entries in order, a hundred and one at a time, each row with what the run was asked and where it ends */
export const stepsSQL = (
	thread,
	run,
	offset,
) => `with span as (select * from (${spans(thread)}) where id=${run})
select r.conversation_id,r.first_entry_id,r.next,r.started_at,r.status,c.entry_id,m.author as asker,substr(m.body,1,300) as ask
from span r left join (select entry_id,conversation_id from arbe_model_calls union all
select entry_id,conversation_id from arbe_tool_calls) c on ${within}
left join arbe_messages m on m.id=(select max(message_id) from arbe_run_messages where run_id=r.id)
order by c.entry_id limit 101 offset ${offset}`
