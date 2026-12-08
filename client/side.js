/**
 * The side column beside a thread: one page at a time, its siblings as tabs (the thread's details, and Notes, Recap, Canvas
 * when their modules are on). The thread's name opens it on Details; its tabs do the rest. A column too
 * narrow for its tabs, or any on a phone, shows the page alone with a back arrow to the list of pages, and a phone
 * opens it on that list. The toggle opens it on the page last used in that thread.
 */
import html from '@solidjs/html'
import { createSignal, For, onSettled, Show, untrack } from 'solid-js'
import { Icon } from './icons.js'
import { PanelToggle } from './panel-toggle.js'
import { Sections } from './sections.js'
import { titleOf } from './lists.js'
import { server } from './server.js'
import { dockNote, isOut } from '../modules/notes/float.js'

const phone = matchMedia('(max-width: 700px)')
export const [onPhone, setOnPhone] = createSignal(phone.matches)
phone.addEventListener('change', () => setOnPhone(phone.matches))

const PAGES = [
	{ key: 'details', label: 'Details' },
	{ key: 'notes', label: 'Notes', title: "This thread's notes" },
	{ key: 'recap', label: 'Recap', title: 'Where this thread stands' },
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
	if (key === 'story') return { ...page, label: 'What happened' }
	if (key === 'list') return { key, label: 'Pages' }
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
/** Shows a page in the thread's column, or closes it with none */
export const openSide = (id, key, entry = undefined) => {
	// The note is in one place at a time: opened in the column, a floating one comes back to it
	if (key === 'notes' && isOut(id)) dockNote(id)
	if (id && key && key !== 'list' && key !== 'story') keepLast(id, key)
	setShown((pages) => {
		const next = new Map(pages)
		if (key) next.set(id, { key, entry })
		else next.delete(id)
		return next
	})
}
export const toggleSide = (id, key) => openSide(id, sideOf(id)?.key === key ? null : key)
/** Opens the column where the toggle does, or shuts it: the list on a phone, else the page last used */
export const toggleShown = (id) =>
	openSide(
		id,
		sideOf(id)
			? null
			: onPhone()
				? 'list'
				: ((isOut(id) && lastOf(id) === 'notes' ? null : lastOf(id)) ?? 'details'),
	)

/**
 * The column's head: a page's name, or the tabs between its pages, the active one closing the column. Where the tabs
 * don't fit, the page's name with a back arrow to the list instead; the tabs stay, hidden, to say when they would.
 */
export const PageTabs = (props) => {
	const [cramped, setCramped] = createSignal(false)
	const narrow = () => onPhone() || cramped()
	let nav, title
	onSettled(() => {
		if (!nav) return
		const fit = () => {
			const tabs = [...nav.children]
			if (!tabs.length) return
			const need = tabs.at(-1).getBoundingClientRect().right - tabs[0].getBoundingClientRect().left
			// The tabs and the name take the same flexible slot, so whichever shows says how wide it is
			const slot = untrack(narrow) ? title : nav
			setCramped(need > slot.clientWidth + 1)
		}
		const watch = new ResizeObserver(fit)
		watch.observe(nav.parentElement)
		return () => watch.disconnect()
	})
	return html`
		<${Show}
			when=${() => pagesOf(props.id).length > 1}
			fallback=${html`<h2>${() => sideOf(props.id)?.label}</h2>`}
		>
			<nav
				ref=${(element) => (nav = element)}
				inert=${narrow}
				aria-hidden=${() => (narrow() ? 'true' : undefined)}
			>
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
			<div hidden=${() => !narrow()} ref=${(element) => (title = element)}>
				<button
					type="button"
					class="ghost small"
					aria-label="All pages"
					onClick=${(_event) => openSide(props.id, 'list')}
				>
					<${Icon} name="back" />
				</button>
				<h2>${() => sideOf(props.id)?.label}</h2>
			</div>
		<//>
	`
}

/** The column's pages as a list, where a narrow column or a phone goes back to */
export function SidePages(props) {
	const id = untrack(() => props.id)
	return html`
		<aside class="side side-pages" aria-label="Pages">
			<${Sections}
				title=${() => (id ? titleOf(id) : 'New thread')}
				sections=${() => pagesOf(id).map((page) => ({ id: page.key, label: page.label, page: () => null }))}
				open=""
				wide=${false}
				search=${false}
				onOpen=${(key) => openSide(id, key)}
				closer=${(_) => html`<${SideToggle} id=${id} />`}
			/>
		</aside>
	`
}

/** Opens and shuts the column from one spot: the thread's header while it's shut, the column's own once it's open, which line up at the window's edge */
export const SideToggle = (props) => html`
	<${PanelToggle}
		side="right"
		class="side-toggle"
		open=${() => Boolean(sideOf(props.id))}
		label=${() => (sideOf(props.id) ? 'Hide the side panel' : 'Show the side panel')}
		onToggle=${(_event) => toggleShown(props.id)}
	/>
`
