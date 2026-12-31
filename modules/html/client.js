/**
 * Inline sandboxed HTML pages rendered by the `html_render` tool.
 * Each page sits frameless on the thread background in `<iframe sandbox="allow-scripts">`,
 * inherits arbe's light/dark theme tokens, auto-fits its content height, and can feed text
 * back into the thread's composer via `window.arbe.draft(text)` on user click.
 */
import html from '@solidjs/html'
import {
	createEffect,
	createMemo,
	createSignal,
	For,
	onSettled,
	Show,
	snapshot,
	untrack,
} from 'solid-js'
import { audioUrl } from '#client/audio.js'
import { api, feedItem, viewArrived, url } from '#client/feed.js'
import { copyText } from '#client/copy-text.js'
import { widgetPath } from '#client/address.js'
import { requestKey } from '#client/request-key.js'
import { askerOf, dismissQuestion, inboxQuestions, threadOf } from '#client/lists.js'
import { sendMessage } from '#client/messages.js'
import { Busy, busy } from '#client/busy.js'
import { draftText } from '#client/components/composer.js'
import { theme } from '#client/theme.js'
import { handleKey } from '#client/keys.js'
import { Popover } from '#client/components/popover.js'
import { openThread, current } from '#client/router.js'
import { Icon } from '#client/components/icons.js'
import {
	clampFitHeight,
	clampHeight,
	DEFAULT_HEIGHT,
	MAX_DRAFT_LENGTH,
	wrapHtml,
} from './document.js'

// The sandbox can't fetch fonts. Send the two public faces as bytes, not URLs.
let fonts
const loadFont = async (file) => {
	const response = await fetch(`/fonts/${file}.woff2`, { redirect: 'error' })
	if (!response.ok) throw new Error(`Couldn't load ${file}`)
	return response.arrayBuffer()
}

const MAX_CACHED_HEIGHTS = 200
const MAX_CACHED_PAGES = 50

/** Last measured height per rendered page, so switching threads opens at the right height without jumping. */
const heights = new Map()
const rememberHeight = (key, value) => {
	heights.delete(key)
	heights.set(key, value)
	if (heights.size > MAX_CACHED_HEIGHTS) heights.delete(heights.keys().next().value)
}

/** Immutable saved pages cached in memory so revisiting a thread skips a round trip. */
const pageCache = new Map()
const cachePage = (key, page) => {
	pageCache.delete(key)
	pageCache.set(key, page)
	if (pageCache.size > MAX_CACHED_PAGES) pageCache.delete(pageCache.keys().next().value)
}

const appearanceOf = (value) => (value === 'light' || value === 'dark' ? value : 'light dark')

// Only a click in arbe starts a write. The sandbox gets a one-use reply port, never clipboard access.
function CopyImage(props) {
	const copy = busy(() => {
		const { port1, port2 } = new MessageChannel()
		const png = new Promise((resolve, reject) => {
			const fail = () => reject(new Error('Couldn’t copy the image.'))
			const timer = setTimeout(() => reject(new Error('Copying the image timed out.')), 12000)
			port1.onmessage = ({ data }) => {
				clearTimeout(timer)
				if (data instanceof Blob && data.type === 'image/png') resolve(data)
				else fail()
			}
			props.frame.contentWindow.postMessage({ arbeHtml: 1, type: 'png' }, '*', [port2])
		}).finally(() => port1.close())
		return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
	})
	return html`<button
		type="button"
		class="ghost small"
		title="Copy as image"
		aria-label="Copy as image"
		onClick=${(_event) => copy()}
	>
		<${Busy} state=${copy.state}><${Icon} name="copy" /><//>
	</button>`
}

// A frame can only edit its own widget. Neither the destination nor the version comes from it.
function connectWidget(port, path, version, propose) {
	let queue = Promise.resolve()
	port.onmessage = ({ data, ports: [respond] }) => {
		if (respond) return propose(data, respond)
		const { id, ops } = data ?? {}
		if (typeof id !== 'string' || !id || id.length > 64 || typeof ops !== 'string') return
		queue = queue.then(async () => {
			try {
				if (ops.length > 2 * 1024 * 1024) throw new Error('Widget change too large')
				const { revision } = await api(path, { version, ops: JSON.parse(ops) })
				port.postMessage({ kind: 'changed', id, ok: true, revision })
			} catch (error) {
				port.postMessage({ kind: 'changed', id, ok: false, error: error.message })
			}
		})
	}
}

/** The frame can't pin itself. An offer is just a shortcut for the same personal choice. */
export function PinButton(props) {
	const choice = () => props.offer ?? props.widget
	const inbox = () => !!choice().at
	const saved = feedItem(() => (inbox() ? 'html-inbox-pin' : 'html-pin'))
	const same = () =>
		saved()?.pin?.thread === choice().thread && saved()?.pin?.name === choice().name
	const pinned = () =>
		same() &&
		saved()?.pin.at === choice().at &&
		(!props.offer || saved()?.pin.icon === choice().icon)
	const label = () => {
		if (inbox()) {
			if (pinned()) return choice().at === 'inbox' ? 'Restore Inbox' : 'Remove from Inbox'
			if (saved()?.pin && !same())
				return `Replace ${saved().pin.name} with ${choice().name} ${choice().at === 'inbox' ? 'instead of Inbox' : 'above Inbox'}`
			return choice().at === 'inbox'
				? `Replace Inbox with ${choice().name}`
				: `Show ${choice().name} above Inbox`
		}
		if (pinned()) return props.offer ? `Unpin ${choice().name}` : 'Unpin'
		if (same()) return `Change icon for ${choice().name}`
		if (saved()?.pin) return `Replace ${saved().pin.name} with ${choice().name}`
		return props.offer ? `Pin ${choice().name} beside Search` : 'Pin'
	}
	const choose = busy(
		() =>
			api(inbox() ? '/api/html?pin=inbox' : '/api/html?pin', { pin: pinned() ? null : choice() }),
		{
			instant: true,
		},
	)
	return html`<button class="ghost small pin-choice" disabled=${() => !saved()} title=${() => (inbox() ? undefined : pinned() ? 'Remove from sidebar' : 'Pin beside Search')} onClick=${(_event) => choose()}><${Busy} state=${choose.state}><${Show} when=${() => props.offer?.icon}><${Icon} name=${() => props.offer.icon}/><//>${label}<//></button>`
}

export function WidgetPin(props) {
	const saved = feedItem(() => 'html-pin')
	return html`<${Show} when=${() => saved()?.pin} keyed
		>${(pin) => {
			let panel
			const [open, setOpen] = createSignal(false)
			const hide = () => panel.hidePopover()
			const follow = (thread, message) => {
				hide()
				props.onThread(thread, message)
			}
			const button = html`<button class="ghost round widget-pin" title=${pin.name} aria-label=${pin.name}><${Icon} name=${pin.icon}/></button>`
			const expand = () => {
				hide()
				openThread(pin.thread, { widget: pin.name })
			}
			return html`
 <li>
 <${Popover} button=${button} class="widget-panel" ref=${(el) => (panel = el)} onToggle=${(event) => setOpen(event.newState === 'open')}>
 <header>
 <button class="ghost small" onClick=${expand}>${pin.name}<${Icon} name="expand"/></button>
 <${PinButton} widget=${pin}/>
 <button class="ghost small close" aria-label="Close" onClick=${hide}><${Icon} name="close"/></button>
 </header>
 <${Show} when=${open}>
 <ul><${HtmlRow} compact=${true} widget=${pin} thread=${() => current() ?? pin.thread} onThread=${follow} onHide=${(_event) => hide()} /></ul>
 <//>
 <//>
 </li>`
		}}<//
	>`
}

// Take only IDs and plain text from the frame. The house supplies the title, question and asker.
function widgetAction({ type, thread, text, question }) {
	if (!Number.isSafeInteger(thread) || thread <= 0 || !threadOf(thread)) return
	const title = threadOf(thread).title
	const open = () =>
		question === undefined
			? undefined
			: inboxQuestions.find((item) => item.thread === thread && item.question.id === question)
	const asked = open()?.question.data
	if (question !== undefined && (!Number.isSafeInteger(question) || !asked)) return
	let body
	if (type === 'reply') {
		if (typeof text !== 'string' || text.length > MAX_DRAFT_LENGTH) return
		body = text.trim()
		// Don't sign invisible text. A recognised emoji may itself contain joiners and tags.
		const hidden = /[\p{Default_Ignorable_Code_Point}\p{Cs}]|[^\P{Cc}\n\t]/u
		if (!body || hidden.test(body.replace(/\p{RGI_Emoji}/gv, ''))) return
	} else if (type !== 'dismiss' || !asked) return
	return {
		thread,
		title,
		question,
		asked: asked && snapshot(asked),
		body,
		async confirm() {
			const item = open()
			if (threadOf(thread)?.title !== title || (asked && !item))
				throw new Error('The thread or question changed. Try again.')
			if (type === 'dismiss') {
				if ((await dismissQuestion(snapshot(item))) !== question)
					throw new Error('This question is no longer open.')
				return
			}
			const message = { body, key: requestKey() }
			const to = item && askerOf(item)
			if (item && !to) throw new Error('The agent who asked is no longer here.')
			await sendMessage(thread, message, {
				...message,
				steer: true,
				...(to && { to: [snapshot(to)], re: [question] }),
			})
		},
	}
}

// A fresh modal for one immutable proposal. No key or message from the frame can accept it.
function WidgetAction(props) {
	let dialog
	const [ready, setReady] = createSignal(false)
	const [error, setError] = createSignal('')
	const label = () => (props.action.body ? 'Send reply' : 'Dismiss question')
	const confirm = busy(
		async () => {
			await props.action.confirm()
			props.action.finish(true)
		},
		{ onError: (reason) => (dialog.open ? setError(reason.message) : props.action.finish(false)) },
	)
	const waiting = () => confirm.state() === 'busy'
	onSettled(() => {
		dialog.showModal()
		// Don't accept the second half of a double click on the widget.
		const timer = setTimeout(() => setReady(true), 500)
		return () => {
			clearTimeout(timer)
			dialog.close()
		}
	})
	return html`<dialog
		class="widget-action"
		aria-label=${label}
		ref=${(el) => (dialog = el)}
		onKeyDown=${(event) => event.stopPropagation()}
		onClose=${() => {
			if (!waiting()) props.action.finish(false)
		}}
		autofocus
	>
		<strong><bdi>${() => props.action.title}</bdi> · Thread ${() => props.action.thread}</strong>
		<${Show} when=${() => props.action.asked}>
			<small
				>Question ${() => props.action.question} from
				<bdi>${() => props.action.asked.author}</bdi></small
			>
			<div>${() => props.action.asked.body}</div>
			<${For} each=${() => props.action.asked.images}
				>${(image) => html`<img src=${image.url} alt="Question attachment" />`}<//
			>
		<//>
		<${Show} when=${() => props.action.body}>
			<small>Your reply</small>
			<div>${() => props.action.body}</div>
		<//>
		<${Show} when=${error}><p class="notice" role="alert">${error}</p><//>
		<footer>
			<button class="ghost" onClick=${() => dialog.close()}>
				${() => (error() || waiting() ? 'Close' : 'Cancel')}
			</button>
			<${Show} when=${() => !error()}
				><button
					class="primary"
					disabled=${() => !ready() || waiting()}
					onClick=${(event) => {
						if (event.isTrusted && ready() && dialog.matches(':modal')) void confirm()
					}}
				>
					<${Busy} state=${confirm.state}>${label}<//>
				</button><//
			>
		</footer>
	</dialog>`
}

/** One rendered HTML page inline in the thread. */
export function HtmlRow(props) {
	const details = createMemo(() => props.step?.result?.details ?? {})
	const owner = () => props.widget?.thread ?? props.thread
	const pageId = createMemo(() =>
		props.widget
			? `widget:${props.widget.name}`
			: details().id !== undefined
				? String(details().id)
				: '',
	)
	const name = createMemo(() => props.widget?.name ?? details().name)
	const view = () => (name() ? `html-widget/${owner()}?name=${encodeURIComponent(name())}` : null)
	const feed = feedItem(view)
	const widget = createMemo(() =>
		feed()?.thread === owner() && feed()?.name === name() ? feed() : null,
	)
	const version = createMemo(() => widget()?.version)
	const path = createMemo(
		() =>
			`/api/threads/${owner()}/html?` +
			(name() ? `name=${encodeURIComponent(name())}` : `id=${encodeURIComponent(pageId())}`),
	)
	const title = createMemo(
		() => widget()?.title || details().title || props.title || props.step?.args?.title || 'HTML',
	)
	const cacheKey = createMemo(() => (pageId() ? `${owner()}:${pageId()}:${version() ?? ''}` : ''))
	const initialHeight = createMemo(() => {
		const remembered = cacheKey() ? heights.get(cacheKey()) : undefined
		if (remembered !== undefined) return remembered
		const given = widget()?.height ?? details().height
		return typeof given === 'number' && Number.isFinite(given) ? clampHeight(given) : DEFAULT_HEIGHT
	})

	const [saved, setPage] = createSignal(null)
	const page = createMemo(() => props.page ?? saved())
	const [failure, setFailed] = createSignal('')
	const failed = () =>
		failure() || (view() && !feed() && viewArrived(view()) ? 'Widget not found' : '')
	const [runtimeError, setRuntimeError] = createSignal('')
	const [height, setHeight] = createSignal(() => initialHeight())
	const [expanded, setExpanded] = createSignal(!!props.onDismiss)
	const copyLink = busy(() => copyText(new URL(widgetPath(owner(), name()), url).href), {
		instant: true,
	})
	const linkButton = () =>
		html`<button class="ghost small" onClick=${() => copyLink()}>
			<${Busy} state=${copyLink.state}>Copy link<//>
		</button>`
	const [canCopy, setCanCopy] = createSignal(false)
	const [canCopyFull, setCanCopyFull] = createSignal(false)

	let frame
	let dialog
	let fullFrame
	const ports = new Map()
	const [proposal, setProposal] = createSignal(null)
	const propose = (key, port, data, respond) => {
		const answer = (ok) => {
			respond.postMessage(ok)
			respond.close()
		}
		const source = key === 'full' ? fullFrame : frame
		if (
			!navigator.userActivation?.isActive ||
			!source ||
			document.activeElement !== source ||
			proposal() ||
			!activeWidget() ||
			ports.get(key) !== port
		)
			return answer(false)
		const action = widgetAction(data ?? {})
		if (!action) return answer(false)
		const review = {
			...action,
			finish(ok) {
				if (proposal() !== review) return
				answer(ok)
				setProposal(null)
			},
		}
		setProposal(review)
	}
	const pushState = (port, { value, revision }) =>
		port.postMessage({ kind: 'state', value, revision })
	// A feed can switch before its frame does. Never send new data to the previous document.
	const activeWidget = createMemo(() => (page()?.widgetKey === cacheKey() ? widget() : null))
	createEffect(activeWidget, (state) => {
		if (state) for (const port of ports.values()) pushState(port, state)
	})

	// Fetch the saved page once for this thread/page id (or reuse the in-memory cache).
	createEffect(
		() => ({ id: pageId(), key: cacheKey(), url: path(), named: !!name(), current: version() }),
		({ id, key, url, named, current }) => {
			setFailed('')
			setRuntimeError('')
			if (!id || (named && !current)) {
				setPage(null)
				return
			}
			const cached = pageCache.get(key)
			if (cached) {
				setPage(cached)
				return
			}
			setPage(null)
			let alive = true
			Promise.all([
				api(named ? `${url}&version=${current}` : url),
				named ? import('./state-bridge.generated.js') : null,
			])
				.then(([{ page: found }, bridge]) => {
					if (!alive) return
					if (bridge) Object.assign(found, { script: bridge.STATE_SCRIPT, widgetKey: key })
					cachePage(key, found)
					setPage(found)
				})
				.catch((error) => {
					if (!alive) return
					setFailed(error?.message || "Couldn't load HTML page")
				})
			return () => {
				alive = false
			}
		},
	)

	// Build srcdoc once per fetched page so live theme toggles update via postMessage instead of reloading the iframe.
	const token = createMemo(() => (page()?.script ? requestKey() : null))
	createEffect(token, () => () => {
		for (const port of ports.values()) port.close()
		ports.clear()
	})
	const frameDocument = (fullscreen) => {
		const found = page()
		if (!found) return ''
		return wrapHtml(found.html, {
			audio: !!found.audio,
			widget: token() ? { script: found.script, token: token() } : undefined,
			appearance: appearanceOf(untrack(theme)),
			fullscreen,
			text: getComputedStyle(document.body),
		})
	}
	const srcdoc = createMemo(() => frameDocument(false))
	const fullSrcdoc = createMemo(() => (expanded() ? frameDocument(true) : ''))

	// Push live theme changes into both inline and fullscreen iframes without resetting their JS state.
	createEffect(
		() => appearanceOf(theme()),
		(appearance) => {
			const msg = { arbeHtml: 1, type: 'theme', appearance }
			frame?.contentWindow?.postMessage(msg, '*')
			fullFrame?.contentWindow?.postMessage(msg, '*')
		},
	)

	// Open and close the native fullscreen dialog with `expanded`.
	createEffect(expanded, (open) => {
		if (!open) {
			ports.get('full')?.close()
			ports.delete('full')
		}
		if (!dialog) return
		if (open && !dialog.open) dialog.showModal()
		else if (!open && dialog.open) dialog.close()
	})

	// Listen for height, draft, link, shortcut and error messages from this row's iframes.
	onSettled(() => {
		const sentAudio = new WeakMap()
		const onMessage = (event) => {
			const data = event.data
			if (!data || data.arbeHtml !== 1) return
			const fromInline = frame && event.source === frame.contentWindow
			const fromFull = fullFrame && event.source === fullFrame.contentWindow
			if (!fromInline && !fromFull) return

			if (data.type === 'widget') {
				const [port] = event.ports
				const state = activeWidget()
				if (!port || !state || !token() || data.token !== token()) return
				const key = fromInline ? 'inline' : 'full'
				ports.get(key)?.close()
				ports.set(key, port)
				connectWidget(port, path(), state.version, (data, respond) =>
					propose(key, port, data, respond),
				)
				pushState(port, state)
				return
			}

			if (data.type === 'audio') {
				const url = page()?.audio
				const [port] = event.ports
				if (
					!port ||
					!audioUrl.test(url) ||
					data.token !== token() ||
					sentAudio.get(event.source) === token()
				)
					return
				sentAudio.set(event.source, token())
				fetch(url, { mode: 'same-origin', redirect: 'error' })
					.then((response) => {
						if (!response.ok) throw new Error('Couldn’t load the recording.')
						return response.blob()
					})
					.then((blob) => port.postMessage(blob))
					.catch((error) => setRuntimeError(error.message))
					.finally(() => port.close())
				return
			}

			if (data.type === 'drawing' && navigator.clipboard?.write && window.ClipboardItem) {
				if (fromInline) setCanCopy(data.available === true)
				else setCanCopyFull(data.available === true)
				return
			}

			if (data.type === 'height' && fromInline) {
				const next = Number(data.height)
				if (Number.isFinite(next) && next > 0) {
					const clamped = clampFitHeight(next)
					const key = cacheKey()
					if (key) rememberHeight(key, clamped)
					setHeight(clamped)
				}
				return
			}

			const activated = !navigator.userActivation || navigator.userActivation.isActive

			if (data.type === 'draft' && typeof data.text === 'string' && data.text.trim()) {
				if (!activated) return
				if (props.onDraft) props.onDraft(data.text, Boolean(data.replace))
				else draftText(props.thread, data.text, { replace: Boolean(data.replace) })
				if (fromFull) setExpanded(false)
				props.onHide?.()
				return
			}

			if (data.type === 'thread' && activated && typeof data.url === 'string') {
				const match = /^\/\?thread=(\d+)(?:&message=(\d+))?$/.exec(data.url)
				if (match && props.onThread) {
					if (fromFull) setExpanded(false)
					props.onThread(Number(match[1]), Number(match[2]) || undefined)
				}
				return
			}

			if (
				data.type === 'open-link' &&
				typeof data.url === 'string' &&
				/^https?:\/\//i.test(data.url)
			) {
				if (!activated) return
				window.open(data.url, '_blank', 'noopener,noreferrer')
				return
			}

			if (data.type === 'keydown' && typeof data.key === 'string') {
				if (!activated) return
				if (data.key === 'Escape' && props.onHide) {
					props.onHide()
					return
				}
				if (data.key === 'Escape' && fromFull) {
					setExpanded(false)
					return
				}
				// Forward only Jump (`Mod+k` / `Mod+o`), never thread-mutating shortcuts.
				const lower = data.key.toLowerCase()
				if (
					(data.metaKey || data.ctrlKey) &&
					!data.altKey &&
					!data.shiftKey &&
					(lower === 'k' || lower === 'o')
				) {
					handleKey({
						key: data.key,
						code: String(data.code ?? ''),
						metaKey: Boolean(data.metaKey),
						ctrlKey: Boolean(data.ctrlKey),
						shiftKey: false,
						altKey: false,
						repeat: Boolean(data.repeat),
						defaultPrevented: false,
						target: null,
					})
				}
				return
			}

			if (data.type === 'error' && typeof data.message === 'string') {
				setRuntimeError(data.message.slice(0, 200))
			}
		}
		window.addEventListener('message', onMessage)
		return () => window.removeEventListener('message', onMessage)
	})

	const frameLoaded = async (target) => {
		target?.contentWindow?.postMessage(
			{ arbeHtml: 1, type: 'theme', appearance: appearanceOf(theme()) },
			'*',
		)
		fonts ??= Promise.all([loadFont('ABCArealVariable'), loadFont('ABCArealMonoVariable')])
		try {
			const [text, mono] = await fonts
			target.contentWindow?.postMessage({ arbeHtml: 1, type: 'fonts', text, mono }, '*')
		} catch {
			fonts = null // Keep the system fallback and try again on the next page.
		}
	}

	return html`
		<li class="html-render">
			<${Show} when=${() => failed()}>
				<p class="mute">${failed}</p>
			<//>
			<${Show} when=${() => !props.onDismiss && !failed() && srcdoc()}>
				<div class="html-frame" style=${() => `height:${height()}px`}>
					<iframe
						ref=${(el) => (frame = el)}
						loading=${() => (page()?.audio ? 'lazy' : 'eager')}
						sandbox="allow-scripts"
						title=${title}
						srcdoc=${srcdoc}
						onLoad=${(event) => frameLoaded(event.currentTarget)}
					></iframe>
					<${Show} when=${() => !props.compact}><div class="html-actions">
						<${Show} when=${canCopy}><${CopyImage} frame=${() => frame} /><//>
						<button
							type="button"
							class="ghost small"
							aria-label=${() => `Open ${title()} full screen`}
							title="Open full screen"
							onClick=${() => setExpanded(true)}
						>
							<${Icon} name="expand" />
						</button>
					</div><//>
				</div>
				<${Show} when=${() => !props.compact}><div class="html-foot">
					<${Show} when=${() => !!name()}>${linkButton}<${PinButton} widget=${() => ({ name: name(), thread: owner(), icon: 'pin' })}/><//>
					<details class="html-source">
						<summary>${() => (version() ? `Source · ${name()} v${version()}` : 'Source')}</summary>
						<pre><code>${() => page()?.html ?? ''}</code></pre>
					</details>
					<${Show} when=${() => runtimeError()}>
						<small class="html-error">${runtimeError}</small>
					<//>
				</div><//>
			<//>
			<dialog
				class="html-dialog"
				ref=${(el) => (dialog = el)}
				aria-label=${title}
				onClose=${() => {
					setExpanded(false)
					props.onDismiss?.()
				}}
				onClick=${(event) => event.target === dialog && setExpanded(false)}
			>
				<${Show} when=${expanded}>
					<header>
						<h2>${title}</h2>
						<${Show} when=${() => !!name()}>${linkButton}<${PinButton} widget=${() => ({ name: name(), thread: owner(), icon: 'pin' })}/><//>
						<${Show} when=${canCopyFull}><${CopyImage} frame=${() => fullFrame} /><//>
						<button
							type="button"
							class="ghost close"
							aria-label="Close"
							onClick=${() => setExpanded(false)}
						>
							<${Icon} name="close" />
						</button>
					</header>
					<${Show}
						when=${fullSrcdoc}
						fallback=${html`<p>${() => failed() || 'Waiting for widget…'}</p>`}
					>
						<iframe
							ref=${(el) => (fullFrame = el)}
							sandbox="allow-scripts"
							title=${title}
							srcdoc=${fullSrcdoc}
							onLoad=${(event) => frameLoaded(event.currentTarget)}
						></iframe
					><//>
				<//>
			</dialog>
			<${Show} when=${proposal} keyed>${(action) => html`<${WidgetAction} action=${action} />`}<//>
		</li>
	`
}
