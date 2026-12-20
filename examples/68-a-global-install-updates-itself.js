/** A global install updates with the package manager that installed it, from what it was installed from, and restarts
 * into the commit it fetched */
import { execFile } from 'node:child_process'
import {
	chmodSync,
	cpSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { api, base, check, db, done, kill, repo, server, until } from './lib.js'

const tmp = path.dirname(db)
const before = 'a'.repeat(40)
const after = 'b'.repeat(40)

/** arbe as a package manager leaves it: the files, and the commit GitHub wrote into `.commit` */
const installAt = (folder) => {
	mkdirSync(folder, { recursive: true })
	for (const f of readdirSync(repo).filter((f) => /\.(js|json)$/.test(f)))
		cpSync(path.join(repo, f), path.join(folder, f))
	for (const d of ['server', 'runner', 'cli', 'lib', 'client', 'modules', 'scripts'])
		cpSync(path.join(repo, d), path.join(folder, d), { recursive: true })
	symlinkSync(path.join(repo, 'node_modules'), path.join(folder, 'node_modules'))
	writeFileSync(path.join(folder, '.commit'), `${before}\n`)
}
/** A package manager that writes down how it was run, and installs `after` */
const manager = (file, installed) => {
	mkdirSync(path.dirname(file), { recursive: true })
	writeFileSync(
		file,
		`#!/bin/sh\necho "$*" > "${file}.ran"\necho "$BUN_INSTALL" >> "${file}.ran"\necho ${after} > "${installed}/.commit"\n`,
	)
	chmodSync(file, 0o755)
}
const update = async () =>
	(
		await promisify(execFile)(process.execPath, ['bin.js', '--server', base, 'update'], {
			cwd: repo,
			timeout: 30000,
		})
	).stdout

// bun keeps the branch it installed from in its global folder's package.json
const bunHome = path.join(tmp, 'bun')
const global = path.join(bunHome, 'install', 'global')
const viaBun = path.join(global, 'node_modules', 'arbe')
installAt(viaBun)
writeFileSync(
	path.join(global, 'package.json'),
	JSON.stringify({ dependencies: { arbe: 'example/arbe#main' } }),
)
writeFileSync(path.join(global, 'bun.lock'), '{}')
manager(path.join(bunHome, 'bin', 'bun'), viaBun)

let srv = await server(
	{},
	{ file: path.join(viaBun, 'bin.js'), args: ['server', 'run', '--no-runner'] },
)
const info = (await api('GET', '/api/server')).json
check(
	info.commit === before && info.install?.by === 'bun' && info.install.from === 'example/arbe#main',
	'a bun install knows its commit and what it was installed from',
	JSON.stringify(info.install),
)
// GitHub has no example/arbe, so the minute's look fails, and says so instead of passing for up to date
const looked = await until(
	async () => (await api('GET', '/api/server')).json.install?.checked,
	20000,
)
check(
	looked?.at > 0 && Boolean(looked.error) && !info.install.newest,
	'it says when it last looked for a newer commit, and why that failed',
	JSON.stringify(looked),
)
const said = await update()
const moved = `${before.slice(0, 7)} → ${after.slice(0, 7)}`
check(
	new RegExp(`^house +${moved} +restarted$`, 'm').test(said),
	'arbe update says which commit came up',
	said,
)
check(
	readFileSync(path.join(bunHome, 'bin', 'bun.ran'), 'utf8') === `update -g arbe\n${bunHome}\n`,
	'it updated with the bun that installed it, in its global folder',
)
check((await api('GET', '/api/server')).json.commit === after, 'and the server runs the new commit')
await kill(srv)

// npm installs from GitHub and arbe.house both follow release tags.
const prefix = path.join(tmp, 'npm')
const viaNpm = path.join(prefix, 'lib', 'node_modules', 'arbe')
installAt(viaNpm)
const bin = path.join(tmp, 'bin')
manager(path.join(bin, 'npm'), viaNpm)
const release = `const original = fetch
 globalThis.fetch = (url, options) => url === 'https://github.com/oskarrough/arbe2.git/info/refs?service=git-upload-pack'
 ? new Response('0040${before} refs/tags/v1.9.9\\n0040${after} refs/tags/v1.10.0^{}\\n0040${before} refs/tags/v1.10.0\\n0040${before} refs/tags/desktop-v2.0.0\\n') : original(url, options)`
srv = await server(
	{
		PATH: `${bin}${path.delimiter}${process.env.PATH}`,
		NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(release)}`,
	},
	{ file: path.join(viaNpm, 'bin.js'), args: ['server', 'run', '--no-runner'] },
)
const website = await until(async () => {
	const { install } = (await api('GET', '/api/server')).json
	return install?.checked && install
}, 20000)
check(
	website?.from === 'https://arbe.house/arbe.tgz' &&
		website.newest === after &&
		website.newestTag === 'v1.10.0',
	'an install from arbe.house checks the newest house tag',
	JSON.stringify(website),
)
const websiteSaid = await update()
check(
	websiteSaid.includes(moved) &&
		readFileSync(path.join(bin, 'npm.ran'), 'utf8').split('\n')[0] ===
			`install -g --prefix ${prefix} --prefer-online --engine-strict https://arbe.house/arbe.tgz`,
	'and installs it in the same prefix without Git',
	websiteSaid,
)
await kill(srv)

// A release started from a terminal, with the desktop app closed. Its downloader has a newer release.
const desktop = path.join(tmp, 'arbe-desktop', 'arbe')
const appRelease = (folder, tag) => {
	installAt(folder)
	mkdirSync(path.join(folder, 'desktop'))
	cpSync(path.join(repo, 'desktop/house.sh'), path.join(folder, 'desktop/house.sh'))
	writeFileSync(path.join(folder, '.release'), JSON.stringify({ tag, notes: ['New release'] }))
}
const env = {
	XDG_STATE_HOME: tmp,
	XDG_DATA_HOME: tmp,
	XDG_CONFIG_HOME: tmp,
	NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(release)}`,
}
const fromApp = (...args) =>
	promisify(execFile)(process.execPath, [path.join(desktop, 'bin.js'), 'update', ...args], {
		env: { ...process.env, ...env, DB_PATH: db },
		timeout: 30000,
	})
appRelease(desktop, 'v1.9.9')
appRelease(`${desktop}.next`, 'v1.10.0')
writeFileSync(
	path.join(tmp, 'arbe-desktop/newest.json'),
	JSON.stringify({ tag: 'v1.10.0', commit: after }),
)
const named = path.join(tmp, 'arbe/houses/test/arbe.sqlite')
mkdirSync(path.dirname(named), { recursive: true })
srv = await server(
	{ ...env, DB_PATH: named },
	{ file: path.join(desktop, 'bin.js'), args: ['server', 'run', '--no-runner'] },
)
const ready = await until(async () => {
	const { release, staged, releaseChecked } = (await api('GET', '/api/server')).json
	return (
		release === 'v1.9.9' && staged === 'v1.10.0' && releaseChecked?.at > 0 && !releaseChecked.error
	)
})
check(
	ready && (await api('GET', '/api/changes/coming')).json.commits[0]?.subject === 'New release',
	'the browser gets the next release and its notes without the app or a restart',
)
await fromApp('--house', 'test')
check(
	(await api('GET', '/api/server')).json.release === 'v1.10.0',
	'a named house restarts on the new release without the app',
)
await kill(srv)

// Updating the shared copy while the first house is stopped doesn't restart another house.
writeFileSync(path.join(desktop, '.release'), JSON.stringify({ tag: 'v1.9.9' }))
appRelease(`${desktop}.next`, 'v1.10.0')
srv = await server(
	{ ...env, DB_PATH: named },
	{ file: path.join(desktop, 'bin.js'), args: ['server', 'run', '--no-runner'] },
)
writeFileSync(path.join(tmp, 'ports.json'), JSON.stringify({ port: 1 }))
await fromApp()
check(
	JSON.parse(readFileSync(path.join(desktop, '.release'), 'utf8')).tag === 'v1.10.0' &&
		(await api('GET', '/api/server')).json.release === 'v1.9.9',
	'the terminal installs the release without a listening house',
)
await fromApp('--house', 'test')
check(
	(await api('GET', '/api/server')).json.release === 'v1.10.0',
	'a house still on the previous release restarts on the installed one',
)
await kill(srv)

writeFileSync(
	path.join(desktop, 'desktop', 'house.sh'),
	'echo "Could not reach GitHub" >&2; exit 1',
)
srv = await server(
	{},
	{ file: path.join(desktop, 'bin.js'), args: ['server', 'run', '--no-runner'] },
)
check(
	await until(async () => (await api('GET', '/api/server')).json.releaseChecked?.error),
	'a failed release check is distinct from being current',
)
await kill(srv)

// A terminal's arbe can be another copy than the house's: here a bun install behind a house run from a checkout
writeFileSync(path.join(viaBun, '.commit'), `${before}\n`)
srv = await server()
const terminal = (...args) =>
	promisify(execFile)(process.execPath, [path.join(viaBun, 'bin.js'), ...args], {
		timeout: 30000,
	}).catch((error) => error)
const version = await terminal('--version')
check(
	version.stdout === `arbe ${before.slice(0, 7)}, a bun install from example/arbe#main\n`,
	'--version says which arbe this is, and never starts a house',
	JSON.stringify(version),
)
const unknown = await terminal('--server', base, 'frobnicate', 'this')
check(
	unknown.code === 1 &&
		unknown.stderr.includes(before.slice(0, 7)) &&
		unknown.stderr.includes('frobnicate') &&
		!unknown.stderr.includes('update -g arbe'),
	'a command this arbe lacks names it and the commit it runs without suggesting an update',
	JSON.stringify(unknown),
)
writeFileSync(path.join(bunHome, 'bin', 'bun.ran'), '')
const own = await terminal('--server', base, 'update')
check(
	new RegExp(`^arbe +${moved} +updated with bun$`, 'm').test(own.stdout ?? '') &&
		readFileSync(path.join(bunHome, 'bin', 'bun.ran'), 'utf8') === `update -g arbe\n${bunHome}\n` &&
		/^house +on your checkout \(\w{7}\) +nothing new on disk$/m.test(own.stdout),
	"arbe update updates the terminal's own arbe with the bun that installed it, and leaves a checkout's house alone when its code didn't change",
	JSON.stringify(own),
)
await kill(srv)
done()
