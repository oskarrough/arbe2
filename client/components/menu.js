/**
 * A thing's menu: a thread row's, a bot row's, the title pill's, a message's. One list of items, `{label, run,
 * disabled}`, `null` for a separator, `false`/`undefined` for one left out. The Arbe app draws it as the system's own
 * menu; a browser as a popover at the pointer, run by the same keys as Cmd-K's list. It opens on a right-click, a
 * long press on touch, or the context-menu key or Shift-F10 on a focused row. A field keeps the browser's own menu.
 */
import html from '@solidjs/html'
import { createEffect, createSignal, For, onSettled, Show } from 'solid-js'
import { desktopMenu } from '../desktop.js'
import { Icon } from './icons.js'
import { listKeys } from '../list-keys.js'
import { report } from './notice.js'

/** How long a finger rests before the menu opens, and how far it may drift meanwhile */
const PRESS = 500
const DRIFT = 10

/** What's open: its items, where it sits, and who opened it, which gets focus back */
const [open, setOpen] = createSignal(
	/** @type {{ items: any[], x: number, y: number, right: number, opener?: HTMLElement } | null} */ (
		null
	),
)
let panel
/** @type {(restore?: boolean) => void} */
let close = () => {}
/** When the context-menu key last opened one, so its own contextmenu event that follows doesn't open it again */
let keyedAt = -Infinity

/** No separator first, last or twice */
const tidy = (items) => {
	const shown = []
	for (const item of items) {
		if (item === false || item === undefined) continue
		if (item === null) {
			if (shown.length && shown.at(-1) !== null) shown.push(null)
			continue
		}
		shown.push(item)
	}
	if (shown.at(-1) === null) shown.pop()
	return shown
}

/** Shows `items` at a point, or under `element` when the keys opened it; returns whether there was anything to show */
function showMenu(items, { x, y, right = x, opener }) {
	const shown = tidy(items || [])
	if (!shown.length) return false
	if (desktopMenu) {
		desktopMenu(shown.map((item) => item?.label ?? ''))
			.then((picked) => (picked >= 0 && !shown[picked].disabled ? shown[picked].run() : undefined))
			.catch(report)
		return true
	}
	if (!panel) return false
	setOpen({ items: shown, x, y, right, opener })
	return true
}

const inField = (target) => target.closest?.('input, textarea, [contenteditable]')
const below = (element) => {
	const rect = element.getBoundingClientRect()
	return { x: rect.left, y: rect.bottom + 4, right: rect.right, opener: element }
}

/** The title pill's "…": the open thread's menu, for whoever doesn't know to right-click; a second press closes it */
export const MoreButton = (props) => html`
	<button
		type="button"
		class="ghost more"
		aria-label="More"
		title="More"
		aria-haspopup="listbox"
		onClick=${(event) => {
			const button = event.currentTarget
			if (open()?.opener === button && panel?.matches(':popover-open')) return close()
			showMenu(props.items, below(button))
		}}
	>
		<${Icon} name="more" />
	</button>
`

/**
 * A `ref` that gives `element` its menu. `itemsOf(element, target)` builds the items when it opens; returning nothing
 * leaves the browser's own menu, as a message does over an image or a link.
 */
export const withMenu = (itemsOf) => (element) => {
	const items = (target) => (inField(target) ? undefined : itemsOf(element, target))
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let pressing
	let pressed = false
	let start = { x: 0, y: 0 }
	const stop = () => {
		clearTimeout(pressing)
		pressing = undefined
	}
	/** A press that opened the menu takes the tap that ends it, and any selection it began */
	const opened = (target, x, y) => {
		stop()
		if (pressed) return true
		const list = items(target)
		if (!list || !showMenu(list, { x, y, opener: element })) return false
		pressed = true
		document.getSelection()?.removeAllRanges()
		const swallow = (event) => {
			event.preventDefault()
			event.stopPropagation()
		}
		element.addEventListener('click', swallow, { capture: true, once: true })
		addEventListener('selectstart', swallow, { capture: true })
		const done = () => {
			removeEventListener('selectstart', swallow, { capture: true })
			setTimeout(() => element.removeEventListener('click', swallow, { capture: true }), 400)
		}
		addEventListener('pointerup', done, { once: true })
		addEventListener('pointercancel', done, { once: true })
		return true
	}
	element.addEventListener('pointerdown', (event) => {
		if (event.pointerType === 'mouse' || event.button !== 0 || !event.isPrimary) return
		pressed = false
		start = { x: event.clientX, y: event.clientY }
		const target = event.target
		stop()
		pressing = setTimeout(() => opened(target, start.x, start.y), PRESS)
	})
	element.addEventListener('pointermove', (event) => {
		if (pressing && Math.hypot(event.clientX - start.x, event.clientY - start.y) > DRIFT) stop()
	})
	for (const end of ['pointerup', 'pointercancel', 'pointerleave'])
		element.addEventListener(end, stop)
	element.addEventListener('contextmenu', (event) => {
		// Android's own long press: the press above already opened, or opens now
		if (/** @type {PointerEvent} */ (event).pointerType === 'touch') {
			if (opened(event.target, start.x, start.y)) event.preventDefault()
			return
		}
		const list = items(event.target)
		if (!list) return
		// The context-menu key's own event, after its keydown already opened the menu under the row
		if (open()?.opener === element && performance.now() - keyedAt < 500)
			return event.preventDefault()
		const at =
			event.button === 2 || event.clientX || event.clientY
				? { x: event.clientX, y: event.clientY, opener: element }
				: below(element)
		if (showMenu(list, at)) event.preventDefault()
	})
	element.addEventListener('keydown', (event) => {
		if (!(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return
		if (event.target !== element) return
		const list = items(event.target)
		if (!list || !showMenu(list, below(element))) return
		keyedAt = performance.now()
		event.preventDefault()
	})
}

/** Sits at the point, flipped to its left or above it where it wouldn't fit; a phone shows it as a bottom sheet */
function placeMenu(at) {
	if (matchMedia('(max-width: 700px)').matches) return panel.removeAttribute('style')
	const { offsetWidth: width, offsetHeight: height } = panel
	const left = at.x + width <= innerWidth - 8 ? at.x : at.right - width
	const up = at.y + height > innerHeight - 8 && at.y - height >= 8
	Object.assign(panel.style, {
		transformOrigin: `${left === at.x ? 'left' : 'right'} ${up ? 'bottom' : 'top'}`,
		left: `${Math.max(8, Math.min(left, innerWidth - width - 8))}px`,
		top: `${Math.max(8, up ? at.y - height : Math.min(at.y, innerHeight - height - 8))}px`,
		bottom: 'auto',
	})
}

/** The one menu the page shows; mounted once beside Jump */
export function Menu() {
	let list
	close = (restore = true) => {
		if (!panel?.matches(':popover-open')) return
		panel.hidePopover()
		if (restore) open()?.opener?.focus({ preventScroll: true })
	}
	const pick = (item) => {
		if (item.disabled) return
		close()
		Promise.resolve()
			.then(() => item.run())
			.catch(report)
	}
	const keys = listKeys({
		field: () => panel,
		list: () => list,
		fresh: () => open(),
		escape: () => close(),
	})
	// Each opening: shown, placed, then the keys go to it
	createEffect(open, (at) => {
		if (!at) return
		if (!panel.matches(':popover-open')) panel.showPopover()
		placeMenu(at)
		panel.focus({ preventScroll: true })
	})
	onSettled(() => {
		// The "…" that opened it closes it itself
		const outside = (event) =>
			panel.contains(event.target) ||
			(event.type === 'pointerdown' && event.target.closest?.('.more') === open()?.opener) ||
			close(false)
		const blur = () => close(false)
		addEventListener('pointerdown', outside, true)
		addEventListener('scroll', outside, true)
		addEventListener('resize', blur)
		addEventListener('blur', blur)
		return () => {
			removeEventListener('pointerdown', outside, true)
			removeEventListener('scroll', outside, true)
			removeEventListener('resize', blur)
			removeEventListener('blur', blur)
			close = () => {}
		}
	})
	return html`
		<div
			class="popover model-picker menu"
			popover="manual"
			tabindex="-1"
			ref=${(element) => (panel = element)}
			onKeyDown=${(event) => {
				if (event.key === 'Tab') return close()
				keys.keydown(event)
			}}
		>
			<div class="model-controls">
				<ul role="listbox" aria-label="Actions" ref=${(element) => (list = element)}>
					<${For} each=${() => open()?.items ?? []} keyed=${false}>
						${(item) => html`
							<${Show} when=${() => item() !== null} fallback=${html`<li role="separator"></li>`}>
								<li role="presentation">
									<button
										type="button"
										role="option"
										tabindex="-1"
										class="ghost model"
										disabled=${() => !!item()?.disabled}
										onMouseDown=${(event) => event.preventDefault()}
										onClick=${() => pick(item())}
									>
										<span>${() => item()?.label}</span>
									</button>
								</li>
							<//>
						`}
					<//>
				</ul>
			</div>
		</div>
	`
}
