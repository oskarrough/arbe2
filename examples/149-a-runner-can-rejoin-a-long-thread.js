/** A runner can pick up a conversation whose pictures together no longer fit one socket message. */
import {
	answered,
	api,
	base,
	check,
	createThread,
	done,
	kill,
	online,
	say,
	scriptedRunner,
	sendEntry,
	server,
	settled,
	text,
} from './lib.js'

const house = await server()
const to = 'echo/echo@laptop'
const thread = await createThread('Three batches of pictures')
const batch = (letter) => letter.repeat(4.25 * 1024 * 1024)
let seen,
	expanded = false
await scriptedRunner(
	'laptop',
	({ messages }) => {
		seen = messages
			.filter((message) => message.role === 'user')
			.map((message) => {
				const parts = Array.isArray(message.content) ? message.content : []
				const pictures = parts.filter((part) => part.type === 'image').map((part) => part.data[0])
				return { words: text(message), pictures: pictures.join('') }
			})
		return say('Seen')
	},
	{
		model: { input: ['text', 'image'], contextWindow: 1e9 },
		ops: {
			available: async () => ({ available: ['字'.repeat(34 * 1024 * 1024)] }),
			// The expanded skill and the project instructions each fit, but not together.
			context: async ({ expand }) => {
				if (expand === '/skill:too-big') expanded = true
				return expanded || expand === '/skill:long' ? 'a'.repeat(51 * 1024 * 1024) : null
			},
		},
	},
)
for (const [index, letter] of ['A', 'B', 'C'].entries()) {
	const image = { type: 'image', data: batch(letter), mimeType: 'image/png' }
	const images = Array(8).fill(image)
	if (index === 0) images[0] = { ...image, data: batch('X') }
	const sent = await api('POST', `/api/threads/${thread}/entries`, { body: letter, to, images })
	if (sent.status !== 201 || !(await answered(thread, index + 1, 30000)))
		throw new Error(JSON.stringify(sent))
}
check(
	seen.map(({ pictures }) => pictures).join(',') === 'AAAAAAA,BBBBBBBB,CCCCCCCC',
	'on a warm connection only the oldest picture falls outside the full request limit',
)
const warm = seen
await kill(house)
await server()
await online('laptop')
await sendEntry(thread, 'Compare', to)
const resumed = await settled(thread, { ms: 30000 })
check(
	JSON.stringify(seen.slice(0, 3)) === JSON.stringify(warm) &&
		seen
			.slice(0, 3)
			.every(({ words }, index) => words.includes(`${thread}/${resumed.entries[2 * index].id}`)) &&
		seen.at(-1).words === 'Compare',
	'a reconnected agent sees exactly the same pictures and their addresses',
	JSON.stringify(seen),
)
const original = await fetch(`${base}${resumed.entries[0].data.images[0].url}`)
check(
	Buffer.from(await original.arrayBuffer()).toString('base64') === batch('X'),
	'the thread still has the omitted picture',
)
const previous = seen
const largeReply = await api('GET', '/api/runners/laptop/available')
check(
	largeReply.status === 400 &&
		(await api('GET', '/api/runners')).json.some((row) => row.name === 'laptop' && row.online),
	'a reply over the limit fails without taking the runner offline',
)

// Fill the connection's sixteen recent sessions. A failed request on the second mustn't evict the first.
const start = async () => {
	const id = await createThread('Another session')
	await sendEntry(id, 'Hello', to)
	if (!(await answered(id))) throw new Error('No answer')
	return id
}
const other = await start()
for (let index = 0; index < 14; index++) await start()
await sendEntry(other, '/skill:too-big', to)
const failure = await settled(other, { ms: 60000 })
expanded = false
check(failure?.entries.at(-1)?.data.error, 'a request too large even without pictures fails')
await start()
await sendEntry(thread, 'Again', to)
await settled(thread, { ms: 30000 })
check(
	seen.at(-1).words === 'Again' && JSON.stringify(seen.slice(0, -1)) === JSON.stringify(previous),
	'after the refusal the first thread continues with that same history once',
)

// The two skills fit in separate packets, but not together in the model's context.
const large = await createThread('Long instructions')
await api('POST', `/api/threads/${large}/entries`, {
	body: '/skill:long',
	to,
	images: [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }],
})
if (!(await answered(large, 1, 30000))) throw new Error('No first answer')
await sendEntry(large, '/skill:long', to)
const next = await settled(large, { ms: 30000 })
check(
	next?.entries.at(-1)?.data.answer &&
		seen.length === 2 &&
		seen[0].words.length < 1000 &&
		seen[0].words.includes('Seen') &&
		seen[1].words.length >= 51 * 1024 * 1024,
	'Pi summarizes the first skill before a delta can push the full request over the limit',
	JSON.stringify(seen.map(({ words, pictures }) => [words.length, pictures])),
)
done()
