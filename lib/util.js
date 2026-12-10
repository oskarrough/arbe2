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
