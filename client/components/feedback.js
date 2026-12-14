/**
 * Send feedback straight to arbe's inkast list: a note from the user, plus (opt-in by default) arbe's version, desktop
 * version if running in the Arbe app, and platform.
 */
import html from '@solidjs/html'
import { createSignal, onSettled, Show } from 'solid-js'
import { server } from '../server.js'
import { desktopVersion } from '../desktop.js'
import { busy, Busy } from '../busy.js'

const FEEDBACK_URL = 'https://inkast.0sk.ar/6p2svsdt'
const MAX_BYTES = 4096

const versionLabel = () => {
	const arbe = server().release ?? server().commit?.slice(0, 7)
	const desktop = desktopVersion()
	const platform = /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform
	return [arbe && `arbe ${arbe}`, desktop && `Arbe app ${desktop}`, platform]
		.filter(Boolean)
		.join(' · ')
}

/** Posts plain text to inkast, which keeps strings of up to 4 KB */
async function postFeedback(text) {
	const response = await fetch(FEEDBACK_URL, { method: 'POST', body: text }).catch(() => {
		throw new Error(
			'Couldn’t reach the feedback server. Your note is still here; try again in a moment.',
		)
	})
	if (!response.ok)
		throw new Error(
			`The feedback server answered ${response.status}. Your note is still here; try again later.`,
		)
}

export function Feedback() {
	let field
	const [text, setText] = createSignal('')
	const [includeContext, setIncludeContext] = createSignal(true)
	const [sent, setSent] = createSignal(false)
	const [problem, setProblem] = createSignal('')
	onSettled(() => field?.focus())

	// The note comes first, so its first line is what the inbox shows as its title
	const body = () => {
		const note = text().trim()
		return includeContext() ? `${note}\n\n[${versionLabel() || 'arbe'}]` : note
	}
	const tooLong = () => new TextEncoder().encode(body()).length > MAX_BYTES

	const send = busy(
		async () => {
			setProblem('')
			await postFeedback(body())
			setText('')
			setSent(true)
		},
		{ onError: (error) => setProblem(error.message ?? String(error)) },
	)

	const submit = (event) => {
		event.preventDefault()
		if (text().trim() && !tooLong()) send()
	}

	return html`<form class="feedback-pane" onSubmit=${submit}>
		<p class="mute">
			Report a bug, a rough edge or an idea. It goes straight to arbe’s developers.
		</p>
		<textarea
			ref=${(el) => (field = el)}
			rows="5"
			placeholder="What happened, or what felt off?"
			disabled=${() => send.state() === 'busy'}
			value=${() => text()}
			onInput=${(event) => {
				setText(event.currentTarget.value)
				if (sent()) setSent(false)
				if (problem()) setProblem('')
			}}
		></textarea>
		<label>
			<input
				type="checkbox"
				checked=${() => includeContext()}
				disabled=${() => send.state() === 'busy'}
				onChange=${(event) => setIncludeContext(event.currentTarget.checked)}
			/>
			<span>Include version and platform (${versionLabel})</span>
		</label>
		<div>
			<button
				type="submit"
				class="primary"
				data-fuzz-skip
				disabled=${() => send.state() === 'busy' || !text().trim() || tooLong()}
			>
				<${Busy} state=${() => send.state()}>Send feedback<//>
			</button>
			<${Show} when=${sent}>
				<span class="mute" role="status">Sent — thanks.</span>
			<//>
		</div>
		<${Show} when=${tooLong}>
			<p role="alert">That’s over the 4 KB a note can hold. Trim it a little to send it.</p>
		<//>
		<${Show} when=${problem}>
			<p role="alert">${problem}</p>
		<//>
	</form>`
}
