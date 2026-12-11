/**
 * An agent's long parts, which a thread's first open sends cut (a step's output, thought or long arguments, a summary
 * above the messages on screen), made whole when someone opens them
 */
import { createStore } from 'solid-js'
import { api } from './feed.js'
import { messageText } from './message-text.js'
import { report } from './components/notice.js'

/** Each entry fetched whole, its model message by `<agent>/<entry>`; kept for the page's life */
const [wholes, setWholes] = createStore({}, { shallow: true })
/** Asked for, and not answered yet */
const asking = new Set()

/** The whole model message of entry `at` in conversation `agent`: undefined until asked and answered, null if that failed */
export const wholeOf = (agent, at) => wholes[`${agent}/${at}`]

/** Fetches an entry whole, once at a time; someone opening it asks, so a failure is theirs to see */
export function askEntry(agent, at) {
	const key = `${agent}/${at}`
	if (wholes[key] || asking.has(key)) return
	asking.add(key)
	api(`/api/conversations/${agent}?entry=${at}`)
		.then((entry) =>
			setWholes((all) => {
				all[key] = entry.model?.[0] ?? null
			}),
		)
		.catch((error) => {
			// Ended without it: what came cut shows as it is, and opening it asks again
			setWholes((all) => {
				all[key] ??= null
			})
			report(error)
		})
		.finally(() => asking.delete(key))
}

/** Asks for whatever of a step came cut: its output, its thought, its arguments */
export function askWhole(step) {
	if (step?.result?.length) askEntry(step.result.agent, step.result.at)
	if (step?.from) askEntry(step.from.agent, step.from.at)
}

/** A step's output: whole once it's here, else its start and "…" */
export function resultText(step) {
	const result = step?.result
	if (!result?.length) return result?.text
	const whole = wholeOf(result.agent, result.at)
	return whole ? messageText(whole) : `${result.text}…`
}

/** A thought step's text, or a call's arguments: whole once its answer is here, else as it came */
export function thoughtText(step) {
	if (!step?.from) return step?.text
	const block = wholeOf(step.from.agent, step.from.at)?.content?.[step.from.block]
	return block?.thinking ?? `${step.text}…`
}
export function argsOf(step) {
	if (!step?.from) return step?.args
	const whole = wholeOf(step.from.agent, step.from.at)?.content?.find(
		(block) => block.type === 'toolCall' && block.id === step.key,
	)
	return whole?.arguments ?? step.args
}
