/**
 * The side column beside a thread: one page at a time, its siblings as tabs (the thread's details, its
 * agents' steps, and Canvas when its module is on). The thread's name opens it on Details; its tabs do the rest, on a phone too. The toggle
 * opens it on the page last used in that thread.
 */
import html from '@solidjs/html'
import { createSignal, For, Show } from 'solid-js'
import { PanelToggle } from './components/panel-toggle.js'
import { blurTyping } from './components/popover.js'
import { server } from './server.js'
import { onKey } from './keys.js'
import { current, inboxColumn, page } from './router.js'

const phone = matchMedia('(max-width: 700px)')
export const [onPhone, setOnPhone] = createSignal(phone.matches)
phone.addEventListener('change', () => setOnPhone(phone.matches))

export const inboxBeside = () =>
	inboxColumn() && page().kind === 'threads' && !onPhone() && server().modules.includes('inbox')

const PAGES = [
	{ key: 'details', label: 'Details' },
	{ key: 'steps', label: 'Steps', title: 'What its agents did, call by call' },
	{ key: 'canvas', label: 'Canvas', title: "This thread's canvas" },
]
/** A thread's pages: its details always, the rest once it exists and their modules are on */
const pagesOf = (id) =>
	PAGES.filter(
		(page) =>
			page.key === 'details' ||
			(id && (page.key === 'steps' || server().modules.includes(page.key))),
	)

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
export const openSide = (id, key, section = '') => {
	if (onPhone() && !key && history.state?.side === id) return history.back()
	if (onPhone() && key && !shown().has(id)) history.pushState({ side: id }, '', location.href)
	if (id && key && shown().get(id)?.key !== key) keepLast(id, key)
	if (key && onPhone()) blurTyping()
	setShown((pages) => {
		const next = new Map(pages)
		if (key) next.set(id, { key, section })
		else next.delete(id)
		return next
	})
}
addEventListener('popstate', (event) => {
	if (onPhone() && !event.state?.side && shown().size) setShown(new Map())
})
/** Details opens on its list unless a menu asks for a particular section. */
export const sideSection = (id) => shown().get(id)?.section ?? ''
/** The phone bar's ‹ steps back through Settings from the prompt, then the list, then the thread. */
export const sideBack = (id) => {
	const section = sideSection(id)
	if (!section) return openSide(id, null)
	openSide(
		id,
		'details',
		section === 'prompt' ? 'settings' : section.startsWith('run/') ? 'insights' : '',
	)
}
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

/** Opens the column from the thread's header and shuts it from the column's, at the same spot; a phone leaves it to
 * the bar's ‹ */
export const SideToggle = (props) => html`
	<${PanelToggle}
		side="right"
		class="side-toggle"
		open=${() => Boolean(sideOf(props.id))}
		label=${() => (sideOf(props.id) ? 'Hide the side panel' : 'Show the side panel')}
		onToggle=${(_event) => toggleShown(props.id)}
	/>
`
