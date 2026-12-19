import html from '@solidjs/html'
import { For } from 'solid-js'
import { chooseTheme, floating, LABEL, theme, THEMES, toggleFloating } from '../theme.js'
import { Switch } from './dot.js'
import { PIPELINE, setStages, stageOn } from './thread-view.js'

/** The switches, those on by default first; they still run in pipeline order */
const listed = () => [
	...PIPELINE.filter((stage) => !stage.always && stage.on),
	...PIPELINE.filter((stage) => !stage.always && !stage.on),
]

export function Appearance() {
	return html`<ul class="rows">
			<li data-find="theme">
				<div>Theme</div>
				<span class="actions">
					<${For} each=${THEMES}>
						${(value) =>
							html`<button
								type="button"
								class=${() => ['small', { primary: theme() === value }]}
								aria-pressed=${() => String(theme() === value)}
								onClick=${(_event) => chooseTheme(value)}
							>
								${LABEL[value]}
							</button>`}
					<//>
				</span>
			</li>
			<li data-find="floating">
				<div>Floating panels</div>
				<${Switch} on=${floating} title="Floating panels" onToggle=${(_on) => toggleFloating()} />
			</li>
		</ul>
		<h2>Messages</h2>
		<ul class="rows">
			<${For} each=${listed()}
				>${(stage) => html`
					<li data-find=${`view-${stage.name}`}>
						<div>
							<span>${stage.label}</span>
							<small>${stage.about}</small>
						</div>
						<${Switch}
							on=${() => stageOn(stage)}
							title=${stage.label}
							onToggle=${(on) => setStages((all) => void (all.stages[stage.name] = on))}
						/>
					</li>
				`}<//
			>
			<li data-find="stages">
				<div>
					<span>Message switches</span>
				</div>
				<span class="actions">
					<button
						type="button"
						class="small"
						onClick=${(_event) => setStages((all) => void (all.stages = {}))}
					>
						Defaults
					</button>
					<button
						type="button"
						class="small"
						onClick=${(_event) =>
							setStages(
								(all) =>
									void (all.stages = Object.fromEntries(PIPELINE.map((one) => [one.name, false]))),
							)}
					>
						Raw
					</button>
				</span>
			</li>
		</ul>`
}

export const appearanceFinds = () => [
	{ id: 'theme', label: 'Theme', text: THEMES.map((value) => LABEL[value]).join(' ') },
	{ id: 'floating', label: 'Floating panels' },
	...listed().map((stage) => ({
		id: `view-${stage.name}`,
		label: stage.label,
		text: `messages thread view ${stage.about}`,
	})),
	{ id: 'stages', label: 'Message switches', text: 'defaults raw messages' },
]
