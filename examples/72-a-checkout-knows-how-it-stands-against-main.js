/** Settings checks origin even when the checkout's last fetch looked current. Only the owner can fast-forward a clean
 * checkout on main and restart into it. */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { api, check, db, done, kill, repo, server, until } from './lib.js'

const checkout = path.join(path.dirname(db), 'checkout')
const origin = path.join(path.dirname(db), 'origin')
mkdirSync(checkout)
for (const file of readdirSync(repo).filter(
	(file) => file === '.gitignore' || /\.(js|json)$/.test(file),
))
	cpSync(path.join(repo, file), path.join(checkout, file))
for (const folder of ['server', 'runner', 'cli', 'lib', 'client', 'modules', 'scripts'])
	cpSync(path.join(repo, folder), path.join(checkout, folder), { recursive: true })
symlinkSync(path.join(repo, 'node_modules'), path.join(checkout, 'node_modules'))
const git = (...args) =>
	execFileSync(
		'git',
		['-C', checkout, '-c', 'user.name=Arbe', '-c', 'user.email=arbe@example.com', ...args],
		{
			encoding: 'utf8',
		},
	).trim()
git('init', '-q', '-b', 'main')
git('add', '-A')
git('commit', '-qm', 'here')
const started = git('rev-parse', 'HEAD')
git('update-ref', '--create-reflog', '-m', 'fetch', 'refs/remotes/origin/main', started)

const srv = await server({}, { file: path.join(checkout, 'server', 'server.js') })
const settingsCheck = async () => (await api('POST', '/api/checkout/check')).json
const update = (as) => api('POST', '/api/update', undefined, as)
const cannotCheck = (state) => state.error === "Couldn't check" && state.behind == null
const unchecked = await settingsCheck()
check(
	cannotCheck(unchecked),
	'a checkout without origin cannot say it is up to date',
	JSON.stringify(unchecked),
)

git('init', '-q', '--bare', '-b', 'main', origin)
git('remote', 'add', 'origin', origin)
git('push', '-q', 'origin', 'main')
const current = await settingsCheck()
check(
	current.behind === 0 && current.ahead === 0 && !current.canUpdate,
	'a successful check can say the checkout is current',
	current,
)

git('commit', '-q', '--allow-empty', '-m', 'on main')
const newest = git('rev-parse', 'HEAD')
git('push', '-q', origin, 'main')
git('reset', '-q', '--hard', started)
const tabs = await Promise.all(Array.from({ length: 4 }, settingsCheck))
check(
	tabs.every((tab) => tab.canUpdate && tab.newest === newest),
	'tabs checking at once all see the same update',
)
const behind = tabs[0]
check(
	behind.behind === 1 && behind.canUpdate && behind.newest === newest,
	'checking finds a new commit on origin and offers Update',
	behind,
)
check(git('rev-parse', 'HEAD') === started, 'checking does not change the running checkout')
const coming = (await api('GET', '/api/changes/coming')).json.commits
check(
	coming.length === 1 && coming[0].subject === 'on main',
	'the check lists what an update brings',
	coming,
)

git('remote', 'set-url', 'origin', path.join(origin, 'nowhere'))
check(
	cannotCheck(await settingsCheck()),
	'a failed fetch does not reuse an earlier successful check',
)
check((await update()).status === 502, 'Update refuses when it cannot check origin')
git('remote', 'set-url', 'origin', origin)

const edit = path.join(checkout, 'local-edit')
writeFileSync(edit, 'keep me')
check(
	(await settingsCheck()).dirty && (await update()).status === 409,
	'an untracked file blocks Update',
)
rmSync(edit)
git('switch', '-q', '--detach')
check(
	!(await settingsCheck()).canUpdate && (await update()).status === 409,
	'detached HEAD blocks Update',
)
git('switch', '-q', 'main')
git('commit', '-q', '--allow-empty', '-m', 'its own')
const head = git('rev-parse', 'HEAD')
const moved = (await api('GET', '/api/server')).json
check(
	moved.startedCommit === started && moved.commit === head,
	'moving the checkout leaves the running house on its starting commit',
)
check(
	!(await settingsCheck()).canUpdate && (await update()).status === 409,
	'Update never merges divergent main',
)
git('reset', '-q', '--hard', started)

check((await update('friend')).status === 403, 'only the owner can update a checkout')
const updated = await update()
check(
	updated.json.restarts && updated.json.staged === newest,
	'Update fast-forwards main and restarts',
	updated,
)
check(
	await until(async () => (await api('GET', '/api/server')).json.startedCommit === newest),
	'the restarted house runs the commit from origin',
)
await kill(srv)
done()
