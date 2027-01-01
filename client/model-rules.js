/** Model rules (anyone, people only, nobody) and subscription reserves, shared by server and client. */

export const MODEL_ACCESS = ['anyone', 'people', 'nobody']
export const SUBSCRIPTIONS = ['Claude', 'Codex', 'Antigravity']

/** Which subscription each pi provider draws on. */
export const SUBSCRIPTION_FOR_PROVIDER = {
	'claude-code': 'Claude',
	'openai-codex': 'Codex',
	antigravity: 'Antigravity',
}

const FAMILIES = ['opus', 'sonnet', 'haiku', 'gemini', 'claude', 'gpt']

/** A window named for model families, like "Opus weekly" or "Claude and GPT models 5h", covers only those; one for
 * OAuth apps may not be the one pi draws on, so it covers none. */
export function covers(label, id) {
	if (/oauth/i.test(label)) return false
	const named = FAMILIES.filter((family) => label.toLowerCase().includes(family))
	return !named.length || named.some((family) => id.toLowerCase().includes(family))
}

/** Which subscription a `provider/model` ref draws on, if any. */
export function subscriptionOf(model = '') {
	const slash = model.indexOf('/')
	if (slash < 1) return null
	const provider = SUBSCRIPTION_FOR_PROVIDER[model.slice(0, slash)]
	return provider ? { provider, id: model.slice(slash + 1) } : null
}

/** Validate one model rule pattern: `*`, `provider`, `provider/*`, `provider/prefix*`, or `provider/model`. */
export function validateRulePattern(given) {
	if (typeof given !== 'string') throw new Error('Model rule pattern must be text')
	const pattern = given.trim()
	if (!pattern) throw new Error('Model rule pattern cannot be empty')
	if (/\s/.test(pattern)) throw new Error(`Model rule "${pattern}" cannot contain spaces`)
	const star = pattern.indexOf('*')
	if (star !== -1 && star !== pattern.length - 1)
		throw new Error(`Model rule "${pattern}" may only put * at the end`)
	return pattern
}

/** Validate a map of model rules as saved in arbe.json. */
export function validateModelRules(given) {
	if (!given || typeof given !== 'object' || Array.isArray(given))
		throw new Error('models.rules must be an object')
	const clean = {}
	for (const [rawPattern, access] of Object.entries(given)) {
		const pattern = validateRulePattern(rawPattern)
		if (!MODEL_ACCESS.includes(access))
			throw new Error(`Model rule for "${pattern}" must be anyone, people, or nobody`)
		clean[pattern] = access
	}
	return clean
}

/** Validate a map of per-subscription reserves (1–99% used) as saved in arbe.json. */
export function validateReserve(given) {
	if (!given || typeof given !== 'object' || Array.isArray(given))
		throw new Error('models.reserve must be an object')
	const clean = {}
	for (const [provider, raw] of Object.entries(given)) {
		if (!SUBSCRIPTIONS.includes(provider))
			throw new Error(`Reserve provider "${provider}" must be one of: ${SUBSCRIPTIONS.join(', ')}`)
		if (raw === null || raw === undefined || raw === '') continue
		const value = Number(raw)
		if (!Number.isInteger(value) || value < 1 || value > 99)
			throw new Error(`Reserve for ${provider} must be a whole number from 1 to 99`)
		clean[provider] = value
	}
	return clean
}

/**
 * Most-specific rule matching `ref` (`provider/model`), or `'anyone'` when none match.
 * Exact `provider/model` beats any wildcard; among wildcards and bare providers, the longest literal prefix wins.
 */
export function modelRule(ref, rules) {
	if (!ref || !rules) return 'anyone'
	const target = ref.trim().toLowerCase()
	let bestScore = -1
	let best = 'anyone'
	for (const [rawPattern, access] of Object.entries(rules)) {
		if (!MODEL_ACCESS.includes(access)) continue
		const pattern = rawPattern.trim().toLowerCase()
		if (!pattern) continue
		let score = -1
		if (pattern === '*') {
			score = 0
		} else if (!pattern.includes('/') && !pattern.includes('*')) {
			if (target.startsWith(`${pattern}/`)) score = pattern.length + 1
		} else if (pattern.endsWith('*')) {
			const prefix = pattern.slice(0, -1)
			if (target.startsWith(prefix)) score = prefix.length
		} else if (target === pattern) {
			score = Number.POSITIVE_INFINITY
		}
		if (score >= bestScore && score !== -1) {
			bestScore = score
			best = access
		}
	}
	return best
}

/**
 * Whether a runner's subscription reading is past `reservePercent` used for `modelId`.
 * Checks both current and stale readings so an old reading past the reserve keeps holding until its reset time;
 * windows whose reset time has already passed no longer block.
 */
export function reserveHit(row, modelId, reservePercent, now = Date.now()) {
	if (!row || !Array.isArray(row.windows) || !row.windows.length) return null
	if (!Number.isFinite(reservePercent) || reservePercent < 1 || reservePercent > 99) return null
	const windows = row.windows
		.filter(({ label, remaining, resetsAt }) => {
			if (resetsAt && resetsAt <= now) return false
			const used = Math.round((100 - remaining) * 10) / 10
			return used >= reservePercent && covers(label, modelId)
		})
		.map((window) => ({
			...window,
			used: Math.round((100 - window.remaining) * 10) / 10,
		}))
	if (!windows.length) return null
	const resets = windows.map((window) => window.resetsAt)
	const resetsAt = resets.includes(null) ? null : Math.max(...resets)
	return {
		provider: row.provider,
		runner: row.runner,
		reserve: reservePercent,
		windows,
		resetsAt,
	}
}

export function formatUtcTime(time) {
	return `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')}Z`
}

export function ruleReason(model, access) {
	return access === 'nobody'
		? `${model} is set to nobody in model rules.`
		: `${model} is set to people only in model rules.`
}

export function reserveReason(hit) {
	const details = hit.windows.map(({ label, used }) => `${label} ${used}% used`).join(', ')
	const when = hit.resetsAt ? `resets ${formatUtcTime(hit.resetsAt)}` : 'reset unknown'
	return `${hit.provider} on ${hit.runner} is past the ${hit.reserve}% reserve (${details}; ${when}).`
}
