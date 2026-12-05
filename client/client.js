/** Just the chat, or the live system around it. */
import './from-ade.js'
import html from '@solidjs/html'
import { Icon } from './icons.js'
import { render } from '@solidjs/web'
import { createEffect, Errored, Loading, onSettled, Show } from 'solid-js'
import {
	backToList,
	chat,
	current,
	drawer,
	tintOf,
	inboxTitle,
	page,
	params,
	server,
	setChat,
	shutOut,
	sidebarReady,
	titleOf,
	threadOf,
	threadRows,
} from './server.js'
import { notifyChanges } from './desktop.js'
import { updateFromDesktop } from './version.js'
import { sideOf, toggleShown } from './side.js'
import { Dot } from './dot.js'
import { System } from './system.js'
import { Tutorial } from './tutorial.js'
import { storyDiagram } from './mermaid.js'
import { Jump, openJump } from './jump.js'
import { Menu, MoreButton, withMenu } from './menu.js'
import { threadMenu } from './thread-list.js'
import { noteToggle } from '../modules/notes/client.js'
import { ShutOut } from './shut-out.js'

function Client() {
	document.body.classList.toggle('grid', params.has('grid'))
	createEffect(chat, (on) => {
		document.body.classList.toggle('chat', on)
		if (!on) {
			stage.style.translate = ''
			void storyDiagram()
		}
		drawer(null)
		const next = new URL(location.href)
		if (on) next.searchParams.delete('story')
		else next.searchParams.set('story', '')
		history.replaceState(null, '', next)
		dispatchEvent(new Event('resize'))
	})
	onSettled(() => {
		const close = (event) => {
			if (event.key === 'Escape') drawer(null)
		}
		const resize = () => drawer(null)
		const phone = matchMedia('(max-width: 700px)')
		// iOS Safari ignores interactive-widget: the keyboard shrinks only the visual viewport, so the stage follows that.
		const viewport = window.visualViewport
		let pannedTo = 0
		const fit = (event) => {
			const { height, scale, offsetTop, pageTop } = viewport
			const root = document.documentElement
			const body = document.body
			const keyboard = height * scale < root.clientHeight - 100
			const followPan = keyboard && scale === 1 && body.classList.contains('chat')
			if (event?.currentTarget === window && !followPan) return
			root.style.setProperty('--visual-height', `${height}px`)
			// The keyboard covers the home bar, so the composer can drop the room it keeps for it.
			body.classList.toggle('keyboard', keyboard)
			// Follow Safari's caret scroll without invalidating the whole page's styles on each pan.
			stage.style.translate = followPan ? `0 ${pageTop}px` : ''
			if (!followPan && offsetTop && offsetTop !== pannedTo) scrollTo(0, 0)
			pannedTo = followPan ? 0 : offsetTop
		}
		// An installed app on iOS sometimes misses the resize as the keyboard slides in, so focus follows the viewport until it holds still.
		let settling = 0
		const settle = () => {
			cancelAnimationFrame(settling)
			let last = -1
			let still = 0
			let frames = 0
			const step = () => {
				fit()
				still = viewport.height === last ? still + 1 : 0
				last = viewport.height
				if (still < 10 && ++frames < 120) settling = requestAnimationFrame(step)
			}
			step()
		}
		if (viewport) {
			viewport.addEventListener('resize', fit)
			viewport.addEventListener('scroll', fit)
			// pageTop also changes on a document scroll, even when the visual viewport doesn't pan.
			addEventListener('scroll', fit)
			addEventListener('focusin', settle)
			addEventListener('focusout', settle)
		}
		addEventListener('keydown', close)
		phone.addEventListener('change', resize)
		return () => {
			removeEventListener('keydown', close)
			viewport?.removeEventListener('resize', fit)
			viewport?.removeEventListener('scroll', fit)
			removeEventListener('scroll', fit)
			removeEventListener('focusin', settle)
			removeEventListener('focusout', settle)
			cancelAnimationFrame(settling)
			phone.removeEventListener('change', resize)
		}
	})
	return html`<${Show} when=${() => !shutOut()} fallback=${html`<${ShutOut} />`}
		>${html`
			<${Show} when=${() => !sidebarReady()}>
				<div class="starting" role="status">
					<h1>Starting Arbe</h1>
					<p>Loading your threads</p>
				</div>
			<//>
			<${Show} when=${() => !chat()}>
				<button class="ghost small mode-toggle" type="button" onClick=${() => setChat(true)}>
					Just the chat
				</button>
			<//>
			<${Errored}
				fallback=${(error, retry) => html`
					<p class="mute">${() => String(error())} <button onClick=${retry}>Retry</button></p>
				`}
			>
				<${Loading}>
					<header class="app-bar">
						<button type="button" aria-label="All threads" onClick=${backToList}>
							<${Icon} name="back" />
						</button>
						<div class="title-pill">
							<button
								class="ghost thread-name"
								type="button"
								aria-pressed=${() => String(Boolean(sideOf(current())))}
								style=${() => tintOf(current())}
								onClick=${() => page().kind === 'threads' && toggleShown(current())}
								ref=${withMenu(
									() =>
										page().kind === 'threads' &&
										current() &&
										threadMenu(current(), { open: false }),
								)}
							>
								<${Show} when=${() => page().kind === 'threads' && current()}>
									<${Dot} state=${() => threadOf(current())?.status} />
								<//>
								<span
									>${() => {
										const here = page()
										if (here.kind === 'inbox') return inboxTitle()
										if (here.kind === 'search') return `Search: ${here.query}`
										if (here.kind === 'usage') return 'Usage'
										return current() ? titleOf(current()) : 'New thread'
									}}</span
								>
							</button>
							<${Show} when=${() => page().kind === 'threads' && current()}>
								<${MoreButton} items=${() => threadMenu(current(), { open: false })} />
							<//>
							${noteToggle(() => page().kind === 'threads' && current())}
						</div>
						<${Show} when=${() => server().modules.includes('jump')}>
							<button type="button" aria-label="Jump to…" onClick=${() => openJump()}>
								<${Icon} name="search" />
							</button>
						<//>
					</header>
					<${System} />
					<${Show} when=${() => server().modules.includes('jump')}><${Jump} /><//>
					<${Menu} />
					<${Tutorial} story=${() => !chat()} />
				<//>
			<//>
		`}<//
	>`
}

const stage = document.getElementById('stage')
render(Client, stage)
notifyChanges(() => threadRows().open)
updateFromDesktop()
