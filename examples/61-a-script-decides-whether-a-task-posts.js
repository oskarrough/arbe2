/**
 * MODULES=+script, as by default: a scheduled task's script runs before each automatic run, as the agent the run asks,
 * with its tools and no model. Quiet, the run posts nothing and is kept as quiet; `post` posts, with what it found beside
 * the instructions; `keep` carries its state to the script's next run, across a restart; `done` ends the task; it can't
 * schedule. A script that fails three times running pauses its task and tells its agent why and how to resume. Run now
 * runs the script and posts whatever it found, even nothing.
 *
 * post, done and keep are Code Mode globals that pi-durable marks internal: this example is what tells an upgrade that
 * broke them.
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	api,
	base,
	check,
	createThread,
	dir,
	done,
	hookPort,
	kill,
	sendEntry,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

const env = { MODULES: '+script,+hooks' }
let srv = await server(env)
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((m) => m.role !== 'system')
	return say(`got: ${text(last)}`)
})
const id = await createThread('builds')
await sendEntry(id, 'hello', 'echo/echo@laptop')
await answered(id)

const invite = (await api('POST', '/api/invites', { name: 'sam' })).json
writeFileSync(path.join(dir, 'key'), invite.key)
const SCRIPT = String.raw`
const n = (input.state ?? 0) + 1
keep(n)
let refused = ''
try {
	await tools.schedule({ instructions: 'again', in: '5m' })
} catch (error) {
	refused = error.message
}
console.log('run', n, 'after', input.runs, refused)
if (n === 2 && input.runs === 1) {
	const url = '${base}/api/server'
	const key = (await tools.read({ path: 'key' })).trim()
	const response = await fetch(url, { headers: { Authorization: 'Bearer ' + key } })
	if (response.ok && (await response.json()).me === '~sam')
		post('build ' + (await tools.bash({ command: 'cat build' })).output.trim())
}
if (n === 3) done()
`
const made = await api('POST', '/api/schedule', {
	instructions: 'look at the build',
	thread: id,
	on: 'hook',
	count: 5,
	script: SCRIPT,
})
const task = made.json.id
const listed = async (one = task) =>
	(await api('GET', '/api/schedule')).json.find((each) => each.id === one)
const runs = async (one = task) => (await listed(one))?.runs ?? []
const posts = async () => (await view(id)).entries.filter((entry) => entry.data.scheduledTask)
check(
	made.status === 201 && (await until(listed))?.script === SCRIPT.trim(),
	'a person sets a task with a script, and the list shows it',
	JSON.stringify(made.json),
)

const event = async (task, body) => {
	const { json } = await api('GET', `/api/threads/${id}/hooks?task=${task}`)
	const response = await fetch(`http://127.0.0.1:${hookPort}/hooks/${task}`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${json.secret}` },
		body,
	})
	if (!response.ok) throw new Error(await response.text())
}

await event(task, 'first build')
const quiet = await until(async () => (await runs()).at(-1)?.quiet && (await runs()).at(-1))
check(
	quiet.quiet === 1 &&
		quiet.output.includes('run 1 after 0') &&
		quiet.output.includes("A script can't schedule tasks") &&
		(await posts()).length === 0,
	"quiet, the script posts nothing and its run keeps what it printed; it can't schedule",
	JSON.stringify(quiet),
)

writeFileSync(path.join(dir, 'build'), 'red')
await api('POST', '/api/schedule', { run: task })
const posted = await until(async () => (await posts()).find((entry) => entry.data.found))
const manual = await until(async () => {
	const task = await listed()
	return task?.ran === 2 && task
})
const read = await until(async () =>
	(await view(id)).entries.find(
		(entry) => entry.data.answer && entry.data.body.includes('<script-found>'),
	),
)
check(
	posted.data.body === 'look at the build' &&
		posted.data.found === 'build red' &&
		read.data.body.includes('build red') &&
		manual.runs.at(-1)?.entry === posted.id,
	'Run now runs the script and posts with what it found beside the instructions, as one run',
	JSON.stringify({ posted, read: read?.data.body, run: manual.runs.at(-1) }),
)
await answered(id, 1)

await kill(srv, 'SIGKILL')
srv = await server(env)
await until(listed)
await event(task, 'third build')
const ended = await until(async () =>
	(await api('GET', `/api/threads/${id}/steps?all`)).json.find(
		(step) => step.task === task && step.kind === 'ended',
	),
)
check(
	(await posts()).length === 1 && ended.why === 'its script said done',
	'what it kept survives a restart, and done ends the task',
	JSON.stringify(ended),
)

const failing = (
	await api('POST', '/api/schedule', {
		instructions: 'watch the build server',
		thread: id,
		on: 'hook',
		script: "throw new Error('no build server')",
	})
).json.id
for (let tries = 1; tries <= 3; tries++) {
	await event(failing, `failed build ${tries}`)
	await until(async () => (await runs(failing)).length === tries)
}
const stopped = await until(async () => (await listed(failing))?.paused && (await listed(failing)))
check(
	stopped.runs.every((run) => run.failed?.includes('no build server')) &&
		stopped.note.includes('its script failed 3 times') &&
		(await posts()).length === 1,
	'a script that fails three times running pauses its task, saying why',
	JSON.stringify(stopped),
)

const notice = await until(async () =>
	(await view(id)).entries.find(({ data }) => data.answer && data.body.includes('no build server')),
)
check(
	stopped.pausedByFailure &&
		notice?.data.body.includes(String(failing)) &&
		notice.data.body.includes(stopped.instructions) &&
		/resume/i.test(notice.data.body) &&
		(await view(id)).entries.filter(
			({ data }) => !data.answer && data.found?.includes('no build server'),
		).length === 1,
	'one message tells the agent which task paused, the last error and how to resume it',
	notice?.data.body,
)
await api('POST', '/api/schedule', { resume: failing })
const resumed = await until(async () => {
	const task = await listed(failing)
	return task && !task.paused && task
})
check(resumed && !resumed.pausedByFailure && !resumed.note, 'resuming clears the failure pause')

// Two fresh failures after resume, then the third script run runs past the task's end time.
for (let tries = 1; tries <= 2; tries++) {
	await event(failing, `after resume ${tries}`)
	await until(async () => (await runs(failing)).length === 3 + tries)
}
await api('POST', '/api/schedule', {
	edit: failing,
	on: 'hook',
	until: '3s',
	script: `await tools.bash({ command: 'sleep 3' }); throw new Error('deadline passed')`,
})
await until(async () => (await listed(failing))?.schedule.until)
await event(failing, 'last run')
const trail = await until(async () => {
	const steps = (await api('GET', `/api/threads/${id}/steps?all`)).json.filter(
		(step) => step.task === failing,
	)
	return steps.some((step) => step.kind === 'ended') && steps
})
check(
	trail?.some((step) => step.kind === 'script-ran' && step.failed === 'deadline passed') &&
		trail.filter((step) => step.kind === 'task-paused').length === 1 &&
		!(await view(id)).entries.some(({ data }) => data.found === 'deadline passed'),
	"a task that expires during its script's third failure ends without another pause notice",
)

const refused = await api('POST', '/api/schedule', {
	instructions: 'x',
	to: { runner: 'laptop', model: 'echo/echo' },
	every: '1h',
	script: 'post("hi")',
})
check(
	refused.status === 400 && /no agent to run a script as/.test(refused.json.error),
	'a task that starts a new thread each run has no agent to run a script as, so no script',
	JSON.stringify(refused.json),
)
done()
