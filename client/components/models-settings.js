/** Settings → Models: model rules (anyone, people only, nobody) and per-subscription reserves. */
import html from '@solidjs/html'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { runners } from '../lists.js'
import { server } from '../server.js'
import { SUBSCRIPTIONS, validateRulePattern } from '../model-rules.js'
import { Icon } from './icons.js'

const ACCESS_OPTIONS = [
	{ value: 'anyone', label: 'Anyone' },
	{ value: 'people', label: 'People only' },
	{ value: 'nobody', label: 'Nobody' },
]

export function ModelsSettings(props) {
	const [pattern, setPattern] = createSignal('')
	const [access, setAccess] = createSignal('people')
	const [error, setError] = createSignal('')

	const ruleKeys = createMemo(() => Object.keys(props.rules ?? {}))

	const suggestions = createMemo(() => {
		const providers = new Set()
		const models = new Set()
		for (const runner of runners) {
			for (const ref of [runner.model, ...(runner.offers ?? []), ...(runner.models ?? [])]) {
				if (typeof ref !== 'string' || !ref.includes('/')) continue
				models.add(ref)
				providers.add(`${ref.slice(0, ref.indexOf('/'))}/*`)
			}
		}
		return [...[...providers].sort(), ...[...models].sort()]
	})

	const addRule = (event) => {
		event.preventDefault()
		try {
			const clean = validateRulePattern(pattern())
			setError('')
			props.onRules({ ...(props.rules ?? {}), [clean]: access() })
			setPattern('')
		} catch (caught) {
			setError(caught.message)
		}
	}

	const updateRule = (key, value) => {
		props.onRules({ ...(props.rules ?? {}), [key]: value })
	}

	const removeRule = (key) => {
		const next = { ...(props.rules ?? {}) }
		delete next[key]
		props.onRules(next)
	}

	const updateReserve = (provider, raw) => {
		const next = { ...(props.reserve ?? {}) }
		const trimmed = String(raw ?? '').trim()
		if (!trimmed) {
			delete next[provider]
		} else {
			const value = Number(trimmed)
			if (Number.isInteger(value) && value >= 1 && value <= 99) next[provider] = value
			else return
		}
		props.onReserve(next)
	}

	return html`
		<div class="models-settings">
			<h3>Model rules</h3>
			<ul class="rows model-rules">
				<${For} each=${ruleKeys}>
					${(key) => html`
						<li>
							<div><span>${key}</span></div>
							<div class="rule-controls">
								<select
									class="small"
									aria-label=${`Access for ${key}`}
									disabled=${() => !props.editable}
									onChange=${(event) => updateRule(key, event.currentTarget.value)}
								>
									<${For} each=${ACCESS_OPTIONS}>
										${(option) => html`
											<option
												value=${option.value}
												selected=${() => props.rules?.[key] === option.value}
											>
												${option.label}
											</option>
										`}
									<//>
								</select>
								<button
									type="button"
									class="ghost small"
									aria-label=${`Remove ${key}`}
									title="Remove rule"
									disabled=${() => !props.editable}
									onClick=${(_e) => removeRule(key)}
								>
									<${Icon} name="close" />
								</button>
							</div>
						</li>
					`}
				<//>
				<li class="add-rule" data-find="model-rules">
					<form onSubmit=${addRule}>
						<input
							type="text"
							list="model-rule-suggestions"
							aria-label="Model or provider"
							placeholder="provider/* or provider/model"
							autocomplete="off"
							autocapitalize="none"
							autocorrect="off"
							spellcheck="false"
							disabled=${() => !props.editable}
							value=${pattern}
							onInput=${(event) => {
								setPattern(event.currentTarget.value)
								setError('')
							}}
						/>
						<select
							class="small"
							aria-label="Who may use it"
							disabled=${() => !props.editable}
							onChange=${(event) => setAccess(event.currentTarget.value)}
						>
							<${For} each=${ACCESS_OPTIONS}>
								${(option) => html`
									<option value=${option.value} selected=${() => access() === option.value}>
										${option.label}
									</option>
								`}
							<//>
						</select>
						<button
							type="submit"
							class="small"
							disabled=${() => !props.editable || !pattern().trim()}
						>
							Add
						</button>
					</form>
					<datalist id="model-rule-suggestions">
						<${For} each=${suggestions}>${(item) => html`<option value=${item}></option>`}<//>
					</datalist>
					<${Show} when=${error}><small class="error">${error}</small><//>
				</li>
			</ul>
			<p class="mute">Most specific rule wins.</p>

			<h3>Reserve</h3>
			<ul class="rows model-reserve">
				<${Show}
					when=${() => server().settings?.insights?.limits}
					fallback=${html`
						<li data-find="model-reserve">
							<div>
								<span>Subscription reserve</span>
								<small>Turn on Share subscription limits in Insights to set a reserve.</small>
							</div>
							<button type="button" class="small" onClick=${(e) => props.onOpenInsights(e)}>
								Insights
							</button>
						</li>
					`}
				>
					<${For} each=${SUBSCRIPTIONS}>
						${(provider) => html`
							<li data-find=${`reserve-${provider.toLowerCase()}`}>
								<div><span>${provider}</span></div>
								<label>
									Agents stop at
									<input
										type="number"
										min="1"
										max="99"
										step="1"
										placeholder="Off"
										aria-label=${`Reserve for ${provider}`}
										disabled=${() => !props.editable}
										value=${() => props.reserve?.[provider] ?? ''}
										onInput=${(event) => updateReserve(provider, event.currentTarget.value)}
									/>
									% used
								</label>
							</li>
						`}
					<//>
				<//>
			</ul>
		</div>
	`
}
