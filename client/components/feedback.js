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
const MAX_BYTES = 3900

const versionLabel = () => {
	const arbe = server().release ?? server().commit?.slice(0, 7)
	const desktop = desktopVersion()
	const platform = /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform
	return [arbe && `arbe ${arbe}`, desktop && `Arbe app ${desktop}`, platform]
		.filter(Boolean)
		.join(' · ')
}

/** Posts plain text to inkast, trimmed to its 4 KB limit. */
async function postFeedback(text) {
	const response = await fetch(FEEDBACK_URL, {
		method: 'POST',
		body: text.slice(0, MAX_BYTES),
	})
	if (!response.ok) throw new Error(`Feedback server answered ${response.status}`)
}

export function Feedback() {
	let field
	const [text, setText] = createSignal('')
	const [includeContext, setIncludeContext] = createSignal(true)
	const [sent, setSent] = createSignal(false)
	const [problem, setProblem] = createSignal('')
	onSettled(() => field?.focus())

	const send = busy(
		async () => {
			setProblem('')
			const note = text().trim()
			if (!note) return
			const meta = includeContext() ? `[${versionLabel() || 'arbe'}]` : ''
			const body = meta ? [meta, '', note].join('\n') : note
			await postFeedback(body)
			setText('')
			setSent(true)
		},
		{ onError: (error) => setProblem(error.message ?? String(error)) },
	)

	const submit = (event) => {
		event.preventDefault()
		if (!text().trim()) {
			setProblem('Write a note first.')
			return
		}
		send()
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
				disabled=${() => send.state() === 'busy' || !text().trim()}
			>
				<${Busy} state=${() => send.state()}>Send feedback<//>
			</button>
			<${Show} when=${sent}>
				<span class="mute" role="status">Sent — thanks.</span>
			<//>
		</div>
		<${Show} when=${problem}>
			<p role="alert">${problem}</p>
		<//>
	</form>`
}
