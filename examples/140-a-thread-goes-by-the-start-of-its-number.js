/** In the CLI, as jj takes a change id, a thread goes by the start of its number no other open thread shares, and an
 * invite by the start of its name; its whole number always wins, and a start two share is an error naming both */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { api, base, check, createThread, done, inviteKey, repo, sendEntry, server } from './lib.js'

const cli = (...args) =>
	promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
		cwd: repo,
		timeout: 8000,
	}).catch((error) => error)

await server()
const first = await createThread('first')
/** Messages in the first thread until the house's ids reach `at` */
const fillTo = async (at) => {
	while ((await sendEntry(first, 'filler', null)).json.entry < at - 1);
}
const start = String(first)
await fillTo(Number(`${start}200`))
const twin = await createThread('twin')
const other = await createThread('other twin')
await fillTo(Number(`${start}500`))
const alone = await createThread('alone')
await sendEntry(alone, 'alone says hello', null)
check(
	[twin, other].every((id) => String(id).startsWith(`${start}2`)) &&
		String(alone).startsWith(`${start}5`),
	'the threads are numbered to share starts',
	JSON.stringify([first, twin, other, alone]),
)

const read = await cli('r', `${start}5`)
check(
	read.stdout?.includes('alone says hello'),
	'arbe r reads the one open thread whose number starts so',
	JSON.stringify(read),
)
const shared = await cli('r', `${start}2`)
check(
	shared.code === 1 &&
		shared.stderr.includes(`${twin} twin`) &&
		shared.stderr.includes(`${other} other twin`),
	'a start two open threads share is an error naming both',
	JSON.stringify(shared),
)
const whole = await cli('read', start)
check(
	whole.stdout?.includes('filler') && !whole.stdout.includes('says hello'),
	"a thread's whole number wins over the threads whose numbers start with it",
	JSON.stringify(whole).slice(0, 300),
)

await inviteKey('samantha')
const taken = await cli('uninvite', 'sam')
check(
	taken.stdout === "samantha's invite is taken back\n" &&
		!(await api('GET', '/api/invites')).json.invites.length,
	'an invite goes by the start of its name',
	JSON.stringify(taken),
)
done()
