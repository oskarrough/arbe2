/** Reading an agent as it's typed, alike in the house, its CLI and the page */

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/**
 * `model:thinking@runner`, each part but the runner optional; `ada=model@runner` asks the bot ada as that. A word
 * with no `@` is a runner, for its default model; a model alone is read as `model@`, its runner left blank.
 */
export const agentTo = (text) => {
	const eq = text.indexOf('=')
	const agent = text.slice(eq + 1)
	const at = agent.lastIndexOf('@')
	let model = at < 0 ? '' : agent.slice(0, at),
		thinking
	const colon = model.lastIndexOf(':')
	if (colon >= 0 && THINKING_LEVELS.includes(model.slice(colon + 1)))
		[model, thinking] = [model.slice(0, colon), model.slice(colon + 1)]
	return {
		runner: agent.slice(at + 1),
		...(model && { model }),
		...(thinking && { thinking }),
		...(eq > 0 && { name: text.slice(0, eq) }),
	}
}

/** How a `to` is written, shown and typed alike: a bot's name, or the thread's agent as `model:thinking@runner`, the
 * model by its own name without its provider */
export const writtenTo = (to) =>
	to &&
	(to.name ?? `${to.model.split('/').pop()}${to.thinking ? `:${to.thinking}` : ''}@${to.runner}`)
/** A `to` as an agent is told it, to type back: written out with the model's provider, since two providers can offer one model */
export const exactTo = (to) =>
	to && (to.name ?? `${to.model}${to.thinking ? `:${to.thinking}` : ''}@${to.runner}`)
/** The thread's own agent's key among its agents; bots are keyed by their home thread's id */
export const AGENT = 'agent'
/** Whom a message asks, as it stores it: a bot by its home's id, so a rename can't lose it, else as written */
export const storedTo = (to) => (to.home ? String(to.home) : writtenTo(to))
/** The key among a thread's agents of one a message asks, as stored: any with an `@` is the thread's agent */
export const storedAgentKey = (stored) => (stored.includes('@') ? AGENT : stored)
/** The key among a thread's agents of one a `to` asks: a bot's home, or the thread's agent */
export const agentKeyFor = (to) => storedAgentKey(storedTo(to))
