/** The app: its bar, the system under it, and what opens over them. */
import html from '@solidjs/html'
import { Icon } from './components/icons.js'
import { render } from '@solidjs/web'
import { createEffect, Errored, Loading, onSettled, Show } from 'solid-js'
import { shutOut } from './feed.js'
import { tintOf } from './hues.js'
import { inboxTitle, sidebarReady, threadOf, threadRows, titleOf } from './lists.js'
import { backToList, current, drawer, page, params } from './router.js'
import { clientVersion, server } from './server.js'
import { notifyChanges } from './desktop.js'
import { updateFromDesktop } from './components/version.js'
import { sideBack, sideSection, sideOf, toggleShown } from './side.js'
import { Dot } from './components/dot.js'
import { System } from './components/house-layout.js'
import { Jump } from './components/jump.js'
import { Menu, withMenu } from './components/menu.js'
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
	/** A phone's Details lies over its thread, a step further in, so the bar's back returns to the thread */
	const detailsOpen = () => page().kind === 'threads' && Boolean(sideOf(current()))
	const titleMenu = () =>
		page().kind === 'threads' && current() && threadMenu(current(), { open: false })
	return html`<${Show} when=${() => !shutOut()} fallback=${() => html`<${ShutOut} />`}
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
						<p class="mute">
							${() => String(error())} · client ${clientVersion()}
							<button onClick=${retry}>Retry</button>
						</p>
					`
				}}
			>
				<${Loading}>
					<header class="app-bar">
						<button
							type="button"
							class="ghost round back"
							aria-label=${() =>
								detailsOpen()
									? sideSection(current())
										? 'Back'
										: 'Back to the thread'
									: page().kind === 'threads' && history.state?.backTo === 'inbox'
										? 'Back to Inbox'
										: 'All threads'}
							onClick=${() => (detailsOpen() ? sideBack(current()) : backToList())}
						>
							<${Icon} name="back" />
						</button>
						<${Show}
							when=${() => page().kind !== 'inbox'}
							fallback=${() => html`<h2 class="inbox-title">${inboxTitle}</h2>`}
						>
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
											if (page().kind === 'insights') return 'Insights'
											return current() ? titleOf(current()) : 'New thread'
										}}</span
									>
								</button>
								${noteToggle(() => page().kind === 'threads' && current())}
							</div>
						<//>
					</header>
					<${System} />
					<${Jump} />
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
