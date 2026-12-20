/** Repeating a picture takes no more room for its bytes, even though the thread and its agent both keep it. */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	base,
	check,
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
	view,
} from './lib.js'

const house = await server()
const picture = readFileSync(path.join(repo, 'client/icons/512.png')).toString('base64')
const unpadded = readFileSync(path.join(repo, 'client/icons/96.png'))
	.toString('base64')
	.replace(/=+$/, '')
const to = 'echo/echo@laptop'
await scriptedRunner(
	'laptop',
	(request) => {
		const pictures = request.messages.flatMap((message) =>
			Array.isArray(message.content) ? message.content.filter((part) => part.type === 'image') : [],
		)
		const originals = pictures.filter(
			(part) => part.data === picture && part.mimeType === 'image/png',
		)
		return say(
			`${originals.length} pictures, ${pictures.filter((part) => part.data === unpadded).length} unpadded`,
		)
	},
	{ model: { input: ['text', 'image'] } },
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
	'the forked agent sees the exact base64 spellings after restart',
)

async function post(thread, body, data, count, recipient = null) {
	const sent = await api('POST', `/api/threads/${thread}/entries`, {
		body,
		to: recipient,
		images: Array.from({ length: count }, () => ({ type: 'image', data, mimeType: 'image/png' })),
	})
	if (sent.status !== 201) throw new Error(JSON.stringify(sent))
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
	answers(await answered(short)).at(-1)?.data.body === '7 pictures, 2 unpadded',
	'a catch-up can carry more pictures than a single post',
)
done()
