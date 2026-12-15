/** A message's address, thread/message, its id alone or its link, opens that one message whole: for an agent in another
 * thread, for `arbe read` and through the API; a fork opens its parent's messages under the same ids, and a thread that
 * doesn't show a message says which one does */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
	answered,
	api,
	base,
	call,
	check,
	createThread,
	done,
	sendEntry,
	repo,
	say,
	scriptedRunner,
	server,
	text,
} from './lib.js'

await server()
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	if (last.role === 'toolResult') return say(text(last))
	const preview = /preview(?: in (\d+))?$/.exec(text(last))
	if (preview)
		return call('threads', preview[1] ? { thread: Number(preview[1]) } : { query: 'build failed' })
	const within = /open in (\d+) (\S+)/.exec(text(last))
	if (within) return call('threads', { thread: Number(within[1]), message: within[2] })
	const [, address, at] = /open (\S+)(?: at (\d+))?/.exec(text(last)) ?? []
	return address
		? call('threads', { message: address, ...(at && { at: Number(at) }) })
		: say('noted')
})
const cli = async (...args) =>
	(
		await promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
			cwd: repo,
			timeout: 8000,
		})
	).stdout

const source = await createThread('the failure')
// Longer than a thread's tail shows a message, so whole means whole
const long = `The build failed at step 3.\n${'x'.repeat(3000)}\nEND OF LOG`
const posted = (await sendEntry(source, long)).json.entry
const later = (await sendEntry(source, 'a later message, not the one')).json.entry

const reader = await createThread('the worker')
await sendEntry(reader, `open ${source}/${posted}`, { runner: 'laptop', model: 'echo/echo' })
const read = (await answered(reader)).entries.at(-1).data.body
check(
	read.includes('The build failed at step 3.') &&
		read.includes('END OF LOG') &&
		!read.includes('a later message'),
	'an agent in another thread opens a message by its address, and gets that message whole',
	read.slice(0, 300),
)

await sendEntry(reader, `open in ${source} #${posted}`, { runner: 'laptop', model: 'echo/echo' })
const named = (await answered(reader, 2)).entries.at(-1).data.body
check(
	named.includes('END OF LOG'),
	'with thread beside it, the message is its number as the tool prints it, #id',
	named.slice(0, 200),
)

for (const address of [
	`${source}/${posted}`,
	String(posted),
	`${base}/?thread=${source}&message=${posted}`,
]) {
	const out = await cli('read', address).catch((error) => error.stderr || error.message)
	check(
		out.includes('END OF LOG') && !out.includes('a later message'),
		`arbe read ${address.startsWith('http') ? 'a message link' : address} prints that message alone`,
		out.slice(0, 300),
	)
}

const { json: fork } = await api('POST', `/api/threads/${source}/fork`, { at: later })
const inFork = await api('GET', `/api/messages/${posted}?thread=${fork.id}`)
check(
	inFork.json.thread === fork.id && inFork.json.entry?.id === posted,
	"a fork opens its parent's message under the same address",
	JSON.stringify(inFork.json).slice(0, 300),
)

await api('POST', `/api/threads/${source}/withdraw`, { entry: posted })
await sendEntry(reader, `preview in ${fork.id}`)
const remote = (await answered(reader, 3)).entries.at(-1).data.body
await sendEntry(fork.id, 'preview', { runner: 'laptop', model: 'echo/echo' })
const local = (await answered(fork.id)).entries.at(-1).data.body
check(
	remote.includes(`${fork.id}/${posted}`) && local.includes(`${fork.id}/${posted}`),
	"the preview points to the fork's copy whether the agent names the fork or searches from it",
	JSON.stringify([remote.slice(-150), local.slice(-150)]),
)

const elsewhere = await api('GET', `/api/messages/${posted}?thread=${reader}`)
check(
	elsewhere.status === 404 && elsewhere.json.error?.includes(`thread ${source} does`),
	"a thread that doesn't show the message says which one does",
	JSON.stringify(elsewhere.json),
)

const broken = await api('GET', `/api/messages/${posted}?thread=x`)
check(
	broken.status === 404 || broken.status === 400,
	'a malformed address is refused, not a server error',
	JSON.stringify(broken),
)

// The emoji straddles the page limit in UTF-16. Follow the tool's offset, then join the pages.
const split = `${'x'.repeat(16 * 1024 - 1)}🌱END OF LOG`
const splitId = (await sendEntry(source, split)).json.entry
await sendEntry(reader, `open ${source}/${splitId}`)
const firstPage = (await answered(reader, 4)).entries.at(-1).data.body
const next = /at: (\d+)}/.exec(firstPage)?.[1]
const bodyOf = (page) => page.slice(page.indexOf('\n') + 1).split('\n\n[characters')[0]
check(Boolean(next), 'a long message gives the agent an offset for the next page')
if (next) {
	await sendEntry(reader, `open ${source}/${splitId} at ${next}`)
	const secondPage = (await answered(reader, 5)).entries.at(-1).data.body
	check(
		firstPage.isWellFormed() &&
			secondPage.isWellFormed() &&
			bodyOf(firstPage) + bodyOf(secondPage) === split,
		'an emoji at the page break stays whole, with no text skipped or repeated',
		JSON.stringify([firstPage.slice(-150), secondPage.slice(0, 150)]),
	)
}

done()
