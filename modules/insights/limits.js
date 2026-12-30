/** Shows how much of each runner’s subscriptions is left, in Usage and the runners tool. */
import { ownerKeyHere, whereHouse } from '../../server/modules.js'
import { limitsProof, providers, windowOf } from './sources.js'
const FRESH = 5 * 60_000

function summary({ provider, status, windows, fetchedAt }) {
	if (status === 'not-shared') return `${provider}: not shared`
	if (status === 'unknown') return `${provider}: unknown`
	const when = (time) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + 'Z'
	const limits = windows.map(
		({ label, remaining, resetsAt }) =>
			`${label} ${remaining}% left (${resetsAt ? `resets ${when(resetsAt)}` : 'reset unknown'})`,
	)
	return `${provider}: ${status === 'stale' ? 'stale, ' : ''}${limits.join(', ')} as of ${when(fetchedAt)}`
}

export function limits({ runners, known, feed, presence, houseAddress }) {
	// Use only the house's own listening port and published address. Never sign a URL supplied by a runner.
	let findingAddress
	async function proofsFor(runner) {
		const instance = runners.instance(runner)
		if (!instance) return []
		findingAddress ??= houseAddress().finally(() => (findingAddress = undefined))
		const address = URL.parse(await findingAddress)
		const { port } = whereHouse()
		const origins = ['127.0.0.1', 'localhost', '[::1]'].map((host) => `http://${host}:${port}`)
		if (address?.protocol === 'https:') origins.push(address.origin)
		const key = ownerKeyHere()
		return key ? origins.map((origin) => limitsProof(key, instance, origin)) : []
	}

	/** Each runner's last answer, by provider, for its connection: whoever asks, a new one shows in Usage */
	const cache = feed.sourceMap()
	async function snapshot(runner, abortSignal = undefined) {
		const connection = runners.connectionId(runner)
		const last = cache.get(runner)
		let state =
			last && (!connection || connection === last.connection)
				? last
				: { connection, checked: 0, rows: {} }
		if (state !== last) cache.set(runner, state)
		const started = Date.now()
		if (connection && started >= state.checked + FRESH) {
			const proofs = await proofsFor(runner)
			if (connection !== runners.connectionId(runner)) return rowsOf(runner)
			const timeout = AbortSignal.timeout(10_000)
			const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout
			const result = await runners
				.call(runner, { op: 'insights', proofs }, { signal })
				.catch(() => null)
			abortSignal?.throwIfAborted()
			// Each reader can cancel its own call. An older reply cannot overwrite a newer check.
			const now = cache.get(runner)
			if (now?.connection === connection && started >= now.checked) {
				const refused = result?.shared === false
				const rows = refused ? {} : { ...now.rows }
				for (const provider of refused ? [] : providers) {
					const found = result?.[provider]
					const windows = Array.isArray(found)
						? found.flatMap((item) => windowOf(item?.label, item?.remaining, item?.resetsAt))
						: []
					if (windows.length) rows[provider] = { fetchedAt: started, windows, status: 'current' }
					else if (rows[provider]) rows[provider] = { ...rows[provider], status: 'stale' }
				}
				cache.set(runner, { connection, checked: started, rows, refused })
			}
			state = cache.get(runner)
		}
		return rowsOf(runner, state)
	}
	function rowsOf(runner, state = cache.get(runner) ?? { rows: {} }) {
		return providers.map((provider) => {
			const row = state.rows[provider]
			if (!row)
				return {
					runner,
					provider,
					fetchedAt: null,
					windows: [],
					status: state.refused ? 'not-shared' : 'unknown',
				}
			const stale =
				!runners.isOnline(runner) ||
				row.windows.some((window) => window.resetsAt && window.resetsAt <= Date.now())
			return { runner, provider, ...row, status: stale ? 'stale' : row.status }
		})
	}
	/** The check under way for each runner, which sends share */
	const checks = new Map()
	const all = async () =>
		(await Promise.all(Object.keys(await known()).map((name) => snapshot(name)))).flat()
	/** A window's reset passing turns it stale */
	const minute = feed.source(0)
	setInterval(() => (minute.value = Date.now()), 60_000).unref()
	feed.define('insights-limits', {
		keyOf: (row) => `${row.runner}:${row.provider}`,
		all,
		sources: [presence, minute, cache],
	})
	return {
		async limitsLine(name, signal) {
			return (await snapshot(name, signal)).map(summary).join('; ')
		},
		/** A line for an agent sent to `model` on `runner` when its subscription shows 0% left there. A send reads the
		 * last check and starts one if it's old, sharing any under way; only a runner never checked is waited for, two
		 * seconds at most */
		async limitsOut({ runner, model = '' }) {
			const [provider, id] = [
				model.slice(0, model.indexOf('/')),
				model.slice(model.indexOf('/') + 1),
			]
			const source = SOURCES[provider]
			if (!source) return ''
			const checking =
				checks.get(runner) ??
				snapshot(runner)
					.catch(() => {})
					.finally(() => checks.delete(runner))
			checks.set(runner, checking)
			const last = cache.get(runner)
			if (!last?.checked || last.connection !== runners.connectionId(runner))
				await Promise.race([checking, new Promise((resolve) => setTimeout(resolve, 2000).unref())])
			const rows = rowsOf(runner)
			const row = rows.find((row) => row.provider === source && row.status === 'current')
			const out = (row?.windows ?? []).filter(
				({ label, remaining, resetsAt }) =>
					remaining <= 0 && !(resetsAt && resetsAt <= Date.now()) && covers(label, id),
			)
			if (!out.length) return ''
			const resets = out.map((window) => window.resetsAt)
			const when = resets.includes(null)
				? 'reset unknown'
				: `resets ${new Date(Math.max(...resets)).toISOString().slice(0, 16).replace('T', ' ')}Z`
			return `${source} on ${runner} shows 0% left (${out.map((window) => window.label).join(', ')}; ${when}), so ${model} may refuse until then.`
		},
		all,
	}
}
/** Which limits each pi provider draws on */
const SOURCES = { 'claude-code': 'Claude', 'openai-codex': 'Codex', antigravity: 'Antigravity' }
const FAMILIES = ['opus', 'sonnet', 'haiku', 'gemini', 'claude', 'gpt']
/** A window named for model families, like "Opus weekly" or "Claude and GPT models 5h", covers only those; one for
 * OAuth apps may not be the one pi draws on, so it covers none */
function covers(label, id) {
	if (/oauth/i.test(label)) return false
	const named = FAMILIES.filter((family) => label.toLowerCase().includes(family))
	return !named.length || named.some((family) => id.toLowerCase().includes(family))
}
