/**
 * Sections: a search over a list of sections, and the open one's page. On a wide screen the list and the page sit
 * side by side; on a phone the list comes first and a section opens over it with a back arrow. Search reads each
 * section's `find`, the rows its page holds, and a hit opens that section with the row marked: a row says which it is
 * with `data-find`.
 *
 * `sections` is a list of `{id, label, page, find?, parent?, foot?, icon?, actions?, note?}`, `actions` ending its page's header and `note` (a count, a total)
 * standing before its row's arrow: one with a `parent` is a page opened from that
 * section, not listed; `listed: false` leaves the link to `above`; a `group` one is listed under that heading, and a `foot` one sits at the list's end. `open` is the one open, '' for the list, and `onOpen`
 * picks another, told when it's the back arrow; `backTo` lets a phone go back to the page that linked here instead
 * of the usual parent. On a wide screen nothing open shows `start`. `wide` overrides the screen's width, `search` false drops
 * the search, and `head`, `closer` and `sheet` are Panes'; `above` sits over the list.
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
	const parent = () => (!beside() && props.backTo) || section()?.parent
	const listed = () =>
		props.sections.filter((section) => !section.parent && !section.foot && section.listed !== false)
	/** The listed sections under their `group` headings, in the order the groups first come */
	const groups = () => {
		const byGroup = new Map()
		for (const section of listed())
			byGroup.set(section.group ?? '', [...(byGroup.get(section.group ?? '') ?? []), section])
		return [...byGroup].map(([name, sections]) => ({ name, sections }))
	}
	/** A page a search hit opened, whose back returns to the hits */
	let found = ''
	const footed = () => props.sections.filter((section) => section.foot)
	/** The listed section a page belongs to, itself or the one it was opened from */
	const home = () => {
		let root = section()
		while (root?.parent) root = sectionOf(root.parent)
		return root?.id
	}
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
	const go = (id, row, hit = false) => {
		found = hit ? id : ''
		props.onOpen(id)
		for (const marked of frame.querySelectorAll('[data-found]'))
			marked.removeAttribute('data-found')
		if (!row) return
		requestAnimationFrame(() => {
			const marked = frame.querySelector(`section + section [data-find="${CSS.escape(row)}"]`)
			marked?.setAttribute('data-found', '')
			marked?.scrollIntoView({ block: 'nearest' })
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
				${section.icon && html`<${Icon} name=${section.icon} />`}
				<span>${() => section.label}</span>
				<${Show} when=${() => section.note?.()}><small>${() => section.note()}</small><//>
				<${Icon} name="next" />
			</button>
		</li>`
	return html`<div class="sections" ref=${(element) => (frame = element)}>
		<${Panes}
			title=${() => sectionOf(parent())?.label ?? props.title}
			beside=${beside}
			back=${() => Boolean(section()?.parent)}
			onParent=${(_event) => go(section().parent)}
			closer=${props.closer}
			sheet=${props.sheet}
			head=${() =>
				props.search === false
					? props.head
					: html`<label class="section-search">
							<${Icon} name="search" />
							<input
								type="search"
								placeholder=${() => `Search ${props.title.toLowerCase()}`}
								aria-label=${() => `Search ${props.title.toLowerCase()}`}
								spellcheck="false"
								autocomplete="off"
								value=${query}
								onInput=${(event) => setQuery(event.currentTarget.value)}
								onKeyDown=${(event) => {
									if (event.key !== 'Enter' || !hits().length) return
									event.preventDefault()
									go(hits()[0].section.id, hits()[0].id, true)
								}}
						/></label>`}
			open=${shown}
			detailTitle=${() => section()?.label}
			detailActions=${() => section()?.actions?.()}
			onClose=${(event) => props.onClose(event)}
			onBack=${(_event) => props.onOpen(found && found === shown() ? '' : (parent() ?? ''), true)}
			detail=${() => {
				const open = section()
				return open && untrack(open.page)
			}}
		>
			<${Show}
				when=${() => query().trim()}
				fallback=${html`${() => props.above}<${For} each=${groups}
						>${(group) => html`
							<${Show} when=${() => group.name}><h2>${() => group.name}</h2><//>
							<ul class="rows">
								<${For} each=${() => group.sections}>${item}<//>
							</ul>
						`}<//
					>
					<ul class="rows foot">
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
										onClick=${(_event) => go(hit.section.id, hit.id, true)}
									>
										<div>
											<span>${() => hit.label}</span>
											<${Show} when=${() => hit.label !== hit.section.label}>
												<small>${() => hit.section.label}</small>
											<//>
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
