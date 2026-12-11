import html from '@solidjs/html'
import { createMemo, For, Loading, Show, untrack } from 'solid-js'
import { sideOf, SideToggle } from '../side.js'
import { Panes } from './panes.js'
import { Dot } from './dot.js'
import { api, feedView } from '../feed.js'
import { showMessage } from './thread.js'

export function MessageStory(props) {
	// One thread for this column's whole life
	const id = untrack(() => props.id)
	const steps = feedView(() => `trail/${id}`, { sort: (left, right) => left.id - right.id })
	// A message's story reads again as new steps land, since an answer can come long after the message
	const story = createMemo(() => {
		const entry = sideOf(id)?.entry
		if (!entry) return []
		steps()
		return api(`/api/threads/${id}/trail?entry=${entry}`)
	})
	return html`
		<aside class="side trail" aria-label="What happened">
			<${Panes} title="What happened" closer=${(_) => html`<${SideToggle} id=${id} />`}>
				<${Loading} fallback=${html`<p class="mute">Loading…</p>`}>
					<${Show} when=${() => story().length} fallback=${html`<p class="mute">Nothing yet.</p>`}>
						<ul class="rows">
							<${For} each=${story} keyed=${(step) => step.id}
								>${(step) => html`
									<li class=${() => ({ mute: !important(step()) })}>
										<${Dot} state=${() => stateOf(step())} />
										<div>
											<${Show}
												when=${() => step().kind === 'posted'}
												fallback=${html`<span>${() => step().text}</span>`}
											>
												<a
													href="#"
													title="Show the message"
													onClick=${(event) => {
														event.preventDefault()
														showMessage(id, step().entry)
													}}
													>${() => step().text}</a
												>
											<//>
											<br />
											<small>${() => new Date(step().at).toLocaleTimeString()}</small>
										</div>
									</li>
								`}<//
							>
						</ul>
					<//>
				<//>
			<//>
		</aside>
	`
}

/** Where a message's story lands stands out; the rest is how it got there */
const important = (step) =>
	['posted', 'picked', 'nobody', 'answered', 'failed', 'skipped', 'ended'].includes(step.kind)
const stateOf = (step) =>
	step.kind === 'failed'
		? 'error'
		: step.kind === 'answered'
			? 'done'
			: step.kind === 'picked'
				? 'on'
				: ''
