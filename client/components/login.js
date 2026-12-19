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
import { busy, Busy } from '../busy.js'
import { Icon, providerLogos } from './icons.js'
import { Panes } from './panes.js'

/** Counts finished logins, so pickers ask runners for their models again */
const [logins, setLogins] = createSignal(0)
export { logins }

const path = (runner) => `/api/runners/${encodeURIComponent(runner)}/login`

export function providerLogo(id) {
	const logo = providerLogos[id]
	return (
		logo &&
		html`<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
			<path fill=${logo.fill} d=${logo.path} />
		</svg>`
	)
}

const oauthName = (provider) => {
	if (provider.id === 'anthropic') return 'Claude Pro or Max'
	if (provider.id === 'openai-codex') return provider.name
	return provider.oauth.replace(/^Sign in with /, '')
}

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
			choices.push({ id, type: 'oauth', name: oauthName(provider) })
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
					${providerLogo(choice.id)} Sign in with ${choice.name}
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
				detailTitle=${() => `Connect ${chosen()?.name}`}
				detailActions=${() => providerLogo(chosen()?.id)}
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

/** Reuse the names Pi sent for this runner, without querying every runner when Settings opens. */
const [providerNames, setProviderNames] = createSignal(new Map())
export const providerName = (runner, id) => providerNames().get(runner)?.get(id) ?? id
export async function loginProviders(runner) {
	const providers = await api(`/api/runners/${encodeURIComponent(runner)}/logins`)
	const names = new Map(providers.map(({ id, name }) => [id, name]))
	setProviderNames((known) => new Map(known).set(runner, names))
	return providers
}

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
	const signIn = (provider) =>
		provider.id === 'openai-codex' ? 'ChatGPT with Codex models and limits' : provider.oauth
	const shown = createMemo(() =>
		(providers() ?? []).filter((provider) =>
			`${provider.name} ${provider.id} ${signIn(provider) ?? ''} ${provider.key ?? ''}`
				.toLowerCase()
				.includes(typed().trim().toLowerCase()),
		),
	)
	const test = createMemo(() => props.testModel?.(typed()))
	const choose = (provider, type) =>
		props.onChoose({
			id: provider.id,
			type,
			name: type === 'oauth' ? oauthName(provider) : provider.name,
		})
	return html`<div class="log-in-providers">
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
									[signIn(provider), provider.configured && 'logged in']
										.filter(Boolean)
										.join(' · ')}</small
							>
						</div>
						<span class="actions">
							<${Show} when=${() => provider.oauth}>
								<button
									type="button"
									class="small"
									title=${() => signIn(provider)}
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

function Copy(props) {
	const copy = busy(() => copyText(props.text), { instant: true })
	return html`<button
		type="button"
		class=${props.code ? 'ghost' : ''}
		aria-label=${props.code ? 'Copy code' : 'Copy link'}
		onClick=${(_e) => copy()}
	>
		<${Busy} state=${copy.state}>${props.code ? html`<${Icon} name="copy" />` : 'Copy link'}<//>
	</button>`
}

/** One login under way: pi's latest word, a sign-in link or device code to open, and the field it waits on */
export function Flow(props) {
	const [step, setStep] = createSignal(null)
	const [failed, setFailed] = createSignal('')
	const [sending, setSending] = createSignal(false)
	let alive = true
	let copyCode = false
	const { id, name } = props.chosen
	const at = path(props.runner)
	const go = async () => {
		try {
			let next = await api(at, { provider: id, type: props.chosen.type })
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
		if (prompt().type === 'select') copyCode = id === 'anthropic' && value === 'copy_code'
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
	const error = () => failed() || step()?.error
	const retry = () => {
		copyCode = false
		setFailed('')
		setStep(null)
		void go()
	}
	/** The same prompt stays the same object across steps, so what you typed in it stays */
	const prompt = createMemo(() => !error() && step()?.prompt, {
		equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
	})
	// Pi keeps all events. Once it moves on, don't offer a spent link or expired code.
	const current = () =>
		!error() && !step()?.done && step()?.events.findLast((event) => event.type !== 'info')
	const link = () => current()?.type === 'auth_url' && current().url
	const code = () => current()?.type === 'device_code' && current().userCode
	const url = () => link() || current()?.verificationUri
	const wait = () =>
		current()?.type === 'progress'
			? current().message
			: code() || (link() && !copyCode)
				? `Waiting for ${name}…`
				: ''
	const label = (asked) => {
		if (asked.type === 'secret') return asked.message.replace(/^Enter /, '')
		if (asked.type !== 'manual_code') return asked.message
		if (id === 'openai') return 'If you’re still waiting, paste the URL you land on after sign-in.'
		if (copyCode) return 'Paste the code Claude gives you'
		if (id === 'anthropic')
			return 'If you’re still waiting, paste the code or final URL from your browser.'
		return asked.message
	}
	const method = (option) => {
		if (id === 'anthropic' && option.id === 'browser') return 'Sign in with your browser'
		if (id === 'anthropic' && option.id === 'copy_code') return 'Copy a code from Claude'
		return option.label
	}
	const choice = (title, choose, description = '', expanded = undefined) =>
		html`<li>
			<button
				type="button"
				class="row"
				aria-expanded=${expanded}
				disabled=${sending}
				onClick=${choose}
			>
				<div>
					${title}<${Show} when=${description}><small>${description}</small><//>
				</div>
				<${Icon} name="next" />
			</button>
		</li>`
	const field = (asked) => {
		const enterprise = id === 'github-copilot' && asked.type === 'text'
		const form = html`<form
			onSubmit=${(event) => {
				event.preventDefault()
				event.stopPropagation()
				answer(event.currentTarget.elements.namedItem('answer').value)
			}}
		>
			<label
				>${enterprise ? 'GitHub Enterprise domain' : label(asked)}<input
					name="answer"
					type=${asked.type === 'text' ? 'text' : 'password'}
					placeholder=${asked.type === 'text' ? asked.placeholder : ''}
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
					autofocus=${asked.type === 'secret'}
					required=${enterprise || asked.type !== 'text'}
			/></label>
			<button type="submit" disabled=${sending}>
				${asked.type === 'text' ? 'Continue' : 'Connect'}
			</button>
		</form>`
		if (!enterprise) return form
		const [open, setOpen] = createSignal(false)
		return html`<ul class="rows">
				${choice('GitHub.com', () => answer(''))}
				${choice(
					'GitHub Enterprise',
					() => setOpen(!open()),
					'',
					() => String(open()),
				)}
			</ul>
			<${Show} when=${open}>${form}<//>`
	}
	return html`<div class="log-in-flow">
		<${Show} when=${() => !current() && !prompt() && !step()?.done && !error()}
			><p class="mute">Starting…</p><//
		>
		<${Show} when=${code}>
			<div>
				Copy this code
				<div class="command">
					<pre>${code}</pre>
					<span class="actions"><${Copy} code=${true} text=${code} /></span>
				</div>
			</div>
		<//>
		<${Show} when=${url}>
			<div class="log-in-actions">
				<button type="button" onClick=${(_e) => window.open(url(), '_blank', 'noopener')}>
					${() => (code() ? `Enter code on ${name}` : `Sign in with ${name}`)} ↗
				</button>
				<${Copy} text=${url} />
			</div>
			<${Show} when=${() => link() && !prompt()}><p>${() => current()?.instructions}</p><//>
		<//>
		<${For} each=${() => step()?.events.filter((event) => event.type === 'info') ?? []}>
			${(info) =>
				html`<p class="mute">
					${info.message}
					<${For} each=${info.links ?? []}>
						${(link) => html`<a href=${link.url} target="_blank" rel="noopener">${link.label ?? link.url}</a>`}<//
					>
				</p>`}<//
		>
		<${Show} when=${wait}
			><p class="mute" role="status"><${Icon} name="again" /> ${wait}</p><//
		>
		<${Show} when=${code}
			><small class="mute">Only enter this code if you started this sign-in.</small><//
		>
		<${Show} when=${prompt} keyed=${true}>
			${(asked) =>
				asked.type === 'select'
					? html`<${Show} when=${id !== 'anthropic'}><p>${asked.message}</p><//>
							<ul class="rows">
								<${For} each=${asked.options}
									>${(option) => choice(method(option), () => answer(option.id), option.description)}<//
								>
							</ul>`
					: field(asked)}<//
		>
		<${Show} when=${() => step()?.done}>
			<p>Connected to ${name}.</p>
			<button type="button" onClick=${(event) => props.onDone(event)}>Done</button>
		<//>
		<${Show} when=${error}>
			<p role="alert" class="bad">${error}</p>
			<button type="button" onClick=${retry}>Try again</button>
		<//>
	</div>`
}
