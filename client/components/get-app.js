/** The desktop app's download: a button above a browser's sidebar foot until it's dismissed, and a page in Settings for good */
import html from '@solidjs/html'
import { createSignal, Show } from 'solid-js'
import { copyText } from '../copy-text.js'
import { report } from './notice.js'
import { Popover } from './popover.js'
import { Icon } from './icons.js'

const LATEST = 'https://github.com/oskarrough/arbe2/releases/latest/download/'
const HIDE_APP = 'arbe.hideGetApp'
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
		<${Show} when=${() => props.onDismiss}>
			<button type="button" class="ghost small" onClick=${(event) => props.onDismiss(event)}>
				Don’t show again
			</button>
		<//>
	</div>`
}

/** The sidebar's button, opening the offer just above it */
export function GetApp() {
	return html`<${Show} when=${() => appOffered && !dismissed()}>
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
