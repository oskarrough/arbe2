/** Runners in Settings: each one's state, logins and connection, and the command that connects a new one. */
import { homeShort } from '../folder.js'
import { copyText } from '../copy-text.js'
import html from '@solidjs/html'
import { createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { api, caughtUp, write } from '../feed.js'
import { minted, revokeRunner, runners, setMinted, threadOf, threadRows } from '../lists.js'
import { unmarked } from '../agent.js'
import { report } from './notice.js'
import { Sure } from './sure.js'
import { busy, Busy } from '../busy.js'
import { Dot } from './dot.js'
import { EditInPlace } from './edit-in-place.js'
import { Icon } from './icons.js'
import { loginProviders, providerName } from './login.js'

const waiting = (runner) => !runner.online && minted()?.name === runner.name
const status = (runner) =>
	runner.online
		? 'Online'
		: waiting(runner)
			? 'Waiting for connection…'
			: runner.dir
				? 'Offline'
				: 'Not connected yet'

function RunnerDot(props) {
	return html`<${Dot}
		state=${() => {
			const runner = props.runner
			if (!runner.online) return waiting(runner) ? 'working' : 'offline'
			return runner.status && runner.status !== 'idle' ? runner.status : 'on'
		}}
		title=${() => status(props.runner)}
	/>`
}

/** Only providers the runner reported with available models; the full login list is on its page. */
function offeredProviders(runner) {
	const ids = new Set(runner.metered)
	for (const ref of [...runner.offers, ...(runner.free ?? [])]) ids.add(ref.split('/')[0])
	ids.delete('echo')
	return [...ids].map((id) => providerName(runner.name, id)).join(' · ')
}

export function Runners(props) {
	const [adding, setAdding] = createSignal(false)
	return html`
		<div class="runner-cards">
			<${For} each=${() => runners}>
				${(runner) =>
					html`<button
						type="button"
						data-find=${() => `runner-${runner.name}`}
						onClick=${(_event) => props.onOpen(runner.name)}
					>
						<span>
							<${RunnerDot} runner=${() => runner} />
							<strong>${() => runner.name}</strong>
							<small>${() => status(runner)}</small>
							<${Icon} name="next" />
						</span>
						<${Show} when=${() => runner.dir && !waiting(runner)}>
							<small title=${() => runner.dir}>${() => homeShort(runner.dir, runner.home)}</small>
							<${Show} when=${() => offeredProviders(runner)}>
								${(names) => html`<small>${names}</small>`}
							<//>
						<//>
					</button>`}
			<//>
		</div>
		<ul class="rows runners">
			<li data-find="add-runner">
				<button
					type="button"
					aria-expanded=${() => String(adding())}
					onClick=${(_event) => setAdding(!adding())}
				>
					Add a runner
				</button>
			</li>
			<${Show} when=${adding}>
				<li>
					<div>
						<small>Everyone here can use this machine as the person running it.</small>
						<${ConnectRunner} onAdded=${(name) => props.onOpen(name)} />
					</div>
				</li>
			<//>
		</ul>
	`
}

/** Only providers with a login belong here. The picker offers all the others, too. */
function RunnerProviders(props) {
	const [configured, setConfigured] = createSignal([])
	const [note, setNote] = createSignal('Checking logins…')
	onSettled(() => {
		loginProviders(props.runner.name).then(
			(providers) => {
				const loggedIn = providers.filter((provider) => provider.configured)
				setConfigured(loggedIn)
				setNote(
					loggedIn.length
						? ''
						: props.runner.hasModelLogin
							? 'No logins in the provider picker'
							: 'No logins yet',
				)
			},
			(error) => setNote(error.message),
		)
	})
	return html`<ul class="rows">
		<${Show} when=${note}
			><li><small>${note}</small></li><//
		>
		<${For} each=${configured}
			>${(provider) => html`
				<li>
					<div>${provider.name}</div>
					<small>Logged in</small>
				</li>
			`}<//
		>
		<${Show} when=${() => !props.runner.readOnly}>
			<li>
				<button type="button" class="row" onClick=${(event) => props.onLogIn(event)}>
					<span>Log in to a provider</span><${Icon} name="next" />
				</button>
			</li>
		<//>
	</ul>`
}

export function RunnerPage(props) {
	const selected = createMemo(() => runners.find((runner) => runner.name === props.name))
	return html`<${Show}
		when=${selected}
		keyed
		fallback=${html`<p class="mute">This runner is no longer listed.</p>`}
	>
		${(runner) =>
			html`<div class="runner-page">
				<${Show} when=${() => !waiting(runner)}>
					<h2>Model providers</h2>
					<${Show}
						when=${() => runner.online}
						fallback=${html`<ul class="rows">
							<li><small>Logins unavailable offline</small></li>
						</ul>`}
					>
						<${RunnerProviders} runner=${() => runner} onLogIn=${(event) => props.onLogIn(event)} />
					<//>
				<//>
				<h2>Connection</h2>
				<${Connection}
					runner=${() => runner}
					onRename=${(name) => props.onRename(runner.name, name)}
					onRevoke=${(name) => props.onRevoke(name)}
				/>
			</div>`}
	<//>`
}

async function mintRunner(name, docker = false) {
	const command = await write('/api/runners', { name })
	await caughtUp('runners', command.seq, command.boot)
	setMinted({ ...command, docker })
}

function Connection(props) {
	const [editing, setEditing] = createSignal(false)
	const summary = createMemo(() => {
		const { name, online } = props.runner
		const status = online ? 'working' : 'offline'
		const count = threadRows().open.filter(
			(thread) =>
				['working', 'waiting', 'offline'].includes(thread.status) &&
				thread.agents.some((agent) => agent.to?.runner === name && agent.status === status),
		).length
		const threads = count === 1 ? 'thread' : 'threads'
		if (online) return count ? `${count} active ${threads}` : ''
		return count ? `${count} ${threads} waiting` : ''
	})
	const details = () =>
		[
			props.runner.own
				? 'House machine'
				: props.runner.by && `${unmarked(props.runner.by)}’s machine`,
			summary(),
			props.runner.host && props.runner.host !== props.runner.name && props.runner.host,
			props.runner.box && 'Docker box',
			props.runner.readOnly && 'Read-only',
			props.runner.version && `runner ${props.runner.version}`,
		]
			.filter(Boolean)
			.join(' · ')
	const rename = async (name) => {
		const from = props.runner.name
		await api(`/api/runners/${encodeURIComponent(from)}/rename`, { name })
		const command = minted()
		if (command?.name === from) {
			const renamed = (line) => line.replace(`--name ${from}`, `--name ${name}`)
			setMinted({
				...command,
				name,
				connect: renamed(command.connect),
				arbe: renamed(command.arbe),
			})
		}
		props.onRename(name)
	}
	const copy = busy(() => copyText(props.runner.dir), { instant: true })
	const revoke = busy(async () => {
		const { name } = props.runner
		await revokeRunner(name)
		if (minted()?.name === name) setMinted(null)
		props.onRevoke(name)
	})
	const renew = busy(() => mintRunner(props.runner.name))
	return html`<ul class="rows">
		<li>
			<div>
				<${RunnerDot} runner=${() => props.runner} /> ${() => status(props.runner)}
				<${Show} when=${details}><small>${details}</small><//>
				<${Show}
					when=${() => props.runner.online && (props.runner.updating || props.runner.outdated)}
				>
					<small
						class="outdated"
						title="The server has a newer runner. It updates once idle, or, if you started it by hand, when you start it again."
						>${() => (props.runner.updating ? 'Updating' : 'Outdated')}</small
					>
				<//>
			</div>
			<button type="button" class="small" onClick=${(_event) => setEditing(true)}>Rename</button>
		</li>
		<${Show} when=${editing}>
			<li>
				<${EditInPlace}
					focused
					aria-label="Runner name"
					title="Rename this runner: threads, bots and tasks that use it follow"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
					value=${() => props.runner.name}
					onSave=${rename}
					onDone=${(_event) => setEditing(false)}
				/>
			</li>
		<//>
		<${Show} when=${() => waiting(props.runner)}
			><li><${Commands} /></li
		><//>
		<${Show} when=${() => props.runner.dir && !waiting(props.runner)}>
			<li>
				<div>
					Folder<small class="selectable" title=${() => props.runner.dir}
						>${() => homeShort(props.runner.dir, props.runner.home)}</small
					>
				</div>
				<button
					type="button"
					class="small"
					aria-label="Copy folder path"
					onClick=${(_event) => copy()}
				>
					<${Busy} state=${copy.state}>Copy<//>
				</button>
			</li>
		<//>
		<${Show} when=${() => !props.runner.online && !props.runner.own && !waiting(props.runner)}>
			<li>
				<div>
					Reconnect<small>A new command replaces the key. The old key stops working.</small>
				</div>
				<${Sure}
					class="small"
					ask="Replace key?"
					disabled=${() => renew.state() === 'busy'}
					onConfirm=${(_event) => renew()}
				>
					<${Busy} state=${renew.state}>New command<//>
				<//>
			</li>
		<//>
		<li>
			<div>Shared with everyone here</div>
			<${Sure}
				class="small"
				why=${() =>
					'The runner loses its key. Threads that use it wait until it reconnects.' +
					(props.runner.own
						? ' The house starts it again on restart unless you use --no-runner.'
						: '')}
				ask="Revoke access?"
				disabled=${() => revoke.state() === 'busy'}
				onConfirm=${(_event) => revoke()}
				><${Busy} state=${revoke.state}>Revoke access<//><//
			>
		</li>
	</ul>`
}

/** A name is letters, digits, dot, dash or underscore: a space becomes a dash as you type, the caret staying put */
export function tidyName(input) {
	const typed = input.value
	const caret = input.selectionStart ?? typed.length
	const tidy = (text) => text.replace(/\s/g, '-').replace(/[^\w.-]/g, '')
	if (tidy(typed) !== typed) {
		input.value = tidy(typed)
		const at = tidy(typed.slice(0, caret)).length
		input.setSelectionRange(at, at)
	}
	return input.value
}

/** The commands that connect the runner just added, as shown and copied: in a Docker box, they say so */
function Commands(props) {
	const boxed = () => props.boxed ?? minted().docker
	const [copied, setCopied] = createSignal('')
	// The connect command works with or without arbe there; the shorter one is for a machine that has it
	const [short, setShort] = createSignal(false)
	const which = () => (short() ? 'arbe' : 'connect')
	const line = (which) => `${minted()[which]}${boxed() && !minted().box ? ' --docker' : ''}`
	const copy = (which) =>
		copyText(line(which))
			.then(() => setCopied(which))
			.catch(report)
	const unreachable = () => minted().address === null
	const inBox = () => boxed() || Boolean(minted().box)
	return html`
		<div>
			<${Show} when=${() => inBox() && unreachable()}>
				<p class="mute">
					A box reaches this house over the network, and nobody can yet. Run
					<code>${() => minted().serve}</code> here, then get the command again.
				</p>
			<//>
			<${Show} when=${() => !(inBox() && unreachable())}>
				<p class="mute">On ${() => minted().name}, in the folder agents should use:</p>
				<div class="command">
					<pre>${() => line(which())}</pre>
					<button type="button" class="small primary" onClick=${(_e) => copy(which())}>
						${() => (copied() === which() ? 'Copied' : 'Copy')}
					</button>
				</div>
				<button type="button" class="ghost small" onClick=${(_e) => setShort(!short())}>
					${() => (short() ? 'Arbe not installed there?' : 'Arbe already installed there? Shorter command')}
				</button>
				<${Show} when=${unreachable}>
					<p class="mute">
						Nobody else can reach this house: it’s open only on this machine, so these commands work
						only here. Run <code>${() => minted().serve}</code> here, then add the runner again for
						commands that work from another machine.
					</p>
				<//>
			<//>
		</div>
	`
}

/** Show the command here, or open the new runner's page in Settings. */
export function ConnectRunner(props) {
	const [boxed, setBoxed] = createSignal(false)
	const [name, setName] = createSignal(props.name ?? '')
	const [error, setError] = createSignal('')
	// A new key for a runner that has one replaces it, online or not, so the button asks first, in its own words.
	const [cutting, setCutting] = createSignal(false)
	const existing = () => runners.find((runner) => runner.name === name().trim())
	const add = busy(
		async (form) => {
			setError('')
			const runner = name().trim()
			await mintRunner(runner, boxed())
			if (form.isConnected) props.onAdded?.(runner)
			setName('')
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const submit = (event) => {
		event.preventDefault()
		if (existing() && !cutting()) return setCutting(true)
		setCutting(false)
		add(event.currentTarget)
	}
	return html`
		<div class="connect-runner">
			<form onSubmit=${submit}>
				<input
					aria-label="Runner name"
					placeholder="Machine name"
					spellcheck="false"
					autocomplete="off"
					required
					value=${() => name()}
					onInput=${(event) => {
						setName(tidyName(event.currentTarget))
						setCutting(false)
					}}
				/>
				<button
					type="submit"
					disabled=${() => add.state() === 'busy'}
					aria-busy=${() => add.state() === 'busy'}
					onBlur=${(_e) => setCutting(false)}
				>
					<${Busy} state=${add.state}
						>${() => (cutting() ? 'Replace key?' : existing() ? 'New command' : 'Get command')}<//
					>
				</button>
			</form>
			<label>
				<input
					type="checkbox"
					checked=${() => boxed()}
					onChange=${(event) => setBoxed(event.currentTarget.checked)}
				/>
				<span>Use a Docker box so agents see only this folder</span>
			</label>
			<${Show} when=${cutting}>
				<p class="mute">
					${() =>
						existing()?.online
							? `${name().trim()} is online. A new key cuts it off until you run the new command there.`
							: `${name().trim()}'s old key stops working; run the new command where it should run.`}
				</p>
			<//>
			<${Show} when=${() => error()}><p class="bad">${() => error()}</p><//>
			<${Show} when=${() => minted() && !props.onAdded}><${Commands} boxed=${boxed} /><//>
		</div>
	`
}

/** Online runners that have `model`: offering it, or having run it; the scripted echo is on every runner */
export const runnersWith = (model) =>
	runners.filter(
		(runner) =>
			runner.online &&
			(model?.startsWith('echo/') ||
				runner.offers?.includes(model) ||
				runner.models?.includes(model)),
	)

/**
 * Above a thread's composer, each agent waiting for its offline runner, with a button for every online runner that has
 * its model: pressed, it runs there, as the picker would move it, its folder starting over there. A bot moves itself,
 * so asking it anywhere asks it there.
 */
export function Stranded(props) {
	const waiting = createMemo(() =>
		(threadOf(props.thread)?.agents ?? []).filter(
			(agent) =>
				agent.status === 'offline' &&
				agent.to?.runner &&
				!runners.find((runner) => runner.name === agent.to.runner)?.online,
		),
	)
	const move = (agent, runner) =>
		(agent.to.name
			? api('/api/bots', {
					name: agent.to.name,
					to: {
						runner,
						model: agent.to.model,
						...(agent.to.thinking && { thinking: agent.to.thinking }),
					},
				})
			: Promise.resolve()
		).then(() =>
			api(`/api/threads/${props.thread}/move`, { conversation: agent.conversation, runner }),
		)
	return html`
		<${For} each=${waiting}
			>${(agent) => html`
				<p class="notice" role="status">
					<span
						>${() =>
							`${agent.to.runner} is offline${agent.to.name ? `, so ${agent.to.name} waits` : ''}.${runnersWith(agent.to.model).length ? ' Run on' : ' No runner online has its model.'}`}</span
					>
					<${For} each=${() => runnersWith(agent.to.model)}
						>${(runner) => {
							const moving = busy(() => move(agent, runner.name))
							return html`
								<button
									type="button"
									class="ghost small"
									title=${() =>
										`${agent.to.name ? `Moves ${agent.to.name} to ${runner.name}, here and wherever it's asked` : `Moves this thread's agent to ${runner.name}`}; its folder starts over in ${runner.dir}`}
									disabled=${() => moving.state() === 'busy'}
									onClick=${(_event) => moving()}
								>
									<${Busy} state=${moving.state}>${() => runner.name}<//>
								</button>
							`
						}}<//
					>
				</p>
			`}<//
		>
	`
}
