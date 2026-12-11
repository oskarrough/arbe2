export function requiredText(value, name) {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`${name} is required`)
	return value.trim()
}

/** One line for the person; callers keep the original error in their log. */
export function errorLine(error, where = undefined) {
	if (where) console.error(`${where}:`, error)
	const message = String(error?.message ?? error ?? '').trim()
	return (
		message
			.split(/[\r\n\u2028\u2029]|; (?:stack|details)=/)[0]
			.replace(/^(?:\w*Error):\s*/, '')
			.slice(0, 300) || 'No reason was given.'
	)
}

/**
 * A caller's own key, namespaced by its scope so two scopes' keys never share a receipt: a message's `post {id}/{key}`
 * is reused by a retry or Matrix's event id; a hook's `hook {task}/{digest}` is its own; a thread's `create thread/{key}` by nothing else.
 */
export function scopedKey(scope, key) {
	if (key === undefined) return undefined
	if (typeof key !== 'string' || !key || key.length > 100)
		throw new Error('key must be a string of 1 to 100 characters')
	return `${scope}/${key}`
}
