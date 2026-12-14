/**
 * Search: a field in the sidebar, and its results in the threads' place, the way the inbox opens. Every thread's
 * messages, archived ones included, best match first; each row shows its thread, who wrote it and when, and the words
 * around the match, and opens the thread scrolled to that message and lights it.
 */
import html from '@solidjs/html'
import {
	createEffect,
	createMemo,
	createSignal,
	For,
	latest,
	Loading,
	onCleanup,
	Show,
	untrack,
} from 'solid-js'
import { api, feedItem } from '#client/feed.js'
import {
	besideKey,
	current,
	drawer,
	hrefOf,
	openBeside,
	openSearch,
	openThread,
	page,
} from '#client/router.js'
import { authorLabel } from '#client/agent.js'
import { Stamp } from '#client/time.js'
import { Icon } from '#client/components/icons.js'
import { showMessage } from '#client/components/thread.js'
import { onKey } from '#client/keys.js'
import { listShut, toggleList } from '#client/components/panel-toggle.js'

const searchQuery = () => (page().kind === 'search' ? page().query : null)

let field
/** Puts you in the sidebar's field, bringing the sidebar back first if it's shut; its key and Jump's row do it */
export const focusSearch = () => {
	if (matchMedia('(max-width: 700px)').matches) drawer('list')
	else if (listShut()) toggleList()
	requestAnimationFrame(() => {
		field?.focus()
		field?.select()
	})
}
onKey('search', focusSearch)

/** Results follow each letter under the field on a phone, beside it elsewhere; Enter puts the phone's keyboard away. The
 * field's icon turns into its × while results show. */
export function SearchField() {
	const [draft, setDraft] = createSignal(untrack(searchQuery) ?? '')
	// Closed from anywhere else it empties; brought back by Back or Forward it shows its words again
	createEffect(searchQuery, (text) => {
		if (text !== untrack(draft)) setDraft(text ?? '')
	})
	// A phone stays home, where the field is
	const close = () => {
		setDraft('')
		if (latest(searchQuery) === null) return
		const home = document.body.classList.contains('list')
		openThread(current())
		if (home) drawer('list')
	}
	const typed = (text) => {
		setDraft(text)
		if (text.trim()) openSearch(text, { typing: true })
		else close()
	}
	return html`
		<li>
			<form
				class="row"
				role="search"
				aria-current=${() => (searchQuery() !== null ? 'page' : undefined)}
				onSubmit=${(event) => {
					event.preventDefault()
					field.blur()
				}}
			>
				<${Show}
					when=${() => searchQuery() !== null}
					fallback=${html`<span class="plus" aria-hidden="true"><${Icon} name="search" /></span>`}
				>
					<button type="button" class="ghost small plus" aria-label="Close search" onClick=${close}>
						<${Icon} name="close" />
					</button>
				<//>
				<input
					type="search"
					class="bare"
					aria-label="Search messages"
					placeholder="Search"
					enterkeyhint="search"
					autocomplete="off"
					spellcheck="false"
					ref=${(element) => (field = element)}
					value=${() => draft()}
					onInput=${(event) => typed(event.currentTarget.value)}
					onKeyDown=${(event) => {
						if (event.key === 'Escape') close()
					}}
				/>
			</form>
		</li>
	`
}

/** The results, in the threads' place */
export function Search() {
	// A message posted or withdrawn anywhere asks again, a beat later, so what's on screen stays true
	const changed = feedItem(() => 'search')
	const [asked, setAsked] = createSignal(0)
	let seen
	let timer
	createEffect(
		() => changed()?.latest,
		(at) => {
			if (at === undefined) return
			if (seen !== undefined && at !== seen) {
				clearTimeout(timer)
				timer = setTimeout(() => setAsked((times) => times + 1), 250)
			}
			seen = at
		},
	)
	onCleanup(() => clearTimeout(timer))
	const results = createMemo(() => {
		asked()
		const text = searchQuery()
		return text ? searchFor(text) : []
	})
	return html`
		<article class="thread current inbox search" aria-label="Search">
			<header>
				<h2 class="title">
					<button type="button" class="ghost thread-name">
						<span>${() => `Search: ${searchQuery() ?? ''}`}</span>
					</button>
				</h2>
			</header>
			<ul>
				<${Loading} fallback=${html`<li class="mute">Searching…</li>`}>
					<${For} each=${results} keyed=${(item) => item.message}>
						${(item) => html`<${Result} item=${() => item()} />`}
					<//>
					<${Show} when=${() => !results().length}>
						<li class="mute">Nothing matches</li>
					<//>
				<//>
			</ul>
		</article>
	`
}

/** One match: its thread, who wrote it and when, then the words around it with the match tinted. The author stays
 * untinted: a colour goes by the bot that wrote it, and a result names only who, which may since be another bot */
function Result(props) {
	const open = (event) => {
		if (event.shiftKey || event.altKey) return
		event.preventDefault()
		if (besideKey(event)) openBeside(props.item.thread)
		else showMessage(props.item.thread, props.item.message)
	}
	return html`
		<li class="question result" data-thread=${() => props.item.thread}>
			<small>
				<a class="thread-link" href=${() => hrefOf(props.item.thread)} onClick=${open}
					>${() => props.item.title}</a
				>
				${() => (props.item.archived ? ', archived' : '')} ${', '}<span
					title=${() => props.item.author}
					>${() => authorLabel(props.item.author)}</span
				>
				${', '}<${Stamp}
					time=${() => (props.item.createdAt ? Date.parse(props.item.createdAt) : undefined)}
				/>
			</small>
			<a class="snippet" href=${() => hrefOf(props.item.thread)} onClick=${open}
				>${() => markMatches(props.item.snippet)}</a
			>
		</li>
	`
}

/** The best matches for `text`, as GET /api/search answers them; Jump's Messages ask here too */
export const searchFor = (text) => api(`/api/search?q=${encodeURIComponent(text)}`)

/** A snippet's matched words, which the server puts between \u0001 and \u0002, as <mark>s */
export const markMatches = (snippet) =>
	snippet.split('\u0001').flatMap((piece, index) => {
		if (!index) return [piece]
		const [match, ...after] = piece.split('\u0002')
		return [html`<mark>${match}</mark>`, after.join('')]
	})

/** A snippet from a little before its first match, so one line shows the match */
export const nearMatch = (snippet) => {
	const at = snippet.indexOf('\u0001')
	if (at <= 24) return snippet
	const from = snippet.slice(at - 12)
	const space = from.indexOf(' ')
	return `…${space >= 0 && space < 12 ? from.slice(space + 1) : from}`
}
