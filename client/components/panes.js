/**
 * A thing you open: its top page, a page opened from it that leads back, and a close on both. The popovers and the side
 * column share it. The top page stays mounted under the one opened over it, keeping its scroll and draft. Its head is
 * its `title`, or `head` in its place (the side column's tabs), then its `actions`; the opened page's header ends with its `detailActions`. `closer` makes what stands in for
 * the × on both; `closeLeads` puts it first on the top page, at the top left, as the side column does, and leaves a page
 * opened over it its ‹ alone. A `sheet` (Settings, Scheduled tasks) has one header for both pages:
 * the × leads the top page and ‹ leads the opened page. `beside` sets them side by side: the × ends the opened
 * page's header instead, and ‹ appears only when `back` says it leads somewhere.
 */
import html from '@solidjs/html'
import { Icon } from './icons.js'
import { createEffect, createMemo, onSettled, Show } from 'solid-js'

export function Panes(props) {
	let back, origin
	// Side by side, nothing covers the top page, so focus stays where it was
	const opened = createMemo(() => !props.beside && props.open)
	// A new choice can re-read open without changing it; only entering/leaving moves focus.
	createEffect(opened, (open) => {
		if (open) origin = document.activeElement
		onSettled(() => {
			if (open) back?.focus({ preventScroll: true })
			else if (origin?.isConnected) origin.focus({ preventScroll: true })
		})
	})
	const covered = () => Boolean(props.open) && !props.beside
	const backs = () => !props.beside || Boolean(props.back)
	const cross = () =>
		html`<button
			type="button"
			class="ghost round close"
			aria-label="Close"
			onClick=${(event) => props.onClose(event)}
		>
			<${Icon} name="close" />
		</button>`
	const close = () => (props.sheet ? '' : (props.closer?.() ?? cross()))
	const leading = () => (props.closeLeads ? close() : '')
	const trailing = () => (props.closeLeads ? '' : close())
	return html`
		<div
			class=${() => ['panes', { beside: props.beside }]}
			onKeyDown=${(event) => {
				if (event.key !== 'Escape' || !props.open || !backs()) return
				// A popover opened over these panes, as Settings from a link here, is what Escape closes
				const over = [...document.querySelectorAll(':popover-open')]
				if (over.some((popover) => !popover.contains(event.currentTarget))) return
				event.preventDefault()
				event.stopPropagation()
				props.onBack()
			}}
		>
			<section
				inert=${() => covered()}
				aria-hidden=${() => (covered() ? 'true' : undefined)}
				style=${() => ({ visibility: covered() ? 'hidden' : 'visible' })}
			>
				<header>
					${() => (props.sheet && (!props.beside || !props.open) ? cross() : '')} ${leading()}
					${() => props.head ?? html`<h2>${() => props.title}</h2>`} ${() => props.actions}
					${trailing()}
				</header>
				<div>${() => props.children}</div>
			</section>
			<${Show} when=${() => props.open}>
				<section aria-label=${() => props.detailTitle}>
					<header>
						<${Show} when=${backs}>
							<button
								type="button"
								class="ghost round"
								aria-label=${() => `Back to ${props.title}`}
								ref=${(element) => (back = element)}
								onClick=${(event) => props.onBack(event)}
							>
								<${Icon} name="back" />
							</button>
						<//>
						<h2>${() => props.detailTitle}</h2>
						${() => props.detailActions}
						${() => (props.sheet && props.beside ? cross() : props.closeLeads ? '' : close())}
					</header>
					<div>${() => props.detail}</div>
				</section>
			<//>
		</div>
	`
}
