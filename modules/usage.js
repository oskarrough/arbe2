/**
 * Shows what threads spent and, if you choose to share them, the limits on your subscriptions.
 *
 * Tokens are the honest number. Cost is list price, as pi prices each model, since a Claude Code or ChatGPT login
 * bills none of it.
 *
 * Share subscription limits, in Settings → Usage, is off by default (`usage.limits` in arbe.json). It shares the
 * percentages and reset times with everyone in the house, and agents get them from `runners`. The house's own runner
 * follows that setting, as do runners started separately with the same settings and owner key, connecting to the
 * local port or the house's published HTTPS address. Other runners share once their own arbe.json has `usage` on
 * and names the house's exact address: `"usage": { "limitsFor": ["https://your-house.ts.net"] }`, then a restart.
 * Read-only runners share nothing.
 */
export const on = true
export { runner } from './usage/sources.js'

export async function server(core) {
	const { ledger } = await import('./usage/ledger.js')
	const spend = ledger(core)
	const share = core.config.usage?.limits === true
	const limits = share ? (await import('./usage/limits.js')).limits(core) : null
	return {
		...spend,
		...limits,
		settings: { limits: share },
		serve(thread, query, body) {
			if (!query.has('limits')) return spend.serve(thread, query, body)
			if (body !== undefined || thread !== undefined) throw new Error('Use GET /api/usage?limits')
			if (!limits)
				throw Object.assign(new Error('Subscription limits are not shared'), { status: 403 })
			return limits.all()
		},
	}
}
