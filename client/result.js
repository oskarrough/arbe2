/** A step's output, which a thread's first open sends cut when it's long, made whole when someone opens the step */
import { createStore } from 'solid-js'
import { api } from './feed.js'
import { messageText } from './agent.js'
import { report } from './notice.js'

/** Each long output fetched whole, by `<agent>/<entry>`; kept for the page's life */
const [wholes, setWholes] = createStore({}, { shallow: true })
/** Asked for, and not answered yet */
const asking = new Set()

const keyOf = (result) => `${result.agent}/${result.at}`

/** Fetches a cut output whole, once at a time; a person opening the step asks, so a failure is theirs to see */
export function askWhole(step) {
	const result = step?.result
	if (!result?.length) return
	const key = keyOf(result)
	if (wholes[key] !== undefined || asking.has(key)) return
	asking.add(key)
	api(`/api/conversations/${result.agent}?entry=${result.at}`)
		.then((entry) =>
			setWholes((all) => {
				all[key] = messageText(entry.model?.[0])
			}),
		)
		.catch(report)
		.finally(() => asking.delete(key))
}

/** A step's output: whole once it's here, else its start and "…" */
export function resultText(step) {
	const result = step?.result
	if (!result?.length) return result?.text
	return wholes[keyOf(result)] ?? `${result.text}…`
}
