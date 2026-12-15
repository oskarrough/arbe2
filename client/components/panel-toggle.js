/**
 * The two panels' toggles, one icon mirrored: a window with its left column marked for the thread list, its right for
 * the side panel, filled while that panel is open. Each stays in one spot, open or shut.
 *
 * The thread list's open or shut is this device's, like its width; its key, `[` unless rebound, does the same.
 * A phone keeps its own list, a screen under the thread, so neither applies there.
 */
import html from '@solidjs/html'
import { createSignal } from 'solid-js'
import { Icon } from './icons.js'
import { onKey } from '../keys.js'

/** A panel's toggle: `side` says which column the icon marks, `open` fills it */
export const PanelToggle = (props) => html`
	<button
		type="button"
		class=${() => ['ghost', 'round', 'panel-toggle', props.class]}
		aria-label=${() => props.label}
		title=${() => props.label}
		aria-pressed=${() => String(Boolean(props.open))}
		onClick=${(event) => props.onToggle(event)}
	>
		<${Icon} name=${() => `panel-${props.side}${props.open ? '-open' : ''}`} />
	</button>
`

/** The sidebar and each section in it start open until shut in this browser. */
export function sidebarFold(key) {
	let saved = false
	try {
		saved = localStorage.getItem(key) === '1'
	} catch {}
	const [shut, setShut] = createSignal(saved)
	return {
		shut,
		setShut(next) {
			setShut(next)
			try {
				if (next) localStorage.setItem(key, '1')
				else localStorage.removeItem(key)
			} catch {}
		},
	}
}
const { shut: listShut, setShut: setListShut } = sidebarFold('arbe.list-shut')
document.body.classList.toggle('list-shut', listShut())
export { listShut }
export const toggleList = () => {
	const shut = !listShut()
	setListShut(shut)
	document.body.classList.toggle('list-shut', shut)
	// The list, back, widens to fit its rows as it does when the window resizes
	dispatchEvent(new Event('resize'))
}
export const listLabel = () => (listShut() ? 'Show the sidebar' : 'Hide the sidebar')

onKey('list', () => {
	if (matchMedia('(max-width: 700px)').matches) return false
	toggleList()
})

/** The thread list's toggle, at the window's top left over the list's top row, or the first pane's header once it's shut */
export const ListToggle = () => html`
	<${PanelToggle}
		side="left"
		class="list-toggle"
		open=${() => !listShut()}
		label=${() => listLabel()}
		onToggle=${(_event) => toggleList()}
	/>
`
