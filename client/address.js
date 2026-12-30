/**
 * A message's address: `thread/message`, the message's id alone, or a link to it (`?thread=12&message=34`). Ids are
 * counted across the whole house, so a message's own names the thread that wrote it; the thread picks which one shows
 * it, as a fork shows its parent's. Answers `{thread?, message}`, or null for anything else.
 */
export function addressOf(text) {
	const value = String(text).trim()
	const [, thread, message] = /^#?(?:(\d+)\/)?(\d+)$/.exec(value) ?? []
	if (message) return { ...(thread && { thread: Number(thread) }), message: Number(message) }
	if (!/[?&]message=\d/.test(value)) return null
	let search
	try {
		search = new URL(value, 'http://arbe').searchParams
	} catch {
		return null
	}
	const at = Number(search.get('message'))
	const id = Number(search.get('thread'))
	return Number.isInteger(at) && at > 0 ? { ...(id > 0 && { thread: id }), message: at } : null
}

export const widgetPath = (thread, name) => `/?thread=${thread}&widget=${encodeURIComponent(name)}`

/** Only a standalone link to this house embeds a live widget. */
export function widgetLink(text, base) {
	const link = text?.trim()
	if (!link || !/^(?:https?:\/\/|\/\?)[^\s]+$/.test(link) || !URL.canParse(link, base)) return null
	const url = new URL(link, base)
	if (
		url.origin !== new URL(base).origin ||
		url.pathname !== '/' ||
		url.hash ||
		url.searchParams.size !== 2
	)
		return null
	return widgetAddress(url.searchParams)
}

export function widgetAddress(params) {
	const thread = Number(params.get('thread'))
	const name = params.get('widget')
	return Number.isSafeInteger(thread) &&
		thread > 0 &&
		name &&
		name.trim() === name &&
		name.length <= 100 &&
		!name.includes('\0')
		? { thread, name }
		: null
}
