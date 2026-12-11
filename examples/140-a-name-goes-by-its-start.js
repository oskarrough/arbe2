/** In the CLI, as jj takes a change id, a runner or an invite goes by the start of its name; a start two share is an
 * error naming both, and changes nothing */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { api, base, check, done, inviteKey, keyFor, repo, server } from './lib.js'

const cli = (...args) =>
	promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
		cwd: repo,
		timeout: 8000,
	}).catch((error) => error)
const invited = async () => (await api('GET', '/api/invites')).json.invites.map(({ name }) => name)

await server()
await inviteKey('samantha')
await inviteKey('sammy')
const shared = await cli('invite', 'rm', 'sam')
check(
	shared.code === 1 &&
		shared.stderr.includes('samantha') &&
		shared.stderr.includes('sammy') &&
		(await invited()).length === 2,
	'a start two invites share is an error naming both, and takes neither back',
	JSON.stringify(shared),
)
const taken = await cli('invite', 'rm', 'sama')
check(
	taken.stdout === "samantha's invite is taken back\n" && (await invited()).join() === 'sammy',
	'an invite goes by the start of its name',
	JSON.stringify(taken),
)

await keyFor('laptop')
const renamed = await cli('runner', 'rename', 'lap', 'attic')
check(
	renamed.stdout === 'laptop is attic now\n' &&
		(await api('GET', '/api/runners')).json.some((runner) => runner.name === 'attic'),
	'so does a runner',
	JSON.stringify(renamed),
)
done()
