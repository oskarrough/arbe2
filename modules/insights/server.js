/**
 * Explore activity and spending, and let agents query every thread with read-only SQL.
 *
 * Tokens are the honest number. Cost is list price, as pi prices each model, since a Claude Code or ChatGPT login
 * bills none of it.
 *
 * Share subscription limits, in Settings → Insights, is off by default (`insights.limits` in arbe.json). It shares the
 * percentages and reset times with everyone in the house, and agents get them from `runners`. The house's own runner
 * follows that setting, as do runners started separately with the same settings and owner key, connecting to the
 * local port or the house's published HTTPS address. Other runners share once their own arbe.json has `insights` on
 * and names the house's exact address: `"insights": { "limitsFor": ["https://your-house.ts.net"] }`, then a restart.
 * Read-only runners share nothing.
 */
export const on = true
export { runner } from './sources.js'

export async function server(core) {
	const { ledger } = await import('./ledger.js')
	const { queries } = await import('./queries.js')
	const sql = queries(core)
	const spend = ledger(core)
	const share = core.config.insights?.limits === true
	const limits = share ? (await import('./limits.js')).limits(core) : null
	return {
		spent: spend.spent,
		extension: sql.extension,
		...limits,
		settings: { limits: share },
		serve(thread, query, body) {
			if (query.has('sql') || query.has('schema')) return sql.serve(thread, query, body)
			if (!query.has('limits')) return spend.serve(thread, query, body)
			if (body !== undefined || thread !== undefined)
				throw new Error('Use GET /api/insights?limits')
			if (!limits)
				throw Object.assign(new Error('Subscription limits are not shared'), { status: 403 })
			return limits.all()
		},
	}
}
