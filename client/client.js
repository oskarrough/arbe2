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
		follow()
		if (!on) void storyDiagram()
		drawer(null)
		const next = new URL(location.href)
		if (on) next.searchParams.delete('story')
		else next.searchParams.set('story', '')
		history.replaceState(history.state, '', next)
		dispatchEvent(new Event('resize'))
	})
	onSettled(() => {
		const close = (event) => {
			if (event.key === 'Escape') drawer(null)
		}
		const resize = () => drawer(null)
		const phone = matchMedia('(max-width: 700px)')
		visualViewport?.addEventListener('resize', follow)
		visualViewport?.addEventListener('scroll', follow)
		addEventListener('keydown', close)
		phone.addEventListener('change', resize)
		return () => {
			removeEventListener('keydown', close)
			visualViewport?.removeEventListener('resize', follow)
			visualViewport?.removeEventListener('scroll', follow)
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
						<button
							type="button"
							aria-label=${() =>
								page().kind === 'threads' && history.state?.backTo === 'inbox'
									? 'Back to Inbox'
									: 'All threads'}
							onClick=${backToList}
						>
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
/**
 * The chat fills what's visible. Before iOS 27.3 the keyboard shrinks only the visual viewport and Safari pans it
 * over the page, so the stage takes its size and place; the page itself is never scrolled back. Pinch-zoomed, it
 * lets go, so you can pan around.
 */
const follow = () => {
	const viewport = visualViewport
	const on = viewport && viewport.scale === 1 && document.body.classList.contains('chat')
	stage.style.height = on ? `${viewport.height}px` : ''
	stage.style.translate = on && viewport.offsetTop ? `0 ${viewport.offsetTop}px` : ''
}
render(Client, stage)
notifyChanges(() => threadRows().open)
updateFromDesktop()
