/**
 * Logging a runner's pi in to a model provider, from the page: a subscription's sign-in or an API key, as pi's /login
 * offers them. The runner runs pi's flow and keeps the login; this shows each step and sends back what you type.
 */
import html from '@solidjs/html'
import { createMemo, createSignal, For, onCleanup, onSettled, Show, untrack } from 'solid-js'
import { api } from '../feed.js'
import { copyText } from '../copy-text.js'
import { report } from './notice.js'
import { Sheet } from './popover.js'
import { providerLogos } from './icons.js'
import { Panes } from './panes.js'

/** Counts finished logins, so pickers ask runners for their models again */
const [logins, setLogins] = createSignal(0)
export { logins }

const path = (runner) => `/api/runners/${encodeURIComponent(runner)}/login`

/** Only offer shortcuts to subscriptions this runner actually has a sign-in for. */
export function FirstLogin(props) {
	const [providers, setProviders] = createSignal(null)
	onSettled(() => {
		loginProviders(props.runner).then(setProviders, () => setProviders([]))
	})
	const options = createMemo(() => {
		const choices = []
		for (const id of Object.keys(providerLogos)) {
			const provider = providers()?.find((each) => each.id === id)
			if (!provider?.subscription || !provider.oauth) continue
			const label =
				id === 'anthropic' ? 'Claude Pro or Max' : provider.oauth.replace(/^Sign in with /, '')
			choices.push({ id, type: 'oauth', name: `Sign in with ${label}` })
		}
		return choices
	})
	return html`<${Show} when=${providers}>
		<li class="first-login">
			<${LogIn}
				runner=${() => props.runner}
				options=${options}
				testModel=${(text) => props.testModel(text)}
			/>
		</li>
	<//>`
}

/** A button that opens the providers `runner`'s pi can log in to, and the login you pick */
export function LogIn(props) {
	let panel
	const [opened, setOpened] = createSignal(false)
	const [chosen, setChosen] = createSignal(null)
	const direct = () => chosen()?.direct
	return html`<${For} each=${() => props.options}>
			${(choice) =>
				html`<button
					type="button"
					role="option"
					onClick=${() => {
						setChosen({ ...choice, direct: true })
						panel.showPopover()
					}}
				>
					<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
						<path fill=${providerLogos[choice.id].fill} d=${providerLogos[choice.id].path} />
					</svg>
					${choice.name}
				</button>`}
		<//>
		<${Sheet}
			class="log-in"
			button=${html`<button
				type="button"
				class=${() => (props.options ? 'ghost' : 'small')}
				role=${() => (props.options ? 'option' : undefined)}
				title=${() => (props.options ? undefined : `Log ${props.runner} in to a model provider, with a subscription or an API key`)}
				onClick=${(event) => event.stopPropagation()}
			>
				${() => (props.options ? 'Other providers and API keys' : 'Log in to a model')}
			</button>`}
			ref=${(el) => (panel = el)}
			onClick=${(event) => event.stopPropagation()}
			onToggle=${(event) => {
				setOpened(event.newState === 'open')
				if (event.newState === 'closed') setChosen(null)
				else if (props.options && !direct() && !matchMedia('(pointer: coarse)').matches)
					onSettled(() => panel.querySelector('input[type="search"]')?.focus())
			}}
		>
			<${Panes}
				title=${() => (props.options ? 'Connect your AI account' : `Log ${props.runner} in`)}
				open=${chosen}
				detailTitle=${() => chosen()?.name}
				detail=${() =>
					chosen() &&
					html`<${Flow}
						runner=${props.runner}
						chosen=${chosen()}
						onDone=${(_e) => panel.hidePopover()}
					/>`}
				onBack=${(_e) => (direct() ? panel.hidePopover() : setChosen(null))}
				onClose=${(_e) => panel.hidePopover()}
				sheet=${true}
			>
				<${Show} when=${() => opened() && !direct()}
					><${Providers}
						runner=${() => props.runner}
						onChoose=${(choice) => setChosen(choice)}
						testModel=${(text) => props.testModel?.(text)}
				/><//>
			<//>
		<//>`
}

export const loginProviders = (runner) => api(`/api/runners/${encodeURIComponent(runner)}/logins`)

/** Subscriptions first, then every provider that takes a key, with a search over them */
export function Providers(props) {
	const [providers, setProviders] = createSignal(null)
	const [error, setError] = createSignal('')
	const [typed, setTyped] = createSignal('')
	onSettled(() =>
		untrack(
			() =>
				void loginProviders(props.runner).then(
					(list) =>
						setProviders(
							list.toSorted(
								(a, b) =>
									Number(Boolean(b.subscription)) - Number(Boolean(a.subscription)) ||
									a.name.localeCompare(b.name),
							),
						),
					(failure) => setError(failure.message),
				),
		),
	)
	const shown = createMemo(() =>
		(providers() ?? []).filter((provider) =>
			`${provider.name} ${provider.id} ${provider.oauth ?? ''} ${provider.key ?? ''}`
				.toLowerCase()
				.includes(typed().trim().toLowerCase()),
		),
	)
	const test = createMemo(() => props.testModel?.(typed()))
	const choose = (provider, type) =>
		props.onChoose({
			id: provider.id,
			type,
			name: type === 'oauth' ? provider.oauth : provider.key,
		})
	return html`<div class="log-in-providers">
		<p class="mute">
			The house passes what you type to pi on ${() => props.runner}; only pi saves it.
		</p>
		<input
			type="search"
			aria-label="Search providers"
			placeholder="Search providers"
			autocomplete="off"
			spellcheck="false"
			onInput=${(event) => setTyped(event.currentTarget.value)}
			onKeyDown=${(event) => {
				if (event.key !== 'Enter' || event.isComposing || !test()) return
				event.preventDefault()
				test().choose()
			}}
		/>
		<${Show} when=${error}><p class="bad">${error}</p><//>
		<${Show} when=${() => !providers() && !error()}
			><p class="mute">Asking ${() => props.runner}…</p><//
		>
		<ul class="rows">
			<${Show} when=${test}>
				<li>
					<button type="button" class="row" onClick=${() => test().choose()}>
						${() => test().model}
					</button>
				</li>
			<//>
			<${For} each=${shown}
				>${(provider) =>
					html`<li>
						<div>
							<span>${() => provider.name}</span>
							<small
								>${() =>
									[provider.oauth, provider.configured && 'logged in']
										.filter(Boolean)
										.join(' · ')}</small
							>
						</div>
						<span class="actions">
							<${Show} when=${() => provider.oauth}>
								<button
									type="button"
									class="small"
									title=${() => provider.oauth}
									onClick=${(_e) => choose(provider, 'oauth')}
								>
									Sign in
								</button>
							<//>
							<${Show} when=${() => provider.key}>
								<button
									type="button"
									class="small"
									title=${() => provider.key}
									onClick=${(_e) => choose(provider, 'api_key')}
								>
									API key
								</button>
							<//>
						</span>
					</li>`}<//
			>
		</ul>
	</div>`
}

/** One login under way: pi's latest word, a sign-in link or device code to open, and the field it waits on */
export function Flow(props) {
	const [step, setStep] = createSignal(null)
	const [failed, setFailed] = createSignal('')
	const [sending, setSending] = createSignal(false)
	let alive = true
	const at = path(props.runner)
	const go = async () => {
		try {
			let next = await api(at, { provider: props.chosen.id, type: props.chosen.type })
			if (!alive && next && !next.done && !next.error)
				api(at, { login: next.login, cancel: true }).catch(() => {})
			while (alive) {
				setStep(next)
				// Asking for its models again tells the house it has a login now
				if (next.done)
					api(`/api/runners/${encodeURIComponent(props.runner)}/available`)
						.catch(() => {})
						.finally(() => setLogins((count) => count + 1))
				if (next.done || next.error) return
				next = await api(at, { login: next.login, version: next.version })
			}
		} catch (failure) {
			if (alive) setFailed(failure.message)
		}
	}
	onSettled(() => untrack(() => void go()))
	onCleanup(() => {
		alive = false
		const current = step()
		if (current && !current.done && !current.error)
			api(at, { login: current.login, cancel: true }).catch(() => {})
	})
	const answer = async (value) => {
		setSending(true)
		try {
			// The step waiting wakes with what comes next; this answer's own reply could be older than it
			await api(at, { login: step().login, answer: value, asked: prompt().id })
		} catch (failure) {
			report(failure)
		} finally {
			setSending(false)
		}
	}
	const last = (type) => step()?.events.findLast((event) => event.type === type)
	/** What pi said last, unless it's a link or code shown on its own */
	const said = () =>
		step()?.events.findLast((event) => event.type === 'progress' || event.type === 'info')
	const opening = () => last('auth_url')
	const device = () => last('device_code')
	/** The same prompt stays the same object across steps, so what you typed in it stays */
	const prompt = createMemo(() => step()?.prompt, {
		equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
	})
	return html`<div class="log-in-flow">
		<${Show} when=${() => !step() && !failed()}><p class="mute">Starting…</p><//>
		<${Show} when=${opening}>
			<p>
				<button type="button" onClick=${(_e) => window.open(opening().url, '_blank', 'noopener')}>
					Open the sign-in page
				</button>
			</p>
			<${Show} when=${() => opening().instructions && !prompt()}
				><p>${() => opening().instructions}</p><//
			>
		<//>
		<${Show} when=${device}>
			<p>
				Enter this code at
				<a href=${() => device().verificationUri} target="_blank" rel="noopener"
					>${() => device().verificationUri.replace(/^https?:\/\//, '')}</a
				>:
			</p>
			<p class="log-in-code">
				<code>${() => device().userCode}</code>
				<button
					type="button"
					class="small"
					onClick=${(_e) => copyText(device().userCode).catch(report)}
				>
					Copy
				</button>
			</p>
			<${Show} when=${() => !step()?.done && !step()?.error}
				><p class="mute">Waiting for you to finish there…</p><//
			>
		<//>
		<${Show} when=${said}>
			<p class="mute">${() => said().message}</p>
			<${For} each=${() => said().links ?? []}
				>${(link) =>
					html`<p>
						<a href=${() => link.url} target="_blank" rel="noopener"
							>${() => link.label ?? link.url}</a
						>
					</p>`}<//
			>
		<//>
		<${Show} when=${prompt} keyed=${true}>
			${(asked) =>
				asked.type === 'select'
					? html`<p>${asked.message}</p>
							<div class="log-in-options">
								<${For} each=${asked.options}
									>${(option) =>
										html`<button
											type="button"
											class="small"
											title=${() => option.description ?? ''}
											disabled=${sending}
											onClick=${(_e) => answer(option.id)}
										>
											${() => option.label}
										</button>`}<//
								>
							</div>`
					: html`<form
							onSubmit=${(event) => {
								event.preventDefault()
								const field = event.currentTarget.elements.namedItem('answer')
								answer(field.value)
							}}
						>
							<label
								>${asked.message}
								<input
									name="answer"
									type=${asked.type === 'secret' ? 'password' : 'text'}
									placeholder=${asked.placeholder ?? ''}
									autocomplete="off"
									autocapitalize="none"
									spellcheck="false"
									required=${asked.type === 'secret'}
									autofocus
							/></label>
							<button type="submit" class="small" disabled=${sending}>Continue</button>
						</form>`}
		<//>
		<${Show} when=${() => step()?.done}>
			<p>Logged in. Its models are in the picker now.</p>
			<button type="button" class="small" onClick=${(event) => props.onDone(event)}>Done</button>
		<//>
		<${Show} when=${() => failed() || step()?.error}>
			<p class="bad">${() => failed() || step().error}</p>
		<//>
	</div>`
}
