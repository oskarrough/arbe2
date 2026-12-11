/** What a browser or the Arbe app the house doesn't let in shows: a field for the invite link, why a link failed, and
 * where one comes from */
import html from '@solidjs/html'
import { createSignal } from 'solid-js'
import { shutOut, url } from '../feed.js'
import { setServer } from '../desktop.js'

/** The server's answer to a browser that never had a key; any other reason, like an invite taken back, is shown */
const noKeyYet = 'This house lets in only people with a key'

export function ShutOut() {
	const [link, setLink] = createSignal('')
	const [error, setError] = createSignal('')
	const [opening, setOpening] = createSignal(false)
	const submit = async (event) => {
		event.preventDefault()
		setError('')
		const pasted = link().trim()
		let key = pasted
		setOpening(true)
		try {
			if (URL.canParse(pasted)) {
				const address = new URL(pasted)
				// Another house: the app points its window there, a browser just goes
				if (address.origin !== new URL(url).origin) {
					if (setServer) return await setServer(address.href)
					return location.assign(address.href)
				}
				key = new URLSearchParams(address.hash.slice(1)).get('key')
				if (!key) return setError('That link has no key in it; an invite link ends in #key=…')
			}
			const response = await fetch(`${url}/api/me`, {
				method: 'POST',
				headers: { authorization: `Bearer ${key}` },
			})
			if (!response.ok) return setError('That doesn’t open this house. Ask for a new link.')
			location.reload()
		} catch (failure) {
			setError(failure.message ?? String(failure))
		} finally {
			setOpening(false)
		}
	}
	const reason = () => (shutOut() === noKeyYet ? '' : shutOut())
	return html`<div class="shut-out">
		<h1>arbe</h1>
		<p role="alert">${reason}</p>
		<form onSubmit=${submit}>
			<input
				aria-label="Invite link"
				placeholder="Paste your invite link"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				enterkeyhint="go"
				autofocus=${matchMedia('(hover: hover) and (pointer: fine)').matches}
				aria-invalid=${() => !!error()}
				value=${link}
				onInput=${(event) => {
					setLink(event.currentTarget.value)
					setError('')
				}}
			/>
			<button type="submit" class="primary" disabled=${() => opening() || !link().trim()}>
				Come in
			</button>
		</form>
		<small role="status">${error}</small>
		<p>No link? Ask whoever invited you.</p>
		<details>
			<summary>It’s my house</summary>
			On its machine, run <code>arbe invite</code> and paste what it prints.
		</details>
	</div>`
}
