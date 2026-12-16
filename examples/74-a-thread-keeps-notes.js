/** MODULES=+notes: a thread's notes are one scratchpad a person and its agent keep together; the agent reads them before
 * every request and changes them with its tool, two edits from the same text both land, and the notes outlive a restart */
import WebSocket from 'ws'
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux'
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'
import {
	answered,
	api,
	base as house,
	call,
	check,
	createThread,
	done,
	kill,
	owner,
	sendEntry,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

const env = { MODULES: '+notes,+inbox,-auto-title' }
let srv = await server(env)
/** What the agent's last request was told */
let prompt = ''
let receipt = ''
const held = Promise.withResolvers()
const parcel = Promise.withResolvers()
const stopping = Promise.withResolvers()
await scriptedRunner('laptop', async (request) => {
	prompt = getCurrentSystemPrompt(request.messages)
	const last = request.messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') {
		receipt = text(last)
		return say('noted')
	}
	if (text(last) === 'hold the delivery') {
		await held.promise
		return say('delivered')
	}
	if (text(last) === 'hold the parcel') {
		await parcel.promise
		return say('parcel delivered')
	}
	if (text(last) === 'delivery to stop') {
		await stopping.promise
		return say('too late')
	}
	if (text(last) === 'deliver silently') return say('')
	if (text(last) === 'ask for a colour')
		return call('ask_person', { body: 'Pick the delivery bag\n\nWhat colour?' })
	if (text(last) === 'fail the delivery')
		return fauxAssistantMessage([], { stopReason: 'error', errorMessage: 'no delivery' })
	return text(last).includes('tick milk')
		? call('notes', { tick: ['milk', 'butter'], add: ['- [ ] call the vet'] })
		: say('ok')
})

const id = await createThread('errands')
const notes = `/api/threads/${id}/notes`
const typed = await api('POST', notes, { text: 'Shop:\n\n- [ ] milk\n- [ ] eggs', base: '' })
check(
	typed.status < 300 &&
		typed.json.text === 'Shop:\n\n- [ ] milk\n- [ ] eggs' &&
		typed.json.by === owner,
	'a person writes the notes, and they say who touched them last',
	JSON.stringify(typed.json),
)

// Two people, or a person and an agent, each editing the text they last saw: both edits stay
const base = typed.json.text
await api('POST', notes, { text: `${base.replace('Shop:\n\n', 'Shop:\n')}\n- [ ] bread`, base })
await api('POST', notes, { text: base.replace('eggs', 'a dozen eggs'), base })
let now = (await api('GET', notes)).json.text
check(
	now === 'Shop:\n- [ ] milk\n- [ ] a dozen eggs\n- [ ] bread',
	'one editor’s removed blank line and added bread survive the other’s egg edit',
	JSON.stringify(now),
)
await api('POST', notes, { text: now.replace('bread', 'rye bread'), base: now })
await api('POST', notes, { text: now.replace('bread', 'sourdough'), base: now })
now = (await api('GET', notes)).json.text
check(
	now.includes('rye bread') && now.includes('sourdough'),
	'two edits of one line keep both versions rather than drop either',
	JSON.stringify(now),
)

await sendEntry(id, 'hi', 'echo/echo@laptop')
await answered(id)
check(
	prompt.includes('a dozen eggs'),
	'the agent reads the notes before its request, unasked',
	prompt.slice(-400),
)
const looked = (await api('POST', notes, { add: ['- [ ] stamps'] })).json
await sendEntry(id, 'tick milk please', 'echo/echo@laptop')
await answered(id, 2)
now = (await api('GET', notes)).json
check(
	now.text.includes('- [x] milk') &&
		now.text.endsWith('- [ ] call the vet') &&
		now.text.includes('stamps') &&
		now.by !== owner,
	"the agent ticks and adds with its tool, has read the person's edit since, and is named as the one who touched them",
	JSON.stringify(now),
)

check(
	prompt.includes(now.text) && receipt.includes('butter') && !receipt.includes('stamps'),
	'the next request sees the updated pad in the prompt and only the missed errand in the receipt',
	receipt,
)

// An edit started before the agent writes can shift its lines without taking credit for them.
const agentEdit = now
const later = await api('POST', notes, { text: `Errands\n${looked.text}`, base: looked.text })
const padAfter = (await api('GET', notes)).json
const linesBy = (pad, by) => {
	const lines = pad.text.split('\n')
	return pad.lineEdits
		?.filter((edit) => edit.by === by && edit.rev > looked.rev)
		.flatMap((edit) => edit.lines.map((line) => lines[line]))
}
check(
	JSON.stringify(linesBy(padAfter, agentEdit.by)) ===
		JSON.stringify(['- [x] milk', '- [ ] call the vet']),
	'the ticked and added lines still name their agent after another editor inserts a line above',
	padAfter.lineEdits,
)
check(
	JSON.stringify(linesBy(padAfter, owner)) === JSON.stringify(['Errands']) &&
		padAfter.lineEdits?.some(
			({ by, rev, at }) => by === owner && rev === later.json.rev && at === later.json.at,
		),
	'only the new line counts toward the later editor’s changes',
	padAfter.lineEdits,
)
await api('POST', notes, { remove: ['call the vet'] })
const withoutVet = (await api('GET', notes)).json
check(
	JSON.stringify(linesBy(withoutVet, agentEdit.by)) === JSON.stringify(['- [x] milk']),
	'deleted lines no longer appear in anyone’s changes',
	withoutVet.lineEdits,
)

const delivery = await createThread('Delivery')
const mention = '@"Delivery"'
await api('POST', notes, { add: [`- [ ]${mention}`] })
const references = () => api('GET', notes)
check(
	(await references()).json.mentions?.some(
		({ title, id }) => title === 'Delivery' && id === delivery,
	),
	'a mention resolves to the thread it names',
)

const socket = new WebSocket(`${house.replace('http', 'ws')}/ws`)
const updates = []
const numberedUpdates = []
const subscribed = Promise.withResolvers()
socket.on('message', (message) => {
	const frame = JSON.parse(String(message))
	if (frame.view !== `notes/${id}`) return
	for (const { row } of frame.put) {
		updates.push(row.mentions?.[0]?.state)
		const numbered = row.mentions?.find((mention) => mention.link && mention.id === delivery)
		if (numbered) numberedUpdates.push(numbered.state)
	}
	subscribed.resolve(undefined)
})
socket.on('open', () => socket.send(JSON.stringify({ sub: `notes/${id}` })))
await subscribed.promise
const saw = (state, after = 0) => until(async () => updates.indexOf(state, after) >= 0, 8000)
await sendEntry(delivery, 'hold the delivery', 'echo/echo@laptop')
check(await saw('working'), 'the open pad hears the mentioned thread start', updates)
held.resolve(undefined)
await answered(delivery)
check(await saw('done'), 'the same mention goes to done when the thread answers', updates)
await api('POST', `/api/threads/${delivery}/read`, {})
check(
	(await references()).json.mentions?.[0]?.state === 'done',
	'reading the answer does not unset done',
)
await sendEntry(id, 'check the delivery', 'echo/echo@laptop')
await answered(id, 3)
check(prompt.includes(`${mention}: done`), 'the agent reads the mentioned thread’s current state')
await sendEntry(delivery, 'ask for a colour', 'echo/echo@laptop')
check(await saw('waiting'), 'the same mention says when a question waits on a person', updates)
await sendEntry(id, 'check the question', 'echo/echo@laptop')
await answered(id, 4)
check(
	prompt.includes(`${mention}: waiting on a person`),
	'the agent knows who the linked thread is waiting for',
)
const question = (await view(delivery)).entries.find((entry) => entry.data.waitingOnPerson)
if (question)
	await api('POST', `/api/threads/${delivery}/entries`, {
		body: 'Blue',
		re: [question.id],
		to: 'echo/echo@laptop',
	})
await answered(delivery, 3)
await sendEntry(delivery, 'fail the delivery', 'echo/echo@laptop')
check(await saw('failed'), 'the same mention says when the thread fails', updates)
const retry = updates.length
await sendEntry(delivery, 'deliver silently', 'echo/echo@laptop')
check(await saw('done', retry), 'a run can succeed without leaving an answer message', updates)
const stop = updates.length
await sendEntry(delivery, 'delivery to stop', 'echo/echo@laptop')
await saw('working', stop)
await api('POST', `/api/threads/${delivery}/stop`, {})
check(await saw('idle', stop), 'stopping a run does not show the old outcome', updates)
stopping.resolve(undefined)

const duplicate = await createThread('Delivery')
const link = `[Delivery](/?thread=${delivery})`
const otherLink = `[Delivery](/?thread=${duplicate})`
await api('POST', notes, {
	add: [link, otherLink, `\`[Code](/?thread=${id})\``, '[Missing](/?thread=99999999)'],
})
const mentioned = async () => (await references()).json.mentions ?? []
let linked = await mentioned()
check(
	linked.length === 3 &&
		linked.some((row) => row.link === link && row.id === delivery) &&
		linked.some((row) => row.link === otherLink && row.id === duplicate) &&
		linked.some((row) => !row.link && row.id === duplicate),
	'numbered links keep duplicate titles distinct and ignore code and missing threads',
	linked,
)
await api('POST', notes, { remove: [mention] })
await api('POST', `/api/threads/${delivery}/title`, { title: 'Parcel' })
await sendEntry(delivery, 'hold the parcel', 'echo/echo@laptop')
check(
	await until(async () => numberedUpdates.includes('working'), 8000),
	'the open pad hears the linked thread start after a rename',
	numberedUpdates,
)
parcel.resolve(undefined)
check(
	await until(async () => numberedUpdates.at(-1) === 'done', 8000),
	'the open pad hears the linked thread finish',
	numberedUpdates,
)
linked = await mentioned()
check(
	linked.some((row) => row.link === link && row.id === delivery && row.state === 'done') &&
		linked.some((row) => row.link === otherLink && row.id === duplicate && row.state === 'idle'),
	'the renamed thread and its namesake keep their own states',
	linked,
)
await sendEntry(id, 'check both deliveries', 'echo/echo@laptop')
await answered(id, 5)
check(
	prompt.includes(`${link}: done`) && prompt.includes(`${otherLink}: idle`),
	'the agent reads the current state beside each numbered link',
)
socket.close()
now = (await references()).json

await kill(srv)
srv = await server(env)
const restored = (await api('GET', notes)).json
check(
	restored.text === now.text &&
		JSON.stringify(restored.lineEdits) === JSON.stringify(now.lineEdits),
	'a restart keeps the notes and who changed their lines',
	restored,
)

await kill(srv)
done()
