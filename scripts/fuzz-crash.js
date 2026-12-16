/** `pnpm fuzz --crash [--seed n] [--kills 100]`: holds arbe to "a restart or a crash loses nothing".
 * Keeps a scratch house busy while killing the server with SIGKILL at random moments and restarting on the same store.
 * Checks safety invariants after every restart and liveness every 20 kills (and at the end).
 * Store, log and runner folder stay in .work/fuzz/crash-<time>/. Exits 0 on pass, 1 on violation. */
import { spawn } from 'node:child_process'
import { mkdirSync, openSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'

const repo = path.resolve(import.meta.dirname, '..')
const { values: flags } = parseArgs({
	options: { crash: { type: 'boolean' }, seed: { type: 'string' }, kills: { type: 'string' } },
})
const whole = (name, raw, fallback) => {
	if (raw === undefined) return fallback
	const value = Number(raw)
	if (!Number.isInteger(value) || value < 0) throw new Error(`--${name} takes a whole number`)
	return value
}
const seed = whole('seed', flags.seed, Math.floor(Math.random() * 2 ** 31))
const kills = whole('kills', flags.kills, 100)
const settleEvery = 20

const folder = path.join(
	repo,
	'.work/fuzz',
	`crash-${new Date().toISOString().replace(/[:.]/g, '-')}`,
)
const dir = path.join(folder, 'folder')
const home = path.join(folder, 'home')
mkdirSync(dir, { recursive: true })
mkdirSync(home, { recursive: true })

/** mulberry32 PRNG: same seed replays the same move sequence. */
let state = seed >>> 0
const random = () => {
	state = (state + 0x6d2b79f5) >>> 0
	let t = Math.imul(state ^ (state >>> 15), state | 1)
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (list) => list[Math.floor(random() * list.length)]

const env = { ...process.env }
for (const name of Object.keys(env))
	if (
		/_API_KEY$|_TOKEN(_FILE)?$|^(ANTHROPIC|AWS|AZURE|GOOGLE|GCLOUD)_/.test(name) ||
		['MODULES', 'SERVE_PORT', 'ARBE_SERVER', 'ARBE_KEY', 'ARBE_LENT', 'DIRECTOR_MODEL'].includes(
			name,
		)
	)
		delete env[name]

const port = 10000 + Math.floor(Math.random() * 20000)
const base = `http://127.0.0.1:${port}`
const children = new Set()
process.on('exit', () => {
	for (const child of children)
		try {
			process.kill(-child.pid, 'SIGKILL')
		} catch {}
})
process.on('SIGINT', () => process.exit(130))

const log = openSync(path.join(folder, 'output'), 'a')
const launch = (file, args, extra) => {
	const child = spawn(process.execPath, [path.join(repo, file), ...args], {
		cwd: folder,
		detached: true,
		stdio: ['ignore', log, log],
		env: {
			...env,
			PORT: String(port),
			HOST: '127.0.0.1',
			DB_PATH: path.join(folder, 'store.sqlite'),
			XDG_CONFIG_HOME: folder,
			MODULES: '+bots,+director,+schedule,+script',
			DIRECTOR_MODEL: 'echo/try@bot',
			...extra,
		},
	})
	children.add(child)
	child.on('exit', () => children.delete(child))
	return child
}

async function api(method, route, body) {
	const response = await fetch(base + route, {
		method,
		headers: { 'content-type': 'application/json' },
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(10_000),
	})
	const json = await response.json()
	if (response.status >= 400)
		throw Object.assign(new Error(JSON.stringify(json)), { status: response.status })
	return json
}

class Violation extends Error {}
const check = (ok, when, what) => {
	if (!ok) throw new Violation(`${when}: ${what}`)
}
const isBusy = (view) => view.row.busy || view.row.status === 'working'

let server
let boots = 0
async function up() {
	server = launch('server/server.js', ['--no-runner'])
	boots++
	const end = Date.now() + 20_000
	while (Date.now() < end && server.exitCode === null && server.signalCode === null) {
		if (await api('GET', '/api/server').catch(() => null)) return
		await sleep(25)
	}
	throw new Violation(`the server didn't come back after kill ${boots - 1}`)
}
const down = () =>
	server.exitCode !== null || server.signalCode !== null
		? Promise.resolve()
		: new Promise((resolve) => (server.once('exit', resolve), process.kill(server.pid, 'SIGKILL')))

// ── State tracked against the house ────────────────────────────────────────

let n = 0
const pending = new Map()
const sent = new Map()
const made = new Map()
const tasks = new Map()
const scripted = new Map()
const drafts = new Map()
const seen = new Map()
const forks = new Map()
let owner, A, G

const send = (key, job) =>
	api(job.method, job.route, job.body).then(
		(json) => {
			if (pending.get(key) !== job) return
			pending.delete(key)
			job.then?.(json)
		},
		() => {},
	)
const keyed = (key, method, route, body, then) => {
	const job = { method, route, body, then }
	pending.set(key, job)
	return send(key, job)
}
const say = (thread, body, to) => {
	const key = `k${++n}`
	sent.set(body, { thread, acked: false })
	return keyed(key, 'POST', `/api/threads/${thread}/entries`, { body, to, key }, () => {
		sent.get(body).acked = true
	})
}
const schedule = (prefix, map, minMs, spanMs, extra) => {
	const key = `${prefix}${++n}`
	const due = Date.now() + minMs + Math.floor(random() * spanMs)
	map.set(key, { due })
	return keyed(
		key,
		'POST',
		'/api/schedule',
		{
			thread: A,
			instructions: `${prefix === 'c' ? 'scripted' : 'task'} m${n}`,
			at: due,
			key,
			...extra,
		},
		(json) => (map.get(key).id = json.id),
	)
}
const newThread = () => {
	const title = `new m${++n}`
	made.set(title, { acked: false })
	sent.set(title, { thread: undefined, acked: false })
	return keyed(
		`n${n}`,
		'POST',
		'/api/threads',
		{ title, key: `n${n}`, body: title, to: 'echo/try@bot' },
		() => {
			made.get(title).acked = true
			sent.get(title).acked = true
		},
	)
}
const forkA = () => {
	const ids = [...(seen.get(A)?.keys() ?? [])]
	if (!ids.length) return
	const at = pick(ids)
	return api('POST', `/api/threads/${A}/fork`, { at }).then(
		(json) => forks.set(json.id, at),
		() => {},
	)
}
function type(thread) {
	let draft = drafts.get(thread)
	if (draft?.busy) return
	if (!draft || draft.sending) {
		draft = { key: `d${++n}`, text: '', could: draft?.could ?? new Set(['null']) }
		drafts.set(thread, draft)
	}
	const text = `${draft.text}${draft.text ? ' ' : ''}w${++n}`
	draft.text = text
	draft.could.add(`${draft.key}:${text}`)
	draft.busy = true
	return api('POST', `/api/threads/${thread}/draft`, { key: draft.key, text, page: 'fuzz' }).then(
		() => {
			if (drafts.get(thread) === draft) draft.could = new Set([`${draft.key}:${text}`])
			draft.busy = false
		},
		() => (draft.busy = false),
	)
}
function sendDraft(thread) {
	const draft = drafts.get(thread)
	if (!draft || draft.sending || draft.busy || !draft.text) return
	draft.sending = true
	draft.could.add('null')
	const body = draft.text
	sent.set(body, { thread, acked: false })
	return keyed(
		draft.key,
		'POST',
		`/api/threads/${thread}/entries`,
		{ body, to: thread === A ? 'echo/try@bot' : 'bot1', key: draft.key },
		() => {
			sent.get(body).acked = true
			if (drafts.get(thread) === draft) draft.could = new Set(['null'])
		},
	)
}

/** @type {[number, () => unknown][]} */
const moves = [
	[5, () => say(A, `m${++n}`, 'echo/try@bot')],
	[1, () => say(A, `slow m${++n}`, 'echo/try@bot')],
	[2, () => say(A, `send m${++n}`, 'echo/try@bot')],
	[1, () => say(A, `think m${++n}`, 'echo/try@bot')],
	[2, () => say(A, `schedule 2s remind m${++n}`, 'echo/try@bot')],
	[3, () => say(G, `m${++n}`, pick(['bot1', 'bot2']))],
	[2, () => schedule('t', tasks, 1000, 3000)],
	[
		1,
		() =>
			schedule('c', scripted, 500, 2000, {
				script: String.raw`const r = await tools.bash({ command: 'sleep 0.3; echo ok' }); post('found ' + r.output.trim())`,
			}),
	],
	[1, newThread],
	[6, () => type(pick([A, G]))],
	[2, () => sendDraft(pick([A, G]))],
	[1, forkA],
	[2, () => forks.size && say(pick([...forks.keys()]), `m${++n}`, 'echo/try@bot')],
]
const totalWeight = moves.reduce((sum, [w]) => sum + w, 0)
function move() {
	let r = random() * totalWeight
	for (const [w, act] of moves) if ((r -= w) < 0) return act()
}

// ── Invariant checks ────────────────────────────────────────────────────────

async function views() {
	const list = (await api('GET', '/api/threads?all')).filter((row) => !row.archived)
	return new Map(
		await Promise.all(
			list.map(async (row) => [
				row.id,
				{ row, ...(await api('GET', `/api/threads/${row.id}?last=100000`)) },
			]),
		),
	)
}

async function safe(when, preloaded) {
	const all = preloaded ?? (await views())
	for (const [thread, bodies] of seen) {
		const view = all.get(thread)
		check(view, when, `thread ${thread} is gone`)
		const now = new Map(view.entries.map((entry) => [entry.id, entry.data.body]))
		for (const [id, body] of bodies)
			check(
				now.get(id) === body,
				when,
				`thread ${thread} lost message ${id} "${body.slice(0, 60)}"${now.has(id) ? `, now "${now.get(id).slice(0, 60)}"` : ''}`,
			)
	}

	const answered = new Map()
	const failed = new Set()
	const copied = new Map()
	const fired = new Map()
	const reminders = new Map()
	const firstCounts = new Map()
	const firstViews = new Map()

	for (const [thread, view] of all) {
		const bodies = new Set()
		const seenHere = seen.get(thread) ?? new Map()
		seen.set(thread, seenHere)

		const firstBody = view.entries[0]?.data.body
		firstCounts.set(firstBody, (firstCounts.get(firstBody) ?? 0) + 1)
		firstViews.set(firstBody, view)

		for (const entry of view.entries) {
			const { data } = entry
			seenHere.set(entry.id, data.body)

			if (data.author === owner && !data.scheduledTask && !data.stopped) {
				check(!bodies.has(data.body), when, `thread ${thread} has "${data.body}" twice`)
				bodies.add(data.body)
			}
			if (data.error) for (const id of data.re ?? []) failed.add(`${data.from ?? thread}/${id}`)
			if (data.answer) {
				for (const id of data.re ?? []) {
					const key = `${data.from ?? thread}/${id}`
					check(
						!answered.has(key),
						when,
						`thread ${thread}: message ${id} answered twice, by ${answered.get(key)} and ${entry.id}`,
					)
					answered.set(key, entry.id)
				}
				const copyKey = `${thread}/${data.answer.conversation}/${data.answer.entry}`
				check(
					!copied.has(copyKey),
					when,
					`thread ${thread}: one answer posted twice, as ${copied.get(copyKey)} and ${entry.id}`,
				)
				copied.set(copyKey, entry.id)
			}
			if (data.scheduledTask) {
				const taskKey = String(data.scheduledTask)
				check(
					!fired.has(taskKey) || fired.get(taskKey).endsWith(`/${entry.id}`),
					when,
					`task ${taskKey} ran twice, posting ${fired.get(taskKey)} and ${thread}/${entry.id}`,
				)
				fired.set(taskKey, `${thread}/${entry.id}`)
				if (/^remind m\d+$/.test(data.body)) {
					check(
						!reminders.has(data.body) || reminders.get(data.body) === entry.id,
						when,
						`the agent's task "${data.body}" ran twice`,
					)
					reminders.set(data.body, entry.id)
				}
			}
		}
		for (const [body, { thread: at, acked }] of sent)
			check(
				at !== thread || !acked || bodies.has(body),
				when,
				`thread ${thread} lost "${body}", which was accepted`,
			)
	}

	for (const [title, { acked }] of made) {
		check((firstCounts.get(title) ?? 0) <= 1, when, `"${title}" was made twice`)
		check(!acked || firstCounts.get(title), when, `"${title}" was accepted, and is gone`)
		const view = firstViews.get(title)
		if (view) sent.get(title).thread = view.row.id
	}

	await Promise.all(
		[...drafts].map(async ([thread, draft]) => {
			const { draft: now } = await api('GET', `/api/threads/${thread}/draft`)
			const held = now?.text ? `${now.key}:${now.text}` : 'null'
			check(
				draft.could.has(held),
				when,
				`thread ${thread}'s draft is ${held}, expected one of ${[...draft.could].join(' | ')}`,
			)
		}),
	)

	const sourceEntries = all.get(A).entries
	for (const [forkId, at] of forks) {
		const view = all.get(forkId)
		check(view, when, `fork ${forkId} is gone`)
		const source = sourceEntries.filter((e) => e.id <= at).map((e) => e.data.body)
		const copy = view.entries.slice(0, source.length).map((e) => e.data.body)
		check(
			copy.length === source.length && copy.every((body, i) => body === source[i]),
			when,
			`fork ${forkId} of ${A} at ${at} doesn't start with its messages`,
		)
	}
	return { all, answered, failed, fired }
}

async function settle(when) {
	await Promise.all([...pending].map(([key, job]) => send(key, job)))
	check(!pending.size, when, `${[...pending.keys()].join(', ')} never got through`)

	let all
	let live = new Set()
	let newest = 0
	let moved = Date.now()
	while (Date.now() - moved < 30_000) {
		const [fetched, scheduled] = await Promise.all([views(), api('GET', '/api/schedule')])
		all = fetched
		live = new Set(scheduled.map((task) => task.id))
		const due =
			[...tasks.values(), ...scripted.values()].some((t) => t.due > Date.now() - 1000) ||
			[...scripted.values()].some((t) => live.has(t.id))
		if (![...all.values()].some(isBusy) && !due) break
		const latest = Math.max(...[...all.values()].map((v) => v.entries.at(-1)?.id ?? 0))
		if (latest > newest) [newest, moved] = [latest, Date.now()]
		await sleep(200)
	}

	const stuck = [...all.values()].filter(isBusy)
	if (stuck.length)
		check(
			false,
			when,
			`stuck, nothing new for 30s: ${stuck.map((v) => `${v.row.id} ${v.row.status}`).join(', ')}; runners ${JSON.stringify(await api('GET', '/api/runners'))}`,
		)

	const { answered, failed, fired } = await safe(when, all)
	for (const [thread, view] of all) {
		const copied = forks.get(thread) ?? 0
		for (const entry of view.entries) {
			const { data } = entry
			if (!data.to?.length || data.answer || data.error || entry.id <= copied) continue
			if (data.from && !data.re && data.from !== view.row.parent) continue
			check(
				answered.has(`${thread}/${entry.id}`) || failed.has(`${thread}/${entry.id}`),
				when,
				`thread ${thread}: message ${entry.id} "${data.body.slice(0, 40)}" was never answered`,
			)
		}
	}
	for (const [key, task] of scripted)
		check(
			!(task.due < Date.now() - 1000 && task.id !== undefined && live.has(task.id)),
			when,
			`scripted task ${task.id} (${key}), due ${Math.round((Date.now() - task.due) / 1000)}s ago, never finished`,
		)
	for (const [key, task] of tasks)
		check(
			!(task.due < Date.now() - 1000 && !fired.has(String(task.id))),
			when,
			`task ${task.id} (${key}), due ${Math.round((Date.now() - task.due) / 1000)}s ago, never ran`,
		)
}

// ── Main run ────────────────────────────────────────────────────────────────

const started = Date.now()
console.log(
	`crashing ${base} ${kills} times, seed ${seed}; store and log in ${path.relative(repo, folder)}/`,
)
let kill = 0
try {
	await up()
	owner = (await api('GET', '/api/server')).me
	const { key } = await api('POST', '/api/runners', { name: 'bot' })
	const runner = launch('runner/runner.js', ['--server', base, '--name', 'bot', '--dir', dir], {
		HOME: home,
		ARBE_KEY: key,
	})
	const deadline = Date.now() + 20_000
	while (!(await api('GET', '/api/runners')).some((r) => r.name === 'bot' && r.online)) {
		if (runner.exitCode !== null || runner.signalCode !== null)
			throw new Violation(`runner exited ${runner.exitCode ?? runner.signalCode} during setup`)
		if (Date.now() > deadline) throw new Violation('runner did not connect in 20s')
		await sleep(25)
	}
	await Promise.all(
		['bot1', 'bot2'].map((name) =>
			api('POST', '/api/bots', { name, to: 'echo/try@bot', instructions: `You are ${name}.` }),
		),
	)
	;[{ id: A }, { id: G }] = await Promise.all([
		api('POST', '/api/threads', { title: 'busy' }),
		api('POST', '/api/threads', { title: 'group' }),
	])
	await Promise.all([
		api('POST', `/api/threads/${A}/entries`, { body: 'look around', to: 'echo/try@bot' }),
		api('POST', `/api/threads/${G}/entries`, { body: 'hello both', to: 'bot1' }),
	])
	await settle('before the first kill')

	for (kill = 1; kill <= kills; kill++) {
		for (const [key, job] of pending) send(key, job)
		const moving = Array.from({ length: 1 + Math.floor(random() * 4) }, move)
		const typing = setInterval(() => random() < 0.5 && type(pick([A, G])), 150)
		await sleep(30 + Math.floor(random() * 900))
		clearInterval(typing)
		await down()
		await Promise.allSettled(moving)
		await up()
		await safe(`after kill ${kill}`)
		if (kill % settleEvery === 0 || kill === kills) await settle(`settling after kill ${kill}`)
		if (kill % 10 === 0) console.log(`${kill} kills, ${Math.round((Date.now() - started) / 1000)}s`)
	}
	console.log(`nothing broke in ${kills} kills (${Math.round((Date.now() - started) / 1000)}s)`)
	process.exit(0)
} catch (error) {
	if (!(error instanceof Violation)) throw error
	console.log(error.message)
	console.log(`seed ${seed}; replay: pnpm fuzz --crash --seed ${seed} --kills ${kill}`)
	console.log(`store and log: ${path.relative(repo, folder)}/`)
	process.exit(1)
}
