/** MODULES=+insights: a thread's usage adds up what every thread under it spent, its children's children and archived
 * ones too, each once, beside its own; a thread with none under it has only its own */
import { answered, api, check, done, say, scriptedRunner, server, until } from './lib.js'

await server({ MODULES: '+insights' })
await scriptedRunner('laptop', () => say('on it'))
const to = { runner: 'laptop', model: 'echo/echo' }

const start = async (title, parent) => {
	const { id } = (await api('POST', '/api/threads', { title, parent, body: title, to })).json
	await answered(id)
	return id
}
const usage = async (id) => (await api('GET', `/api/threads/${id}/insights`)).json
/** A thread's usage once its own answer is counted */
const counted = (id) =>
	until(async () => {
		const now = await usage(id)
		return now.total.calls > 0 && now
	})

const parent = await start('the whole job')
const child = await start('a part of it', parent)
const grandchild = await start('a part of that', child)
await start('something else')
await api('POST', `/api/threads/${grandchild}/archive`, { archived: true })

const [mine, childs, grandchilds] = await Promise.all([parent, child, grandchild].map(counted))
const all = await until(async () => {
	const now = await usage(parent)
	return (
		now.withChildren?.calls === mine.total.calls + childs.total.calls + grandchilds.total.calls &&
		now
	)
})
check(
	Boolean(all) && all.total.calls === mine.total.calls,
	"a thread's usage keeps its own total and adds its child's and grandchild's, archived too, and no one else's",
	JSON.stringify({
		parent: await usage(parent),
		child: childs.total,
		grandchild: grandchilds.total,
	}),
)
check(
	all &&
		all.withChildren.output === mine.total.output + childs.total.output + grandchilds.total.output,
	'their tokens add up too',
	JSON.stringify(all),
)
check(
	(await usage(child)).withChildren?.calls === childs.total.calls + grandchilds.total.calls,
	'a child counts only what is under it',
)
check(
	!('withChildren' in (await usage(grandchild))),
	'a thread with none under it has only its own',
)

const last = (await answered(grandchild)).entries.at(-1)
const fork = (
	await api('POST', `/api/threads/${grandchild}/fork`, { at: last.id, title: 'another way' })
).json
const house = (await api('GET', '/api/insights?timeZone=UTC')).json
check(
	(await usage(fork.id)).total.calls === 0 &&
		house.threadCount === 4 &&
		house.threads.find((row) => row.thread === grandchild)?.archived &&
		house.days.reduce((calls, day) => calls + day.calls, 0) === house.total.calls,
	'the house includes archived threads but never charges a fork for inherited work',
	JSON.stringify(house),
)
done()
