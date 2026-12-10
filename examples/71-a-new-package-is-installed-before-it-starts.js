/**
 * A checkout brought up to a commit that needs a new package installs it before it starts, however it starts: plain,
 * after a crash, through Update, or as `arbe update`; its runner comes back too. An install that fails leaves the old
 * server running and says why.
 */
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
import { api, base, check, db, dir, done, kill, repo, server, until } from './lib.js'

const tmp = path.dirname(db)
const checkout = path.join(tmp, 'checkout')

/** A checkout as pnpm left it: its files, and node_modules with the lockfile it was installed from */
mkdirSync(checkout)
for (const f of readdirSync(repo).filter((f) => /\.(js|json|yaml)$/.test(f)))
	cpSync(path.join(repo, f), path.join(checkout, f))
for (const d of ['server', 'runner', 'cli', 'lib', 'client', 'modules', 'scripts'])
	cpSync(path.join(repo, d), path.join(checkout, d), { recursive: true })
const modules = path.join(checkout, 'node_modules')
mkdirSync(path.join(modules, '.pnpm'), { recursive: true })
for (const entry of readdirSync(path.join(repo, 'node_modules')).filter((e) => e !== '.pnpm'))
	symlinkSync(path.join(repo, 'node_modules', entry), path.join(modules, entry))
cpSync(path.join(checkout, 'pnpm-lock.yaml'), path.join(modules, '.pnpm', 'lock.yaml'))

/** A pnpm that installs what `deps/` holds and writes down that it ran, or fails on a package nobody has */
const bin = path.join(tmp, 'bin')
mkdirSync(bin)
const ran = path.join(tmp, 'pnpm.ran')
writeFileSync(
	path.join(bin, 'pnpm'),
	`#!/bin/sh
echo "$*" >> "${ran}"
if grep -q nobody-has-this pnpm-lock.yaml; then echo "ERR_PNPM_FETCH_404 nobody-has-this is not in the registry"; exit 1; fi
cp -r deps/. node_modules/ && cp pnpm-lock.yaml node_modules/.pnpm/lock.yaml
`,
)
chmodSync(path.join(bin, 'pnpm'), 0o755)
const PATH = `${bin}${path.delimiter}${process.env.PATH}`
const installs = () => readFileSync(ran, { encoding: 'utf8', flag: 'a+' }).split('\n').length - 1

/** The next commit: the server, its runner and the CLI each import a package the checkout hasn't installed */
const moveTo = (name) => {
	mkdirSync(path.join(checkout, 'deps', name), { recursive: true })
	writeFileSync(
		path.join(checkout, 'deps', name, 'package.json'),
		JSON.stringify({ name, type: 'module', exports: './index.js' }),
	)
	writeFileSync(path.join(checkout, 'deps', name, 'index.js'), 'export {}\n')
	for (const file of ['server/server.js', 'runner/runner.js', 'cli/cli.js']) {
		const at = path.join(checkout, file)
		writeFileSync(at, readFileSync(at, 'utf8').replace(/^(#!.*\n)?/, `$1import '${name}'\n`))
	}
	writeFileSync(
		path.join(checkout, 'pnpm-lock.yaml'),
		`${readFileSync(path.join(checkout, 'pnpm-lock.yaml'), 'utf8')}# ${name}\n`,
	)
}
/** What it prints, both streams */
const start = async () => {
	const child = await server(
		{ PATH },
		{ file: path.join(checkout, 'bin.js'), cwd: checkout, args: ['start', '--dir', dir] },
	)
	child.stderr.on('data', (chunk) => (child.printed += chunk))
	return child
}
const runnerBack = () =>
	until(
		async () =>
			(await api('GET', '/api/runners')).json.some((runner) => runner.own && runner.online),
		30000,
	)

moveTo('new-at-start')
let srv = await start()
check(
	installs() === 1 && (await runnerBack()),
	'a plain start installs the new package first, and its runner comes up',
)

moveTo('new-at-update')
let printed = srv.printed.length
check((await api('POST', '/api/restart')).json.restarts, 'Update restarts it')
await until(async () => /^ +modules /m.test(srv.printed.slice(printed)), 30000)
check(installs() === 2 && (await runnerBack()), 'Update installs first, and the runner comes back')

printed = srv.printed.length
await api('POST', '/api/restart')
const restarted = await until(async () => /^ +modules /m.test(srv.printed.slice(printed)), 30000)
check(
	restarted && (await runnerBack()) && installs() === 2,
	'an unchanged checkout restarts without installing',
)

moveTo('new-for-the-cli')
const said = await promisify(execFile)(
	process.execPath,
	[path.join(checkout, 'bin.js'), '--server', base, 'update'],
	{ cwd: checkout, env: { ...process.env, PATH } },
).catch((error) => error)
check(
	installs() === 3 && /runs a checkout.*pull it/.test(`${said.stdout}${said.stderr}`),
	'arbe update installs first too, then says a checkout updates with a pull',
	said.stderr,
)

moveTo('new-after-a-crash')
const crashed = new Promise((resolve) => srv.once('exit', resolve))
process.kill(-srv.pid, 'SIGKILL')
await crashed
srv = await start()
check(installs() === 4 && (await runnerBack()), 'a start after a crash installs first')

writeFileSync(
	path.join(checkout, 'pnpm-lock.yaml'),
	`${readFileSync(path.join(checkout, 'pnpm-lock.yaml'), 'utf8')}# nobody-has-this\n`,
)
printed = srv.printed.length
await api('POST', '/api/restart')
await until(async () => /keeps running/.test(srv.printed.slice(printed)), 30000)
check(
	/since pnpm install failed: ERR_PNPM_FETCH_404/.test(srv.printed.slice(printed)) &&
		(await api('GET', '/api/server')).status === 200 &&
		srv.exitCode === null,
	'an install that fails keeps the old server running, and says why',
	srv.printed.slice(printed),
)
await kill(srv)
done()
