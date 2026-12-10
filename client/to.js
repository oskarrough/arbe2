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
