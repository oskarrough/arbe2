/** A shell can send work, keep its address and try waiting again after its deadline. */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { base, check, done, kill, repo, say, scriptedRunner, servePort, server } from './lib.js'

const house = await server()
const cli = async (...args) =>
	(
		await promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
			cwd: repo,
			timeout: 15000,
		})
	).stdout
const ready = Promise.withResolvers()
await scriptedRunner('desk', async () => {
	await ready.promise
	return say('finished')
})
const sent = JSON.parse(await cli('send', '--json', '--to', 'desk', 'start work'))
const thread = String(sent.thread)
const ask = JSON.parse(await cli('read', '--json', sent.address))
check(
	sent.link === `${base}/?thread=${thread}` &&
		sent.address === `${thread}/${ask.id}` &&
		ask.data.body === 'start work',
	'the receipt opens the thread and the exact message',
)
const wait = (...args) => cli('wait', thread, '--json', '--after', String(ask.id), ...args)
const expired = await wait('--for', '1s').catch((error) => error)
check(expired.code === 124 && expired.stdout === '', 'a deadline returns 124 without an answer')
ready.resolve(undefined)
const answer = await wait('--for', '1m')
check(
	JSON.parse(answer).data.body === 'finished' &&
		answer === (await cli('read', thread, '--json', '--after', String(ask.id))),
	'waiting again gets the answer, one JSON message per line just as read prints it',
)
const next = JSON.parse(
	await cli('send', '--thread', thread, '--json', '--to', 'nobody', 'thank you'),
)
check(
	next.thread === sent.thread &&
		next.address !== sent.address &&
		JSON.parse(await cli('read', '--json', next.address)).data.body === 'thank you',
	'a follow-up has its own address in the same thread',
)
for (const command of ['read', 'wait']) {
	const missing = await cli(command, '999999999').catch((error) => error)
	check(missing.code === 3, `${command} returns 3 for a missing target`)
}
const absent = await cli(
	'send',
	'--thread',
	thread,
	'--to',
	'no-such-runner',
	'--json',
	'hello',
).catch((error) => error)
check(
	absent.code === 3 && !absent.stdout,
	'sending to a missing runner returns 3 without a receipt',
)
const refused = await promisify(execFile)(
	process.execPath,
	['bin.js', '--server', `http://127.0.0.1:${servePort}`, 'read', thread],
	{ cwd: repo, env: { ...process.env, ARBE_OWNER_KEY: 'wrong' } },
).catch((error) => error)
check(refused.code === 4, 'a house that refuses the key returns 4')
const otherHost = await promisify(execFile)(
	process.execPath,
	['bin.js', '--server', base.replace('127.0.0.1', 'localhost.'), 'read', thread],
	{ cwd: repo },
).catch((error) => error)
check(
	otherHost.code === 4 && otherHost.stderr.includes("doesn't answer to"),
	'a house that refuses the hostname also returns 4',
)
await kill(house)
const offline = await wait('--for', '1m').catch((error) => error)
check(offline.code === 4, 'waiting on an unreachable house returns 4, not a timeout')
done()
