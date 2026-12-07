/** A picture attached to an approval is available from the inbox as well as the thread. */
import { copyFileSync } from 'node:fs'
import path from 'node:path'
import WebSocket from 'ws'
import {
	api,
	base,
	call,
	check,
	createThread,
	dir,
	done,
	sendEntry,
	repo,
	say,
	scriptedRunner,
	server,
	until,
	view,
} from './lib.js'

await server({ MODULES: '+inbox' })
copyFileSync(path.join(repo, 'client/icons/192.png'), path.join(dir, 'mockup.png'))
await scriptedRunner('laptop', (request) =>
	request.messages.at(-1)?.role === 'toolResult'
		? say('Asked.')
		: call('ask_person', {
				body: String.raw`Can I use the new icon?

Should we ship this icon?

![The new icon](mockup.png)`,
			}),
)
const ready = []
const socket = new WebSocket(`${base.replace('http', 'ws')}/ws`)
socket.onmessage = ({ data }) => ready.push(JSON.parse(String(data)))
await new Promise((resolve) => (socket.onopen = resolve))
socket.send(JSON.stringify({ sub: 'inbox' }))
await until(async () => ready.some((message) => message.view === 'inbox' && message.reset))
const thread = await createThread('New icon')
await sendEntry(thread, 'Ask me to approve the mockup.', 'echo/echo@laptop')
const item = await until(async () =>
	(await api('GET', '/api/inbox')).json.find(
		(item) => item.thread === thread && item.kind === 'question',
	),
)
const question = (await view(thread)).entries.find((entry) => entry.id === item?.question.id)
const live = await until(async () =>
	ready
		.flatMap((message) => (message.view === 'inbox' ? (message.put ?? []) : []))
		.find((row) => row.key === `question ${thread} ${item?.question.id}`),
)
socket.close()

for (const [where, entry] of [
	['the thread', question],
	['the inbox', item?.question],
	['the inbox feed', live?.row?.question],
]) {
	const image = entry?.data.images?.[0]
	const response = image?.url && (await fetch(new URL(image.url, base)))
	check(
		image?.width === 192 &&
			response?.ok &&
			response.headers.get('content-type') === image.mimeType &&
			!entry.data.body.includes('mockup.png'),
		`${where} has the question’s picture, not a file path`,
		JSON.stringify(entry?.data),
	)
}
done()
