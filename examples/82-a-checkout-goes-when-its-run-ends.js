/** A checkout pruning looks after goes the moment its thread's run ends if everything in it is pushed, and comes back
 * at its tip with the next message; one with uncommitted changes stays, quietly. Archived just then, it still goes. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	check,
	configDir,
	dir,
	done,
	runner,
	server,
	until,
} from './lib.js'

const git = (...args) =>
	execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], {
		cwd: dir,
		encoding: 'utf8',
	})
git('init', '-q', '-b', 'main')
writeFileSync(`${dir}/notes.txt`, 'hello\n')
git('add', '.')
git('commit', '-qm', 'Start')
const origin = path.join(path.dirname(dir), 'origin.git')
execFileSync('git', ['clone', '-q', '--bare', dir, origin])
const repo = path.join(path.dirname(dir), 'repo')
execFileSync('jj', ['git', 'clone', origin, repo], { cwd: path.dirname(dir), stdio: 'pipe' })

mkdirSync(configDir, { recursive: true })
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ checkouts: { prune: { runner: 'here', repo: realpathSync(repo) } } }),
)
await server({ MODULES: '+checkouts' })
await runner('here')

const to = { runner: 'here', model: 'echo/try', dir: repo }
const own = async (title, body) =>
	(await api('POST', '/api/threads', { title, body, to, checkout: 'own' })).json.id
const said = async (id, count = 1) => answers(await answered(id, count)).at(-1)?.data.body ?? ''
const checkout = async (id) => (await api('GET', `/api/threads/${id}/checkouts`)).json
const settled = (id, state) =>
	until(async () => ((await checkout(id)).state === state ? true : null), 30_000)

const reader = await own('Reader', 'shell cat notes.txt')
const read = await said(reader)
const at = (await checkout(reader)).path
check(
	read.includes('hello') && (await settled(reader, 'removed')) && !existsSync(at),
	'a read-only turn leaves nothing to keep, so its checkout goes as the run ends',
	JSON.stringify(await checkout(reader)),
)

await api('POST', `/api/threads/${reader}/entries`, { body: 'shell pwd && cat notes.txt' })
const back = await said(reader, 2)
check(
	back.includes(at) && back.includes('hello') && (await checkout(reader)).state !== 'planned',
	'its next message makes it again at its tip',
	back,
)

const writer = await own('Writer', 'shell echo draft > draft.txt && echo wrote')
await said(writer)
const { name } = await checkout(writer)
// Looking as the run ends records the edit in jj, which only that does here; then the checkout settles
const recorded = await until(
	async () =>
		execFileSync('jj', ['--ignore-working-copy', 'diff', '-r', `${name}@`, '--summary'], {
			cwd: repo,
			encoding: 'utf8',
		}).includes('draft.txt') || null,
	30_000,
)
const kept = (await settled(writer, 'made')) && (await checkout(writer))
const steps = (await api('GET', `/api/threads/${writer}/trail`)).json.map((step) => step.kind)
check(
	recorded &&
		kept &&
		existsSync(path.join(kept.path, 'draft.txt')) &&
		!steps.includes('checkout-kept'),
	'one with uncommitted changes stays as it was, saying nothing',
	JSON.stringify({ kept, steps }),
)

// Archived as its run ends, while pruning looks: pruning keeps a commit no remote has, archiving removes it anyway
const committer = await own(
	'Committer',
	'shell echo note > note.txt && jj commit -m Note && echo saved',
)
const committed = await said(committer)
const { path: kept2 } = await checkout(committer)
await api('POST', `/api/threads/${committer}/archive`, { archived: true })
check(
	committed.includes('saved') && (await settled(committer, 'removed')) && !existsSync(kept2),
	'archiving as the run ends still removes it, after pruning has looked',
	JSON.stringify(await checkout(committer)),
)

done()
