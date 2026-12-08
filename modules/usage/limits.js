/** Shows how much of each runner’s subscriptions is left, in Usage and the runners tool. */
import { windowOf } from './sources.js'
const providers = ['Claude', 'Codex', 'Antigravity']
const FRESH = 5 * 60_000

function summary({ provider, status, windows, fetchedAt }) {
	if (status === 'unknown') return `${provider}: unknown`
	const when = (time) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + 'Z'
	const limits = windows.map(
		({ label, remaining, resetsAt }) =>
			`${label} ${remaining}% left (${resetsAt ? `resets ${when(resetsAt)}` : 'reset unknown'})`,
	)
	return `${provider}: ${status === 'stale' ? 'stale, ' : ''}${limits.join(', ')} as of ${when(fetchedAt)}`
}

export function limits({ runners, known, feed, presence }) {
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
			const timeout = AbortSignal.timeout(10_000)
			const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout
			const result = await runners.call(runner, { op: 'usage' }, { signal }).catch(() => null)
			abortSignal?.throwIfAborted()
			// Each reader can cancel its own call. An older reply cannot overwrite a newer check.
			const now = cache.get(runner)
			if (now?.connection === connection && started >= now.checked) {
				const rows = { ...now.rows }
				for (const provider of providers) {
					const found = result?.[provider]
					const windows = Array.isArray(found)
						? found.flatMap((item) => windowOf(item?.label, item?.remaining, item?.resetsAt))
						: []
					if (windows.length) rows[provider] = { fetchedAt: started, windows, status: 'current' }
					else if (rows[provider]) rows[provider] = { ...rows[provider], status: 'stale' }
				}
				cache.set(runner, { connection, checked: started, rows })
			}
			state = cache.get(runner)
		}
		return providers.map((provider) => {
			const row = state.rows[provider]
			if (!row) return { runner, provider, fetchedAt: null, windows: [], status: 'unknown' }
			const stale =
				!runners.isOnline(runner) ||
				row.windows.some((window) => window.resetsAt && window.resetsAt <= Date.now())
			return { runner, provider, ...row, status: stale ? 'stale' : row.status }
		})
	}
	const all = async () =>
		(await Promise.all(Object.keys(await known()).map((name) => snapshot(name)))).flat()
	/** A window's reset passing turns it stale */
	const minute = feed.source(0)
	setInterval(() => (minute.value = Date.now()), 60_000).unref()
	feed.define('usage-limits', {
		keyOf: (row) => `${row.runner}:${row.provider}`,
		all,
		sources: [presence, minute, cache],
	})
	return {
		async limitsLine(name, signal) {
			return (await snapshot(name, signal)).map(summary).join('; ')
		},
		all,
	}
}
