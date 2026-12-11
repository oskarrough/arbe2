/** The app: its bar, the system under it, and what opens over them. */
import html from '@solidjs/html'
import { Icon } from './components/icons.js'
import { render } from '@solidjs/web'
import { createEffect, Errored, Loading, onSettled, Show } from 'solid-js'
import { shutOut } from './feed.js'
import { tintOf } from './hues.js'
import { inboxTitle, sidebarReady, threadOf, threadRows, titleOf } from './lists.js'
import { backToList, current, drawer, page, params } from './router.js'
import { server } from './server.js'
import { notifyChanges } from './desktop.js'
import { updateFromDesktop } from './components/version.js'
import { sideOf, toggleShown } from './side.js'
import { Dot } from './components/dot.js'
import { System } from './components/house-layout.js'
import { Jump, openJump } from './components/jump.js'
import { Menu, MoreButton, withMenu } from './components/menu.js'
import { threadMenu } from './components/thread-list.js'
import { noteToggle } from '../modules/notes/client.js'
import { caught, startSentry } from '../modules/sentry/client.js'
import { ShutOut } from './components/shut-out.js'

function Client() {
	document.body.classList.toggle('grid', params.has('grid'))
	createEffect(
		() => server().modules.includes('sentry') && server().settings?.sentry,
		(settings) => {
			if (settings) startSentry(settings)
		},
	)
	onSettled(() => {
		const close = (event) => {
			if (event.key === 'Escape') drawer(null)
		}
		const resize = () => drawer(null)
		const phone = matchMedia('(max-width: 700px)')
		addEventListener('keydown', close)
		phone.addEventListener('change', resize)
		return () => {
			removeEventListener('keydown', close)
			phone.removeEventListener('change', resize)
		}
	})
	const titleMenu = () =>
		page().kind === 'threads' && current() && threadMenu(current(), { open: false })
	return html`<${Show} when=${() => !shutOut()} fallback=${html`<${ShutOut} />`}
		>${html`
			<${Show} when=${() => !sidebarReady()}>
				<div class="starting" role="status">
					<h1>Starting Arbe</h1>
					<p>Loading your threads</p>
				</div>
			<//>
			<${Errored}
				fallback=${(error, retry) => {
					caught(error())
					return html`
						<p class="mute">${() => String(error())} <button onClick=${retry}>Retry</button></p>
					`
				}}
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
								ref=${withMenu(titleMenu)}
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
								<${MoreButton} items=${titleMenu} />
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
				<//>
			<//>
		`}<//
	>`
}

/**
 * What the keyboard and Safari's floating address bar cover at the bottom of the window, which the composer keeps
 * clear of. Safari otherwise pushes the whole page up to show it, bar and all. Zero where the keyboard resizes the window.
 */
const measureCoveredBottom = () => {
	const viewport = visualViewport
	const covered =
		viewport && viewport.scale === 1 ? Math.max(0, Math.round(innerHeight - viewport.height)) : 0
	document.documentElement.style.setProperty('--covered-bottom', `${covered}px`)
}
visualViewport?.addEventListener('resize', measureCoveredBottom)
addEventListener('resize', measureCoveredBottom)

const stage = document.getElementById('stage')
render(Client, stage)
notifyChanges(() => threadRows().open)
updateFromDesktop()
