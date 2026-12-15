/** `pnpm fuzz [3m] [--repeat N] [-- <Bombadil flags>]`: fuzzes arbe in headless Chrome against a fresh try.js.
 * `--replay <trace>` replays a trace; `--crash` delegates to fuzz-crash.js. One run per machine at a time.
 * Logs, traces and server.log go in .work/fuzz/<time>/. Exits 0 on pass, 1 on violation, 2 on setup/tool error. */
import { execFileSync, spawn } from 'node:child_process'
import {
	createWriteStream,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'

if (process.argv.includes('--crash')) {
	await import('./fuzz-crash.js')
	process.exit(0)
}

const repo = path.resolve(import.meta.dirname, '..')
const bombadilBin = path.join(repo, 'node_modules/.bin/bombadil')
const spec = path.join(repo, 'scripts/fuzz-spec.js')
const fail = (message) => (console.error(`pnpm fuzz: ${message}`), process.exit(2))
const safeRead = (file) => {
	try {
		return readFileSync(file, 'utf8')
	} catch {
		return ''
	}
}

const args = process.argv.slice(2)
const dash = args.indexOf('--')
const own = dash < 0 ? args : args.slice(0, dash)
const extra = dash < 0 ? [] : args.slice(dash + 1)
let limit = '3m'
let repeat = 1
let replay = null
for (let i = 0; i < own.length; i++) {
	const arg = own[i]
	if (arg === '--repeat') repeat = Number(own[++i])
	else if (arg === '--replay')
		replay = own[++i] ? path.resolve(own[i]) : fail('--replay needs a trace path')
	else if (/^\d+[smhd]$/.test(arg)) limit = arg
	else
		fail(
			`${JSON.stringify(arg)} isn't something it takes: a time like 3m, --repeat N, --replay <trace>, or Bombadil's own flags after --`,
		)
}
if (!Number.isInteger(repeat) || repeat < 1) fail('--repeat takes a whole number, 1 or more')
if (replay && !existsSync(replay)) fail(`there's no trace at ${replay}`)
if (replay && repeat > 1) fail('--replay plays one trace once; leave out --repeat')
if (!existsSync(bombadilBin))
	fail('Bombadil isn’t installed here: run pnpm install --frozen-lockfile')

const reserved = new Set([
	'--time-limit',
	'--output-path',
	'--output-path-overwrite',
	'--reproduce',
	'--exit-on-violation',
	'--headless',
	'--no-sandbox',
])
if (extra.length) {
	const help = execFileSync(bombadilBin, ['browser', 'test', '--help'], { encoding: 'utf8' })
	const takes = new Map(
		[...help.matchAll(/^\s+(?:-\w, )?(--[\w-]+)( <)?/gm)].map(([, n, v]) => [n, !!v]),
	)
	for (let i = 0; i < extra.length; i++) {
		const [name, inline] = extra[i].split(/=(.*)/s)
		if (!takes.has(name)) fail(`Bombadil has no ${name}; bombadil browser test --help lists them`)
		if (reserved.has(name)) fail(`${name} is pnpm fuzz's to set`)
		const value = takes.get(name) ? (inline ?? extra[++i]) : undefined
		if (takes.get(name) && value === undefined) fail(`${name} needs a value`)
		if (name === '--allow-url' && !/^(https?|file|\*):\/\//.test(value) && /:\/\//.test(value))
			fail(`--allow-url ${value}: Bombadil matches only http, https, file and * schemes`)
	}
}

const lockFile = path.join(tmpdir(), 'arbe-fuzz.lock')
const alive = (pid) => {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return error.code === 'EPERM'
	}
}
for (let tries = 0; tries < 2; tries++) {
	try {
		writeFileSync(
			lockFile,
			JSON.stringify({ pid: process.pid, cwd: process.cwd(), since: new Date() }),
			{ flag: 'wx' },
		)
		break
	} catch (error) {
		if (error.code !== 'EEXIST') throw error
	}
	const holder = (() => {
		try {
			return JSON.parse(safeRead(lockFile))
		} catch {
			return {}
		}
	})()
	if (holder.pid && alive(holder.pid))
		fail(
			`another fuzz run holds this machine: pid ${holder.pid}, in ${holder.cwd}, since ${holder.since}. Wait for it to end.`,
		)
	rmSync(lockFile, { force: true })
	if (tries === 1) fail(`could not acquire lock at ${lockFile}`)
}

const groups = new Set()
process.on('exit', () => {
	for (const child of groups)
		try {
			process.kill(-child.pid, 'SIGTERM')
		} catch {}
	try {
		if (JSON.parse(safeRead(lockFile)).pid === process.pid) rmSync(lockFile)
	} catch {}
})
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

function start(file, childArgs, options) {
	const child = spawn('nice', ['-n', '19', file, ...childArgs], {
		...options,
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	groups.add(child)
	const exited = new Promise((resolve) =>
		child.on('exit', (code) => (groups.delete(child), resolve(code))),
	)
	const stop = async () => {
		if (child.exitCode === null && child.signalCode === null)
			try {
				process.kill(-child.pid, 'SIGTERM')
			} catch {}
		await exited
	}
	return { child, exited, stop }
}

const env = { ...process.env }
for (const name of ['MODULES', 'SERVE_PORT', 'ARBE_SERVER', 'VERBOSE']) delete env[name]
if (!env.CHROME) {
	const playwright = path.join(homedir(), '.cache/ms-playwright')
	if (existsSync(playwright)) {
		const chrome = readdirSync(playwright)
			.filter((name) => /^chromium-\d+$/.test(name))
			.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
			.map((name) => path.join(playwright, name, 'chrome-linux64/chrome'))
			.find(existsSync)
		if (chrome) env.CHROME = chrome
	}
}

const width = Math.min(process.stdout.columns || 120, 160)
const clip = (line) => (line.length > width ? `${line.slice(0, width - 1)}…` : line)
const shown = (file) => (file.startsWith(repo) ? path.relative(repo, file) : file)

async function run(number) {
	const stamp = new Date().toISOString().replace(/[:.]/g, '-')
	const folder = path.join(repo, '.work/fuzz', number ? `${stamp}-${number}` : stamp)
	mkdirSync(folder, { recursive: true })

	const server = start(process.execPath, [path.join(repo, 'scripts/try.js')], { cwd: folder, env })
	let printed = ''
	const address = await new Promise((resolve) => {
		server.child.stdout.on('data', (chunk) => {
			printed += chunk
			const found = printed.match(/^arbe at (http:\/\/[^/\s]+)/m)
			if (found) resolve(found[1])
		})
		server.child.stderr.on('data', (chunk) => (printed += chunk))
		server.exited.then(() => resolve(null))
	})
	if (!address) fail(`try.js stopped before it was up:\n${printed.trim()}`)

	const trace = path.join(folder, 'trace')
	const log = createWriteStream(path.join(folder, 'log'))
	console.log(
		replay
			? `replaying ${shown(replay)} on ${address}; log and trace in ${shown(folder)}/`
			: `${number ? `run ${number} of ${repeat}: ` : ''}fuzzing ${address} for ${limit}; log and trace in ${shown(folder)}/`,
	)

	const bombadil = start(
		bombadilBin,
		[
			'browser',
			'test',
			`${address}/`,
			spec,
			'--headless',
			'--no-sandbox',
			...(replay ? ['--reproduce', replay] : ['--exit-on-violation', `--time-limit=${limit}`]),
			`--output-path=${trace}`,
			...extra,
		],
		{ env },
	)

	let report = ''
	let zero
	for (const stream of [bombadil.child.stdout, bombadil.child.stderr])
		stream.on('data', (chunk) => {
			log.write(chunk)
			report += chunk
			if (zero === undefined) {
				const first = /^(\d\d):(\d\d\.\d{3}) /m.exec(report)
				if (first) zero = Date.now() - (Number(first[1]) * 60_000 + Number(first[2]) * 1000)
			}
		})

	const code = await bombadil.exited
	await server.stop()
	await new Promise((resolve) => log.end(resolve))

	const violated = /was violated/.test(report)
	if (code === 0 && !violated) {
		console.log(replay ? 'the replay broke nothing' : `nothing broke in ${limit}`)
		return true
	}

	const actions = [...report.matchAll(/^(\d\d):(\d\d\.\d{3}) (.*)$/gm)].map(
		([, m, s, what]) =>
			`${new Date((zero ?? Date.now()) + Number(m) * 60_000 + Number(s) * 1000).toISOString().slice(11, 23)} ${what}`,
	)
	const verdict = report
		.split('\n')
		.filter((line) => !/^\d\d:\d\d\.\d{3} |bombadil_browser::instrumentation/.test(line))
		.join('\n')
		.replace(
			/\n*(Test finished|Reproduction finished|Inspect the test results|Reproduce this test)[^]*$/,
			'',
		)
		.replace(/\n{3,}/g, '\n\n')
		.trim()
		.split('\n')
	const serverLines = safeRead(path.join(folder, 'server.log')).trim().split('\n').filter(Boolean)

	console.log(
		[
			'',
			violated ? 'what broke' : `Bombadil itself failed (exit ${code})`,
			...verdict.slice(0, 24).map((line) => `  ${line}`),
			...(verdict.length > 24
				? [`  … ${verdict.length - 24} more lines in ${shown(folder)}/log`]
				: []),
			'',
			`the browser's last actions, of ${actions.length}`,
			...(actions.length ? actions.slice(-6) : ['(none: it stopped before acting)']).map(
				(l) => `  ${clip(l)}`,
			),
			'',
			"the server's last lines",
			...(serverLines.length ? serverLines.slice(-4) : ['(no server.log)']).map(
				(l) => `  ${clip(l)}`,
			),
			'',
			`replay: pnpm fuzz --replay ${replay ?? trace}${extra.length ? ` -- ${extra.join(' ')}` : ''}`,
			`step through it: ${bombadilBin} browser inspect ${trace}`,
		].join('\n'),
	)
	return violated ? false : null
}

for (let number = 1; number <= repeat; number++) {
	const outcome = await run(repeat > 1 ? number : 0)
	if (outcome === null) process.exit(2)
	if (outcome === false) process.exit(1)
}
process.exit(0)
