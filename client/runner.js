/** Runners show their agents and choose whom the composer asks. */
import { homeShort } from './folder.js'
import { copyText } from './copy-text.js'
import html from '@solidjs/html'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { api, write } from './feed.js'
import { minted, revokeRunner, runners, setMinted, threadOf, threadRows } from './lists.js'
import { rowOf, lastToolCall, modelsOf, modelWord, thinkingWord, unmarked } from './agent.js'
import { choose, configure, recipients, toFor } from './composer.js'
import { Popover } from './popover.js'
import { report } from './notice.js'
import { Sure } from './sure.js'
import { busy, Busy } from './busy.js'
import { Dot } from './dot.js'
import { EditInPlace } from './edit-in-place.js'
import { ModelPicker } from './model-picker.js'

export function Runner(props) {
	let pickPanel
	const runner = () => props.runner
	const to = () => toFor(runner())
	const agents = () => props.agents.filter((agent) => agent.to.runner === runner().name)
	const models = () => modelsOf(runner(), to())
	const others = () =>
		[...new Map(agents().map((agent) => [rowOf(agent.to), agent.to])).values()].filter(
			(other) => rowOf(other) !== rowOf(to()),
		)
	const stop = (event) => event.stopPropagation()
	const pick = () => choose(to())
	// The card is the mouse's way to ask it; its name is the keyboard's, and a press bubbles up to the card.
	return html`
		<div
			class=${() => [
				'node',
				'card',
				{
					off: !runner().online,
					routed: recipients().some((to) => to.runner === runner().name),
				},
			]}
			data-runner=${() => runner().name}
			title="Click to ask it"
			onClick=${pick}
		>
			<button type="button" class="ask">
				<${Dot} state=${() => dotOf(runner())} />${() => runner().name}
			</button>
			<small>${() => runner().dir}</small>
			<${Show} when=${() => runner().dir && !models().length}
				><small
					>No models here
					yet:${' '}${() =>
						canLogIn(runner()) ? html`<${LogIn} />` : 'run pi there and /login.'}</small
				><//
			>
			<${Show} when=${() => !runner().dir}
				><small>Not connected yet. Run the command on ${() => runner().name}.</small><//
			>
			<ul class="models">
				<${Show} when=${() => models().length}>
					<${AgentRow} to=${() => to()} runner=${() => runner()} agents=${() => agents()}>
						<${Popover}
							class="model-picker"
							button=${() =>
								html`<button
									type="button"
									class="ghost small pick"
									aria-label="Model"
									onClick=${stop}
								>
									<span
										>${() => (to().model ? modelWord(to().runner, to().model) : 'Pick a model')}</span
									><${Show} when=${() => to().thinkingLevel}
										><span class="thinking-word"
											>:${() => thinkingWord(to().thinkingLevel)}</span
										><//
									>
								</button>`}
							ref=${(el) => (pickPanel = el)}
							onClick=${stop}
						>
							<${ModelPicker}
								getTo=${(other) => toFor(other)}
								selectedRunner=${() => runner().name}
								onChoose=${(next) => {
									configure(next)
									pickPanel.hidePopover()
								}}
								onConfigure=${(next) => configure(next)}
								onClose=${(_e) => pickPanel.hidePopover()}
							/>
						<//>
					<//>
				<//>
				<${For} each=${() => others()}
					>${(to) => html`
						<${AgentRow} to=${() => to} runner=${() => runner()} agents=${() => agents()}>
							<span class="name" title=${() => to.model}>${() => to.name ?? to.model}</span>
						<//>
					`}<//
				>
			</ul>
		</div>
	`
}

const dotOf = (runner) =>
	runner.status && runner.status !== 'idle' ? runner.status : runner.online ? 'on' : ''

function AgentRow(props) {
	const agents = () => props.agents.filter((agent) => rowOf(agent.to) === rowOf(props.to))
	const status = () => props.runner.agents?.[rowOf(props.to)] ?? 'idle'
	const call = () => lastToolCall(agents())
	return html`
		<li data-agent=${() => rowOf(props.to)}>
			${() => props.children}
			<${Show} when=${() => agents().length}><${Dot} state=${status} title=${status} /><//>
			<${Show} when=${() => call()}
				><span class="hands" title=${() => call()}>${() => call()}</span><//
			>
		</li>
	`
}

/** Settings' Runners: what a runner is for, every runner with its state, and the form that adds one. `onSharing` opens
 * Sharing, for the owner, who invites a person there instead. */
export function Runners(props) {
	/** Agents working or waiting, read once for every row: a thread's status turns with its agents', so idle threads are skipped whole */
	const active = createMemo(() =>
		threadRows()
			.open.filter((thread) => thread.status === 'working' || thread.status === 'blocked')
			.flatMap((thread) =>
				thread.agents
					.filter((agent) => agent.status !== 'idle')
					.map((agent) => ({
						thread: thread.id,
						runner: agent.to?.runner,
						status: agent.status,
					})),
			),
	)
	return html`
		<ul class="rows runner-page">
			<${For} each=${() => runners}
				>${(runner) => html`<${RunnerItem} runner=${() => runner} active=${() => active()} />`}<//
			>
			<li data-find="add-runner">
				<div>
					<span>Add a runner</span>
					<small>
						Everyone here can use this machine as the person running it.
						<${Show} when=${() => props.onSharing}>
							Invite people from
							<a
								href="#sharing"
								onClick=${(event) => {
									event.preventDefault()
									props.onSharing()
								}}
								>Sharing</a
							>.
						<//>
					</small>
					<${ConnectRunner} inRows />
				</div>
			</li>
		</ul>
	`
}

function RunnerItem(props) {
	const folder = () => homeShort(props.runner.dir, props.runner.home)
	const tail = () => folder().match(/[\\/][^\\/]+[\\/]?$/)?.[0] ?? folder()
	const countThreads = (status) =>
		new Set(
			props.active
				.filter((agent) => agent.runner === props.runner.name && agent.status === status)
				.map((agent) => agent.thread),
		).size
	const summary = createMemo(() => {
		const online = props.runner.online
		const count = countThreads(online ? 'working' : 'blocked')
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
			props.runner.version && `runner ${props.runner.version}`,
		]
			.filter(Boolean)
			.join(' · ')
	const revoke = busy(async () => {
		const { name } = props.runner
		await revokeRunner(name)
		if (minted()?.name === name) setMinted(null)
	})
	// An offline runner's machine may be gone, its key with it: a new command brings it back under its name
	const renew = busy(async () =>
		setMinted(await write('/api/runners', { name: props.runner.name })),
	)
	return html`
		<li data-find=${() => `runner-${props.runner.name}`}>
			<${Dot}
				state=${() => dotOf(props.runner)}
				title=${() => (props.runner.online ? 'Online' : 'Offline')}
			/>
			<${EditInPlace}
				class="bare"
				aria-label="Runner name"
				title="Rename this runner: threads, bots and tasks that use it follow"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				value=${() => props.runner.name}
				onSave=${(next) =>
					api(`/api/runners/${encodeURIComponent(props.runner.name)}/rename`, { name: next })}
			/>
			<span class="actions">
				<${Sure}
					class="ghost small quiet-action"
					title=${() =>
						"Take its key away. It goes offline and can't dial back; threads that asked it wait for the name." +
						(props.runner.own
							? " It's the server's own runner, so it's back when the server restarts, unless it starts with --no-runner."
							: '')}
					ask="Revoke?"
					disabled=${() => revoke.state() === 'busy'}
					onConfirm=${(_event) => revoke()}
					><${Busy} state=${revoke.state}>Revoke<//><//
				>
				<${Show} when=${() => !props.runner.online && !props.runner.own}>
					<${Sure}
						class="small"
						title="A new key and command, for a machine that lost its key. The old key stops working."
						ask="replace its key?"
						disabled=${() => renew.state() === 'busy'}
						onConfirm=${(_event) => renew()}
						><${Busy} state=${renew.state}>New command<//><//
					>
				<//>
			</span>
			<div>
				<${Show} when=${() => props.runner.dir} fallback=${html`<small>Not connected yet</small>`}>
					<button
						type="button"
						class="runner-folder"
						title=${() => props.runner.dir}
						aria-label=${() => `Copy folder path: ${props.runner.dir}`}
						onClick=${(_event) => copyText(props.runner.dir).catch(report)}
					>
						<span>${() => folder().slice(0, -tail().length)}</span><span>${tail}</span>
					</button>
				<//>
				<${Show} when=${details}><small>${details}</small><//>
				<${Show} when=${() => props.runner.updating || props.runner.outdated}>
					<small
						class="outdated"
						title="The server has a newer runner. It updates once idle, or, if you started it by hand, when you start it again."
						>${() => (props.runner.updating ? 'Updating' : 'Outdated')}</small
					>
				<//>
				<${Show} when=${() => minted()?.name === props.runner.name}><${Commands} /><//>
			</div>
		</li>
	`
}

/** A name makes a key and the command that connects it; a name already in the list gets a new one. */
const desktop = /** @type {any} */ (window).mygo

/** Whether this window can open a terminal on the runner's machine: the Arbe app, on its server's own runner, here */
export const canLogIn = (runner) =>
	Boolean(desktop) && runner.own && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)

/** Counts the window's returns from a login, so pickers ask runners for their models again */
const [logins, setLogins] = createSignal(0)
export { logins }

/** Opens pi in a terminal on this machine, where /login logs in to a model; pi keeps the login, not arbe */
export function LogIn() {
	const open = busy(async () => {
		await desktop.call('Desktop.Login')
		addEventListener('focus', () => setLogins((count) => count + 1), { once: true })
	})
	return html`<button
		type="button"
		class="small"
		title="Opens pi in a terminal: type /login and pick a provider"
		disabled=${() => open.state() === 'busy'}
		onClick=${(event) => {
			event.stopPropagation()
			open()
		}}
	>
		<${Busy} state=${open.state}>Log in to a model<//>
	</button>`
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

/** Whether the next runner's commands put it in a Docker box */
const [boxed, setBoxed] = createSignal(false)

/** The commands that connect the runner just added, as shown and copied: in a Docker box, they say so */
function Commands() {
	const [copied, setCopied] = createSignal('')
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
				<p class="mute">Run this in the folder agents should use:</p>
				<div class="command">
					<pre>${() => line('arbe')}</pre>
					<button type="button" class="small" onClick=${(_e) => copy('arbe')}>
						${() => (copied() === 'arbe' ? 'Copied' : 'Copy')}
					</button>
				</div>
				<p class="mute">Without arbe installed there:</p>
				<div class="command">
					<pre>${() => line('connect')}</pre>
					<button type="button" class="small" onClick=${(_e) => copy('connect')}>
						${() => (copied() === 'connect' ? 'Copied' : 'Copy')}
					</button>
				</div>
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

/** A name and Get command; the commands show under it, or, with `inRows`, under the new runner's own row */
export function ConnectRunner(props) {
	const [name, setName] = createSignal(props.name ?? '')
	const [error, setError] = createSignal('')
	// A new key for a runner that has one replaces it, online or not, so the button asks first, in its own words.
	const [cutting, setCutting] = createSignal(false)
	const existing = () => runners.find((runner) => runner.name === name().trim())
	const add = busy(
		async () => {
			setError('')
			setMinted(await write('/api/runners', { name: name().trim() }))
			setName('')
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const submit = (event) => {
		event.preventDefault()
		if (existing() && !cutting()) return setCutting(true)
		setCutting(false)
		add()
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
						>${() =>
							cutting()
								? `Replace ${existing()?.name}'s key?`
								: existing()
									? 'New command'
									: 'Get command'}<//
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
			<${Show} when=${() => minted() && !props.inRows}><${Commands} /><//>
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
				agent.status === 'blocked' &&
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
						...(agent.to.thinkingLevel && { thinkingLevel: agent.to.thinkingLevel }),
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
