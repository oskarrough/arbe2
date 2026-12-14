/**
 * Search's half in the client: Jump (client/components/jump.js) asks here as you type, and lists every thread's
 * messages that match, archived ones included, best first; a row opens its thread scrolled to that message and lights it.
 */
import html from '@solidjs/html'
import { api } from '#client/feed.js'

/** The best matches for `text`, as GET /api/search answers them; Jump's Messages ask here too */
export const searchFor = (text) => api(`/api/search?q=${encodeURIComponent(text)}`)

/** A snippet's matched words, which the server puts between \u0001 and \u0002, as <mark>s */
export const markMatches = (snippet) =>
	snippet.split('\u0001').flatMap((piece, index) => {
		if (!index) return [piece]
		const [match, ...after] = piece.split('\u0002')
		return [html`<mark>${match}</mark>`, after.join('')]
	})

/** A snippet from a little before its first match, so one line shows the match */
export const nearMatch = (snippet) => {
	const at = snippet.indexOf('\u0001')
	if (at <= 24) return snippet
	const from = snippet.slice(at - 12)
	const space = from.indexOf(' ')
	return `…${space >= 0 && space < 12 ? from.slice(space + 1) : from}`
}
