/**
 * The desktop app's download, or on a phone or tablet the steps that add arbe to its Home Screen: a button above a
 * browser's sidebar foot until it's dismissed, and a page in Settings for good
 */
import html from '@solidjs/html'
import { createSignal, Show } from 'solid-js'
import { copyText } from '../copy-text.js'
import { report } from './notice.js'
import { Popover } from './popover.js'
import { Icon } from './icons.js'

const LATEST = 'https://github.com/oskarrough/arbe2/releases/latest/download/'
const HIDE_APP = 'arbe.hideGetApp'
const HIDE_HOME_SCREEN = 'arbe.hideHomeScreen'
/** The app for this computer: an installer, a disk image, or on Linux the line that installs it where it updates itself */
const app = (() => {
	const platform = /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform
	if (/^Win/i.test(platform)) return { os: 'Windows', href: `${LATEST}arbe-desktop-windows.exe` }
	if (/^Mac/i.test(platform) && navigator.maxTouchPoints < 2)
		return { os: 'macOS', href: `${LATEST}arbe-desktop-mac.dmg` }
	if (/Linux/i.test(platform) && !/Android/i.test(navigator.userAgent))
		return { os: 'Linux', command: `curl -fsSL ${LATEST}install.sh | sh` }
})()

/** Whether this computer has an app to download and isn't already in it */
export const appOffered = !!app && !(/** @type {any} */ (window).mygo)

const [dismissed, setDismissed] = createSignal(localStorage.getItem(HIDE_APP) === '1')

/** iPhone, iPad (which can call itself a Mac) or Android, by the names each gives its Home Screen */
const device = /iPhone|iPod/.test(navigator.userAgent)
	? 'iPhone'
	: /iPad/.test(navigator.userAgent) ||
		  (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1)
		? 'iPad'
		: /Android/.test(navigator.userAgent)
			? 'Android'
			: undefined
export const screenName = device === 'Android' ? 'home screen' : 'Home Screen'
const installed =
	matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches ||
	/** @type {any} */ (navigator).standalone === true

/** Whether this phone or tablet can add arbe to its Home Screen and isn't already in it */
export const homeScreenOffered = !!device && !installed && !(/** @type {any} */ (window).mygo)

const [homeScreenDismissed, setHomeScreenDismissed] = createSignal(
	localStorage.getItem(HIDE_HOME_SCREEN) === '1',
)
const dismissHomeScreen = () => {
	localStorage.setItem(HIDE_HOME_SCREEN, '1')
	setHomeScreenDismissed(true)
}
/** Chrome's own install dialog, held for our button; there only when the browser offers one */
const [installPrompt, setInstallPrompt] = createSignal()
if (homeScreenOffered) {
	addEventListener('beforeinstallprompt', (event) => {
		event.preventDefault()
		setInstallPrompt(event)
	})
	addEventListener('appinstalled', () => {
		setInstallPrompt(undefined)
		dismissHomeScreen()
	})
}

/** How to add arbe to this device's Home Screen: the browser's own install when it offers one, else its steps */
export function HomeScreenOffer(props) {
	const steps =
		device === 'Android'
			? html`<ol>
					<li>Open the browser’s menu <${Icon} name="menu" />.</li>
					<li>Tap Add to home screen, or Install app.</li>
					<li>Choose Install if asked, then open arbe from its new icon.</li>
				</ol>`
			: html`<ol>
					<li>
						Tap Share <${Icon} name="share" />. If it isn’t in the toolbar, it’s under
						<${Icon} name="more" />.
					</li>
					<li>Tap Add to Home Screen. Not in the list? Edit Actions at the bottom adds it.</li>
					<li>Leave Open as Web App on and tap Add, then open arbe from its new icon.</li>
				</ol>`
	return html`<div class="home-screen-offer">
		<${Show} when=${installPrompt} fallback=${steps}>
			<button
				type="button"
				class="primary"
				onClick=${() => {
					const prompt = /** @type {any} */ (installPrompt())
					setInstallPrompt(undefined)
					prompt.prompt().catch(report)
				}}
			>
				Install arbe
			</button>
		<//>
		<${Show} when=${() => props.onDismiss}>
			<button type="button" class="ghost small" onClick=${(event) => props.onDismiss(event)}>
				Don’t show again
			</button>
		<//>
	</div>`
}

/** A picture of the app and its one download; `onDismiss` adds "Don't show again" */
export function AppOffer(props) {
	const [copied, setCopied] = createSignal(false)
	return html`<div class="app-offer">
		<img
			src="/icons/app.png"
			alt="The Arbe app, a thread and its sidebar"
			width="640"
			height="400"
		/>
		<${Show}
			when=${() => app.href}
			fallback=${html`<button
				type="button"
				class="primary"
				title=${app.command}
				onClick=${() => copyText(app.command).then(() => setCopied(true), report)}
			>
				${() => (copied() ? 'Copied; paste it in a terminal' : 'Copy the install line for Linux')}
			</button>`}
		>
			<button type="button" class="primary" onClick=${() => location.assign(app.href)}>
				Download for ${app.os}
			</button>
		<//>
		<${Show} when=${() => !props.onDismiss}>
			<a href="https://arbe.house/#get" target="_blank" rel="noopener">Other platforms ↗</a>
		<//>
		<${Show} when=${() => props.onDismiss}>
			<button type="button" class="ghost small" onClick=${(event) => props.onDismiss(event)}>
				Don’t show again
			</button>
		<//>
	</div>`
}

/** The sidebar's button, opening the offer just above it */
export function GetApp() {
	return html`<${Show} when=${() => homeScreenOffered && !homeScreenDismissed()}>
			<aside>
				<${Popover}
					class="app-offer-popover"
					button=${html`<button type="button" class="ghost small">
						<${Icon} name="plus" />
						<span>Add arbe to your ${screenName}</span>
					</button>`}
				>
					<${HomeScreenOffer} onDismiss=${(_event) => dismissHomeScreen()} />
				<//>
			</aside>
		<//>
		<${Show} when=${() => appOffered && !dismissed()}>
			<aside>
				<${Popover}
					class="app-offer-popover"
					button=${html`<button type="button" class="ghost small">
						<${Icon} name="download" />
						<span>Download desktop app</span>
					</button>`}
				>
					<${AppOffer}
						onDismiss=${(_event) => {
							localStorage.setItem(HIDE_APP, '1')
							setDismissed(true)
						}}
					/>
				<//>
			</aside>
		<//>`
}
