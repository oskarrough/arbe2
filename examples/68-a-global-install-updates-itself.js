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

let srv = await server({}, { file: path.join(viaBun, 'bin.js'), args: ['start', '--no-runner'] })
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

// npm installs from GitHub follow GitHub releases
const prefix = path.join(tmp, 'npm')
const viaNpm = path.join(prefix, 'lib', 'node_modules', 'arbe')
installAt(viaNpm)
const bin = path.join(tmp, 'bin')
manager(path.join(bin, 'npm'), viaNpm)
srv = await server(
	{ PATH: `${bin}${path.delimiter}${process.env.PATH}` },
	{ file: path.join(viaNpm, 'bin.js'), args: ['start', '--no-runner'] },
)
const { commit, install: npm } = (await api('GET', '/api/server')).json
check(
	commit === before && npm?.by === 'npm' && npm.from === 'github:oskarrough/arbe2#semver:*',
	'an npm install knows its commit too, and follows releases',
	JSON.stringify(npm),
)
const npmSaid = await update()
check(
	npmSaid.includes(moved) &&
		readFileSync(path.join(bin, 'npm.ran'), 'utf8').split('\n')[0] ===
			`install -g --prefix ${prefix} --allow-git=all github:oskarrough/arbe2#semver:*`,
	'and updates with npm, into the same prefix',
	npmSaid,
)
await kill(srv)

// The npm package names its commit in package.json as well as .commit.
const manifest = path.join(viaNpm, 'package.json')
const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
writeFileSync(manifest, JSON.stringify({ ...pkg, arbeCommit: before, version: '1.2.3' }))
writeFileSync(path.join(viaNpm, '.commit'), before)
writeFileSync(`${manifest}.next`, JSON.stringify({ ...pkg, arbeCommit: after, version: '1.2.4' }))
const npmBin = path.join(bin, 'npm')
writeFileSync(
	npmBin,
	`#!/bin/sh
case "$*" in
  'view arbe@latest arbeCommit --json') echo '"${after}"' ;;
  'install -g --prefix ${prefix} arbe@latest') echo ${after} > "${viaNpm}/.commit"; cp "${manifest}.next" "${manifest}" ;;
  *) exit 1 ;;
esac
`,
)
srv = await server(
	{ PATH: `${bin}${path.delimiter}${process.env.PATH}` },
	{ file: path.join(viaNpm, 'bin.js'), args: ['start', '--no-runner'] },
)
const registry = await until(async () => {
	const { install } = (await api('GET', '/api/server')).json
	return install?.checked && install
}, 20000)
check(
	registry?.from === 'arbe@latest' && registry.tag === 'v1.2.3' && registry.newest === after,
	'an npm package checks npm for the next release',
	JSON.stringify(registry),
)
const registrySaid = await update()
check(
	registrySaid.includes(moved) &&
		(await api('GET', '/api/server')).json.install?.from === 'arbe@latest',
	'and installs it in the same prefix without Git',
	registrySaid,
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
		unknown.stderr.includes('update -g arbe'),
	'a command this arbe lacks names it, the commit it runs, and how to update it',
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
