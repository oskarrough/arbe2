/** In the CLI a thread goes by the start of its code, as jj takes a change id; a start two codes share is an error
 * naming both, and changes nothing */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { base, check, createThread, done, repo, sendEntry, server, view } from './lib.js'

const cli = (...args) =>
	promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
		cwd: repo,
		timeout: 8000,
	}).catch((error) => error)

await server()
// Twenty-four codes over sixteen letters: at least two start alike
for (let k = 0; k < 24; k++) await sendEntry(await createThread(`thread ${k}`), `note ${k}`, null)
const listed = (await cli('thread', 'ls', '--all', '--json')).stdout
	.trim()
	.split('\n')
	.map((line) => JSON.parse(line))
check(
	listed.length === 24 && listed.every((one) => /^[k-z]{8}$/.test(one.code)),
	'thread ls --json gives each thread its code',
	JSON.stringify(listed.map((one) => one.code)),
)

const recent = (await cli('thread', 'ls', '--last', '21', '-q')).stdout.trim().split('\n')
check(
	recent.length === 21 && Number(recent[20]) === listed[20].id,
	'last widens the open list beyond twenty threads',
)
const [one, other] = listed
	.map((thread) => [
		thread,
		listed.find((sibling) => sibling !== thread && sibling.code[0] === thread.code[0]),
	])
	.find(([, sibling]) => sibling)
const shared = await cli('send', one.code[0], '--to', 'nobody', 'for whom?')
check(
	shared.code === 1 &&
		shared.stderr.includes(one.code) &&
		shared.stderr.includes(other.code) &&
		!JSON.stringify([await view(one.id), await view(other.id)]).includes('for whom?'),
	'a start two codes share is an error naming both, and sends nothing',
	JSON.stringify(shared),
)

const start = one.code.slice(
	0,
	[...one.code].findIndex(
		(_letter, at) =>
			listed.filter((thread) => thread.code.startsWith(one.code.slice(0, at + 1))).length === 1,
	) + 1,
)
const read = await cli('read', start)
check(
	read.stdout?.includes(`note ${one.title.split(' ')[1]}\n`),
	'a thread goes by the start of its code',
	JSON.stringify([start, read]),
)
check(
	(await cli('read', String(one.id))).stdout === read.stdout &&
		(await cli('read', one.code)).stdout === read.stdout,
	'its number and its whole code read the same thread',
)
const missing = await cli(
	'read',
	one.code.replace(/.$/, (last) => (last === 'k' ? 'z' : 'k')),
)
check(missing.code === 3, 'a whole code no thread has is a missing thread', JSON.stringify(missing))
done()
