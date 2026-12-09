/** Only keys get in: the owner's, and an invite's, which is its name until someone takes it back. A tailnet login
 * alone is nobody, even one the owner once listed as theirs; the server's own machine is the owner. Everyone in the
 * house shares settings, invites, restarts and every runner. */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import WebSocket from 'ws'
import {
	api,
	base,
	check,
	configDir,
	db,
	done,
	owner,
	runner,
	server,
	servePort,
	until,
} from './lib.js'

writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({}))
await server()
await runner('laptop')
const ownerKey = readFileSync(path.join(path.dirname(db), 'owner.key'), 'utf8').trim()
/** A request through Tailscale Serve, as everyone but the owner on this machine comes, with a key as a bearer, or a
 * cookie */
const as = async (key, method, route, body = undefined, headers = {}) => {
	const res = await fetch(`http://127.0.0.1:${servePort}${route}`, {
		method,
		headers: {
			'content-type': 'application/json',
			...(key && { authorization: `Bearer ${key}` }),
			...headers,
		},
		body: body && JSON.stringify(body),
	})
	return { status: res.status, json: await res.json(), cookie: res.headers.get('set-cookie') }
}

/** Through Tailscale Serve as `login`, with `key` or none */
const viaServe = async (login, key = undefined) =>
	(
		await fetch(`http://127.0.0.1:${servePort}/api/server`, {
			headers: {
				'tailscale-user-login': login,
				...(key && { authorization: `Bearer ${key}` }),
			},
		})
	).status

check((await viaServe('sam@github')) === 401, 'a tailnet login without a key is refused')
const sam = (await as(ownerKey, 'POST', '/api/invites', { name: 'sam' })).json
const ana = (await as(ownerKey, 'POST', '/api/invites', { name: 'ana' })).json
check(sam.link.endsWith(`#key=${sam.key}`), 'an invite is a key in a link', sam)
check(
	(await viaServe('sam@github', sam.key)) === 200 &&
		(await as(sam.key, 'GET', '/api/server')).json.me === '~sam',
	'and the same person with their invite’s key is let in, as the name on it',
)
check(
	(await api('GET', '/api/server')).json.me === owner,
	'the server’s own machine is the owner without a key',
)
check((await as(ownerKey, 'GET', '/api/server')).json.me === owner, 'the owner key is the owner')
const { link } = (await as(ownerKey, 'POST', '/api/link')).json
check(link.endsWith(`#key=${ownerKey}`), 'the owner link brings another device in as the owner')
check(
	(await as(sam.key, 'POST', '/api/link')).json.link?.endsWith(`#key=${sam.key}`),
	'a guest’s own link is their invite’s, never the owner’s',
)
const listedSam = (await as(ownerKey, 'GET', '/api/invites')).json.invites.find(
	(one) => one.name === 'sam',
)
check(listedSam?.link === sam.link, 'the owner sees each invite’s link again, to copy it later')

const kept = await as(sam.key, 'POST', '/api/me')
const cookie = String(kept.cookie).split(';')[0]
const asSam = await as(undefined, 'GET', '/api/server', undefined, { cookie })
check(asSam.json.me === '~sam', 'the link’s key becomes a cookie that is sam', asSam.json.me)

const samSeesInvites = await as(sam.key, 'GET', '/api/invites')
check(
	samSeesInvites.status === 200 &&
		samSeesInvites.json.invites.some((one) => one.name === 'ana' && one.link === ana.link),
	'a guest sees invites too',
	samSeesInvites.status,
)
const samRenamesOwner = await as(sam.key, 'POST', '/api/settings', { owner: 'sam' })
check(
	samRenamesOwner.status === 403,
	'a guest can’t change the owner’s name',
	samRenamesOwner.status,
)
const samRenamesHouse = await as(sam.key, 'POST', '/api/settings', { house: 'Shared House' })
check(
	samRenamesHouse.status === 201 && samRenamesHouse.json.house === 'Shared House',
	'a guest can change house settings',
	samRenamesHouse.status,
)

await until(
	async () =>
		(await as(ownerKey, 'GET', '/api/runners')).json.find((one) => one.name === 'laptop')?.online,
	15000,
)
const started = await as(sam.key, 'POST', '/api/threads', {
	title: 'sam’s',
	body: 'hello',
	to: 'echo/try@laptop',
})
const thread = await until(async () => {
	const seen = (await as(sam.key, 'GET', `/api/threads/${started.json.id}?all`)).json
	return seen.entries?.some((entry) => entry.data.answer) && seen
})
check(
	thread.entries[0].data.author === '~sam' && thread.entries.some((entry) => entry.data.answer),
	'sam’s message is sam’s, and the owner’s runner answers it',
)

const mine = await as(sam.key, 'POST', '/api/runners', { name: 'samlap' })
check(Boolean(mine.json.key), 'a guest adds a runner of their own', mine.status)
const listed = (await as(ownerKey, 'GET', '/api/runners')).json
check(listed.find((one) => one.name === 'samlap')?.by === '~sam', 'and it lists as theirs')
const anaReplaces = await as(ana.key, 'POST', '/api/runners', { name: 'samlap' })
check(
	anaReplaces.status === 201 && Boolean(anaReplaces.json.key),
	'anyone in the house can issue a new key for a runner',
	anaReplaces.status,
)
const anaRevokes = await as(ana.key, 'DELETE', '/api/runners/samlap')
check(
	anaRevokes.status === 200 && anaRevokes.json.revoked === 'samlap',
	'and anyone in the house can revoke a runner',
	anaRevokes.status,
)

/** A socket opened with `key`: `closed` settles with its close code, or 'open' if it's still open after a while */
const socketWith = async (key, route = '/ws') => {
	const socket = new WebSocket(base.replace('http', 'ws') + route, {
		headers: { authorization: `Bearer ${key}` },
	})
	const closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)))
	await new Promise((resolve, reject) => {
		socket.on('open', resolve)
		socket.on('error', reject)
	})
	return {
		closed: () =>
			Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve('open'), 3000))]),
	}
}
/** What the server says to a runner that dials in as `name` with `key`: its close code, or 'open' */
const dial = (name, key) =>
	new Promise((resolve) => {
		const socket = new WebSocket(`${base.replace('http', 'ws')}/ws?runner=${name}&dir=/`, {
			headers: { authorization: `Bearer ${key}` },
		})
		socket.on('close', (code) => resolve(code))
		setTimeout(() => (resolve('open'), socket.terminate()), 3000)
	})

const anaBefore = await socketWith(ana.key)
const anaAgain = (await as(ownerKey, 'POST', '/api/invites', { name: 'ana' })).json
check(
	(await anaBefore.closed()) !== 'open',
	'inviting someone again closes the sockets their old key opened',
)

const samSocket = await socketWith(sam.key)
const samlap2 = (await as(sam.key, 'POST', '/api/runners', { name: 'samlap2' })).json
const task = await as(sam.key, 'POST', '/api/schedule', {
	instructions: 'tick',
	thread: started.json.id,
	every: '1h',
})
check(Boolean(task.json.id), 'sam schedules a task', task.json)

await as(ownerKey, 'DELETE', '/api/invites/sam')
const after = await as(undefined, 'GET', '/api/server', undefined, { cookie })
check(after.status === 401, 'a revoked invite is out on the next request', after.status)
check((await samSocket.closed()) !== 'open', 'and their open sockets close')
check((await dial('samlap2', samlap2.key)) === 4001, 'and their runners’ keys open nothing')
check(
	Boolean(
		await until(async () =>
			(await as(ownerKey, 'GET', '/api/schedule')).json.every((one) => one.id !== task.json.id),
		),
	),
	'and their scheduled tasks end',
)
check(
	(await as(anaAgain.key, 'GET', '/api/server')).json.me === '~ana',
	'and other invites still work',
)

const seven = (await as(anaAgain.key, 'POST', '/api/invites', { name: '7' })).json
const zeroSeven = (await as(anaAgain.key, 'POST', '/api/invites', { name: '007' })).json
const removedNumber = await as(anaAgain.key, 'DELETE', '/api/invites/007')
check(
	removedNumber.json.uninvited === '007' &&
		(await as(zeroSeven.key, 'GET', '/api/server')).status === 401 &&
		(await as(seven.key, 'GET', '/api/server')).json.me === '~7',
	'taking back the invite for 007 leaves the invite for 7 alone',
)

for (const name of ['7', '007']) await as(anaAgain.key, 'POST', '/api/runners', { name })
const revokedNumber = await as(anaAgain.key, 'DELETE', '/api/runners/007')
const runnerNames = (await as(anaAgain.key, 'GET', '/api/runners')).json.map((one) => one.name)
check(
	revokedNumber.json.revoked === '007' && runnerNames.includes('7') && !runnerNames.includes('007'),
	'revoking runner 007 leaves runner 7 alone',
)

// Keys live in the store as SHA-256 only, a retried request's receipt included
const kim = (await as(anaAgain.key, 'POST', '/api/invites', { name: 'kim', key: 'invite-kim' }))
	.json
const kimlap = (
	await as(ownerKey, 'POST', '/api/runners', { name: 'kimlap', key: 'runner-kimlap' })
).json
const store = new DatabaseSync(db, { readOnly: true })
const holding = (key) =>
	store.prepare('select count(*) as n from document_revisions where content like ?').get(`%${key}%`)
		.n
check(
	Boolean(kim.key && kimlap.key) && holding(kim.key) === 0 && holding(kimlap.key) === 0,
	'a guest can invite someone too, and the store never holds an invite’s or a runner’s key',
	[holding(kim.key), holding(kimlap.key)],
)
store.close()

// An invite whose name the owner later takes for their own is nobody, not the owner, and so is a Tailscale login
// with that name
writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ owner: 'kim' }))
await as(anaAgain.key, 'POST', '/api/restart')
await until(async () => (await as(ownerKey, 'GET', '/api/server')).json.me === 'kim', 15000)
const kimNow = await as(kim.key, 'GET', '/api/server')
check(kimNow.status === 401, 'an invite named as the owner is turned away', [
	kimNow.status,
	kimNow.json.me,
])
check((await viaServe('kim@github')) === 401, 'and a Tailscale login of that name is nobody')

done()
