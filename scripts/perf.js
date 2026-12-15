/** `pnpm perf`: how fast arbe reads Oskar's real store, numbers only, to run before and after a change.
 * It copies ~/.local/share/arbe/arbe.sqlite (or DB_PATH) into .work/perf/, never touching the live one, starts a scratch
 * server on the copy once to make its SQL tables, then restarts it, with --no-runner and its own config (the live arbe.json's modules plus inbox and search), and prints three tables:
 *   server  each read the client makes, timed cold and warm, with the SQLite rows and statements it took and its size; a post to the
 *           biggest thread while scripted runs, list reads and typing there go on: its draft saved ten times a second, as a
 *           page saves it after each pause, which the line under it times
 *   socket  what one page open on the biggest thread hears per minute while three scripted runs happen: socket
 *           messages, and the list fetches they set off
 *   client  the five moments, in agent-browser, timed before any API probe warms the server: a cold start (a fresh
 *           server, then a page on the biggest thread), a restart's page load, the biggest thread's first open from the
 *           sidebar, its second, and switching between the biggest open threads; Solid's [CODE] warnings (HUGE_FAN_IN
 *           apart) and the JS heap after load
 * `pnpm perf --client` skips the API and socket load probes; `--solid` replays warmed switches with Solid attribution.
 * `pnpm perf --why` adds, under each server row, the statements that took longest, with their rows.
 * Rows and statements are counted by wrapping node:sqlite's StatementSync in the server: this file, loaded with
 * `--import`, does that when ARBE_PERF_HOOK is set, and answers its counts over the fork's IPC channel. */
import { StatementSync } from 'node:sqlite'

if (process.env.ARBE_PERF_HOOK) hook()
else await withBrowser()

/** In the server: count what each statement hands back, by its SQL */
function hook() {
	let rows = 0
	let statements = 0
	const bySql = new Map()
	for (const method of /** @type {const} */ (['all', 'get'])) {
		const original = StatementSync.prototype[method]
		StatementSync.prototype[method] = function (...args) {
			const begun = performance.now()
			const result = original.apply(this, args)
			const took = performance.now() - begun
			const read = method === 'all' ? result.length : result ? 1 : 0
			rows += read
			statements++
			const sql = this.sourceSQL.replace(/\s+/g, ' ').trim()
			const seen = bySql.get(sql) ?? { rows: 0, statements: 0, ms: 0 }
			seen.ms += took
			seen.rows += read
			seen.statements++
			bySql.set(sql, seen)
			return result
		}
	}
	process.on('message', (message) => {
		if (message !== 'take') return
		const top = [...bySql].sort((a, b) => b[1].ms - a[1].ms).slice(0, 4)
		process.send?.({ rows, statements, top })
		rows = statements = 0
		bySql.clear()
	})
}

async function withBrowser() {
	const why = process.argv.includes('--why')
	const clientOnly = process.argv.includes('--client')
	if (why && clientOnly) {
		console.error('--why needs the server probes; run without --client')
		process.exitCode = 1
		return
	}
	const { execFile, execFileSync } = await import('node:child_process')
	const { promisify } = await import('node:util')
	const run = promisify(execFile)
	const session = `arbe-perf-${process.pid}`
	let browserStarted = false
	const browser = async (...args) => {
		browserStarted = true
		const { stdout } = await run('agent-browser', ['--session', session, ...args], {
			maxBuffer: 64 << 20,
			timeout: args[0] === 'close' ? 10000 : undefined,
		})
		return stdout.trim()
	}
	process.once('exit', () => {
		if (!browserStarted) return
		try {
			execFileSync('agent-browser', ['--session', session, 'close'], { timeout: 10000 })
		} catch (error) {
			console.error(`Could not close the benchmark browser: ${error.message}`)
		}
	})
	process.once('SIGINT', () => process.exit(130))
	process.once('SIGTERM', () => process.exit(143))
	try {
		await measure(browser, { why, clientOnly })
	} finally {
		if (browserStarted)
			await browser('close').then(
				() => (browserStarted = false),
				() => {}, // The exit handler retries.
			)
	}
}

async function measure(browser, { why, clientOnly }) {
	const { DatabaseSync, backup } = await import('node:sqlite')
	const { fork } = await import('node:child_process')
	const fs = await import('node:fs')
	const os = await import('node:os')
	const path = await import('node:path')

	const solid = process.argv.includes('--solid')
	const repo = path.resolve(import.meta.dirname, '..')
	const work = path.join(repo, '.work', 'perf')
	const live =
		process.env.DB_PATH ||
		path.join(
			process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
			'arbe',
			'arbe.sqlite',
		)
	const copy = path.join(work, 'arbe.sqlite')
	const config = path.join(work, 'config')
	const folder = path.join(work, 'folder')
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
	const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

	// ── The copy, its config, and its biggest thread ──
	for (const name of [
		'arbe.sqlite',
		'arbe.sqlite-wal',
		'arbe.sqlite-shm',
		'arbe.sqlite.lock',
		'arbe.log',
	])
		fs.rmSync(path.join(work, name), { force: true })
	fs.mkdirSync(path.join(config, 'arbe'), { recursive: true })
	fs.mkdirSync(folder, { recursive: true })
	const copyStarted = performance.now()
	const source = new DatabaseSync(live, { readOnly: true })
	// In one step: copied a page at a time, every commit the house makes meanwhile starts the copy over
	await backup(source, copy, { rate: 1e9 })
	source.close()
	const copyMs = Math.round(performance.now() - copyStarted)
	const liveConfig = path.join(
		process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
		'arbe',
		'arbe.json',
	)
	fs.writeFileSync(
		path.join(config, 'arbe', 'arbe.json'),
		fs.existsSync(liveConfig) ? fs.readFileSync(liveConfig) : '{}',
	)
	const store = new DatabaseSync(copy, { readOnly: true })
	const size = store.prepare('select count(*) as n from entries').get()?.n
	const biggest = /** @type {{id: number, n: number}} */ (
		store
			.prepare(
				`select conversation_id as id, count(*) as n from entries
				 where json_extract(record, '$.kind') = 'arbe.message' group by 1 order by 2 desc limit 1`,
			)
			.get()
	)
	store.close()

	// ── The scratch server, counting its reads ──
	/** A shell a runner started carries its server's SERVE_PORT, which the scratch server must not take */
	const { SERVE_PORT: _, ...inherited } = process.env
	const env = {
		...inherited,
		DB_PATH: copy,
		XDG_CONFIG_HOME: config,
		XDG_DATA_HOME: config,
		PORT: '0',
		HOST: '127.0.0.1',
		MODULES: '+inbox,+bots,+search,-web-search',
	}
	const children = []
	const stop = () => children.forEach((child) => child.exitCode === null && child.kill())
	process.on('exit', stop)
	/** A server on the copy and its address, counting its reads when `hooked` */
	const boot = async (hooked) => {
		fs.rmSync(path.join(work, 'ports.json'), { force: true })
		const server = fork(path.join(repo, 'server', 'server.js'), ['--no-runner'], {
			cwd: work,
			env: hooked ? { ...env, ARBE_PERF_HOOK: '1' } : env,
			execArgv: hooked ? ['--import', import.meta.filename] : [],
			silent: true,
		})
		children.push(server)
		let output = ''
		server.stderr?.on('data', (chunk) => (output += chunk))
		server.stdout?.on('data', (chunk) => (output += chunk))
		const deadline = Date.now() + 120_000
		const alive = () => {
			if (server.exitCode !== null || server.signalCode !== null)
				throw new Error(`server exited ${server.exitCode ?? server.signalCode}:\n${output}`)
			if (Date.now() > deadline) throw new Error(`server not ready after 120 s:\n${output}`)
		}
		// The API's port, as examples read it: the first address it prints may be the hooks listener's
		const port = () => {
			try {
				return JSON.parse(fs.readFileSync(path.join(work, 'ports.json'), 'utf8')).port
			} catch {}
		}
		while (!port()) {
			alive()
			await sleep(50)
		}
		const base = `http://127.0.0.1:${port()}`
		const ready = (route, test) =>
			fetch(base + route).then(
				async (response) => response.ok && test(await response.json()),
				() => false,
			)
		while (!(await ready('/api/server', () => true))) {
			alive()
			await sleep(50)
		}
		return { server, base, ready }
	}
	const stopServer = (proc) =>
		new Promise((resolve) => (proc.once('exit', resolve), proc.kill('SIGINT')))
	/** A copy of a running house has its SQL tables a beat behind Pi, or written by other code, so its first start
	 * makes them again, as after a crash. Times are for a restart: this start
	 * makes them, a clean stop keeps them, and the next start is the one measured. */
	const prepareStarted = performance.now()
	const first = await boot(false)
	const made = (read) => {
		if (read.state.startsWith('broken')) throw new Error(`the SQL tables: ${read.state}`)
		return read.state === 'current'
	}
	while (!(await first.ready('/api/read', made))) await sleep(200)
	await stopServer(first.server)
	const prepareMs = Math.round(performance.now() - prepareStarted)
	/** The biggest open threads the sidebar lists, read once the SQL tables exist */
	const prepared = new DatabaseSync(copy, { readOnly: true })
	const openBiggest = /** @type {{id: number, n: number}[]} */ (
		prepared
			.prepare(
				`select t.id, count(m.id) as n
				 from arbe_threads t
				 left join arbe_messages m on m.thread_id = t.id
				 where t.archived = 0
				   and (t.parent_id is null or t.parent_id not in (select id from arbe_threads where archived = 0))
				 group by t.id
				 having n > 0
				 order by n desc, t.id
				 limit 2`,
			)
			.all()
	)
	prepared.close()

	const big = biggest.id
	/** What the sidebar can click: the biggest thread it lists, which is the biggest thread unless that's archived */
	const listed = openBiggest[0]?.id ?? big
	const peer = openBiggest[1]?.id
	const init = path.join(work, 'init.js')
	fs.writeFileSync(
		init,
		`${fs.readFileSync(path.join(repo, 'scripts', 'page-spy.js'), 'utf8')}
{
	const marks = (window['marks'] = {})
	const initialThread = Number(new URLSearchParams(location.search).get('thread'))
	const messageList = (thread) => document.querySelector('article[data-thread="' + thread + '"] ul[aria-label="Messages"]')
	const messageRows = (thread) => messageList(thread)?.querySelectorAll(':scope > li:not(.mute):not(.room)') ?? []
	const threadLinks = () => document.querySelectorAll('nav.thread-list > ul > li > a.row:is([href*="?thread="], [href*="&thread="])')
	const check = () => {
		const now = Math.round(performance.now())
		if (!marks.sidebar && [...threadLinks()].some((link) => link.checkVisibility({ visibilityProperty: true }))) marks.sidebar = now
		if (!marks.thread && initialThread && messageRows(initialThread).length) {
			marks.thread = now
			requestAnimationFrame(() => setTimeout(() => { marks.threadPainted = Math.round(performance.now()) }))
		}
		if (marks.sidebar && (!initialThread || marks.thread)) observer.disconnect()
	}
	const observer = new MutationObserver(check)
	observer.observe(document, { childList: true, subtree: true })
	/** Each socket message's size, beside page-spy's first 160 characters */
	const sizes = []
	let lastTraffic = 0
	let pendingFetches = 0
	const fetch = window.fetch
	window.fetch = async (...args) => {
		pendingFetches++
		try {
			return await fetch(...args)
		} finally {
			pendingFetches--
			lastTraffic = performance.now()
		}
	}
	new PerformanceObserver(() => { lastTraffic = performance.now() }).observe({ type: 'resource' })
	const Socket = window.WebSocket
	window.WebSocket = new Proxy(Socket, {
		construct(target, args) {
			const socket = Reflect.construct(target, args)
			socket.addEventListener('message', (event) => {
				lastTraffic = performance.now()
				sizes.push(String(event.data).length)
			})
			return socket
		},
	})
	const waitQuiet = (next) => new Promise((resolve, reject) => {
		let lastChange = performance.now()
		const observer = new MutationObserver(() => { lastChange = performance.now() })
		observer.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
		const timer = setInterval(() => {
			if (pendingFetches || performance.now() - Math.max(lastTraffic, lastChange) < 200) return
			cleanup()
			resolve()
		}, 25)
		const deadline = setTimeout(() => {
			cleanup()
			reject(new Error('Page did not go quiet before ' + next + ' in 5 s'))
		}, 5000)
		function cleanup() {
			clearInterval(timer)
			clearTimeout(deadline)
			observer.disconnect()
		}
	})
	window['waitQuiet'] = waitQuiet
	window['clickThread'] = async (thread, beforeClick) => {
		await waitQuiet('opening thread ' + thread)
		return new Promise((resolve, reject) => {
			const link = [...threadLinks()].find((row) => new URL(row.href).searchParams.get('thread') === String(thread))
			if (!link) return reject(new Error('Thread ' + thread + ' is not in the sidebar'))
			if (link.getAttribute('aria-current') === 'page') return reject(new Error('Thread ' + thread + ' is already selected'))
			const heard = sizes.length
			const said = spy.socket.length
			const begun = performance.now()
			const observer = new MutationObserver(check)
			const deadline = setTimeout(() => {
				observer.disconnect()
				reject(new Error('Thread ' + thread + ' did not paint in 10 s'))
			}, 10000)
			function check() {
				if (link.getAttribute('aria-current') !== 'page' || !messageRows(thread).length) return
				observer.disconnect()
				const shown = performance.now() - begun
				requestAnimationFrame(() => setTimeout(() => {
					clearTimeout(deadline)
					resolve({
						shown,
						painted: performance.now() - begun,
						rows: messageList(thread).querySelectorAll('li').length,
						bytes: sizes.slice(heard).reduce((sum, size) => sum + size, 0),
						heard: spy.socket.slice(said).map((line) => Number(line.split(' ')[0]) - begun),
					})
				}))
			}
			observer.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] })
			beforeClick?.()
			link.click()
			check()
		})
	}
}
`,
	)
	const evaluate = async (js) =>
		JSON.parse(JSON.parse(await browser('eval', `Promise.resolve(${js}).then(JSON.stringify)`)))
	const waitMarks = (need) =>
		evaluate(`new Promise((resolve) => {
			const deadline = performance.now() + 10000
			const timer = setInterval(() => {
				if (!(${need}) && performance.now() < deadline) return
				clearInterval(timer)
				resolve(marks)
			}, 20)
		})`)

	// Start the browser once before timing so Chrome's own daemon startup isn't mixed into page loads
	await browser('--init-script', init, 'open', 'about:blank')

	// ── Moment 2 (cold start): fresh server + fresh page load onto the longest thread ──
	const coldStarted = performance.now()
	const coldBoot = await boot(false)
	const startup = Math.round(performance.now() - coldStarted)
	await browser('open', `${coldBoot.base}/?thread=${big}`)
	const coldMarks = await waitMarks('marks.sidebar && marks.threadPainted')
	// A thread that never paints is most often the server refusing it: say what it answered rather than time nothing
	if (!coldMarks.threadPainted || !coldMarks.sidebar) {
		const response = await fetch(`${coldBoot.base}/api/threads/${big}`)
		throw new Error(
			`Sidebar or thread ${big} did not paint; GET /api/threads/${big} answered ${response.status}: ${(await response.text()).slice(0, 300)}`,
		)
	}
	// ── Moment 1 (the app restarting): the house keeps running, the page loads again on the longest thread ──
	await browser('eval', `waitQuiet('reload')`)
	await browser('reload')
	const marks = await waitMarks('marks.sidebar && marks.threadPainted')
	if (!marks.threadPainted || !marks.sidebar)
		throw new Error(`Reload onto thread ${big} did not finish in 10 s`)
	const heap = Number(await browser('eval', 'performance.memory.usedJSHeapSize'))
	const console = await browser('console')
	/** Each warning once: its own line, not the help lines under it that name its code again */
	const codes =
		console.match(/^\[(?:warning|error)\] \[[A-Z][A-Z_]+\]/gm)?.map((line) => line.split(' ')[1]) ??
		[]
	const fanIn = codes.filter((code) => code === '[HUGE_FAN_IN]').length
	await stopServer(coldBoot.server)

	// ── Moments 3, 4, 5: first open (fresh server), second open, switching between threads ──
	const navBoot = await boot(false)
	await browser('open', navBoot.base)
	if (!(await waitMarks('marks.sidebar')).sidebar) throw new Error('Sidebar did not load in 10 s')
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
	// Measure Solid on a separate replay, not on the page timings above.
	const solidSwitches =
		solid &&
		peer &&
		(await evaluate(`(async () => {
		const { attribution } = await import('/packages/@solidjs/signals/dev.attribution.js')
		const { OBSERVE } = await import('/packages/@solidjs/signals/dev.js')
		const disable = attribution.enable({ log: false, checks: false, values: 'none' })
		const scopes = new Map()
		let dependencies = 0, creates = 0, reruns = 0, unchanged = 0, unchangedMs = 0
		let collecting = false
		const stopCreate = OBSERVE.records.subscribe('create', (event) => {
			if (!collecting) return
			creates++
			dependencies += event.depCount
		})
		const stopRerun = OBSERVE.records.subscribe('rerun', (event) => {
			if (!collecting) return
			reruns++
			dependencies += event.depCount
			if (event.changed || event.held || event.phase !== 'plain') return
			unchanged++
			unchangedMs += event.selfMs
			const row = scopes.get(event.nodeName) ?? { name: event.nodeName, runs: 0, ms: 0 }
			row.runs++
			row.ms += event.selfMs
			scopes.set(row.name, row)
		})
		try {
			for (const thread of ${JSON.stringify([listed, ...targets.slice(0, -1)])}) {
				await clickThread(thread, () => { collecting = true })
				collecting = false
			}
		} finally {
			stopCreate()
			stopRerun()
			disable()
		}
		return { dependencies, creates, reruns, unchanged, unchangedMs, hot: [...scopes.values()].sort((a, b) => b.ms - a.ms).slice(0, 3) }
	})()`))
	await stopServer(navBoot.server)

	const ms = (value) => `${Math.round(value)}`
	const table = (head, body) => {
		const all = [head, ...body]
		const widths = head.map((_, column) =>
			Math.max(...all.map((row) => String(row[column]).length)),
		)
		return all
			.map((row) =>
				row
					.map((cell, column) =>
						column ? String(cell).padStart(widths[column]) : String(cell).padEnd(widths[column]),
					)
					.join('  '),
			)
			.join('\n')
	}
	const storeSummary = `store: ${size} entries, biggest thread ${big} with ${biggest.n} messages; server up in ${startup} ms`
	const setupSummary = `setup: copy ${copyMs} ms, prepare read tables ${prepareMs} ms`
	const clientRows = [
		table(
			['client', 'value'],
			[
				[
					'cold start (server + page) ms',
					coldMarks.threadPainted ? startup + coldMarks.threadPainted : 'never',
				],
				['  server up ms', startup],
				['  cold page sidebar ms', coldMarks.sidebar ?? 'never'],
				[`  cold page thread ${big} shown ms`, coldMarks.thread ?? 'never'],
				[`  cold page thread ${big} painted ms`, coldMarks.threadPainted ?? 'never'],
				['app restart (reload, house up) sidebar ms', marks.sidebar ?? 'never'],
				[`app restart thread ${big} shown ms`, marks.thread ?? 'never'],
				[`app restart thread ${big} painted ms`, marks.threadPainted ?? 'never'],
				[
					`first open ${listed} (fresh server) first socket ms`,
					opened.heard.length ? ms(opened.heard[0]) : 'n/a',
				],
				[
					`first open ${listed} last socket ms`,
					opened.heard.length ? ms(opened.heard.at(-1)) : 'n/a',
				],
				[`first open ${listed} shown ms`, Math.round(opened.shown)],
				[`first open ${listed} painted ms`, Math.round(opened.painted)],
				[`  rows rendered`, opened.rows],
				[`  socket KB`, (opened.bytes / 1024).toFixed(0)],
				[`second open ${listed} shown ms`, secondOpen ? Math.round(secondOpen.shown) : 'n/a'],
				[`second open ${listed} painted ms`, secondOpen ? Math.round(secondOpen.painted) : 'n/a'],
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
				['heap MB', (heap / 2 ** 20).toFixed(1)],
			],
		),
	]
	if (solidSwitches) {
		clientRows.push(
			'',
			table(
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
				({ name, runs, ms }) => `  ${name}: ${runs} unchanged, ${ms.toFixed(2)} ms`,
			),
		)
	} else if (solid) clientRows.push('', 'Solid: no second thread to switch to')
	if (clientOnly) {
		process.stdout.write(`${[storeSummary, setupSummary, '', ...clientRows].join('\n')}\n`)
		return
	}

	// ── Server: each read the client makes, cold then warm, on a fresh server ──
	const { server, base } = await boot(true)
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
		new Promise((resolve) => {
			server.once('message', resolve)
			server.send('take')
		})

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
		let counted, size
		for (let round = 0; round < 4; round++) {
			const begun = performance.now()
			size = JSON.stringify(await api('GET', route)).length
			times.push(performance.now() - begun)
			counted = await take()
		}
		serverRows.push({
			label,
			first: times[0],
			warm: median(times.slice(1)),
			rows: counted.rows,
			statements: counted.statements,
			size,
			top: counted.top,
		})
	}

	// Open the page on the hooked server for the socket load test
	await browser('open', `${base}/?thread=${big}`)
	await waitMarks('marks.sidebar && marks.thread')
	await sleep(500)

	// ── Socket and a post under load: three scripted runs while the page watches ──
	const { key } = await api('POST', '/api/runners', { name: 'perf' })
	const runner = fork(
		path.join(repo, 'runner', 'runner.js'),
		['--server', base, '--name', 'perf', '--dir', folder],
		{ cwd: folder, env: { ...env, ARBE_KEY: key, HOME: work }, silent: true },
	)
	children.push(runner)
	while (!(await api('GET', '/api/runners')).find((row) => row.name === 'perf')?.online)
		await sleep(100)
	const spied = () => evaluate('spy')
	const lists = /^\d+ \/api\/(threads|threads\/archived|runners|bots|inbox)(\?|$)/
	const before = await spied()
	const window = performance.now()
	const threads = []
	for (let index = 0; index < 3; index++) {
		const { id } = await api('POST', '/api/threads', { title: `perf ${index}` })
		threads.push(id)
		await api('POST', `/api/threads/${id}/entries`, {
			body: 'slow look around',
			to: { runner: 'perf', model: 'echo/try' },
		})
	}
	const posts = []
	let reading = true
	const load = (async () => {
		while (reading) await api('GET', '/api/threads')
	})()
	/** Someone typing in the big thread: a page saves the draft after each pause, so ten a second is a fast typist's worst */
	const saves = []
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
	// The typing goes on a while after them, so its own times have more than the posts' moment to go by
	while (saves.length < 30) await sleep(100)
	reading = false
	await Promise.all([load, typing])
	const settled = async () =>
		(await Promise.all(threads.map((id) => api('GET', `/api/threads/${id}`)))).every(
			(thread) => thread.status !== 'working',
		)
	while (!(await settled())) await sleep(200)
	await sleep(1000)
	const minutes = (performance.now() - window) / 60000
	const after = await spied()
	const heard = after.socket.length - before.socket.length
	const perMinute = (count) => (count / minutes).toFixed(0)
	/** What the socket said, by its kind: the keys after `thread`, or `changed` */
	const kinds = Object.entries(
		Object.groupBy(after.socket.slice(before.socket.length), (line) => {
			const text = line.slice(line.indexOf(' ') + 1)
			return [...text.matchAll(/"(\w+)":/g)]
				.map((match) => match[1])
				.filter((key) => key !== 'thread')
				.slice(0, 2)
				.join('+')
		}),
	).map(([kind, lines]) => `${kind} ${perMinute(lines?.length ?? 0)}`)
	const fetched = after.fetches.slice(before.fetches.length).filter((line) => lists.test(line))
	await take()
	stop()

	// ── The tables ──
	const out = [
		storeSummary,
		setupSummary,
		'',
		table(
			['server', 'first ms', 'warm ms', 'rows', 'statements', 'KB'],
			serverRows.map((row) => [
				row.label,
				ms(row.first),
				ms(row.warm),
				row.rows,
				row.statements,
				Math.round(row.size / 1024),
			]),
		),
		`post to ${big} under load: median ${ms(median(posts))} ms, worst ${ms(Math.max(...posts))} ms`,
		`typing in ${big} meanwhile: ${saves.length} draft saves, median ${ms(median(saves))} ms, worst ${ms(Math.max(...saves))} ms`,
	]
	if (why)
		for (const row of serverRows) {
			out.push('', `${row.label}:`)
			for (const [sql, seen] of row.top)
				out.push(
					`  ${seen.ms.toFixed(1)} ms, ${seen.rows} rows in ${seen.statements}× ${sql.slice(0, 120)}`,
				)
		}
	const byList = Object.entries(
		Object.groupBy(fetched, (line) => line.split(' ')[1].replace(/\?.*/, '')),
	).map(([route, lines]) => `${route.replace('/api/', '')} ${perMinute(lines?.length ?? 0)}`)
	out.push(
		'',
		table(
			['socket, per minute', 'count'],
			[
				['messages', perMinute(heard)],
				['list fetches', perMinute(fetched.length)],
			],
		),
		`  messages: ${kinds.join(', ')}`,
		`  ${byList.join(', ') || 'no list fetches'} (over ${(minutes * 60).toFixed(0)} s)`,
		'',
		...clientRows,
	)
	process.stdout.write(`${out.join('\n')}\n`)
}
