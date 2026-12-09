/** Agents' labels and live work, shared by a thread and its runner. */
import { createStore } from 'solid-js'
import { runners } from './lists.js'

export const [doing, setDoing] = createStore({})

export const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** The levels a model can think at on a runner, as the runner reports them; every level for one it hasn't */
export const levelsOf = (runner, model = '') => {
	const known = runner?.thinkingLevels ?? {}
	if (known[model]) return known[model]
	// Only a model named without its provider is looked up by its own name, so another provider's never stands in
	const ids = model.includes('/')
		? []
		: Object.keys(known).filter((ref) => ref.split('/').pop() === model)
	return ids.length === 1 ? known[ids[0]] : THINKING_LEVELS
}

/** A level the model can use, as pi clamps one: the asked level, else the next one up, else the nearest below */
export const clampLevel = (runner, model, level) => {
	if (!level) return level
	const levels = levelsOf(runner, model)
	const at = THINKING_LEVELS.indexOf(level)
	return levels.includes(level)
		? level
		: (levels.find((each) => THINKING_LEVELS.indexOf(each) > at) ?? levels.at(-1))
}

export const thinkingWord = (level) => ({ minimal: 'min', medium: 'med' })[level] ?? level

/** `model:thinking@runner`, as pi names a model, or `ada=model@runner` for a bot: util.js's agentTo, with the thinking split off */
export function agentTo(text) {
	const eq = text.indexOf('='),
		rest = text.slice(eq + 1)
	const at = rest.lastIndexOf('@')
	let model = at < 0 ? rest : rest.slice(0, at),
		thinkingLevel
	const colon = model.lastIndexOf(':')
	if (colon >= 0 && THINKING_LEVELS.includes(model.slice(colon + 1)))
		[model, thinkingLevel] = [model.slice(0, colon), model.slice(colon + 1)]
	return {
		runner: at < 0 ? '' : rest.slice(at + 1),
		...(model && { model }),
		...(thinkingLevel && { thinkingLevel }),
		...(eq > 0 && { name: text.slice(0, eq) }),
	}
}

/** A model by its own name, or with its provider when more than one provider on its runner offers that name */
export const modelWord = (runner, model = '') => {
	const id = model.split('/').pop()
	return runners.find((each) => each.name === runner)?.shared?.includes(id) ? model : id
}

/** How a `to` is written, shown and typed alike, as util.js does: a bot's name, or the thread's agent as
 * `model:thinking@runner`, the model by its own name unless another provider there offers that name too */
export const writtenTo = (to) =>
	to.name ??
	`${modelWord(to.runner, to.model)}${to.thinkingLevel ? `:${to.thinkingLevel}` : ''}@${to.runner}`

/** What you type to ask it: the agent written out, and for a bot `ada=` before it */
export const formatAgent = (to) =>
	`${to.name ? `${to.name}=` : ''}${writtenTo({ ...to, name: undefined })}`

/** A person's name without the `~` the server marks people with, nor the `+github` after their login; any other
 * author as it is */
export const unmarked = (author) =>
	author?.startsWith('~') ? author.slice(1).replace(/\+.*$/, '') : (author ?? '')

/** An author as a message shows it: a person's or bot's name, or an agent written out, older `provider/id` ones too */
export const authorLabel = (author) =>
	author?.includes('@') && !author.startsWith('@') ? writtenTo(agentTo(author)) : unmarked(author)

/** An author in a few words, as an ask's line says it: a bot's or person's name, or an agent's model alone */
export const shortLabel = (author) => {
	if (!author?.includes('@') || author.startsWith('@')) return unmarked(author)
	const to = agentTo(author)
	return to.name ?? (to.model ? modelWord(to.runner, to.model) : author)
}

/** A runner's row for a model, whatever its thinking: a bot's name, or `provider/id@runner`, as /api/runners keys its agents */
export const rowOf = (to) => to.name ?? `${to.model}@${to.runner}`

export const messageText = (message) =>
	(message?.content ?? [])
		.filter((block) => block.type === 'text')
		.map((block) => block.text)
		.join('')

/** The tool call the first of these agents still running is on, as a line: `bash ls` */
export const lastToolCall = (agents) =>
	agents
		.map((agent) => {
			const work = doing[agent.thread]?.[agent.conversation]
			const tool = work?.run && work.tools.at(-1)
			return tool ? `${tool.name} ${touched(tool.args) ?? ''}`.trim() : ''
		})
		.find(Boolean)

/** What a thread is doing right now, in a few words: the call it's on when this page watches it, else its state */
export const liveOf = (thread) =>
	(thread.status === 'working' &&
		lastToolCall(thread.agents.map((agent) => ({ ...agent, thread: thread.id })))) ||
	{
		working: 'working',
		waiting: 'waiting',
		offline: 'offline',
		error: 'failed',
		done: 'answered',
	}[thread.status] ||
	'idle'

export const touched = (args = {}) =>
	args.command ?? args.path ?? args.pattern ?? args.query ?? args.code ?? args.body

/** The chosen model, the runner's default, and every model it offers, once each. */
export const modelsOf = (runner, to) => [
	...new Set([to.model, runner.model, ...(runner.offers ?? [])].filter(Boolean)),
]
