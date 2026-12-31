/** A named HTML widget has one place in its thread. Its data belongs to every version. */
import WebSocket from 'ws'
import {
	base,
	until,
	answered,
	answers,
	api,
	call,
	check,
	conversationOf,
	createThread,
	done,
	kill,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	view,
} from './lib.js'

const env = { MODULES: '+html,-auto-title' }
const house = await server(env)
const name = 'Listening board'
const first = `<button onclick="arbe.state.change(draft => {draft.keep=true})">Keep</button>`
const second = first.replace('Keep', 'Favourite')
const calls = {
	make: call('html_render', { name, title: name, html: first }),
	list: call('widgets', {}),
	read: call('widget_state', { name }),
	write: call('widget_change', { name, ops: [['s', ['next'], 'Encore']] }),
	edit: call('html_render', { name, title: 'Jukebox', html: second }),
	original: call('widget_state', { name, version: 1 }),
}
await scriptedRunner('laptop', (request) => {
	const last = request.messages.at(-1)
	return last.role === 'toolResult' ? say(text(last)) : calls[text(last)]
})
const thread = await createThread('Music room')
let count = 0
async function ask(body) {
	await sendEntry(thread, body, 'echo/echo@laptop')
	return answers(await answered(thread, ++count)).at(-1).data.body
}
const path = (id) => `/api/threads/${id}/html?name=${encodeURIComponent(name)}`
const save = (ops, version = 1) => api('POST', path(thread), { version, ops })
const widgetRows = []
const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
socket.on('message', (data) => {
	const frame = JSON.parse(data.toString())
	if (frame.view === `html-widgets/${thread}`)
		for (const { row } of frame.put ?? []) widgetRows.push(row)
})
await new Promise((resolve) => socket.once('open', resolve))
socket.send(JSON.stringify({ sub: `html-widgets/${thread}` }))
await ask('make')
const saved = await save([['s', ['keep'], true]])
check(saved.json.revision === 1, 'the page saves a rating', saved.json)
if (!saved.json.revision) done()
check((await ask('read')).includes('"keep":true'), 'the agent reads it')
await ask('write')
await ask('edit')
check(
	await until(async () =>
		widgetRows.some(
			(row) =>
				row.name === name && row.title === 'Jukebox' && !('value' in row) && !('html' in row),
		),
	),
	'the thread’s widget list follows a redesign without sending state or source',
)
socket.close()
check(
	(await ask('list')).includes('"version":2'),
	'the agent finds the latest version by listing widgets',
)
check((await ask('original')).includes('Keep'), 'the agent can recover the original HTML')
const conversation = await conversationOf(await view(thread), 'echo/echo@laptop')
const rows = conversation.entries
	.flatMap((entry) => entry.model ?? [])
	.filter((message) => message.role === 'toolResult' && message.details?.id)
check(
	rows.length === 1 && rows[0].details.name === name,
	'only the first version adds an inline page',
)
for (const [what, ops, version] of /** @type {const} */ ([
	['old frame', [['s', ['keep'], false]], 1],
	[
		'missing parent',
		[
			['s', ['keep'], false],
			['s', ['missing', 'child'], true],
		],
		2,
	],
	['prototype path', [['s', ['__proto__', 'bad'], true]], 2],
	['replacement', [['r', {}]], 2],
	['oversize state', [['s', ['extra'], 'x'.repeat(1024 * 1024)]], 2],
]))
	check((await save(ops, version)).status >= 400, `refused: ${what}`)
const directory = (await api('GET', '/api/html?query=JUKE')).json
check(
	directory.length === 1 &&
		directory[0].thread === thread &&
		directory[0].threadTitle === 'Music room' &&
		directory[0].name === name &&
		directory[0].title === 'Jukebox' &&
		!('value' in directory[0]) &&
		!('html' in directory[0]),
	'house search returns widget metadata only',
	directory,
)
const other = await createThread('Elsewhere')
Object.assign(calls, {
	offerInbox: call('place', { thread, name, at: 'inbox' }),
	offer: call('place', { thread, name, icon: 'bell' }),
	find: call('widgets', { query: 'music ROOM' }),
	byName: call('widgets', { query: 'board' }),
	remote: call('widget_state', { thread, name }),
	source: call('widget_state', { thread, name, version: 1 }),
	change: call('widget_change', { thread, name, version: 2, ops: [['s', ['next'], 'Replay']] }),
	forbidden: call('html_render', { thread, name, html: first }),
})
let replies = 0
async function elsewhere(body) {
	await sendEntry(other, body, 'echo/echo@laptop')
	return answers(await answered(other, ++replies)).at(-1).data.body
}
check(
	(await elsewhere('find')) === JSON.stringify(directory) &&
		(await elsewhere('byName')) === JSON.stringify(directory),
	'agents find widgets by thread title or name',
)
check((await elsewhere('source')).includes('Keep'), 'another thread reads an old version')
await elsewhere('change')
check(
	(await elsewhere('remote')).includes('Replay'),
	'another thread changes and reads the saved state',
)
await elsewhere('forbidden')
check(
	(await elsewhere('list')) === '[]' && (await api('GET', path(thread))).json.page.version === 2,
	'a remote render writes to neither thread',
)
const pinPath = '/api/html?pin'
const pinOf = async (person = undefined) => (await api('GET', pinPath, undefined, person)).json.pin
const pin = { thread, name, icon: 'bell' }
await elsewhere('offer')
const offer = (await conversationOf(await view(other), 'echo/echo@laptop')).entries
	.flatMap((entry) => entry.model ?? [])
	.findLast((message) => message.role === 'toolResult')
check(
	offer.details?.pin?.thread === thread &&
		offer.details.pin.icon === 'bell' &&
		(await pinOf()) === null,
	'place offers the original widget without changing anyone’s sidebar',
)
check(
	(await api('POST', pinPath, { pin: { ...pin, name: 'Missing' } })).status >= 400 &&
		(await api('POST', pinPath, { pin: { ...pin, icon: 'bogus' } })).status >= 400,
	'a pin must name a real widget and a known icon',
)
await api('POST', pinPath, { pin })
check(
	(await pinOf())?.name === name && (await pinOf('sam')) === null,
	'the pin belongs only to the viewer who accepted',
)
const inboxPath = `${pinPath}=inbox`
const inboxOf = async (person = undefined) =>
	(await api('GET', inboxPath, undefined, person)).json.pin
await elsewhere('offerInbox')
const inboxOffer = (await conversationOf(await view(other), 'echo/echo@laptop')).entries
	.flatMap((entry) => entry.model ?? [])
	.findLast((message) => message.role === 'toolResult')
check(
	inboxOffer.details?.pin?.at === 'inbox' && (await inboxOf()) === null,
	'the Inbox stays unchanged until the person accepts',
)
const inboxPin = { thread, name, at: 'above-inbox' }
await api('POST', inboxPath, { pin: inboxPin })
check(
	(await inboxOf())?.at === 'above-inbox' &&
		(await inboxOf('sam')) === null &&
		(await pinOf())?.icon === 'bell',
	'a widget above Inbox is personal and independent of the sidebar',
)
await api('POST', inboxPath, { pin: { ...inboxPin, at: 'inbox' } })
check(
	(await api('POST', inboxPath, { pin: { ...inboxPin, at: 'other' } })).status === 400,
	'an unknown placement cannot replace Inbox',
)
await kill(house)
await server(env)
check((await inboxOf())?.at === 'inbox', 'a replacement Inbox survives a restart')
await api('POST', inboxPath, { pin: null })
check((await inboxOf()) === null, 'the person can restore the standard Inbox')
check((await pinOf())?.icon === 'bell', 'the sidebar pin survives a restart')
await api('POST', pinPath, { pin: null })
check((await pinOf()) === null, 'unpinning leaves the original widget alone')
const latest = (await api('GET', path(thread))).json
const old = (await api('GET', path(thread) + '&version=1')).json
check(
	latest.page?.version === 2 && latest.page.html === second && old.page?.html === first,
	'both versions survive restart',
)
check(
	latest.revision === 3 && latest.value?.keep && latest.value.next === 'Replay',
	'the edit and refused changes leave both ratings intact',
	latest,
)
await Promise.all([
	save([['s', ['track'], { rating: 4 }]], 2),
	save([['s', ['songs'], ['Alpha', 'Beta']]], 2),
])
await save(
	[
		['s', ['track', 'rating'], 5],
		['p', ['songs'], 1, 1, ['Gamma']],
	],
	2,
)
const merged = (await api('GET', path(thread))).json
check(
	merged.revision === 6 &&
		merged.value?.track?.rating === 5 &&
		merged.value?.songs?.join(',') === 'Alpha,Gamma',
	'changes to separate keys survive concurrent writes and nested edits',
	merged,
)
const at = answers(await view(thread)).at(-1).id
const fork = (await api('POST', `/api/threads/${thread}/fork`, { at })).json
await api('POST', path(fork.id), { version: 2, ops: [['d', ['keep']]] })
const copy = (await api('GET', path(fork.id))).json
check(
	copy.page?.html === second &&
		copy.value?.next === 'Replay' &&
		!copy.value.keep &&
		(await api('GET', path(thread))).json.value?.keep,
	'a fork keeps its own copy of the widget and its data',
	copy,
)
done()
