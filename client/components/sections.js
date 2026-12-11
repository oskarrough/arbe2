/**
 * Sections: a search over a list of sections, and the open one's page. On a wide screen the list and the page sit
 * side by side; on a phone the list comes first and a section opens over it with a back arrow. Search reads each
 * section's `find`, the rows its page holds, and a hit opens that section with the row marked: a row says which it is
 * with `data-find`.
 *
 * `sections` is a list of `{id, label, page, find?, parent?, foot?}`: one with a `parent` is a page opened from that
 * section, not listed; a `foot` one sits at the list's end. `open` is the one open, '' for the list, and `onOpen`
 * picks another; on a wide screen nothing open shows `start`. `wide` overrides the screen's width, `search` false drops
 * the search, and `closer` stands in for the ×, as for Panes.
 */
import html from '@solidjs/html'
import { createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { Panes } from './panes.js'
import { Icon } from './icons.js'

const narrow = matchMedia('(max-width: 700px)')
const [wide, setWide] = createSignal(!narrow.matches)
narrow.addEventListener('change', () => setWide(!narrow.matches))

/** A row's words as search reads them: lower case, markdown's marks dropped */
const plain = (text) =>
	String(text ?? '')
		.replace(/[`*_[\]()#>]/g, ' ')
		.toLowerCase()

export function Sections(props) {
	let frame
	const [query, setQuery] = createSignal('')
	const beside = () => props.wide ?? wide()
	const shown = () => props.open || (beside() ? props.start : '')
	const sectionOf = (id) => props.sections.find((section) => section.id === id)
	const section = createMemo(() => sectionOf(shown()))
	const listed = () => props.sections.filter((section) => !section.parent && !section.foot)
	const footed = () => props.sections.filter((section) => section.foot)
	/** The listed section a page belongs to, itself or the one it was opened from */
	const home = () => section()?.parent ?? shown()
	const hits = createMemo(() => {
		const words = plain(query()).split(/\s+/).filter(Boolean)
		if (!words.length) return []
		return props.sections.flatMap((section) =>
			(section.find?.() ?? [])
				.filter((row) => {
					const text = plain(`${row.label} ${row.text ?? ''} ${section.label}`)
					return words.every((word) => text.includes(word))
				})
				.map((row) => ({ ...row, section })),
		)
	})
	/** Opens a section; with a row, scrolls to it and marks it until something else is opened */
	const go = (id, row) => {
		props.onOpen(id)
		for (const marked of frame.querySelectorAll('[data-found]'))
			marked.removeAttribute('data-found')
		if (!row) return
		requestAnimationFrame(() => {
			const found = frame.querySelector(`section + section [data-find="${CSS.escape(row)}"]`)
			found?.setAttribute('data-found', '')
			found?.scrollIntoView({ block: 'nearest' })
		})
	}
	const item = (section) =>
		html`<li>
			<button
				type="button"
				class="row"
				aria-current=${() => (home() === section.id ? 'page' : undefined)}
				onClick=${(_event) => go(section.id)}
			>
				${() => section.label}
				<${Icon} name="next" />
			</button>
		</li>`
	return html`<div class="sections" ref=${(element) => (frame = element)}>
		<${Panes}
			title=${() => sectionOf(section()?.parent)?.label ?? props.title}
			beside=${beside}
			back=${() => Boolean(section()?.parent)}
			closer=${props.closer}
			head=${
				props.search === false
					? undefined
					: html`<input
							type="search"
							placeholder=${() => `Search ${props.title.toLowerCase()}`}
							aria-label=${() => `Search ${props.title.toLowerCase()}`}
							spellcheck="false"
							autocomplete="off"
							value=${query}
							onInput=${(event) => setQuery(event.currentTarget.value)}
							onKeyDown=${(event) => {
								if (event.key === 'Enter' && hits().length) go(hits()[0].section.id, hits()[0].id)
							}}
						/>`
			}
			open=${shown}
			detailTitle=${() => section()?.label}
			onClose=${(event) => props.onClose(event)}
			onBack=${(_event) => props.onOpen(section()?.parent ?? '')}
			detail=${() => {
				const open = section()
				return open && untrack(open.page)
			}}
		>
			<${Show}
				when=${() => query().trim()}
				fallback=${html`<ul class="rows">
						<${For} each=${listed}>${item}<//>
					</ul>
					<ul class="rows">
						<${For} each=${footed}>${item}<//>
					</ul>`}
			>
				<${Show} when=${() => hits().length} fallback=${html`<p class="mute">Nothing matches.</p>`}>
					<ul class="rows">
						<${For} each=${hits}
							>${(hit) =>
								html`<li>
									<button
										type="button"
										class="row"
										onClick=${(_event) => go(hit.section.id, hit.id)}
									>
										<div>
											<span>${() => hit.label}</span>
											<small>${() => hit.section.label}</small>
										</div>
									</button>
								</li>`}<//
						>
					</ul>
				<//>
			<//>
		<//>
	</div>`
}
