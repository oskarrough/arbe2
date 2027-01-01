/** Model, thinking and folder controls, without owning a popup or changing a thread themselves. */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { matches } from '../matches.js'
import { listKeys } from '../list-keys.js'
import { api, feedView } from '../feed.js'
import { runners } from '../lists.js'
import { levelsOf, modelsOf, modelWord, thinkingWord } from '../agent.js'
import { modelRule, reserveHit, subscriptionOf } from '../model-rules.js'
import { server } from '../server.js'
import { resetAt } from '../time.js'
import { Popover } from './popover.js'
import { Dot } from './dot.js'
import { Icon } from './icons.js'
import { ConnectRunner } from './runner.js'
import { FirstLogin, LogIn, logins } from './login.js'
import { CheckoutChoice } from './checkouts.js'

/** Only API-key providers charge per token, and not for their free models. */
export const metered = (runner, model) => {
	const { metered = [], free = [] } = runners.find((each) => each.name === runner) ?? {}
	return (
		Boolean(model?.includes('/')) && metered.includes(model.split('/')[0]) && !free.includes(model)
	)
}

export const Metered = () =>
	html`<small class="metered" title="Pay per use: billed per token on an API key">$</small>`

/** Pick a model and thinking for a form without changing the composer. */
export function ModelButton(props) {
	let panel
	return html`
		<${Popover}
			class="model-picker"
			button=${() =>
				html`<button type="button" class="bot-model" aria-haspopup="true">
					${() =>
						props.to?.model
							? `${modelWord(props.to.runner, props.to.model)}${props.to.thinking ? `:${thinkingWord(props.to.thinking)}` : ''}@${props.to.runner}`
							: 'Pick a model'}
				</button>`}
			ref=${(el) => (panel = el)}
		>
			<${ModelPicker}
				getTo=${(runner) =>
					props.to?.runner === runner.name
						? props.to
						: { runner: runner.name, model: runner.model }}
				selectedRunner=${() => props.to?.runner}
				onChoose=${(next) => {
					props.onChange(next)
					panel.hidePopover()
				}}
				onConfigure=${(next) => props.onChange(next)}
				onClose=${(_e) => panel.hidePopover()}
			/>
		<//>
	`
}

/**
 * getTo(runner) supplies the choice; the caller applies it and owns the popup.
 * Enter sends an address, a comma-separated list or an unmatched search to onRecipients instead of choosing a row.
 * `before` is rows above the models while nothing is typed; `after(search)` rows under them, filtered by the caller. Their buttons are `role="option"` to take the keys.
 */
export function ModelPicker(props) {
	let input, list
	const [typed, setTyped] = createSignal('')
	const search = () => typed().trim()
	const [visible, setVisible] = createSignal(false)
	const limits = feedView(() =>
		visible() &&
		server().settings?.insights?.limits &&
		Object.keys(server().settings?.models?.reserve ?? {}).length
			? 'insights-limits'
			: null,
	)
	const online = () => runners.filter((runner) => runner.online)
	/** Online runners first; an offline one shows only its name, greyed, so you see where a thread waits */
	const listed = () => [...online(), ...runners.filter((runner) => !runner.online && runner.dir)]
	const first = createMemo(() => {
		if (props.selectedRunner || !props.onRecipients) return
		const [runner, other] = listed()
		if (
			!other &&
			runner?.own &&
			runner.online &&
			!runner.readOnly &&
			runner.hasModelLogin === false
		)
			return runner
	})
	const askedRunner = () =>
		runners.find((runner) => runner.name === props.selectedRunner && runner.dir) ?? online()[0]
	const footRunner = () => (props.foot === false ? undefined : askedRunner())
	const clear = () => {
		input.value = ''
		setTyped('')
	}
	// The first sign-in has buttons instead of a field. Give the keys back to search after login.
	createEffect(
		() => visible() && first(),
		(runner, previous) => {
			if (runner) list.focus({ preventScroll: true })
			else if (previous && input.autofocus && input.getClientRects().length) input.focus()
		},
	)
	const keys = listKeys({
		field: () => (input.hidden ? list : input),
		list: () => list,
		fresh: typed,
		escape: () => input.closest('[popover]')?.hidePopover(),
	})
	// Closing the popover it sits in starts the next opening on an empty search
	onSettled(() => {
		const popover = input.closest('[popover]')
		setVisible(!popover || popover.matches(':popover-open'))
		const toggled = (event) => {
			setVisible(event.newState === 'open')
			if (event.newState === 'closed') clear()
		}
		popover?.addEventListener('toggle', toggled)
		return () => popover?.removeEventListener('toggle', toggled)
	})
	const recipients = (event) =>
		event.key === 'Enter' &&
		!event.isComposing &&
		props.onRecipients &&
		search() &&
		(/[@,]/.test(search()) || !keys.highlighted())
	return html`
		<div class="model-controls">
			<search>
				<${Show} when=${first}><h2>Connect your AI account</h2><//>
				<input
					type="search"
					role="combobox"
					aria-expanded="true"
					hidden=${() => Boolean(first())}
					aria-label="Search models"
					placeholder=${() =>
						props.onRecipients ? 'Search, or type model:thinking@runner/folder' : 'Search models'}
					autocomplete="off"
					autocapitalize="none"
					autocorrect="off"
					spellcheck="false"
					autofocus=${!matchMedia('(pointer: coarse)').matches}
					ref=${(el) => (input = el)}
					onInput=${(event) => setTyped(event.currentTarget.value)}
					onKeyDown=${(event) => {
						if (!recipients(event)) return keys.keydown(event)
						event.preventDefault()
						props.onRecipients(search())
						clear()
					}}
				/>
				<${Show} when=${() => props.onClose}>
					<button
						type="button"
						class=${() => ['ghost close', first() ? 'round' : 'small']}
						aria-label="Close"
						onClick=${(event) => props.onClose(event)}
					>
						<${Icon} name="close" />
					</button>
				<//>
			</search>
			<ul
				role="listbox"
				aria-label=${() => (first() ? 'Providers' : 'Models')}
				tabindex=${() => (first() ? -1 : undefined)}
				onKeyDown=${(event) => {
					if (event.target === list) keys.keydown(event)
				}}
				ref=${(el) => (list = el)}
			>
				<${Show} when=${() => !search()}>${() => props.before}<//>
				<${For}
					each=${listed}
					fallback=${html`
						<li class="mute">
							No runner is online.
							<${ConnectRunner} />
						</li>
					`}
				>
					${(runner) =>
						PickerRunner(runner, props, search, visible, () => askedRunner()?.name, first, limits)}
				<//>
				${() => props.after?.(search())}
			</ul>
			<${Show} when=${footRunner}>${() => PickerFoot(footRunner(), props)}<//>
		</div>
	`
}

/**
 * Keep other runners and bots in view until someone searches or expands a runner.
 * A fresh runner with no scoped models starts with its full catalog.
 */
function PickerRunner(runner, props, search, visible, askedRunner, first, limits) {
	const to = () => props.getTo(runner)
	const selected = () => props.selectedRunner === runner.name
	const [showAll, setAll] = createSignal(false)
	const [unfolded, setUnfolded] = createSignal(false)
	const rules = () => server().settings?.models?.rules
	const reserve = () => server().settings?.models?.reserve
	// Both the shortlist and the full catalog can contain test models. Only an exact search asks for one.
	const exact = (model, text) => [model, model.split('/')[1]].includes(text.trim().toLowerCase())
	const included = (model) =>
		modelRule(model, rules()) !== 'nobody' && (!model.startsWith('echo/') || exact(model, search()))
	const reserveFor = (model) => {
		const sub = subscriptionOf(model)
		const limit = sub && reserve()?.[sub.provider]
		if (!limit) return null
		const row = limits().find(
			(each) => each.runner === runner.name && each.provider === sub.provider,
		)
		return reserveHit(row, sub.id, limit)
	}
	const reserveTitle = (hit) => {
		const details = hit.windows.map(({ label, used }) => `${label} ${used}% used`).join(', ')
		const when = hit.resetsAt ? `resets ${resetAt(hit.resetsAt)}` : 'reset unknown'
		return `Agents hold off past ${hit.reserve}% used (${details}; ${when}). You can still use it.`
	}
	const scoped = createMemo(() => modelsOf(runner, to()).filter(included))
	const all = () => showAll() || !scoped().length
	const isAsked = () => askedRunner() === runner.name
	const folded = () => !search() && !unfolded() && !(isAsked() && all())
	const [available, setAvailable] = createSignal([])
	createEffect(
		() => [visible() && runner.online ? runner.name : null, logins()],
		([name]) => {
			if (!name) return
			let current = true
			api(`/api/runners/${encodeURIComponent(name)}/available`).then(
				(models) => {
					if (current) setAvailable(models)
				},
				() => {},
			)
			return () => {
				current = false
			}
		},
	)
	const found = (model) => matches(search(), `${model} ${runner.name}`)
	const scopedFound = createMemo(() => scoped().filter(found))
	const shown = () => (folded() ? scopedFound().slice(0, isAsked() ? 3 : 1) : scopedFound())
	const hidden = () => scoped().length - shown().length
	const rest = createMemo(() => {
		if (folded() || !(search() || all())) return []
		const alreadyListed = new Set(scoped())
		return available().filter(
			(model) => !alreadyListed.has(model) && included(model) && found(model),
		)
	})
	const chosen = (model) => selected() && to().model === model
	const choice = (model) => {
		const hit = () => reserveFor(model)
		return html`
			<button
				type="button"
				role="option"
				class="ghost model"
				disabled=${() => !runner.online}
				aria-pressed=${() => String(chosen(model))}
				onClick=${() => props.onChoose({ ...to(), model })}
			>
				<span>${() => model.split('/').pop()}</span
				><small>${() => (model.includes('/') ? model.split('/')[0] : '')}</small
				><${Show} when=${hit}
					>${(found) => html`
						<small class="reserve" title=${() => reserveTitle(found())}>
							${() => `Reserve · ${Math.max(...found().windows.map((w) => w.used))}%`}
						</small>
					`}<//
				><${Show} when=${() => metered(runner.name, model)}><${Metered} /><//
				><${Show} when=${() => chosen(model)}><${Icon} name="check" /><//>
			</button>
		`
	}
	const testModel = (text) => {
		const model = available().find((name) => name.startsWith('echo/') && exact(name, text))
		if (model) return { model, choose: () => props.onChoose({ ...to(), model }) }
	}
	return html`
		<${Show} when=${() => visible() && first()?.name} keyed>
			${(name) => html`<${FirstLogin} runner=${name} testModel=${testModel} />`}
		<//>
		<${Show}
			when=${() => !first() && (!search() || (runner.online && (scopedFound().length || rest().length)))}
		>
			<li class=${() => ({ on: selected(), mute: !runner.online })}>
				<div class="who">
					<${Dot}
						state=${() => (!runner.online ? '' : runner.status === 'idle' ? 'on' : runner.status)}
					/><span>${() => runner.name}</span>
					<${Show} when=${() => !runner.online}><small>offline</small><//>
				</div>
				<${Show} when=${() => runner.online}>
					<div class="models">
						<${For} each=${shown}>${choice}<//>
						<${Show} when=${() => folded() && (hidden() || runner.hasModelLogin !== false)}>
							<button
								type="button"
								role="option"
								class="ghost model"
								onClick=${() => {
									if (!hidden()) setAll(true)
									setUnfolded(true)
								}}
							>
								<span>${() => (hidden() ? `${hidden()} more` : 'All models')}</span>
							</button>
						<//>
						<${Show} when=${() => !folded() && !search() && !all() && runner.online}>
							<button type="button" role="option" class="ghost model" onClick=${() => setAll(true)}>
								<span>All models</span>
							</button>
						<//>
						<${Show} when=${() => rest().length}>
							<${Show} when=${() => !search()}><h3>All models</h3><//>
							<${For} each=${rest}>${choice}<//>
						<//>
						<${Show} when=${() => !search() && runner.hasModelLogin === false}>
							<p>
								<${Show} when=${() => !runner.readOnly} fallback="No models available."
									><${LogIn} runner=${() => runner.name}
								/><//>
							</p>
						<//>
					</div>
				<//>
			</li>
		<//>
	`
}

function PickerFoot(runner, props) {
	const to = () => props.getTo(runner)
	const folderValue = (folder) =>
		folder === runner.dir
			? ''
			: folder.startsWith(`${runner.dir}/`)
				? folder.slice(runner.dir.length + 1)
				: folder
	return html`
		<footer>
			<${Show} when=${() => props.fromRunner && props.fromRunner !== runner.name}>
				<p class="mute">
					${() =>
						`Moving from ${props.fromRunner} to ${runner.name} starts its folder over in ${runner.dir}, unless you name one below.`}
				</p>
			<//>
			<div role="group" aria-label="Thinking" title="How hard it thinks">
				<${For} each=${() => levelsOf(runner, to().model)}
					>${(level) => html`
						<button
							type="button"
							class="ghost small"
							title=${() => level}
							aria-pressed=${() => String(to().thinking === level)}
							onClick=${() =>
								props.onConfigure({
									...to(),
									thinking: to().thinking === level ? undefined : level,
								})}
						>
							${() => thinkingWord(level)}
						</button>
					`}<//
				>
			</div>
			<${Show} when=${() => props.folders}>
				<div class="setting">
					<label for=${`folder-${runner.name}`}>Folder</label>
					<input
						id=${`folder-${runner.name}`}
						aria-label="Folder"
						list=${`folders-${runner.name}`}
						placeholder=${runner.dir}
						value=${() => to().dir ?? ''}
						onKeyDown=${(event) => {
							// Enter takes the folder, not the message
							if (event.key !== 'Enter') return
							event.preventDefault()
							event.currentTarget.blur()
						}}
						onChange=${(event) =>
							props.onConfigure({ ...to(), dir: event.currentTarget.value.trim() || undefined })}
					/>
					<datalist id=${`folders-${runner.name}`}>
						<${For} each=${() => runner.folders ?? []}
							>${(folder) => html`<option value=${() => folderValue(folder) || folder}></option>`}<//
						>
					</datalist>
				</div>
				<${Show} when=${() => props.checkout}>
					<${CheckoutChoice} runner=${runner.name} dir=${() => to().dir} />
				<//>
			<//>
		</footer>
	`
}
