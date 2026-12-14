/** Shows what threads spent and, if you choose to share them, the limits on your subscriptions. */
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
