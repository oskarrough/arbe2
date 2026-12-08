/** What a browser or the Arbe app the house doesn't let in shows: why, a field for the invite link, and where one comes from */
import html from '@solidjs/html'
import { createSignal } from 'solid-js'
import { shutOut, url } from './server.js'
import { setServer } from './desktop.js'

export function ShutOut() {
	const [link, setLink] = createSignal('')
	const [error, setError] = createSignal('')
	const [opening, setOpening] = createSignal(false)
	const submit = async (event) => {
		event.preventDefault()
		setError('')
		let pasted
		try {
			pasted = new URL(link().trim())
		} catch {
			return setError('That isn’t a link. Paste the whole line you were sent; it starts with http.')
		}
		setOpening(true)
		try {
			// Another house: the app points its window there, a browser just goes
			if (pasted.origin !== new URL(url).origin) {
				if (setServer) return await setServer(pasted.href)
				return location.assign(pasted.href)
			}
			const key = new URLSearchParams(pasted.hash.slice(1)).get('key')
			if (!key) return setError('That link has no key in it. An invite link ends in #key=…')
			const response = await fetch(`${url}/api/me`, {
				method: 'POST',
				headers: { authorization: `Bearer ${key}` },
			})
			if (!response.ok)
				return setError(
					'That link doesn’t open this house: its invite was taken back or replaced. Ask for a new one.',
				)
			location.reload()
		} catch (failure) {
			setError(failure.message ?? String(failure))
		} finally {
			setOpening(false)
		}
	}
	return html`<div class="shut-out">
		<p role="alert">${shutOut}</p>
		<form onSubmit=${submit}>
			<input
				aria-label="Invite link"
				placeholder="Paste your invite link"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				enterkeyhint="go"
				autofocus
				aria-invalid=${() => !!error()}
				value=${link}
				onInput=${(event) => {
					setLink(event.currentTarget.value)
					setError('')
				}}
			/>
			<button type="submit" class="primary" disabled=${() => opening() || !link().trim()}>
				Open
			</button>
		</form>
		<small role="status">${error}</small>
		<dl>
			<dt>No link yet?</dt>
			<dd>
				Ask whoever runs this house. They run <code>arbe invite your-name</code> and send you the
				link it prints.
			</dd>
			<dt>Your own house?</dt>
			<dd>
				In a terminal on the machine it runs on, run <code>arbe link</code> and paste what it prints
				here. <code>arbe link --qr</code> shows it as a QR code for a phone.
			</dd>
		</dl>
	</div>`
}
