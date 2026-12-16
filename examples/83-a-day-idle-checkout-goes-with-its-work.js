/** Once its thread has had no message for more than a day, a checkout pruning kept for uncommitted changes or commits
 * no remote has goes anyway: jj records the working copy, and its commits stay in the repo, unnamed, with no bookmark
 * made or moved. Its next message makes it afresh. A workspace of the repo inside it goes with it if it is clean and
 * pushed, and keeps both if not; another repo inside it, or a file jj neither records nor ignores, keeps it whatever its
 * age, while ignored files never do. A dry run lists what it would discard and changes nothing. The house's clock is
 * moved forward by a file it reads. */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

const DAY = 24 * 60 * 60 * 1000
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
const origin = path.join(path.dirname(dir), 'origin.git')
execFileSync('git', ['clone', '-q', '--bare', dir, origin])
const repo = path.join(path.dirname(dir), 'repo')
const jj = (cwd, ...args) => execFileSync('jj', args, { cwd, encoding: 'utf8', stdio: 'pipe' })
jj(path.dirname(dir), 'git', 'clone', origin, repo)

mkdirSync(configDir, { recursive: true })
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ checkouts: { prune: { runner: 'here', repo: realpathSync(repo) } } }),
)
const clock = path.join(path.dirname(dir), 'clock')
writeFileSync(clock, '0')
const ahead = String.raw`import { readFileSync } from 'node:fs'
const Real = Date, real = Real.now, by = () => Number(readFileSync(${JSON.stringify(clock)}, 'utf8')) || 0
globalThis.Date = class extends Real {
	constructor(...args) { args.length ? super(...args) : super(real() + by()) }
	static now() { return real() + by() }
}`
const house = await server({
	MODULES: '+checkouts',
	NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(ahead)}`,
})
await runner('here')
await until(async () => (/checkouts pruned: /.test(house.printed) ? true : null), 30_000)

const to = { runner: 'here', model: 'echo/try', dir: repo }
const own = async (title, body) =>
	(await api('POST', '/api/threads', { title, body, to, checkout: 'own' })).json.id
const said = async (id, count = 1) => answers(await answered(id, count)).at(-1)?.data.body ?? ''
const checkout = async (id) => (await api('GET', `/api/threads/${id}/checkouts`)).json
const prune = async (dryRun = false) =>
	(await api('POST', '/api/checkouts', { prune: true, dryRun })).json
const keptWhy = (result, id) => result.kept.find((one) => one.thread === id)?.why ?? ''
const listed = (list) =>
	list
		.map((one) => one.thread)
		.sort((a, b) => a - b)
		.join()
const sorted = (...list) => list.sort((a, b) => a - b).join()
const operations = () =>
	jj(repo, '--ignore-working-copy', 'op', 'log', '--no-graph', '-T', String.raw`id ++ "\n"`)
const workspaces = () =>
	jj(repo, '--ignore-working-copy', 'workspace', 'list', '-T', String.raw`name ++ "\n"`)
const bookmarks = () =>
	jj(repo, '--ignore-working-copy', 'bookmark', 'list', '-T', String.raw`name ++ "\n"`)

const titles = ['Dirty', 'Unpushed', 'Big', 'Nest', 'Nest dirty', 'Stray']
const draft = 'shell echo draft > draft.txt && echo wrote'
const ids = await Promise.all(titles.map((title) => own(title, draft)))
const [dirty, unpushed, big, nest, nestDirty, stray] = ids
await Promise.all(ids.map((id) => said(id)))
const paths = {}
for (const id of ids) {
	paths[id] = (await checkout(id)).path
	await until(async () => ((await checkout(id)).state === 'made' ? true : null), 30_000)
}
const child = (id) => path.join(paths[id], '.work', 'child')
jj(paths[unpushed], 'commit', '-m', 'Draft')
jj(paths[unpushed], 'bookmark', 'create', 'mine', '-r', '@-')
for (const id of [big, nest, nestDirty, stray]) rmSync(path.join(paths[id], 'draft.txt'))
writeFileSync(path.join(paths[big], 'scratch.log'), 'ignored\n')
writeFileSync(path.join(paths[big], 'big.bin'), Buffer.alloc(2 * 1024 * 1024))
for (const id of [nest, nestDirty, stray]) mkdirSync(path.join(paths[id], '.work'))
for (const id of [nest, nestDirty])
	jj(repo, 'workspace', 'add', '--name', `child-${id}`, '-r', 'main@origin', child(id))
writeFileSync(path.join(child(nestDirty), 'wip.txt'), 'wip\n')
execFileSync('git', ['clone', '-q', origin, path.join(paths[stray], '.work', 'clone')])
for (const id of ids) jj(paths[id], 'status')
for (const id of [nest, nestDirty]) jj(child(id), 'status')

const early = await prune()
check(
	early.counts.discarded === 0 &&
		keptWhy(early, dirty).includes('uncommitted') &&
		keptWhy(early, unpushed).includes('on no remote'),
	'within a day of its last message, uncommitted or unpushed work keeps its checkout',
	JSON.stringify(early),
)
check(
	listed(early.removed) === String(nest) &&
		!existsSync(paths[nest]) &&
		!workspaces().includes(`child-${nest}`),
	'a clean, pushed workspace inside a checkout goes with it, forgotten by jj',
	JSON.stringify(early),
)

writeFileSync(clock, String(DAY + 60_000))
const before = operations()
const dry = await prune(true)
check(
	listed(dry.discarded) === sorted(dirty, unpushed) &&
		keptWhy(dry, big).includes('big.bin') &&
		operations() === before &&
		ids.every((id) => id === nest || existsSync(paths[id])),
	'a dry run lists what it would discard and changes nothing',
	JSON.stringify(dry),
)

const bookmarksBefore = bookmarks()
const day = await prune()
const lost = (id) => day.discarded.find((one) => one.thread === id)
check(
	listed(day.discarded) === sorted(dirty, unpushed) &&
		[dirty, unpushed].every((id) => !existsSync(paths[id])) &&
		lost(dirty).dirty === 1 &&
		lost(unpushed).unpushed === 1 &&
		jj(repo, 'file', 'show', '-r', lost(dirty).commit, 'draft.txt') === 'draft\n' &&
		jj(repo, 'log', '--no-graph', '-r', lost(unpushed).commit, '-T', 'description') === 'Draft\n',
	'a day idle, the checkout goes, its work left in jj at the commit it names',
	JSON.stringify(day),
)
check(
	bookmarks() === bookmarksBefore &&
		bookmarks().includes('mine') &&
		!bookmarks().includes('archived'),
	'no bookmark is made, moved or removed',
	bookmarks(),
)
check(
	keptWhy(day, nestDirty).includes(
		'workspace .work/child inside it stays: 1 file has uncommitted changes',
	) &&
		existsSync(path.join(child(nestDirty), 'wip.txt')) &&
		workspaces().includes(`child-${nestDirty}`),
	'a workspace inside it with uncommitted work keeps both, however long idle',
	keptWhy(day, nestDirty),
)
check(
	keptWhy(day, stray).includes('another repo is inside it, at .work/clone') &&
		existsSync(paths[stray]),
	'and so does another repo inside it',
	keptWhy(day, stray),
)
check(
	keptWhy(day, big).includes('1 file jj neither records nor ignores, like big.bin') &&
		!keptWhy(day, big).includes('scratch.log') &&
		existsSync(paths[big]),
	'a file too large for jj to record keeps it; an ignored one does not',
	keptWhy(day, big),
)
const trail = (await api('GET', `/api/threads/${dirty}/steps?all`)).json
const doc = await checkout(dirty)
check(
	trail.some((step) => step.kind === 'checkout-removed' && step.discarded === lost(dirty).commit) &&
		doc.state === 'removed' &&
		doc.tip === '' &&
		doc.note.includes(lost(dirty).commit.slice(0, 12)),
	'its trail and details name that commit, and it keeps no tip to come back at',
	JSON.stringify(doc),
)

await api('POST', `/api/threads/${dirty}/entries`, { body: 'shell pwd && ls' })
const back = await said(dirty, 2)
check(
	back.includes(paths[dirty]) && !back.includes('draft.txt'),
	'its next message makes it afresh, without the work it let go',
	back,
)

done()
