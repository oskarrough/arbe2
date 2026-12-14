/**
 * The side column beside a thread: one page at a time, its siblings as tabs (the thread's details, and Canvas
 * when its module is on). The thread's name opens it on Details; its tabs do the rest, on a phone too. The toggle
 * opens it on the page last used in that thread.
 */
import html from '@solidjs/html'
import { createSignal, For, Show } from 'solid-js'
import { PanelToggle } from './components/panel-toggle.js'
import { blurTyping } from './components/popover.js'
import { server } from './server.js'
import { keyHint, onKey } from './keys.js'
import { Icon } from './components/icons.js'
import { current, page } from './router.js'

const phone = matchMedia('(max-width: 700px)')
export const [onPhone, setOnPhone] = createSignal(phone.matches)
phone.addEventListener('change', () => setOnPhone(phone.matches))

const PAGES = [
	{ key: 'details', label: 'Details' },
	{ key: 'canvas', label: 'Canvas', title: "This thread's canvas" },
]
/** A thread's pages: its details always, the rest once it exists and their modules are on */
const pagesOf = (id) =>
	PAGES.filter((page) => page.key === 'details' || (id && server().modules.includes(page.key)))

/** The page each thread's column shows; a thread with none has it closed */
const [shown, setShown] = createSignal(new Map())
export const sideOf = (id) => {
	const page = shown().get(id)
	if (!page) return undefined
	const { key } = page
	const pages = pagesOf(id)
	return pages.find((page) => page.key === key) ?? pages[0]
}
/** The page each thread's column showed last, for the toggle to open it on again, kept per device; Details isn't kept */
const LAST = 'side-last'
const lastOf = (id) => JSON.parse(localStorage.getItem(LAST) ?? '{}')[id]
const keepLast = (id, key) => {
	const { [id]: _, ...rest } = JSON.parse(localStorage.getItem(LAST) ?? '{}')
	const kept = Object.entries(key === 'details' ? rest : { ...rest, [id]: key }).slice(-200)
	localStorage.setItem(LAST, JSON.stringify(Object.fromEntries(kept)))
}
/** Shows a page in the thread's column, or closes it with none; on a phone it lies over the thread, so opening it is a
 * step that back closes */
export const openSide = (id, key) => {
	if (onPhone() && !key && history.state?.side === id) return history.back()
	if (onPhone() && key && !shown().has(id)) history.pushState({ side: id }, '', location.href)
	if (id && key) keepLast(id, key)
	if (key && onPhone()) blurTyping()
	setShown((pages) => {
		const next = new Map(pages)
		if (key) next.set(id, { key })
		else next.delete(id)
		return next
	})
}
addEventListener('popstate', (event) => {
	if (onPhone() && !event.state?.side && shown().size) setShown(new Map())
})
/** A side page opened a page deeper says how to step back, which a phone's bar ‹ takes before closing the column */
const [deeper, setDeeper] = createSignal(new Map())
export const onSideBack = (id, way) => {
	setDeeper((ways) => new Map(ways).set(id, way))
	return () =>
		setDeeper((ways) => {
			if (ways.get(id) !== way) return ways
			const next = new Map(ways)
			next.delete(id)
			return next
		})
}
/** Whether the column shows a page deeper than its list */
export const sideDeeper = (id) => Boolean(deeper().get(id)?.open())
/** The bar's ‹ beside the column: a page back, or the column shut */
export const sideBack = (id) => (sideDeeper(id) ? deeper().get(id).back() : openSide(id, null))
export const toggleSide = (id, key) => openSide(id, sideOf(id)?.key === key ? null : key)
/** Opens the column on the page last used, or shuts it */
export const toggleShown = (id) => openSide(id, sideOf(id) ? null : (lastOf(id) ?? 'details'))

onKey('side', () => {
	if (onPhone() || page().kind !== 'threads') return false
	toggleShown(current())
})

/** The column's head: the tabs between its pages, the active one closing the column; nothing when it's alone, as the
 * thread's name already says whose details these are */
export const PageTabs = (props) => html`
	<${Show} when=${() => pagesOf(props.id).length > 1} fallback="">
		<nav>
			<${For} each=${() => pagesOf(props.id)}>
				${(page) => html`
					<button
						type="button"
						class="ghost small"
						aria-pressed=${() => String(sideOf(props.id)?.key === page.key)}
						onClick=${(_event) => toggleSide(props.id, page.key)}
					>
						${page.label}
					</button>
				`}
			<//>
		</nav>
	<//>
`

/** The column's own ×, at its top left; a phone leaves it to the bar's ‹ */
export const SideClose = (props) => html`
	<button
		type="button"
		class="ghost round close side-close"
		aria-label="Close the side panel"
		title=${() => `Close the side panel ${keyHint('side')}`.trim()}
		onClick=${(_event) => openSide(props.id, null)}
	>
		<${Icon} name="close" />
	</button>
`

/** Opens the column from the thread's header, and shuts it from there on the key that also does */
export const SideToggle = (props) => html`
	<${PanelToggle}
		side="right"
		class="side-toggle"
		open=${() => Boolean(sideOf(props.id))}
		label=${() => (sideOf(props.id) ? 'Hide the side panel' : 'Show the side panel')}
		onToggle=${(_event) => toggleShown(props.id)}
	/>
`
