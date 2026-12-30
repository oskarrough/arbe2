/** A runner's recording plays at its original quality, including byte seeks after the runner is gone. */
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	base,
	call,
	check,
	createThread,
	dir,
	done,
	kill,
	say,
	scriptedRunner,
	sendEntry,
	servePort,
	server,
	text,
	view,
} from './lib.js'

const env = { MODULES: '+html,-auto-title' }
const house = await server(env)
// Silent PCM, long enough not to fit in an inline page.
const wav = Buffer.alloc(44 + 8000 * 2 * 60)
wav.write('RIFF')
wav.writeUInt32LE(wav.length - 8, 4)
wav.write('WAVEfmt ', 8)
wav.writeUInt32LE(16, 16)
wav.writeUInt16LE(1, 20)
wav.writeUInt16LE(1, 22)
wav.writeUInt32LE(8000, 24)
wav.writeUInt32LE(16000, 28)
wav.writeUInt16LE(2, 32)
wav.writeUInt16LE(16, 34)
wav.write('data', 36)
wav.writeUInt32LE(wav.length - 44, 40)
const file = path.join(dir, 'minute.wav')
writeFileSync(file, wav)
writeFileSync(path.join(dir, 'secret.mp3'), 'not audio')
await scriptedRunner('laptop', (request) => {
	const last = request.messages.at(-1)
	if (text(last) === 'page')
		return call('html_render', {
			title: 'Jump',
			html: '<audio controls></audio>',
			audio: 'minute.wav',
		})
	return say('![](minute.wav) ![](secret.mp3)')
})
const id = await createThread('Recordings')
await sendEntry(id, 'page', 'echo/echo@laptop')
await answered(id)
const body = answers(await view(id))[0].data.body
const url = body.match(/!\[\]\((\/api\/audio\/[^)]+)\)/)?.[1]
check(
	url && body.includes("couldn't show secret.mp3") && !body.includes('minute.wav'),
	'an answer attaches audio but not a renamed secret',
	body,
)
if (url) {
	rmSync(file)
	await kill(house)
	await server(env)
	const { page } = (await api('GET', `/api/threads/${id}/html?id=1`)).json
	check(page?.audio === url, 'a page and a message share the same recording after restart', page)
	const get = (range) => fetch(base + url, { headers: range ? { Range: `bytes=${range}` } : {} })
	check(
		(await fetch(`http://127.0.0.1:${servePort}${url}`)).status === 401,
		'the recording requires house access',
	)
	const full = await get('')
	check(
		full.status === 200 &&
			full.headers.get('content-type') === 'audio/wav' &&
			full.headers.get('accept-ranges') === 'bytes' &&
			Buffer.from(await full.arrayBuffer()).equals(wav),
		'the saved bytes are unchanged',
	)
	for (const [range, start, end] of /** @type {const} */ ([
		['0-1', 0, 1],
		['12-', 12, wav.length - 1],
		['-16', wav.length - 16, wav.length - 1],
	])) {
		const response = await get(range)
		check(
			response.status === 206 &&
				response.headers.get('content-range') === `bytes ${start}-${end}/${wav.length}` &&
				Buffer.from(await response.arrayBuffer()).equals(wav.subarray(start, end + 1)),
			`seek ${range}`,
		)
	}
	const invalid = await get(`${wav.length}-`)
	check(
		invalid.status === 416 && invalid.headers.get('content-range') === `bytes */${wav.length}`,
		'a seek past the end returns the size',
	)
}
done()
