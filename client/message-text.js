/** A pi message's text, alike on the runner, in the house and on the page */

const text = (message) =>
	typeof message?.content === 'string'
		? message.content
		: (message?.content ?? [])
				.filter((part) => part.type === 'text')
				.map((part) => part.text)
				.join('')

/**
 * Claude Code writes `(no content)` for a reply with no text, then drops that reply when the history comes back,
 * so pi-claude-code finds one user message fewer than pi has and refuses every later turn
 * after that empty reply. It means the agent said nothing.
 */
export const saidNothing = (message) =>
	message?.role === 'assistant' &&
	Array.isArray(message.content) &&
	message.content.every((part) => part.type === 'text') &&
	text(message) === '(no content)'

/** What a message says, its text blocks joined; a reply that said nothing says '' */
export const messageText = (message) => (saidNothing(message) ? '' : text(message))
