/** The CLI starts a thread or sends to one, prints its link, then its answers as they land */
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
const address = 'https://house.tail1.ts.net'
writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ address }))
await server({ MODULES: '-auto-title,-insights' })
mkdirSync(`${dir}/review`)
/** `arbe thread new` from a folder, as typed in a shell there; `arbe new` is the same command */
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
const boxOnly = await output('new', '--to', 'try:high', '--json', 'in the box?').catch(
	(error) => error,
)
check(
	boxOnly.code === 3 &&
		!boxOnly.stdout &&
		boxOnly.stderr.includes('echo/try:high@boxed') &&
		(await api('GET', '/api/threads')).json.length === 0,
	'even a sole match in a box needs an explicit choice',
	boxOnly.stderr,
)
boxed.kill()

const receipt = JSON.parse(await cli('new', '--json', '--to', 'nobody', 'note'))
check(
	receipt.link === `${address}/?thread=${receipt.thread}`,
	'new prints the house address without a key, while still talking to the local server',
)

/** A thread's number from the link a command printed first */
const linked = (stdout) => /^https?:\/\/\S+\/\?thread=(\d+)\n/.exec(stdout)?.[1]

const deskHome = path.join(dir, '..', 'desk-pi')
mkdirSync(deskHome)
writeFileSync(
	path.join(deskHome, 'settings.json'),
	JSON.stringify({ defaultProvider: 'echo', defaultModel: 'try', defaultThinkingLevel: 'high' }),
)
const deskOptions = { env: { PI_CODING_AGENT_DIR: deskHome } }
const disconnectDesk = async (desk) => {
	desk.kill()
	await until(
		async () => !(await api('GET', '/api/runners')).json.find((row) => row.name === 'desk').online,
	)
}
await disconnectDesk(await runner('desk', deskOptions))
const cold = await output('new', '--no-wait', 'hello').catch((error) => error)
check(
	!cold.stdout && cold.stderr.includes('offline'),
	'new refuses a default the offline runner has never run',
	JSON.stringify(cold),
)
const desk = await runner('desk', deskOptions)
await cli('new', 'think now')
const short = await launch(`${dir}/review`, '--to', 'ry:high', 'think here')
const shortId = linked(short.stdout)
const picked = shortId && (await view(shortId)).agents[0]?.to
check(
	picked?.model === 'echo/try' &&
		picked.thinking === 'high' &&
		picked.runner === 'desk' &&
		picked.dir === 'review',
	'a short model name keeps the thinking level and the local folder',
	JSON.stringify([picked, short.stderr]),
)
await disconnectDesk(desk)
const unseen = await output('new', '--no-wait', '--to', 'echo/echo@desk', 'hello').catch(
	(error) => error,
)
check(
	!unseen.stdout && unseen.stderr.includes('offline'),
	'new refuses an explicit model the offline runner has never run',
	JSON.stringify(unseen),
)
const queued = await output('new', '--no-wait', 'think later').catch((error) => error)
const later = linked(queued.stdout)
const waiting = later && (await view(later))
check(
	queued.stderr.includes('once desk is online') &&
		waiting?.status === 'offline' &&
		waiting.agents[0].to.model === 'echo/try' &&
		waiting.agents[0].to.thinking === 'high',
	'new waits for the only local runner on its known default model and thinking level',
	JSON.stringify([queued, waiting?.agents]),
)
await runner('desk')
check(
	later && (await cli('wait', later)).includes('Thought about it.'),
	'the answer arrives when the runner returns',
)
const laptop = await runner('laptop')

const countBefore = (await api('GET', '/api/threads')).json.length
const ambiguous = await output('new', '--to', 'try:high', 'which one?').catch((error) => error)
check(
	ambiguous.code === 3 &&
		!ambiguous.stdout &&
		ambiguous.stderr.includes('echo/try:high@desk') &&
		ambiguous.stderr.includes('echo/try:high@laptop') &&
		(await api('GET', '/api/threads')).json.length === countBefore,
	'a script sees both runner choices without starting a thread',
	ambiguous.stderr,
)
await api('POST', '/api/bots', { name: 'try', to: 'echo/echo@laptop' })
const bot = await output('new', '--to', 'try', '--json', 'ask the bot').catch((error) => error)
check(
	bot.stdout && (await view(JSON.parse(bot.stdout).thread)).agents[0]?.to?.name === 'try',
	'a bot by name wins over a model of the same name',
	bot.stderr,
)
const { stdout: first, stderr: chatter } = await output('new', '--to', 'echo/echo@laptop', 'hello')
const id = linked(first)
check(
	id && first.includes('echo:off@laptop') && first.includes('echo@laptop heard: hello'),
	"new prints the thread's link first, then the answer",
	first,
)
check(
	chatter.includes('@laptop in ') && (await view(id)).agents[0]?.to?.dir === repo,
	'a runner on this machine works in the folder new ran in, and stderr says so',
	JSON.stringify([chatter, (await view(id)).agents[0]?.to]),
)
const threadsBefore = (await api('GET', '/api/threads')).json.length
const unaddressed = await output('send', 'fix the login bug').catch((error) => error)
const unknown = await output('send', '--thread', id, 'hi').catch((error) => error)
check(
	unaddressed.code === 1 &&
		/arbe new MESSAGE/.test(unaddressed.stderr) &&
		unknown.code === 1 &&
		/--thread/.test(unknown.stderr) &&
		(await api('GET', '/api/threads')).json.length === threadsBefore,
	'send without a thread suggests arbe new and starts nothing',
	JSON.stringify([unaddressed.stderr, unknown.stderr]),
)
const gone = await output('send', '999999', 'hello?').catch((error) => error)
check(
	gone.code === 3 && /arbe new MESSAGE/.test(gone.stderr),
	'send to a missing thread exits 3 and suggests arbe new',
	gone.stderr,
)

const piHome = path.join(dir, '..', 'porch-pi')
mkdirSync(piHome)
writeFileSync(
	path.join(piHome, 'settings.json'),
	JSON.stringify({ defaultProvider: 'echo', defaultModel: 'echo/echo' }),
)
await runner('porch', { dir: `${dir}/review`, env: { PI_CODING_AGENT_DIR: piHome } })
const launched = await launch(`${dir}/review`, 'look', 'around')
const started = linked(launched.stdout)
check(
	started &&
		launched.stdout.includes('heard: look around') &&
		launched.stderr.includes('@porch in '),
	"thread new prints the new thread's link and its answer, and whom it asked where",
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

const captured = await output('new', '--to', 'nobody', '--no-wait', 'captured by a script')
check(
	captured.stdout === `${address}/?thread=${linked(captured.stdout)}\n` && !captured.stderr,
	"new --no-wait leaves only the new thread's link on stdout for scripts",
	JSON.stringify(captured),
)

const silent = await output('send', String(await createThread('quiet')), 'no one named')
check(
	linked(silent.stdout) && /nobody/i.test(silent.stderr),
	'a send with no --to that asks nobody says so',
	JSON.stringify(silent),
)

const before404 = (await api('GET', '/api/threads')).json.length
const missing = await output('new', '--to', 'echo/echo@attic', 'anyone up there?').catch(
	(error) => error,
)
check(
	/No runner named attic/.test(missing.stderr) &&
		/laptop/.test(missing.stderr) &&
		/desk/.test(missing.stderr) &&
		!missing.stdout,
	"asking a runner that isn't there names the ones that are",
	JSON.stringify(missing),
)
check(
	(await api('GET', '/api/threads')).json.length === before404,
	'and the failed post leaves no empty thread in the list',
)

const both = await cli(
	'send',
	id,
	'--to',
	'echo/echo@laptop',
	'--to',
	'echo/echo@desk',
	'both of you',
).catch((error) => error.stderr)
check(/one agent/.test(both), 'two models in one message are refused: a thread has one agent', both)

const again = await cli('send', id, 'and again')
check(/#\d+ echo:off@laptop\n/.test(again), 'no --to asks whom the thread last asked', again)

const threads = await cli('t', 'l')
check(
	new RegExp(`^[k-z]{8}  +${id}  \\w+ +hello  echo:off@laptop$`, 'm').test(threads),
	'thread ls lists it by code and number, with its agents',
	threads,
)
check((await cli('thread')) === threads, 'arbe thread lists the same threads as t l')
const task = await api('POST', `/api/threads/${id}/schedule`, {
	in: '1h',
	instructions: 'check again',
})
check(
	(await cli('schedule', '-q')).trim() === String(task.json.id),
	'arbe schedule lists pending tasks',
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
check(
	(await cli('thread', 'read', id, '--last', '1')) === read,
	'arbe thread read takes the same flags and prints the same entries as arbe read',
)
const oneEntry = JSON.parse(
	await cli(
		'read',
		id,
		'--before',
		String(whole.at(-1).id),
		'--query',
		'AND AGAIN',
		'--last',
		'1',
		'--json',
	),
)
const oneTurn = JSON.parse(
	await cli('read', id, '--agent', 'agent', '--query', 'and again', '--last', '1', '--json'),
)
check(
	oneEntry.kind === 'arbe.message' &&
		oneEntry.id === whole.at(-2).id &&
		oneTurn.role === 'assistant' &&
		oneTurn.text.includes('and again'),
	'read can search entries before one or search an agent’s work',
)
const before = (await view(id)).entries.at(-1).id
await cli('send', id, '--to', 'echo/echo@laptop', '--no-wait', 'later please')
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
await cli('send', String(busy), '--to', 'echo/echo@laptop', 'the old ask')
for (let k = 0; k < 210; k++) await sendEntry(busy, `note ${k}`, null)
const page = await cli('read', String(busy), '--query', '9', '--last', '5')
const previous = page.split('\n')[0].split('arbe read ')[1]?.split(' ')
const older = previous?.includes(base) && (await cli('read', ...previous))
check(
	older && older.match(/note \d+/g)?.join() === 'note 191,note 192,note 193,note 194,note 195',
	'read offers the previous page of the same search on the same server',
	page,
)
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
const asAgent = await promisify(execFile)(
	process.execPath,
	['cli/cli.js', '--server', base, 'new', '--to', 'echo/echo@laptop', 'from an agent shell'],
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
const fromShell = (await view(linked(asAgent))).entries?.[0]?.data
check(
	fromShell?.author === owner && fromShell.body === 'from an agent shell',
	"the CLI writes as whoever the server takes it for: on the server's machine, the owner, even from an agent's shell",
	asAgent,
)

const named = await cli('new', '--to', 'reviewer=echo/echo@desk', 'review this').catch(
	(error) => error.stderr,
)
check(
	/only bots have names/.test(named),
	"--to can't name a thread's agent: only bots have names",
	named,
)
const reply = await cli('send', id, '--to', id, 'by number')
check(
	/#\d+ echo:off@laptop\n/.test(reply),
	"--to with the thread's number reaches its agent",
	reply,
)
const nobody = await cli('send', id, '--to', 'nobody', 'just a note')
check(
	nobody === `${address}/?thread=${id}\n`,
	'--to nobody prints the link and posts without waiting for an answer',
	nobody,
)

const options = await cli(
	'new',
	'--to',
	'echo/try@desk',
	'--thinking',
	'low',
	'--dir',
	'review',
	'with options',
)
const optionsId = linked(options)
const asked = optionsId && (await view(optionsId)).agents[0]?.to
check(
	asked?.thinking === 'low' && asked?.dir === 'review',
	'--thinking and --dir still set a model@runner',
	JSON.stringify(asked),
)
await cli('send', optionsId, '--to', 'porch', '--thinking', 'high', '--no-wait', 'harder')
const dirless = await output('send', optionsId, '--dir', 'review', 'elsewhere').catch(
	(error) => error,
)
check(
	(await until(async () => (await view(optionsId)).agents[0]?.to?.runner === 'porch')) &&
		dirless.code === 1 &&
		/--dir/.test(dirless.stderr),
	"send takes --thinking with a runner's name, not only a model@runner, and takes no --dir",
	JSON.stringify([(await view(optionsId)).agents[0]?.to, dirless.stderr]),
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
const pending = cli('send', String(stopped), '--to', 'echo/echo@laptop', 'wait for stop').then(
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
// `arbe server stop` is the house's: given a thread, it fails and points at `arbe thread stop`, never stops the house
const serverStop = await promisify(execFile)(
	process.execPath,
	['bin.js', 'server', 'stop', String(stopped)],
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
	serverStop.code === 1 &&
		serverStop.stderr.includes(`arbe thread stop ${stopped}`) &&
		(await api('GET', '/api/server').catch(() => null)) !== null,
	'arbe server stop <thread> fails, names arbe thread stop, and leaves the house running',
	JSON.stringify([serverStop.code, serverStop.stdout, serverStop.stderr]),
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
const conflict = await output('invite', 'sue', '--qr', '--json').catch((error) => error)
check(
	conflict.code === 1 && !conflict.stdout && !(await cli('invite', 'ls', '-q')).includes('sue'),
	'asking for both a QR code and JSON makes no invite',
)
const invited = JSON.parse(await cli('invite', 'sam', '--json'))
const connection = JSON.parse(await cli('runner', 'key', 'tablet', '--json'))
check(
	invited.name === 'sam' &&
		invited.link.endsWith('#key=' + invited.key) &&
		connection.name === 'tablet' &&
		connection.arbe.includes(connection.key),
	'a script gets the invite link and runner key without parsing instructions',
)
const unsupported = await output('invite', 'rm', 'sam', '--json').catch((error) => error)
check(
	unsupported.code === 1 && (await cli('invite', 'ls', '-q')).includes('sam'),
	'an action with no data refuses --json before changing anything',
)
const folder = path.join(dir, 'backup')
const backup = JSON.parse(await cli('backup', folder, '--json'))
check(
	backup.folder === folder &&
		backup.files.some((one) => one.file === path.join(folder, 'arbe.sqlite') && one.bytes > 0),
	'a script can check the files in a backup',
)
// A thread's upkeep from the terminal: rename, fork at a message, archive, and finding what was said
const kept = JSON.parse(await cli('new', '--to', 'nobody', '--json', 'the gruyere moon'))
await cli('thread', 'rename', String(kept.thread), 'Cheese', 'moon')
const forked = JSON.parse(
	await cli('thread', 'fork', kept.address, '--title', 'Other moon', '--json'),
)
const forkView = await view(forked.thread)
check(
	forked.from === kept.thread &&
		forked.at === kept.message &&
		forkView.title === 'Other moon' &&
		forkView.entries.some((entry) => entry.data.body === 'the gruyere moon') &&
		(await view(kept.thread)).title === 'Cheese moon',
	'arbe thread rename retitles a thread and arbe thread fork MESSAGE starts a new one from there',
	JSON.stringify([forked, forkView.title]),
)
const found = (await cli('search', 'gruyere', '-q')).trim().split('\n')
check(
	found.includes(kept.address),
	'arbe search finds a message in any thread by its address',
	JSON.stringify(found),
)
const archived = JSON.parse(await cli('thread', 'archive', String(kept.thread), '--json'))
const listed = (await cli('thread', 'ls', '-q')).trim().split('\n')
check(
	archived.archived === true &&
		!listed.includes(String(kept.thread)) &&
		listed.includes(String(forked.thread)),
	'arbe thread archive takes a thread off the list and leaves its fork',
	JSON.stringify([archived, listed]),
)
await cli('thread', 'unarchive', String(kept.thread))
check(
	(await cli('thread', 'ls', '-q')).trim().split('\n').includes(String(kept.thread)),
	'arbe thread unarchive brings it back',
)
// `arbe insights` goes to the running house, not to the houses on this machine; here its module is off
const insights = await output('insights', 'select 1 as one').catch((error) => error)
check(
	insights.code === 1 && /insights module is off/.test(insights.stderr),
	'arbe insights asks the running house, which says when its module is off',
	JSON.stringify([insights.stdout, insights.stderr]),
)
done()
