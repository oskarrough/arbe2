/** Same spans as insights_runs, restricted to this thread before counting calls. A turn can answer several runs. */
const spans = (thread) => `select *, lead(first_entry_id,1,1e18) over
(partition by conversation_id order by first_entry_id) as next from arbe_runs where thread_id=${thread}`
const within = `c.conversation_id=r.conversation_id and c.entry_id>=r.first_entry_id and c.entry_id<r.next`

export const runSQL = (thread, order, offset) => `with spans as (${spans(thread)}),
runs as (select r.id,r.status,r.started_at,r.ended_at,r.answer_id,
(select agent from arbe_trail where run_id=r.id and kind='started' limit 1) as agent,
count(c.entry_id) as models, coalesce(sum(c.cost),0) as cost, max(c.model) as model,
(select count(*) from arbe_tool_calls c where ${within}) as tools,
(select input+cache_read+cache_write from arbe_model_calls c where ${within} order by entry_id desc limit 1) as context
from spans r left join arbe_model_calls c on ${within} group by r.id),
page as (select *,count(*) over() as total,sum(cost) over() as spent from runs
order by ${order === 'cost' ? 'cost desc,' : order === 'time' ? "julianday(coalesce(ended_at,'now'))-julianday(started_at) desc," : ''} id desc limit 10 offset ${offset})
select *,null as tool_id,null as tool,null as ms from page
union all select null,null,null,null,null,null,null,null,null,null,null,null,null,entry_id,tool,ms
from (select entry_id,tool,ms from arbe_tool_calls where thread_id=${thread} and ms is not null order by ms desc limit 1)
union all select null,purpose,null,null,null,null,sum(calls),sum(cost),null,null,null,null,null,null,null,null
from arbe_spend_buckets where thread_id=${thread} group by purpose`

export const callsSQL = (
	thread,
	run,
	offset,
) => `with span as (select * from (${spans(thread)}) where id=${run})
select entry_id, model, ms,cost,input+cache_read+cache_write as context,cache_read,output,null as tool,stop='error' as error
from span r join arbe_model_calls c on ${within}
union all select entry_id,null,ms,null,null,null,null,tool,c.error from span r join arbe_tool_calls c on ${within}
order by entry_id limit 101 offset ${offset}`
