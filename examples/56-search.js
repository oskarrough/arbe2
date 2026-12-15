/** MODULES=+search: every thread's messages, archived ones included, are found by their words, with the match marked,
 * as a person searches and as an agent's `search` tool answers, the moment a message is posted; a message taken
 * back is no longer found, unless a fork still shows it */
import {
	createThread,
	sendEntry,
	answered,
	api,
	call,
	check,
	done,
	say,
	scriptedRunner,
	server,
	settled,
	text,
	until,
	view,
} from './lib.js'

await server({ MODULES: '+search,+inbox' })
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	if (last.role === 'toolResult') return say(text(last))
	if (/ask please\s*$/.test(text(last))) return call('ask_person', { body: 'Which crossing?' })
	if (/withdraw please\s*$/.test(text(last)))
		return call('ask_person', { withdraw: 'zebra zebra zebra' })
	if (/find the best\s*$/.test(text(last))) return call('search', { query: 'zebra', limit: 1 })
	return call('search', { query: 'sqlite storage' })
})
const echo = { runner: 'laptop', model: 'echo/echo' }
const write = async (id, body) => (await sendEntry(id, body, null)).json.entry
const search = async (words) =>
	(await api('GET', `/api/search?q=${encodeURIComponent(words)}`)).json

const plans = await createThread('storage plans')
const decided = await write(plans, 'We decided on SQLite for storage: one user, one machine.')
await write(plans, 'Lunch at the canteen at noon?')
const shelved = await createThread('old ideas')
await write(shelved, 'Maybe Postgres for storage one day.')
await api('POST', `/api/threads/${shelved}/archive`, { archived: true })

const found = await until(async () => {
	const rows = await search('decide sqlite')
	return rows.length && rows
})
check(
	found.length === 1 &&
		found[0].thread === plans &&
		found[0].title === 'storage plans' &&
		found[0].message === decided &&
		found[0].snippet.includes('\u0001decided\u0002') &&
		found[0].snippet.includes('\u0001SQLite\u0002') &&
		found[0].createdAt,
	'a search finds a message by its words in any form, with its thread, its id and the matches marked',
	JSON.stringify(found),
)

const storage =
	(await until(async () => {
		const rows = await search('storage')
		return rows.some((row) => row.thread === shelved && row.archived) && rows
	})) ?? []
check(
	storage.some((row) => row.thread === plans && !row.archived),
	"archived threads' messages are found too, and say so",
	JSON.stringify(storage),
)

check(
	(await search('"one machine"')).length === 1 && !(await search('"machine one"')).length,
	'quoted words match only as a phrase',
)
check((await search('stor')).length === 2, 'the last word matches as a prefix, as it is typed')

// A search sees every message posted or taken back before it was asked
const regret = await write(plans, 'Actually, use flat files for storage.')
check((await search('flat files')).length === 1, 'a message is found the moment it is posted')
await api('POST', `/api/threads/${plans}/withdraw`, { entry: regret })
check(!(await search('flat files')).length, 'a withdrawn message is no longer found')

// Unless a fork made before it was taken back still shows it: then it's found there
const kept = await write(plans, 'Try a key-value store instead of SQLite for storage.')
const fork = (await api('POST', `/api/threads/${plans}/fork`, { at: kept })).json.id
await api('POST', `/api/threads/${plans}/withdraw`, { entry: kept })
const there = await search('key-value')
check(
	there.length === 1 && there[0].thread === fork && there[0].message === kept,
	'a message withdrawn where a fork still shows it is found in the fork',
	JSON.stringify(there),
)

// The fork point counts, even when the fork is made after both withdrawals.
const earlier = await write(plans, 'Consider a paper ledger.')
const point = await write(plans, 'Or a digital ledger.')
await api('POST', `/api/threads/${plans}/withdraw`, { entry: earlier })
await api('POST', `/api/threads/${plans}/withdraw`, { entry: point })
const later = (await api('POST', `/api/threads/${plans}/fork`, { at: point })).json.id
const ledger = async () => {
	const rows = await search('ledger')
	return (
		rows.length === 2 &&
		[earlier, point].every((id) =>
			rows.some((row) => row.message === id && row.thread === later),
		) &&
		!(await search('flat files')).length
	)
}
check(await ledger(), 'only messages still visible at the fork point are found in a later fork')
await api('POST', '/api/read', { rebuild: true })
const compared = (await api('GET', '/api/read?check')).json
check(
	compared.seq && !compared.differences.length && (await ledger()),
	'search still finds the same messages in the fork after a rebuild',
	JSON.stringify(compared),
)

await write(shelved, 'The parser is C++, written by Zoë.')
check(
	(await search('C++')).length === 1 && (await search('zoe\u0308')).length === 1,
	'a word is found as written, its marks and accents in any spelling',
)

const asking = await createThread('asking')
await sendEntry(asking, 'where did we pick a store?', echo)
const answer = (await answered(asking)).entries.at(-1).data.body
check(
	answer.includes(`thread ${plans} "storage plans"`) &&
		answer.includes(`${plans}/${decided}`) &&
		answer.includes(`${fork}/${kept}`) &&
		answer.includes('[SQLite]') &&
		answer.includes('[storage]'),
	"an agent's search tool answers the same matches as text",
	answer,
)

// A question's withdrawal is never a result, and never takes the place of one
const zebras = await createThread('crossings')
const crossing = await write(
	zebras,
	'The zebra crossing by the canteen was painted last spring, with the other road markings.',
)
await sendEntry(zebras, 'ask please', echo)
await settled(zebras, { or: 'waiting' })
await sendEntry(zebras, 'withdraw please', echo)
await until(async () => (await view(zebras)).entries.some((entry) => entry.data.withdraws))
await sendEntry(asking, 'find the best', echo)
const best = (await answered(asking, 2)).entries.at(-1).data.body
check(
	best.includes(`${zebras}/${crossing}`),
	"a withdrawn question's why doesn't crowd out a match",
	best,
)

done()
