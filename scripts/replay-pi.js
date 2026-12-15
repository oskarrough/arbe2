/** Replays pi `.jsonl` sessions into one new thread to test memory on a real history. */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { messageText } from '../client/message-text.js'

const {
	values: args,
	positionals: [source],
} = parseArgs({
	allowPositionals: true,
	options: {
		server: { type: 'string', default: 'http://127.0.0.1:23000' },
		serve: { type: 'string', default: 'http://127.0.0.1:23001' },
		title: { type: 'string' },
		limit: { type: 'string' },
	},
})
const fail = (message) => (console.error(message), process.exit(1))
if (!source)
	fail(
		'usage: node scripts/replay-pi.js <session.jsonl | sessions folder> [--server URL] [--serve URL] [--title T] [--limit N]',
	)
const limit = args.limit === undefined ? undefined : Number(args.limit)
if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
	fail(`--limit takes a positive whole number, got ${JSON.stringify(args.limit)}`)

const files = statSync(source).isDirectory()
	? readdirSync(source)
			.filter((file) => file.endsWith('.jsonl'))
			.map((file) => path.join(source, file))
	: [source]

function readSession(file) {
	const lines = readFileSync(file, 'utf8')
		.split('\n')
		.flatMap((line) => {
			if (!line) return []
			try {
				return [JSON.parse(line)]
			} catch {
				return []
			}
		})
	const posts = []
	let answer
	for (const { type, message } of lines) {
		if (type !== 'message') continue
		const body = messageText(message).trim()
		if (message.role === 'user') {
			if (answer) posts.push({ author: 'pi', body: answer })
			answer = undefined
			if (body) posts.push({ author: 'oskar', body })
		} else if (message.role === 'assistant' && body) answer = body
	}
	if (answer) posts.push({ author: 'pi', body: answer })
	return { start: lines.find((line) => line.type === 'session')?.timestamp ?? '', posts }
}

const sessions = files.map(readSession).sort((a, b) => a.start.localeCompare(b.start))
const all = sessions.flatMap((session) => session.posts).slice(0, limit)

async function api(method, route, body, author = 'oskar') {
	const pi = author === 'pi'
	const response = await fetch((pi ? args.serve : args.server) + route, {
		method,
		headers: {
			'content-type': 'application/json',
			...(pi && { 'tailscale-user-login': 'pi@replay' }),
		},
		body: JSON.stringify(body),
	})
	const raw = await response.text()
	let json
	try {
		json = JSON.parse(raw)
	} catch {}
	if (!response.ok) throw new Error(json?.error ?? `${response.status} ${raw.slice(0, 120)}`)
	return json
}

const { id } = await api('POST', '/api/threads', {
	title: args.title ?? `replay of ${path.basename(path.resolve(source))}`,
})
const posted = { oskar: 0, pi: 0 }
const failed = []
const started = Date.now()
for (const [index, { author, body }] of all.entries()) {
	try {
		await api(
			'POST',
			`/api/threads/${id}/entries`,
			{ body: body.replace(/^\$(\s)/, '＄$1').slice(0, 150_000), to: null },
			author,
		)
		posted[author]++
	} catch (error) {
		failed.push(`${index}: ${error.message}`)
	}
}
console.log(
	`thread ${id}: ${posted.oskar + posted.pi} posts from ${sessions.length} sessions (${posted.oskar} oskar, ${posted.pi} pi) in ${Date.now() - started} ms`,
)
if (failed.length) console.log(`${failed.length} failed:\n${failed.join('\n')}`)
