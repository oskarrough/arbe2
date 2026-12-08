import { request } from 'node:http'
import { api, base, check, done, server } from './lib.js'

await server()

const text = 'hello 🌱'
const body = Buffer.from(JSON.stringify({ key: 'seed', text }))
const split = body.indexOf(Buffer.from('🌱')) + 2
const status = await new Promise((resolve, reject) => {
	const req = request(
		`${base}/api/draft`,
		{ method: 'POST', headers: { 'Content-Type': 'application/json', Expect: '100-continue' } },
		(res) => {
			res.on('error', reject)
			res.on('end', () => resolve(res.statusCode))
			res.resume()
		},
	)
	req.on('error', reject)
	// The server has seen the request before the second half goes out.
	req.once('continue', () => req.end(body.subarray(split)))
	req.write(body.subarray(0, split))
})
const { json } = await api('GET', '/api/draft')
check(
	status === 201 && json.draft?.text === text,
	'a draft keeps an emoji sent across two chunks',
	[status, json.draft?.text],
)
done()
