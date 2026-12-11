/** A checkout pruning keeps for uncommitted changes or commits no remote has is saved under a local bookmark
 * `archived/<thread>` once its thread has been idle for more than a week, then removed; the next message makes it again
 * from main. Every other reason to keep it still does, a bookmark by that name holding other work included, and
 * the bookmark only moves forward. A dry run lists what it would archive and changes nothing. The house's clock is moved forward by a file it reads. */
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

const DAY = 24 * 60 * 60 * 1000
const git = (...args) =>
	execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], {
		cwd: dir,
		encoding: 'utf8',
	})
git('init', '-q', '-b', 'main')
writeFileSync(`${dir}/notes.txt`, 'hello\n')
writeFileSync(`${dir}/.gitignore`, 'scratch.log\n')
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
const archivedIds = (result) =>
	result.archived
		.map((one) => one.thread)
		.sort((a, b) => a - b)
		.join()
const sorted = (...list) => list.sort((a, b) => a - b).join()
const saved = (id) =>
	jj(
		repo,
		'--ignore-working-copy',
		'log',
		'--no-graph',
		'-r',
		`bookmarks(exact:"archived/${id}")`,
		'-T',
		'commit_id.short(12)',
	)
const operations = () =>
	jj(repo, '--ignore-working-copy', 'op', 'log', '--no-graph', '-T', String.raw`id ++ "\n"`)

const draft = 'shell echo draft > draft.txt && echo wrote'
const titles = ['Dirty', 'Unpushed', 'Ignored', 'Taken']
const ids = await Promise.all(titles.map((title) => own(title, draft)))
const [dirty, unpushed, ignored, taken] = ids
await Promise.all(ids.map((id) => said(id)))
const paths = {}
for (const id of ids) {
	paths[id] = (await checkout(id)).path
	await until(async () => ((await checkout(id)).state === 'made' ? true : null), 30_000)
}
jj(paths[unpushed], 'commit', '-m', 'Draft')
writeFileSync(path.join(paths[ignored], 'scratch.log'), 'kept\n')
jj(repo, '--ignore-working-copy', 'bookmark', 'create', `archived/${taken}`, '-r', 'side@origin')
for (const id of ids) jj(paths[id], 'status')

writeFileSync(clock, String(6 * DAY))
const early = await prune()
check(
	early.counts.archived === 0 &&
		keptWhy(early, dirty).includes('uncommitted') &&
		keptWhy(early, unpushed).includes('on no remote'),
	'six days idle, uncommitted or unpushed work still keeps its checkout',
	JSON.stringify(early),
)

writeFileSync(clock, String(8 * DAY))
const before = operations()
const dry = await prune(true)
check(
	archivedIds(dry) === sorted(dirty, unpushed) &&
		dry.counts.archived === 2 &&
		keptWhy(dry, taken).includes('already holds other work') &&
		keptWhy(dry, ignored).includes('scratch.log') &&
		operations() === before &&
		!saved(dirty) &&
		ids.every((id) => existsSync(paths[id])),
	'a dry run lists what it would archive, apart from what it removes, and changes nothing',
	JSON.stringify(dry),
)

const week = await prune()
const tipOf = (id) => week.archived.find((one) => one.thread === id)?.tip
check(
	archivedIds(week) === sorted(dirty, unpushed) &&
		[dirty, unpushed].every((id) => !existsSync(paths[id]) && tipOf(id) === saved(id)) &&
		jj(repo, 'file', 'show', '-r', `archived/${dirty}`, 'draft.txt') === 'draft\n' &&
		jj(repo, 'log', '--no-graph', '-r', `archived/${unpushed}`, '-T', 'description') === 'Draft\n',
	'a week idle, its working copy or last commit is saved under archived/<thread> and the folder goes',
	JSON.stringify(week),
)
check(
	keptWhy(week, ignored).includes('scratch.log') &&
		existsSync(paths[ignored]) &&
		keptWhy(week, taken).includes(`archived/${taken} already holds other work`) &&
		existsSync(paths[taken]) &&
		saved(taken) ===
			jj(repo, 'log', '--no-graph', '-r', 'side@origin', '-T', 'commit_id.short(12)'),
	'an ignored file still keeps it, and so does a bookmark by that name holding other work, left where it was',
	JSON.stringify(week.kept),
)
check(
	!execFileSync('git', ['--git-dir', origin, 'branch', '--list', 'archived/*'], {
		encoding: 'utf8',
	}),
	'nothing is pushed',
)
const trail = (await api('GET', `/api/threads/${dirty}/trail`)).json
check(
	trail.some((step) => step.kind === 'checkout-removed' && step.archived === `archived/${dirty}`),
	'its trail says which bookmark holds the work',
)

await api('POST', `/api/threads/${dirty}/entries`, {
	body: 'shell pwd && test ! -e draft.txt && echo fresh && exit',
})
const back = await said(dirty, 2)
check(
	back.includes(paths[dirty]) && back.includes('fresh'),
	'the next message makes it again from main, leaving the save under its bookmark',
	back,
)
await until(async () => ((await checkout(dirty)).state === 'removed' ? true : null), 30_000)

const first = saved(dirty)
await api('POST', `/api/threads/${dirty}/entries`, {
	body: `shell jj new archived/${dirty} && echo more >> draft.txt && echo more && exit`,
})
await said(dirty, 3)
await until(async () => ((await checkout(dirty)).state === 'made' ? true : null), 30_000)
writeFileSync(clock, String(16 * DAY))
const again = await prune()
check(
	archivedIds(again).split(',').includes(String(dirty)) &&
		saved(dirty) !== first &&
		jj(
			repo,
			'log',
			'--no-graph',
			'-r',
			`${first} & ::archived/${dirty}`,
			'-T',
			'commit_id.short(12)',
		) === first &&
		jj(repo, 'file', 'show', '-r', `archived/${dirty}`, 'draft.txt') === 'draft\nmore\n',
	'saved again a week later, the bookmark moves forward and keeps the earlier save behind it',
	JSON.stringify(again),
)

done()
