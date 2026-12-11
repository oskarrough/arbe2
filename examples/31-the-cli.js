/** The CLI asks a thread's agent, in a new thread or an old one, and prints its answers as they land */
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import {
	createThread,
	sendEntry,
	api,
	base,
	check,
	configDir,
	db,
	dir,
	home,
	done,
	owner,
	repo,
	runner,
	server,
	until,
	view,
} from './lib.js'

/** The `arbe` command as installed, which hands every command to the CLI */
const output = (...args) =>
	promisify(execFile)(process.execPath, ['bin.js', '--server', base, ...args], {
		cwd: repo,
		timeout: 8000,
	})
const cli = async (...args) => (await output(...args)).stdout

{
	const { stdout } = await promisify(execFile)(process.execPath, ['runner/runner.js', '--help'], {
		cwd: repo,
		timeout: 8000,
	})
	check(
		['server', 'name', 'dir', 'discover-dirs', 'read-only', 'key', 'key-file', 'help'].every(
			(option) => stdout.includes(`--${option}`),
		),
		'runner --help prints its options without connecting',
		stdout,
	)
}

// A Docker box that saw your home or arbe's own folders would hold the owner key
for (const [folder, what] of [
	[home, 'your home folder'],
	[configDir, "arbe's"],
]) {
	const refused = await promisify(execFile)(
		process.execPath,
		['runner/runner.js', '--docker', '--server', 'https://house.invalid', '--dir', folder],
		{
			cwd: repo,
			timeout: 8000,
			env: {
				...process.env,
				HOME: home,
				XDG_CONFIG_HOME: path.dirname(configDir),
				XDG_DATA_HOME: path.dirname(configDir),
			},
		},
	).catch((error) => error)
	check(
		refused.code === 1 && refused.stdout.includes(`it holds ${what}`),
		`a Docker box refuses a folder holding ${what === "arbe's" ? "arbe's owner key" : what}, before it dials or builds anything`,
		JSON.stringify(refused.stdout),
	)
}

// Auto-title would rename the threads this lists by name
await server({ MODULES: '-auto-title' })
mkdirSync(`${dir}/review`)
/** `arbe thread new` from a folder, as typed in a shell there */
const launch = (folder, ...words) =>
	promisify(execFile)(
		process.execPath,
		[path.join(repo, 'bin.js'), '--server', base, 'thread', 'new', ...words],
		{
			cwd: folder,
			timeout: 8000,
		},
	).catch((error) => error)
// A box offering this very folder still isn't this machine
const boxed = await runner('boxed', { dir: `${dir}/review`, env: { ARBE_BOX: '1' } })
const nowhere = await launch(`${dir}/review`, 'look', 'around')
check(
	nowhere.code === 3 &&
		/No runner on this machine/.test(nowhere.stderr) &&
		!nowhere.stdout &&
		(await api('GET', '/api/threads')).json.length === 0,
	'thread with no runner on this machine says so, and starts nothing',
	JSON.stringify(nowhere),
)
boxed.kill()
const laptop = await runner('laptop')
await runner('desk')

const { stdout: first, stderr: chatter } = await output('send', '--to', 'echo/echo@laptop', 'hello')
check(!chatter, 'a new thread id and its answers go to stdout, not stderr', chatter)
const id = /thread (\d+)/.exec(first)?.[1]
check(
	id && first.includes('echo:off@laptop') && first.includes('echo@laptop heard: hello'),
	'send starts a thread and prints the answer',
	first,
)

const piHome = path.join(dir, '..', 'porch-pi')
mkdirSync(piHome)
writeFileSync(
	path.join(piHome, 'settings.json'),
	JSON.stringify({ defaultProvider: 'echo', defaultModel: 'echo/echo' }),
)
await runner('porch', { dir: `${dir}/review`, env: { PI_CODING_AGENT_DIR: piHome } })
const launched = await launch(`${dir}/review`, 'look', 'around')
const started = /^http:\/\/[^\s]+\/\?thread=(\d+)\n$/.exec(launched.stdout)?.[1]
check(
	started && launched.stderr.includes('@porch in '),
	"thread prints the new thread's link, and whom it asked where",
	JSON.stringify(launched),
)
check(
	await until(async () => {
		const thread = await view(started)
		return (
			thread.agents[0]?.to?.runner === 'porch' &&
			thread.agents[0].to.model === 'echo/echo' &&
			thread.entries.some((entry) => entry.data.body?.includes('heard: look around'))
		)
	}),
	"its agent works there, on the runner offering the deepest folder that holds it, on that runner's default model",
	JSON.stringify((await view(started)).agents),
)

const captured = await output('send', '--to', 'nobody', '--no-wait', 'captured by a script')
check(
	/^thread \d+\n$/.test(captured.stdout) && !captured.stderr,
	'send --no-wait leaves the new thread id on stdout for scripts',
	JSON.stringify(captured),
)

const silent = await output('send', 'no one named')
check(
	/^thread \d+\n$/.test(silent.stdout) && /nobody/i.test(silent.stderr),
	'a post with no --to that asks nobody says so',
	JSON.stringify(silent),
)

const before404 = (await api('GET', '/api/threads')).json.length
const missing = await output('send', '--to', 'echo/echo@attic', 'anyone up there?').catch(
	(error) => error,
)
check(
	/No runner named attic/.test(missing.stderr) &&
		/laptop/.test(missing.stderr) &&
		/desk/.test(missing.stderr) &&
		!/thread \d+/.test(missing.stdout),
	"asking a runner that isn't there names the ones that are",
	JSON.stringify(missing),
)
check(
	(await api('GET', '/api/threads')).json.length === before404,
	'and the failed post leaves no empty thread in the list',
)

const both = await cli(
	'send',
	'--thread',
	id,
	'--to',
	'echo/echo@laptop',
	'--to',
	'echo/echo@desk',
	'both of you',
).catch((error) => error.stderr)
check(/one agent/.test(both), 'two models in one message are refused: a thread has one agent', both)

const again = await cli('send', '--thread', id, 'and again')
check(/#\d+ echo:off@laptop\n/.test(again), 'no --to asks whom the thread last asked', again)

const threads = await cli('t', 'l')
check(
	new RegExp(`^[k-z]{8}  +${id}  \\w+ +hello  echo:off@laptop$`, 'm').test(threads),
	'thread ls lists it by code and number, with its agents',
	threads,
)
const whole = (await view(id)).entries
const tail = (await api('GET', `/api/threads/${id}?last=2`)).json.entries
const afterSecond = (await api('GET', `/api/threads/${id}?after=${whole[1].id}`)).json.entries
check(
	whole.length > 3 &&
		JSON.stringify(tail) === JSON.stringify(whole.slice(-2)) &&
		JSON.stringify(afterSecond) === JSON.stringify(whole.slice(2)),
	'a thread reads back from its end: ?last=n its newest n messages, ?after=id those after one',
	JSON.stringify([whole.length, tail.length, afterSecond.length]),
)
const read = await cli('read', id, '--last', '1')
check(
	read.includes('and again') && !read.includes('hello'),
	'read --last 1 prints only the last message',
	read,
)
const before = (await view(id)).entries.at(-1).id
await cli('send', '--thread', id, '--to', 'echo/echo@laptop', '--no-wait', 'later please')
const waited = await cli('wait', id, '--after', String(before))
const after = await cli('read', id, '--after', String(before))
check(
	waited.includes('later please') &&
		/later please[\s\S]*heard: later please/.test(waited) &&
		waited === after,
	'send --no-wait returns at once; wait prints what landed once the agents are idle, read --after the same',
	JSON.stringify([waited, after]),
)

// Far behind 210 newer messages, the ask that wait prints after is still found
const busy = await createThread('busy')
await cli('send', '--thread', String(busy), '--to', 'echo/echo@laptop', 'the old ask')
for (let k = 0; k < 210; k++) await sendEntry(busy, `note ${k}`, null)
const behind = await cli('wait', String(busy))
check(
	!/→[^\n]*\nthe old ask/.test(behind) &&
		behind.includes('heard: the old ask') &&
		behind.includes('note 209'),
	'wait finds the newest ask however far back it is, and prints only what came after it',
	behind.slice(0, 300),
)

const runners = await cli('runner', 'ls')
check(
	runners.includes('laptop online') && runners.includes('desk online'),
	'runner ls lists both',
	runners,
)
check(
	/^nothing newer: .*the house on your checkout/m.test(await cli('update')),
	"update on a checkout whose code didn't change says so in one line, and pulls nothing",
)
const asAgent = await promisify(execFile)(
	process.execPath,
	['cli/cli.js', '--server', base, 'send', '--to', 'echo/echo@laptop', 'from an agent shell'],
	{
		cwd: repo,
		timeout: 8000,
		env: {
			...process.env,
			PI_SESSION_ID: 'sess-1',
			PI_MODEL: 'claude-opus-4-5',
			PI_REASONING_LEVEL: 'high',
		},
	},
).then(({ stdout, stderr }) => stdout + stderr)
const fromShell = (await view(/thread (\d+)/.exec(asAgent)?.[1])).entries?.[0]?.data
check(
	fromShell?.author === owner && fromShell.body === 'from an agent shell',
	"the CLI writes as whoever the server takes it for: on the server's machine, the owner, even from an agent's shell",
	asAgent,
)

const named = await cli('send', '--to', 'reviewer=echo/echo@desk', 'review this').catch(
	(error) => error.stderr,
)
check(
	/only bots have names/.test(named),
	"--to can't name a thread's agent: only bots have names",
	named,
)
const reply = await cli('send', '--thread', id, '--to', id, 'by number')
check(
	/#\d+ echo:off@laptop\n/.test(reply),
	"--to with the thread's number reaches its agent",
	reply,
)
const nobody = await cli('send', '--thread', id, '--to', 'nobody', 'just a note')
check(!nobody, '--to nobody posts without waiting for an answer', nobody)

const options = await cli(
	'send',
	'--to',
	'echo/try@desk',
	'--thinking',
	'low',
	'--dir',
	'review',
	'with options',
)
const optionsId = /thread (\d+)/.exec(options)?.[1]
const asked = optionsId && (await view(optionsId)).agents[0]?.to
check(
	asked?.thinking === 'low' && asked?.dir === 'review',
	'--thinking and --dir still set a model@runner',
	JSON.stringify(asked),
)

/** A stop posts no answer, so waiting must end on the thread's status alone. */
laptop.kill()
check(
	await until(
		async () => !(await api('GET', '/api/runners')).json.find((r) => r.name === 'laptop').online,
	),
	'laptop goes offline',
)
const stopped = await createThread('stop a CLI delivery')
const pending = cli(
	'send',
	'--thread',
	String(stopped),
	'--to',
	'echo/echo@laptop',
	'wait for stop',
).then(
	(output) => ({ output }),
	(error) => ({ error: error.message }),
)
check(
	await until(async () => (await view(stopped)).status === 'offline'),
	'CLI waits for the offline runner',
)
const unreached = await promisify(execFile)(
	process.execPath,
	['bin.js', '--server', 'http://127.0.0.1:9', 'thread', 'ls'],
	{ cwd: repo, timeout: 8000 },
).catch((error) => error)
check(
	unreached.code === 4,
	'every command exits 4 when the house cannot be reached',
	JSON.stringify(unreached.stderr),
)
// `arbe thread stop <n>`: that thread, never the house, said in one line
const scratch = path.dirname(configDir)
const plainStop = await promisify(execFile)(
	process.execPath,
	['bin.js', 'thread', 'stop', String(stopped)],
	{
		cwd: repo,
		timeout: 8000,
		env: {
			...process.env,
			ARBE_SERVER: base,
			XDG_CONFIG_HOME: scratch,
			XDG_DATA_HOME: scratch,
			DB_PATH: db,
		},
	},
).catch((error) => error)
check(
	!plainStop.code &&
		plainStop.stdout === `thread ${stopped} stopped\n` &&
		(await api('GET', '/api/server').catch(() => null)) !== null,
	'arbe thread stop <thread> stops that thread, says so, and leaves the house running',
	JSON.stringify([plainStop.code, plainStop.stdout, plainStop.stderr]),
)
// `arbe stop` is the house's: given a thread, it fails and points at `arbe thread stop`, never stops the house
const bareStop = await promisify(execFile)(process.execPath, ['bin.js', 'stop', String(stopped)], {
	cwd: repo,
	timeout: 8000,
	env: {
		...process.env,
		ARBE_SERVER: base,
		XDG_CONFIG_HOME: scratch,
		XDG_DATA_HOME: scratch,
		DB_PATH: db,
	},
}).catch((error) => error)
check(
	bareStop.code === 1 &&
		bareStop.stderr.includes(`arbe thread stop ${stopped}`) &&
		(await api('GET', '/api/server').catch(() => null)) !== null,
	'arbe stop <thread> fails, names arbe thread stop, and leaves the house running',
	JSON.stringify([bareStop.code, bareStop.stdout, bareStop.stderr]),
)
const result = await pending
check(
	!('error' in result),
	'stopping a delivery ends the CLI wait without an answer',
	JSON.stringify(result),
)
check(
	(await view(stopped)).entries.map((entry) => entry.data.body).join() === 'wait for stop,stopped',
	'a stopped delivery posts no answer, only who stopped it',
	JSON.stringify((await view(stopped)).entries.map((entry) => entry.data.body)),
)
done()
