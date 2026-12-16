/** The house prunes checkouts as it starts and daily, and the owner can too: an archived thread's goes once everything
 * in it is pushed, ignored files and scratch in `.work/` and all, and comes back from main when the thread, or a fork
 * of it, carries on. One with commits no remote has, a merge, or a folder that is no longer that workspace stays,
 * saying why, as does an active thread's. A dry run changes nothing, jj's record included, and nobody else may prune. */
import { execFileSync } from 'node:child_process'
import {
	chmodSync,
	existsSync,
	mkdirSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	base,
	check,
	configDir,
	dir,
	done,
	kill,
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
writeFileSync(`${dir}/.gitignore`, 'scratch.log\n.work/\n')
git('add', '.')
git('commit', '-qm', 'Start')
git('checkout', '-qb', 'side')
writeFileSync(`${dir}/side.txt`, 'side\n')
git('add', '.')
git('commit', '-qm', 'Side')
git('checkout', '-q', 'main')
const origin = path.join(path.dirname(dir), 'origin.git')
execFileSync('git', ['clone', '-q', '--bare', dir, origin])
const repo = path.join(path.dirname(dir), 'repo')
const jj = (cwd, ...args) => execFileSync('jj', args, { cwd, encoding: 'utf8', stdio: 'pipe' })
jj(path.dirname(dir), 'git', 'clone', origin, repo)

// The house prunes its own code's checkouts on the runner it lends; this one prunes the scratch repo's on `here`
mkdirSync(configDir, { recursive: true })
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ checkouts: { prune: { runner: 'here', repo: realpathSync(repo) } } }),
)
let house = await server({ MODULES: '+checkouts' })
await runner('here')

const to = { runner: 'here', model: 'echo/try', dir: repo }
const own = async (title, body) =>
	(await api('POST', '/api/threads', { title, body, to, checkout: 'own' })).json.id
const said = async (id, count = 1) => answers(await answered(id, count)).at(-1)?.data.body ?? ''
const checkout = async (id) => (await api('GET', `/api/threads/${id}/checkouts`)).json
const prune = async (dryRun = false) =>
	(await api('POST', '/api/checkouts', { prune: true, dryRun })).json
const keptWhy = (result, id) => result.kept.find((one) => one.thread === id)?.why ?? ''
const removedIds = (result) =>
	result.removed
		.map((one) => one.thread)
		.sort((a, b) => a - b)
		.join()
const sorted = (...list) => list.sort((a, b) => a - b).join()

const draft = 'shell echo draft > draft.txt && echo wrote'
const titles = ['Unpushed', 'Ignored', 'Scratch', 'Merge', 'Replaced', 'Later', 'Active']
const ids = await Promise.all(titles.map((title) => own(title, draft)))
const [unpushed, ignored, scratch, merge, replaced, later, active] = ids
await Promise.all(ids.map((id) => said(id)))
// Unpushed stays open: archived, its commit would be let go
const archived = [ignored, scratch, merge, replaced]
const paths = {}
for (const id of ids) paths[id] = (await checkout(id)).path
for (const id of archived) await api('POST', `/api/threads/${id}/archive`, { archived: true })
for (const id of archived)
	await until(async () => ((await checkout(id)).state === 'kept' ? true : null))

// What the threads left behind, as a person tidying up would find it
jj(paths[unpushed], 'commit', '-m', 'Draft')
rmSync(path.join(paths[ignored], 'draft.txt'))
writeFileSync(path.join(paths[ignored], 'scratch.log'), 'kept\n')
rmSync(path.join(paths[scratch], 'draft.txt'))
mkdirSync(path.join(paths[scratch], '.work'))
writeFileSync(path.join(paths[scratch], '.work', 'shot.png'), 'scratch\n')
rmSync(path.join(paths[merge], 'draft.txt'))
jj(paths[merge], 'new', 'main@origin', 'side@origin')
// Another repo where the workspace was, clean and pushed, which pruning must not mistake for it
renameSync(paths[replaced], `${paths[replaced]}-aside`)
jj(path.dirname(paths[replaced]), 'git', 'clone', origin, paths[replaced])
for (const id of [ignored, scratch]) jj(paths[id], 'status')
check(
	(await api('POST', '/api/checkouts', { prune: true }, 'guest')).status === 403,
	'only the owner prunes checkouts',
)

const dry = JSON.parse(
	execFileSync(
		process.execPath,
		['bin.js', '--server', base, 'checkouts', 'prune', '--dry-run', '--json'],
		{ encoding: 'utf8' },
	),
)
check(
	removedIds(dry) === sorted(ignored, scratch) &&
		existsSync(paths[scratch]) &&
		(await checkout(scratch)).state === 'kept',
	'a dry run lists what it would remove and changes nothing',
	JSON.stringify(dry),
)

// Edits jj hasn't seen yet, which a dry run must find without recording them: new content, and a new mode alone
writeFileSync(path.join(paths[ignored], 'notes.txt'), 'edited\n')
chmodSync(path.join(paths[scratch], 'notes.txt'), 0o755)
const operations = () =>
	jj(repo, '--ignore-working-copy', 'op', 'log', '--no-graph', '-T', String.raw`id ++ "\n"`)

const before = operations()
const edited = await prune(true)
// Archived, they'd go with those edits; the dry run counts them
const dirtyIn = (result, id) => result.discarded.find((one) => one.thread === id)?.dirty
check(
	dirtyIn(edited, ignored) === 1 && dirtyIn(edited, scratch) === 1 && operations() === before,
	"a dry run finds edits jj hasn't recorded, a mode change too, without recording them",
	JSON.stringify(edited),
)
writeFileSync(path.join(paths[ignored], 'notes.txt'), 'hello\n')
chmodSync(path.join(paths[scratch], 'notes.txt'), 0o644)

const first = await prune()
check(
	removedIds(first) === sorted(ignored, scratch) &&
		!existsSync(paths[scratch]) &&
		!existsSync(paths[ignored]) &&
		(await checkout(scratch)).state === 'removed',
	'pruning removes an archived checkout with nothing but scratch in .work, or an ignored file',
	JSON.stringify(first),
)
check(
	keptWhy(first, unpushed).includes('1 commit is on no remote') && existsSync(paths[unpushed]),
	'and keeps one with a commit no remote has, saying why',
	keptWhy(first, unpushed),
)
check(
	keptWhy(first, merge).includes('merges 2 commits') && existsSync(paths[merge]),
	'and one whose working copy merges two pushed commits, which its tip alone would lose',
	keptWhy(first, merge),
)
check(
	keptWhy(first, replaced).includes('no workspace') && existsSync(paths[replaced]),
	'and a folder that is another repo now, though the old workspace is registered there',
	keptWhy(first, replaced),
)
check(
	keptWhy(first, active).includes('uncommitted') && existsSync(paths[active]),
	'a recently answered thread with uncommitted changes keeps its checkout',
	keptWhy(first, active),
)

jj(paths[unpushed], 'bookmark', 'create', 'draft', '-r', '@-')
jj(paths[unpushed], 'git', 'push', '-b', 'draft')
const second = await prune()
check(
	removedIds(second) === String(unpushed) && !existsSync(paths[unpushed]),
	'once its commit is pushed, it goes too',
	JSON.stringify(second),
)

const forkedAt = answers(await answered(unpushed)).at(-1)
const fork = (await api('POST', `/api/threads/${unpushed}/fork`, { at: forkedAt.id })).json.id
await api('POST', `/api/threads/${fork}/entries`, { body: 'write your notes' })
const forked = await said(fork, 2)
check(
	existsSync(path.join(paths[unpushed], 'notes.md')) &&
		!existsSync(path.join(paths[unpushed], 'draft.txt')) &&
		(await checkout(unpushed)).state === 'made',
	'a fork of a pruned thread makes its checkout again from main, not the pushed branch',
	forked,
)

await api('POST', `/api/threads/${scratch}/archive`, { archived: false })
await api('POST', `/api/threads/${scratch}/entries`, { body: 'shell pwd' })
const back = await said(scratch, 2)
check(back.includes(paths[scratch]), 'and so does the thread itself when it carries on', back)

rmSync(path.join(paths[later], 'draft.txt'))
await kill(house)
house = await server({ MODULES: '+checkouts' })
// It prunes every checkout in turn, each a runner call or more, before it logs
const pruned = await until(
	async () => (/checkouts pruned: /.test(house.printed) ? true : null),
	60_000,
)
check(
	pruned &&
		(await checkout(later)).state === 'removed' &&
		!existsSync(paths[later]) &&
		/checkouts pruned: \d+ removed/.test(house.printed) &&
		house.printed.includes(
			`kept ${path.basename(paths[merge])}: its working copy merges 2 commits`,
		),
	'as it starts, the house prunes a clean checkout even if its thread just answered and is not archived',
	house.printed.slice(-1500),
)

await api('POST', '/api/runners/here/rename', { name: 'there' })
check(
	(await checkout(active)).runner === 'there' && (await checkout(merge)).runner === 'there',
	'checkouts follow their runner when it is renamed',
	JSON.stringify(await checkout(active)),
)

// Pruning still looks for `here`, as arbe.json says: the repo's checkouts are listed as kept, untouched
const elsewhere = await prune()
check(
	keptWhy(elsewhere, merge) === 'it names runner there, not here' &&
		existsSync(paths[merge]) &&
		elsewhere.counts.removed === 0,
	"a checkout of the house's repo under another runner's name is listed as kept, and left alone",
	JSON.stringify(elsewhere),
)

done()
