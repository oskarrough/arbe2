import html from '@solidjs/html'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { connected, feedView } from '#client/feed.js'
import { clockOf, countdown, resetAt } from '#client/time.js'

function reading(row) {
	if (row.status === 'not-shared') return 'Not shared'
	if (!row.fetchedAt) return 'Unknown'
	return `${!connected() || row.status === 'stale' ? 'Stale · ' : ''}Checked ${clockOf(row.fetchedAt)}`
}

export function Limits() {
	const limits = feedView(() => 'insights-limits')
	const names = createMemo(() => [...new Set(limits().map((row) => row.runner))])
	const [pick, setPick] = createSignal('')
	const runner = () =>
		names().includes(pick())
			? pick()
			: (limits().find((row) => row.status === 'current')?.runner ?? names()[0])
	const rows = createMemo(() => limits().filter((row) => row.runner === runner()))
	return html`<li class="limits">
		<h3>
			Subscription limits
			<${Show} when=${() => names().length > 1} fallback=${html`<small>${runner}</small>`}>
				<select
					class="small"
					aria-label="Subscription runner"
					onChange=${(event) => setPick(event.currentTarget.value)}
				>
					<${For} each=${names}
						>${(name) => html`<option value=${name} selected=${() => name === runner()}>${name}</option>`}<//
					>
				</select>
			<//>
		</h3>
		<ul class="rows">
			<${For} each=${rows} fallback=${html`<li class="mute">No subscription readings yet.</li>`}>
				${(row) =>
					html`<li>
						<div>
							<div class="provider">
								<span>${() => row.provider}</span
								><small
									title=${() => (row.fetchedAt ? new Date(row.fetchedAt).toLocaleString() : '')}
									>${() => reading(row)}</small
								>
							</div>
							<${For} each=${() => row.windows}
								>${(window) =>
									html`<div class="budget-window">
										<span>${() => window.label}</span>
										<span class="bar" aria-hidden="true"
											><i style=${() => ({ width: `${window.remaining}%` })}></i
										></span>
										<span
											>${() => `${Math.round((100 - window.remaining) * 10) / 10}% used · ${window.remaining}% left`}</span
										>
										<small title=${() => (window.resetsAt ? countdown(window.resetsAt) : '')}
											>${() => (window.resetsAt ? resetAt(window.resetsAt) : 'Reset unknown')}</small
										>
									</div>`}<//
							>
						</div>
					</li>`}
			<//>
		</ul>
	</li>`
}
