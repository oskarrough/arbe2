/** Repeating a picture takes no more room for its bytes, even though the thread and its agent both keep it. */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	base,
	call,
	check,
	conversationOf,
	createThread,
	dir,
	done,
	kill,
	online,
	sendEntry,
	repo,
	say,
	scriptedRunner,
	server,
	settled,
	text,
	view,
} from './lib.js'

// Set CHECKOUT to an older checkout to reopen a conversation from before picture addresses.
const house = await server(
	{},
	process.env.CHECKOUT ? { file: path.join(process.env.CHECKOUT, 'server/server.js') } : undefined,
)
const picture = readFileSync(path.join(repo, 'client/icons/512.png')).toString('base64')
const unpadded = readFileSync(path.join(repo, 'client/icons/96.png'))
	.toString('base64')
	.replace(/=+$/, '')
const to = 'echo/echo@laptop'
const picturesOf = (messages) =>
	messages.flatMap((message) =>
		Array.isArray(message.content) ? message.content.filter((part) => part.type === 'image') : [],
	)
await scriptedRunner(
	'laptop',
	(request) => {
		const pictures = picturesOf(request.messages)
		const last = request.messages.findLast((message) => message.role !== 'system')
		const requestText = text(request.messages.findLast((message) => message.role === 'user'))
		if (last.role === 'user' && requestText.startsWith('Open ')) {
			const [, message, number] = requestText.split(' ')
			if (number === 'script')
				return call('codemode', {
					code: `image(await tools.threads({ message: '${message}', picture: 1 }))`,
				})
			return call('threads', { message, picture: Number(number) })
		}
		if (last.role === 'toolResult' && last.isError) return say('Unavailable')
		if (last.role === 'toolResult' && requestText.endsWith(' fail'))
			return { ...say(''), stopReason: 'error', errorMessage: 'model unavailable' }
		const originals = pictures.filter(
			(part) => part.data === picture && part.mimeType === 'image/png',
		)
		return say(
			`${originals.length} pictures, ${pictures.filter((part) => part.data === unpadded).length} unpadded`,
		)
	},
	{ model: { input: ['text', 'image'], contextWindow: 1000000 } },
)
const backupSize = async (name) => {
	const folder = path.join(dir, name)
	const made = await api('POST', '/api/backup', { folder })
	if (made.status !== 201) throw new Error(JSON.stringify(made))
	return statSync(path.join(folder, 'arbe.sqlite')).size
}
const before = await backupSize('before')
const id = await createThread('Four copies')
for (let count = 1; count <= 4; count++) {
	const sent = await api('POST', `/api/threads/${id}/entries`, {
		body: 'Same picture',
		to,
		images: [picture, unpadded].map((data) => ({ type: 'image', data, mimeType: 'image/png' })),
	})
	if (sent.status !== 201 || !(await answered(id, count))) throw new Error(JSON.stringify(sent))
}
const growth = (await backupSize('after')) - before
check(
	growth < 3 * picture.length,
	'repeating pictures does not duplicate their bytes in the backup',
	`${growth} bytes`,
)

await kill(house)
await server()
await online('laptop')
const reopened = await view(id)
const at = answers(reopened).at(-1).id
const fork = (await api('POST', `/api/threads/${id}/fork`, { at })).json.id
const image = (await view(fork)).entries[0].data.images[0]
const fetched = await fetch(`${base}${image.url}`)
check(
	fetched.ok && Buffer.from(await fetched.arrayBuffer()).toString('base64') === picture,
	'the fork still shows the original picture after restart',
)
await sendEntry(fork, 'How many pictures?', to)
const replied = await answered(fork, 5)
check(
	answers(replied ?? (await view(fork))).at(-1)?.data.body === '4 pictures, 4 unpadded',
	'the forked agent gets all four pairs after restart',
)
const open = async (address, number, expected, what) => {
	const count = answers(await view(fork)).length
	await sendEntry(fork, `Open ${address} ${number}`, to)
	const result = answers(await answered(fork, count + 1)).at(-1)?.data.body
	check(result === expected, what, result)
}
const address = `${fork}/${reopened.entries[0].id}`
await open(
	address,
	2,
	'4 pictures, 5 unpadded',
	'the tool adds just the second picture, in its exact base64 spelling',
)
await open(
	address,
	1,
	'5 pictures, 5 unpadded',
	'the first picture alongside the last turn’s tool image',
)
await open(address, 'script', '6 pictures, 5 unpadded', 'a script can show the same picture')
await open(address, 0, 'Unavailable', 'picture numbers start at one')
await open(address, 3, 'Unavailable', 'no picture beyond the last')
await sendEntry(fork, `Open ${address} 1 fail`, to)
const failed = await settled(fork)
await sendEntry(fork, 'How many pictures?', to)
const next = await settled(fork)
check(
	failed.entries.at(-1)?.data.error && next.entries.at(-1)?.data.body === '7 pictures, 5 unpadded',
	'a failed turn keeps its tool picture too',
	next.entries.at(-1)?.data.body,
)

async function post(thread, body, data, count, recipient = null) {
	const sent = await api('POST', `/api/threads/${thread}/entries`, {
		body,
		to: recipient,
		images: Array.from({ length: count }, () => ({ type: 'image', data, mimeType: 'image/png' })),
	})
	if (sent.status !== 201) throw new Error(JSON.stringify(sent))
}
// Give Pi enough recent text to cut between two pictures, then check what the model sees.
await post(fork, 'Recent '.repeat(18000), unpadded, 1, to)
await settled(fork)
await open(address, 1, '8 pictures, 6 unpadded', 'both sides of the cut have pictures')
await api('POST', `/api/threads/${fork}/compact`, {})
const compacted = await conversationOf(await view(fork), to)
check(
	compacted.entries.some((entry) => entry.kind === 'pi.compaction'),
	'Pi compacted the fork',
)
await sendEntry(fork, 'How many pictures?', to)
const kept = (await settled(fork)).entries.at(-1)?.data.body
check(
	kept === '1 pictures, 1 unpadded',
	'only verbatim messages keep their pictures, including tool results',
	kept,
)
await open(address, 2, '1 pictures, 2 unpadded', 'a summarized attachment can be reopened')

const limited = await createThread('A smaller model request')
await scriptedRunner(
	'small',
	({ messages }) =>
		say(
			picturesOf(messages)
				.map((part) => part.data[0])
				.join(''),
		),
	{
		model: {
			input: ['text', 'image'],
			inputLimits: { maxRequestBytes: 1024 * 1024, images: { maxPerRequest: 3 } },
		},
	},
)
for (const { letter, count, size, expected } of [
	{ letter: 'A', count: 2, size: 4, expected: 'AA' },
	{ letter: 'B', count: 2, size: 4, expected: 'ABB' },
	{ letter: 'C', count: 1, size: 600000, expected: 'BBC' },
	{ letter: 'D', count: 1, size: 600000, expected: 'D' },
]) {
	await post(limited, letter, letter.repeat(size), count, 'echo/echo@small')
	const received = (await settled(limited)).entries.at(-1)?.data.body
	check(received === expected, `the model's picture and byte limits leave ${expected}`, received)
}

const long = await createThread('A picture before the summary')
await api('POST', `/api/threads/${long}/memory`, { on: true })
await post(long, 'Earlier', picture, 1)
await sendEntry(long, 'long '.repeat(24000), null)
await post(long, 'Compare these', unpadded, 2, to)
check(
	answers(await answered(long)).at(-1)?.data.body === '0 pictures, 2 unpadded',
	'a summary leaves the old picture behind',
)

const short = await createThread('More pictures than one message holds')
await post(short, 'Earlier', picture, 7)
await post(short, 'Compare these', unpadded, 2, to)
check(
	answers(await answered(short)).at(-1)?.data.body === '0 pictures, 2 unpadded',
	'a short catch-up sends just the asking message’s pictures',
)
const postId = (await view(short)).entries[0].id
await open(`${fork}/${postId}`, 1, 'Unavailable', 'a message has to belong to the named thread')
const withdrawn = await createThread('Taken back')
await post(withdrawn, 'Never mind', picture, 1)
const removed = (await view(withdrawn)).entries[0].id
await api('POST', `/api/threads/${withdrawn}/withdraw`, { entry: removed })
await open(`${withdrawn}/${removed}`, 1, 'Unavailable', 'a withdrawn picture stays private')
done()
