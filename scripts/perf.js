/** `pnpm perf`: measures arbe on a copy of Oskar's real store (or DB_PATH) in .work/perf/.
 * Flags: `--keep` (retain the copy for profiling), `--client` (client table only), `--solid` (separate Solid attribution replay), `--why` (top SQL per read).
 * Loaded via `--import` with ARBE_PERF_HOOK=1 in the server child to count StatementSync rows and statements over IPC. */
import { execFile, execFileSync, fork } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { backup, DatabaseSync, StatementSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { takeShellSettings } from './shell-settings.js'

/** In the server child: count rows, statements and duration per normalized SQL string. */
function hook() {
	let rows = 0
	let statements = 0
	const bySql = new Map()
	for (const method of /** @type {const} */ (['all', 'get'])) {
		const original = StatementSync.prototype[method]
		StatementSync.prototype[method] = function (...args) {
			const begun = performance.now()
			const result = original.apply(this, args)
			const read = method === 'all' ? result.length : result ? 1 : 0
			rows += read
			statements++
			const sql = this.sourceSQL.replace(/\s+/g, ' ').trim()
			const seen = bySql.get(sql) ?? { rows: 0, statements: 0, ms: 0 }
			seen.ms += performance.now() - begun
			seen.rows += read
			seen.statements++
			bySql.set(sql, seen)
			return result
		}
	}
	process.on('message', (message) => {
		if (message !== 'take') return
		process.send?.({
			rows,
			statements,
			top: [...bySql].sort((a, b) => b[1].ms - a[1].ms).slice(0, 4),
		})
		rows = statements = 0
		bySql.clear()
	})
}

async function main() {
	const why = process.argv.includes('--why')
	const clientOnly = process.argv.includes('--client')
	const solid = process.argv.includes('--solid')
	if (why && clientOnly) {
		console.error('--why needs the server probes; run without --client')
		process.exitCode = 1
		return
	}

	const runFile = promisify(execFile)
	const repo = path.resolve(import.meta.dirname, '..')
	const root = path.join(repo, '.work', 'perf')
	fs.mkdirSync(root, { recursive: true })
	const work = fs.mkdtempSync(path.join(root, 'run-'))
	if (process.argv.includes('--keep')) console.error(`Keeping benchmark files in ${work}`)
	const copy = path.join(work, 'arbe.sqlite')
	const config = path.join(work, 'config')
	const folder = path.join(work, 'folder')
	const live =
		process.env.DB_PATH ||
		path.join(
			process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
			'arbe',
			'arbe.sqlite',
		)
	const liveConfig = path.join(
		process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
		'arbe',
		'arbe.json',
	)

	// A named house would ignore the scratch DB_PATH and choose its own store and ports.
	const inherited = { ...process.env }
	takeShellSettings(inherited)
	const env = {
		...inherited,
		DB_PATH: copy,
		XDG_CONFIG_HOME: config,
		XDG_DATA_HOME: config,
		PORT: '0',
		HOST: '127.0.0.1',
		MODULES: '+inbox,+bots,+search,-web-search',
	}

	const children = new Set()
	const killChildren = () => children.forEach((child) => child.kill())
	const session = `arbe-perf-${process.pid}`
	let browserStarted = false
	const browser = async (...args) => {
		browserStarted = true
		const { stdout } = await runFile('agent-browser', ['--session', session, ...args], {
			maxBuffer: 64 << 20,
			timeout: args[0] === 'close' ? 10_000 : undefined,
		})
		return stdout.trim()
	}
	const evaluate = async (js) =>
		JSON.parse(JSON.parse(await browser('eval', `Promise.resolve(${js}).then(JSON.stringify)`)))

	process.once('exit', () => {
		killChildren()
		if (!process.argv.includes('--keep')) fs.rmSync(work, { recursive: true, force: true })
		if (!browserStarted) return
		try {
			execFileSync('agent-browser', ['--session', session, 'close'], { timeout: 10_000 })
		} catch (error) {
			console.error(`Could not close the benchmark browser: ${error.message}`)
		}
	})
	process.once('SIGINT', () => process.exit(130))
	process.once('SIGTERM', () => process.exit(143))

	async function poll(
		fn,
		{ every = 25, timeout = 120_000, label, proc = undefined, logs = undefined },
	) {
		const deadline = Date.now() + timeout
		while (true) {
			const result = await fn()
			if (result) return result
			if (proc && (proc.exitCode !== null || proc.signalCode !== null))
				throw new Error(
					`${label} exited ${proc.exitCode ?? proc.signalCode}${logs ? `:\n${logs()}` : ''}`,
				)
			if (Date.now() > deadline)
				throw new Error(`${label} timed out after ${timeout / 1000} s${logs ? `:\n${logs()}` : ''}`)
			await sleep(every)
		}
	}

	async function boot(hooked) {
		fs.rmSync(path.join(work, 'ports.json'), { force: true })
		const server = fork(path.join(repo, 'server', 'server.js'), ['--no-runner'], {
			cwd: work,
			env: hooked ? { ...env, ARBE_PERF_HOOK: '1' } : env,
			execArgv: hooked ? ['--import', import.meta.filename] : [],
			silent: true,
		})
		children.add(server)
		server.once('exit', () => children.delete(server))
		let output = ''
		server.stderr?.on('data', (chunk) => (output += chunk))
		server.stdout?.on('data', (chunk) => (output += chunk))
		const logs = () => output

		const port = await poll(
			() => {
				try {
					return JSON.parse(fs.readFileSync(path.join(work, 'ports.json'), 'utf8')).port
				} catch {
					return 0
				}
			},
			{ every: 10, label: 'server', proc: server, logs },
		)
		const base = `http://127.0.0.1:${port}`
		const ready = (route, test = (_) => true) =>
			fetch(base + route).then(
				async (r) => r.ok && test(await r.json()),
				() => false,
			)
		await poll(() => ready('/api/server'), { every: 10, label: 'server', proc: server, logs })
		const stop = () =>
			server.exitCode !== null || server.signalCode !== null
				? Promise.resolve()
				: new Promise((resolve) => (server.once('exit', resolve), server.kill('SIGINT')))
		return { server, base, ready, logs, stop }
	}

	try {
		// Copy store and config, then prepare SQL read tables once so measured boots are clean restarts.
		fs.mkdirSync(path.join(config, 'arbe'), { recursive: true })
		fs.mkdirSync(folder, { recursive: true })

		const copyStarted = performance.now()
		const source = new DatabaseSync(live, { readOnly: true })
		await backup(source, copy, { rate: 1e9 })
		source.close()
		const copyMs = Math.round(performance.now() - copyStarted)
		fs.writeFileSync(
			path.join(config, 'arbe', 'arbe.json'),
			fs.existsSync(liveConfig) ? fs.readFileSync(liveConfig) : '{}',
		)

		const prepareStarted = performance.now()
		const first = await boot(false)
		await poll(
			() =>
				first.ready('/api/read', (read) => {
					if (read.state.startsWith('broken')) throw new Error(`the SQL tables: ${read.state}`)
					return read.state === 'current'
				}),
			{ every: 100, label: 'read tables', proc: first.server, logs: first.logs },
		)
		await first.stop()
		const prepareMs = Math.round(performance.now() - prepareStarted)

		const store = new DatabaseSync(copy, { readOnly: true })
		const size = store.prepare('select count(*) as n from entries').get()?.n ?? 0
		const biggest = /** @type {{id: number, n: number} | undefined} */ (
			store
				.prepare(
					'select thread_id as id, count(*) as n from arbe_messages group by 1 order by 2 desc limit 1',
				)
				.get()
		)
		const openBiggest = /** @type {{id: number, n: number}[]} */ (
			store
				.prepare(
					`select t.id, count(m.id) as n from arbe_threads t
					 left join arbe_messages m on m.thread_id = t.id
					 where t.archived = 0
					   and (t.parent_id is null or t.parent_id not in (select id from arbe_threads where archived = 0))
					 group by t.id having n > 0 order by n desc, t.id limit 2`,
				)
				.all()
		)
		store.close()
		if (!biggest) throw new Error(`No messages found in ${live}`)

		const big = biggest.id
		const listed = openBiggest[0]?.id ?? big
		const peer = openBiggest[1]?.id

		const init = path.join(work, 'init.js')
		fs.writeFileSync(
			init,
			buildInitScript(fs.readFileSync(path.join(repo, 'scripts', 'page-spy.js'), 'utf8')),
		)
		await browser('--init-script', init, 'open', 'about:blank')

		// ── Client moments (before any API probe warms the server) ──
		const coldStarted = performance.now()
		const coldBoot = await boot(false)
		const startup = Math.round(performance.now() - coldStarted)
		await browser('open', `${coldBoot.base}/?thread=${big}`)
		const cold = await evaluate(`whenMarks(() => marks.sidebar && marks.threadPainted)`)
		if (!cold.threadPainted || !cold.sidebar) {
			const response = await fetch(`${coldBoot.base}/api/threads/${big}`)
			throw new Error(
				`Sidebar or thread ${big} did not paint; GET /api/threads/${big} answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
			)
		}

		await browser('eval', `waitQuiet('reload')`)
		await browser('reload')
		const reload = await evaluate(
			`whenMarks(() => marks.sidebar && marks.threadPainted).then((m) => ({ ...m, heap: performance.memory.usedJSHeapSize }))`,
		)
		if (!reload.threadPainted || !reload.sidebar)
			throw new Error(`Reload onto thread ${big} did not finish in 10 s`)
		const codes =
			(await browser('console'))
				.match(/^\[(?:warning|error)\] \[[A-Z][A-Z_]+\]/gm)
				?.map((l) => l.split(' ')[1]) ?? []
		const fanIn = codes.filter((code) => code === '[HUGE_FAN_IN]').length
		await coldBoot.stop()

		const navBoot = await boot(false)
		await browser('open', navBoot.base)
		if (!(await evaluate(`whenMarks(() => marks.sidebar)`)).sidebar)
			throw new Error('Sidebar did not load in 10 s')
		const opened = await evaluate(`clickThread(${listed})`)
		const targets = peer ? [peer, listed, peer, listed, peer] : []
		const { secondOpen, switches } = peer
			? await evaluate(`(async () => {
					await clickThread(${peer})
					const secondOpen = await clickThread(${listed})
					const switches = []
					for (const thread of ${JSON.stringify(targets)}) switches.push(await clickThread(thread))
					return { secondOpen, switches }
				})()`)
			: { secondOpen: null, switches: [] }
		const solidSwitches =
			solid && peer && (await evaluate(solidReplayScript([listed, ...targets.slice(0, -1)])))
		await navBoot.stop()

		const storeSummary = `store: ${size} entries, biggest thread ${big} with ${biggest.n} messages; server up in ${startup} ms`
		const setupSummary = `setup: copy ${copyMs} ms, prepare read tables ${prepareMs} ms`
		const clientLines = formatClient({
			big,
			listed,
			peer,
			startup,
			cold,
			reload,
			opened,
			secondOpen,
			switches,
			codes,
			fanIn,
			solid,
			solidSwitches,
		})
		if (clientOnly) {
			process.stdout.write(`${[storeSummary, setupSummary, '', ...clientLines].join('\n')}\n`)
			return
		}

		// ── Server reads + socket & write load ──
		const hooked = await boot(true)
		const { server, base } = hooked
		const api = async (method, route, body) => {
			const response = await fetch(base + route, {
				method,
				headers: { 'content-type': 'application/json' },
				body: body && JSON.stringify(body),
			})
			const json = await response.json()
			if (!response.ok) throw new Error(`${method} ${route}: ${JSON.stringify(json)}`)
			return json
		}
		/** @returns {Promise<{rows: number, statements: number, top: [string, {rows: number, statements: number, ms: number}][]}>} */
		const take = () =>
			new Promise((resolve) => (server.once('message', resolve), server.send('take')))

		const reads = [
			['threads', '/api/threads'],
			['archived', '/api/threads/archived'],
			['bots', '/api/bots'],
			['runners', '/api/runners'],
			['inbox', '/api/inbox'],
			[`thread ${big}`, `/api/threads/${big}`],
			[`thread ${big} ?all`, `/api/threads/${big}?all`],
			[`memory ${big}`, `/api/threads/${big}/memory?room=50`],
			['search "the"', '/api/search?q=the'],
			['search "decide"', '/api/search?q=decide'],
		]
		const serverRows = []
		await take()
		for (const [label, route] of reads) {
			const times = []
			let counted
			let bytes = 0
			for (let round = 0; round < 4; round++) {
				const begun = performance.now()
				const response = await fetch(base + route)
				const text = await response.text()
				if (!response.ok) throw new Error(`GET ${route}: ${text}`)
				bytes = text.length
				times.push(performance.now() - begun)
				counted = await take()
			}
			serverRows.push({ label, first: times[0], warm: median(times.slice(1)), bytes, ...counted })
		}

		await browser('open', `${base}/?thread=${big}`)
		await evaluate(`whenMarks(() => marks.sidebar && marks.thread)`)
		await sleep(500)

		const { key } = await api('POST', '/api/runners', { name: 'perf' })
		const runner = fork(
			path.join(repo, 'runner', 'runner.js'),
			['--server', base, '--name', 'perf', '--dir', folder],
			{ cwd: folder, env: { ...env, ARBE_KEY: key, HOME: work }, silent: true },
		)
		children.add(runner)
		runner.once('exit', () => children.delete(runner))
		await poll(
			async () =>
				(await api('GET', '/api/runners')).some((row) => row.name === 'perf' && row.online),
			{ every: 50, timeout: 30_000, label: 'perf runner', proc: runner },
		)

		const lists = /^\d+ \/api\/(threads|threads\/archived|runners|bots|inbox)(\?|$)/
		const before = await evaluate('spy')
		const loadBegun = performance.now()
		const threads = await Promise.all(
			[0, 1, 2].map(async (index) => {
				const { id } = await api('POST', '/api/threads', { title: `perf ${index}` })
				await api('POST', `/api/threads/${id}/entries`, {
					body: 'slow look around',
					to: { runner: 'perf', model: 'echo/try' },
				})
				return id
			}),
		)

		const posts = []
		const saves = []
		let reading = true
		const load = (async () => {
			while (reading) await api('GET', '/api/threads')
		})()
		const typing = (async () => {
			let text = ''
			while (reading) {
				text += 'word '
				const begun = performance.now()
				await api('POST', `/api/threads/${big}/draft`, { key: 'perf-typing', text })
				saves.push(performance.now() - begun)
				await sleep(100)
			}
			await api('POST', `/api/threads/${big}/draft`, { key: 'perf-typing', text: '' })
		})()
		for (let index = 0; index < 5; index++) {
			const begun = performance.now()
			await api('POST', `/api/threads/${big}/entries`, { body: `perf ${index}`, to: null })
			posts.push(performance.now() - begun)
		}
		while (saves.length < 30) await sleep(100)
		reading = false
		await Promise.all([load, typing])

		await poll(
			async () =>
				(await Promise.all(threads.map((id) => api('GET', `/api/threads/${id}`)))).every(
					(thread) => thread.status !== 'working',
				),
			{ every: 200, timeout: 60_000, label: 'perf load threads' },
		)
		await sleep(1000)

		const minutes = (performance.now() - loadBegun) / 60_000
		const after = await evaluate('spy')
		const perMinute = (count) => (count / minutes).toFixed(0)
		const socketDelta = after.socket.slice(before.socket.length)
		const kinds = Object.entries(
			Object.groupBy(socketDelta, (line) =>
				[...line.slice(line.indexOf(' ') + 1).matchAll(/"(\w+)":/g)]
					.map((m) => m[1])
					.filter((k) => k !== 'thread')
					.slice(0, 2)
					.join('+'),
			),
		).map(([kind, lines]) => `${kind} ${perMinute(lines?.length ?? 0)}`)
		const fetched = after.fetches.slice(before.fetches.length).filter((line) => lists.test(line))
		const byList = Object.entries(
			Object.groupBy(fetched, (line) => line.split(' ')[1].replace(/\?.*/, '')),
		).map(([route, lines]) => `${route.replace('/api/', '')} ${perMinute(lines?.length ?? 0)}`)

		await take()
		runner.kill()
		await hooked.stop()

		const out = [
			storeSummary,
			setupSummary,
			'',
			formatTable(
				['server', 'first ms', 'warm ms', 'rows', 'statements', 'KB'],
				serverRows.map((r) => [
					r.label,
					ms(r.first),
					ms(r.warm),
					r.rows,
					r.statements,
					Math.round(r.bytes / 1024),
				]),
			),
			`post to ${big} under load: median ${ms(median(posts))} ms, worst ${ms(Math.max(...posts))} ms`,
			`typing in ${big} meanwhile: ${saves.length} draft saves, median ${ms(median(saves))} ms, worst ${ms(Math.max(...saves))} ms`,
			...(why
				? serverRows.flatMap((row) => [
						'',
						`${row.label}:`,
						...row.top.map(
							([sql, seen]) =>
								`  ${seen.ms.toFixed(1)} ms, ${seen.rows} rows in ${seen.statements}× ${sql.slice(0, 120)}`,
						),
					])
				: []),
			'',
			formatTable(
				['socket, per minute', 'count'],
				[
					['messages', perMinute(socketDelta.length)],
					['list fetches', perMinute(fetched.length)],
				],
			),
			`  messages: ${kinds.join(', ')}`,
			`  ${byList.join(', ') || 'no list fetches'} (over ${(minutes * 60).toFixed(0)} s)`,
			'',
			...clientLines,
		]
		process.stdout.write(`${out.join('\n')}\n`)
	} finally {
		killChildren()
		if (browserStarted)
			await browser('close').then(
				() => (browserStarted = false),
				() => {},
			)
	}
}

function formatClient({
	big,
	listed,
	peer,
	startup,
	cold,
	reload,
	opened,
	secondOpen,
	switches,
	codes,
	fanIn,
	solid,
	solidSwitches,
}) {
	const lines = [
		formatTable(
			['client', 'value'],
			[
				[
					'cold start (server + page) ms',
					cold.threadPainted ? startup + cold.threadPainted : 'never',
				],
				['  server up ms', startup],
				['  cold page sidebar ms', cold.sidebar ?? 'never'],
				[`  cold page thread ${big} shown ms`, cold.thread ?? 'never'],
				[`  cold page thread ${big} painted ms`, cold.threadPainted ?? 'never'],
				['app restart (reload, house up) sidebar ms', reload.sidebar ?? 'never'],
				[`app restart thread ${big} shown ms`, reload.thread ?? 'never'],
				[`app restart thread ${big} painted ms`, reload.threadPainted ?? 'never'],
				[
					`first open ${listed} (fresh server) first socket ms`,
					opened.heard.length ? ms(opened.heard[0]) : 'n/a',
				],
				[
					`first open ${listed} last socket ms`,
					opened.heard.length ? ms(opened.heard.at(-1)) : 'n/a',
				],
				[`first open ${listed} shown ms`, ms(opened.shown)],
				[`first open ${listed} painted ms`, ms(opened.painted)],
				['  rows rendered', opened.rows],
				['  socket KB', (opened.bytes / 1024).toFixed(0)],
				[`second open ${listed} shown ms`, secondOpen ? ms(secondOpen.shown) : 'n/a'],
				[`second open ${listed} painted ms`, secondOpen ? ms(secondOpen.painted) : 'n/a'],
				['  switched threads', peer ? `${listed} and ${peer}` : 'n/a'],
				...['shown', 'painted'].flatMap((moment) => {
					const times = switches.map((sample) => sample[moment])
					return [
						[`warm switches ${moment} median ms`, times.length ? ms(median(times)) : 'n/a'],
						[`  ${moment} samples ms`, times.length ? times.map(ms).join(', ') : 'n/a'],
					]
				}),
				['[CODE] warnings', codes.length - fanIn],
				['HUGE_FAN_IN', fanIn],
				['heap MB', (reload.heap / 2 ** 20).toFixed(1)],
			],
		),
	]
	if (solidSwitches) {
		lines.push(
			'',
			formatTable(
				['Solid: 5 warmed switches (separate replay)', 'value'],
				[
					['scope creates', solidSwitches.creates],
					['scope reruns', solidSwitches.reruns],
					['tracked dependencies (distinct per scope run)', solidSwitches.dependencies],
					['reruns with unchanged output', solidSwitches.unchanged],
					['unchanged rerun self time ms', solidSwitches.unchangedMs.toFixed(2)],
				],
			),
			...solidSwitches.hot.map(
				({ name, runs, ms: selfMs }) => `  ${name}: ${runs} unchanged, ${selfMs.toFixed(2)} ms`,
			),
		)
	} else if (solid) lines.push('', 'Solid: no second thread to switch to')
	return lines
}

function buildInitScript(pageSpy) {
	return `${pageSpy}
{
	const marks = (window['marks'] = {}), waiters = new Set()
	const initialThread = Number(new URLSearchParams(location.search).get('thread'))
	const messageList = (t) => document.querySelector('article[data-thread="' + t + '"] ul[aria-label="Messages"]')
	const messageRows = (t) => messageList(t)?.querySelectorAll(':scope > li:not(.mute):not(.room)') ?? []
	const threadLinks = () => document.querySelectorAll('nav.thread-list > ul > li > a.row:is([href*="?thread="], [href*="&thread="])')
	const notify = () => waiters.forEach((fn) => fn())
	const check = () => {
		const now = Math.round(performance.now())
		if (!marks.sidebar && [...threadLinks()].some((l) => l.checkVisibility({ visibilityProperty: true }))) marks.sidebar = now
		if (!marks.thread && initialThread && messageRows(initialThread).length) {
			marks.thread = now
			requestAnimationFrame(() => setTimeout(() => { marks.threadPainted = Math.round(performance.now()); notify() }))
		}
		notify()
		if (marks.sidebar && (!initialThread || marks.thread)) observer.disconnect()
	}
	const observer = new MutationObserver(check)
	observer.observe(document, { childList: true, subtree: true })
	window['whenMarks'] = (need) => new Promise((resolve) => {
		if (need()) return resolve(marks)
		const done = () => { waiters.delete(onCheck); clearTimeout(timer); resolve(marks) }
		const onCheck = () => { if (need()) done() }
		const timer = setTimeout(done, 10_000)
		waiters.add(onCheck)
	})
	const sizes = []
	let lastTraffic = 0, pendingFetches = 0
	const origFetch = window.fetch
	window.fetch = async (...args) => {
		pendingFetches++
		try { return await origFetch(...args) } finally { pendingFetches--; lastTraffic = performance.now() }
	}
	new PerformanceObserver(() => { lastTraffic = performance.now() }).observe({ type: 'resource' })
	window.WebSocket = new Proxy(window.WebSocket, {
		construct(target, args) {
			const socket = Reflect.construct(target, args)
			socket.addEventListener('message', (e) => { lastTraffic = performance.now(); sizes.push(String(e.data).length) })
			return socket
		},
	})
	const waitQuiet = (next) => new Promise((resolve, reject) => {
		let lastChange = performance.now()
		const obs = new MutationObserver(() => { lastChange = performance.now() })
		obs.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
		const stop = () => { clearInterval(timer); clearTimeout(deadline); obs.disconnect() }
		const timer = setInterval(() => {
			if (!pendingFetches && performance.now() - Math.max(lastTraffic, lastChange) >= 200) { stop(); resolve() }
		}, 25)
		const deadline = setTimeout(() => { stop(); reject(new Error('Page did not go quiet before ' + next + ' in 5 s')) }, 5000)
	})
	window['waitQuiet'] = waitQuiet
	window['clickThread'] = async (thread, beforeClick) => {
		await waitQuiet('opening thread ' + thread)
		return new Promise((resolve, reject) => {
			const link = [...threadLinks()].find((r) => new URL(r.href).searchParams.get('thread') === String(thread))
			if (!link) return reject(new Error('Thread ' + thread + ' is not in the sidebar'))
			if (link.getAttribute('aria-current') === 'page') return reject(new Error('Thread ' + thread + ' is already selected'))
			const heard = sizes.length, said = spy.socket.length, begun = performance.now()
			const obs = new MutationObserver(onMutate)
			const deadline = setTimeout(() => { obs.disconnect(); reject(new Error('Thread ' + thread + ' did not paint in 10 s')) }, 10_000)
			function onMutate() {
				if (link.getAttribute('aria-current') !== 'page' || !messageRows(thread).length) return
				obs.disconnect()
				const shown = performance.now() - begun
				requestAnimationFrame(() => setTimeout(() => {
					clearTimeout(deadline)
					resolve({
						shown, painted: performance.now() - begun,
						rows: messageList(thread).querySelectorAll('li').length,
						bytes: sizes.slice(heard).reduce((sum, n) => sum + n, 0),
						heard: spy.socket.slice(said).map((line) => Number(line.split(' ')[0]) - begun),
					})
				}))
			}
			obs.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] })
			beforeClick?.()
			link.click()
			onMutate()
		})
	}
}
`
}

function solidReplayScript(threads) {
	return `(async () => {
		const { attribution } = await import('/packages/@solidjs/signals/dev.attribution.js')
		const { OBSERVE } = await import('/packages/@solidjs/signals/dev.js')
		const disable = attribution.enable({ log: false, checks: false, values: 'none' })
		const scopes = new Map()
		let dependencies = 0, creates = 0, reruns = 0, unchanged = 0, unchangedMs = 0, collecting = false
		const stopCreate = OBSERVE.records.subscribe('create', (e) => { if (collecting) { creates++; dependencies += e.depCount } })
		const stopRerun = OBSERVE.records.subscribe('rerun', (e) => {
			if (!collecting) return
			reruns++; dependencies += e.depCount
			if (e.changed || e.held || e.phase !== 'plain') return
			unchanged++; unchangedMs += e.selfMs
			const row = scopes.get(e.nodeName) ?? { name: e.nodeName, runs: 0, ms: 0 }
			row.runs++; row.ms += e.selfMs; scopes.set(row.name, row)
		})
		try {
			for (const thread of ${JSON.stringify(threads)}) { await clickThread(thread, () => { collecting = true }); collecting = false }
		} finally { stopCreate(); stopRerun(); disable() }
		return { dependencies, creates, reruns, unchanged, unchangedMs, hot: [...scopes.values()].sort((a, b) => b.ms - a.ms).slice(0, 3) }
	})()`
}

function ms(value) {
	return `${Math.round(value)}`
}
function median(values) {
	return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
}

function formatTable(head, body) {
	const all = [head, ...body]
	const widths = head.map((_, col) => Math.max(...all.map((row) => String(row[col]).length)))
	return all
		.map((row) =>
			row
				.map((cell, col) =>
					col ? String(cell).padStart(widths[col]) : String(cell).padEnd(widths[col]),
				)
				.join('  '),
		)
		.join('\n')
}

if (process.env.ARBE_PERF_HOOK) hook()
else await main()
