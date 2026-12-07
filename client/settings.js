import { copyText } from './copy-text.js'
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, createStore, For, onSettled, Show } from 'solid-js'
import {
	api,
	bots,
	followThread,
	hrefOf,
	me,
	openUsage,
	restart,
	restarting,
	runners,
	server,
	setChat,
	threadOf,
} from './server.js'
import { forgetLink, houseAddress, invited, loadInvites, Sharing } from './people.js'
import { ModelPicker } from './model-picker.js'
import { Sections } from './sections.js'
import { agentTo, formatAgent, writtenTo } from './agent.js'
import { busy, Busy } from './busy.js'
import { report } from './notice.js'
import { Popover } from './popover.js'
import { Dot, Switch } from './dot.js'
import { aboutModule } from './markdown.js'
import { Icon } from './icons.js'
import { HouseVersion, WhatChanged } from './version.js'
import { Feedback } from './feedback.js'
import { Runners } from './runner.js'
import { ThreadView, viewFinds } from './thread-view.js'
import { house, houseControls, joinHouse } from './desktop.js'
import { EditInPlace } from './edit-in-place.js'
import { withMenu } from './menu.js'

let openPage
export const openSettings = (page = '') => openPage?.(page)

/** A new name for the house, taken up at once; empty brings back its default */
const renameHouse = (house) => api('/api/settings', { house })

/** The house's name as a heading, one the owner edits where it sits, as a thread's title */
function HouseName(props) {
	return html`<${Show}
		when=${() => props.owner}
		fallback=${html`<span>${() => server().house}</span>`}
	>
		<${EditInPlace}
			class="bare"
			aria-label="House name"
			title="Rename this house"
			focused=${props.focused}
			value=${() => server().house}
			onSave=${renameHouse}
			onDone=${(_e) => props.onDone?.()}
		/>
	<//>`
}

/** Where the environment holds a setting, said once beside what it holds */
const lockNote = (variable) => `Locked by ${variable} in the server’s environment.`

export function Settings() {
	let panel
	const [open, setOpen] = createSignal('')
	const [settingsOpen, setSettingsOpen] = createSignal(false)
	const [checkout, setCheckout] = createSignal(null)
	const checkCheckout = createMemo(() => settingsOpen() && Boolean(server().checkout))
	createEffect(checkCheckout, (check) => {
		setCheckout(null)
		if (!check) return
		let active = true
		api('/api/checkout/check', {}).then(
			(found) => active && setCheckout(found),
			() => active && setCheckout({ error: "Couldn't check" }),
		)
		return () => {
			active = false
		}
	})
	openPage = (page) => {
		setOpen(page)
		if (!panel.matches(':popover-open')) panel.showPopover()
	}
	const [expanded, setExpanded] = createSignal('')
	const expand = (module) => setExpanded((name) => (name === module.name ? '' : module.name))
	const listedModules = () =>
		[...server().modules, ...(server().off ?? [])].map((name) => ({ name }))
	const owns = () => me() === server().settings?.owner
	/** Whether the foot's house name is open for editing, where it sits */
	const [naming, setNaming] = createSignal(false)
	const houseMenu = () => [
		owns() && { label: 'Rename…', run: () => setNaming(true) },
		{ label: 'Settings', run: () => openPage('house') },
	]
	const commandPath = () => house()?.commandPath
	const commandPathHint = () => {
		const bin = (commandPath() ?? '').slice(0, -'/arbe'.length)
		return `export PATH="${bin.endsWith('/.local/bin') ? '$HOME/.local/bin' : bin}:$PATH"`
	}
	const overridden = (name) => server().settings?.overrides.includes(name)
	const editable = () => owns() && !restarting() && save.state() !== 'busy'
	const moduleRunning = (name) => server().modules.includes(name)
	const moduleOn = (name) => draft.modules[name] ?? moduleRunning(name)
	const toggleModule = (name) =>
		setDraft((store) => {
			const running = moduleRunning(name)
			if (moduleOn(name) === running) store.modules[name] = !running
			else delete store.modules[name]
		})
	const moduleSwitch = (name) =>
		html`<${Switch}
			on=${() => moduleOn(name)}
			title=${() => `${name}: ${moduleOn(name) ? 'on' : 'off'}`}
			disabled=${() => !editable() || overridden('MODULES')}
			onToggle=${(_on) => toggleModule(name)}
		/>`
	/** A section's first row, its module on or off; the rest of its rows show only while it's on */
	const moduleRow = (name, label, about) =>
		html`<li data-find=${name}>
			<div>
				<span>${label}</span>
				<small>${() => (overridden('MODULES') ? `${about} ${lockNote('MODULES')}` : about)}</small>
			</div>
			${moduleSwitch(name)}
		</li>`
	/** A section's model; `idle`, when it says why, has the row stand aside, as the director's does while Jev picks */
	const modelRow = (section, label, about, idle = () => '') => {
		const model = () => setting(section, 'model')
		const locked = () => overridden(`${section.toUpperCase()}_MODEL`)
		return html`<li data-find=${`${section}-model`}>
			<div>
				<span>${label}</span>
				<small
					>${() =>
						idle() ||
						(locked() ? `${about} ${lockNote(`${section.toUpperCase()}_MODEL`)}` : about)}</small
				>
			</div>
			<button
				type="button"
				class="small"
				disabled=${() => !editable() || locked() || Boolean(idle())}
				title=${() => model() || 'Haiku or Luna on each thread’s runner'}
				onClick=${() => setOpen(`${section}-model`)}
			>
				${() => (model() ? shown(model()) : 'Haiku or Luna')}
			</button>
		</li>`
	}
	const numberRow = ({ find, label, about, unit, least, step, value, onValue }) =>
		html`<li data-find=${find}>
			<div>
				<span>${label}</span>
				<small>${about}</small>
			</div>
			<label>
				<input
					type="number"
					class="small"
					min=${least}
					step=${step}
					aria-label=${`${label}, in ${unit}`}
					disabled=${() => !editable()}
					value=${value}
					onChange=${(event) => {
						const typed = Number(event.currentTarget.value)
						if (event.currentTarget.value !== '' && typed >= least) onValue(typed)
					}}
				/>
				<span>${unit}</span>
			</label>
		</li>`
	/** A field of text, kept as typed until it's saved; `type` 'password' never shows what's saved */
	/** @param {{ section: string, field: string, label: string, about: string, type?: string, placeholder?: string | (() => string) }} row */
	const textRow = ({ section, field, label, about, type = 'text', placeholder = '' }) =>
		html`<li data-find=${`${section}-${field}`}>
			<div>
				<span>${label}</span>
				${about ? html`<small>${about}</small>` : ''}
			</div>
			<input
				type=${type}
				class="small"
				aria-label=${label}
				autocomplete="off"
				placeholder=${placeholder}
				disabled=${() => !editable()}
				value=${() => setting(section, field)}
				onChange=${(event) =>
					setDraft((store) => void (store[section][field] = event.currentTarget.value))}
			/>
		</li>`
	const matrix = () => server().settings?.matrix
	const matrixStanding = () =>
		moduleRunning('matrix') && (matrix()?.error || (matrix()?.me ? '' : 'Signing in…'))
	/** How a room mentions the bot: its address up to the server, as typed or as signed in */
	const handle = () =>
		(matrix()?.me || setting('matrix', 'user') || '@arbe:matrix.org').split(':')[0]
	/** The bot a plain mention asks, and another to show naming one */
	const defaultBot = () => setting('matrix', 'bot')
	/** Another bot to show naming one, never the product's own name, which reads like the house */
	const otherBot = () =>
		(
			bots.find((bot) => bot.name !== defaultBot() && bot.name !== 'Arbe') ??
			bots.find((bot) => bot.name !== defaultBot())
		)?.name
	/** The threads mentions started that are still open */
	const startedThreads = () => (matrix()?.threads ?? []).filter((id) => threadOf(id))
	const directorRow = (field, label, about, unit, least) =>
		numberRow({
			find: `director-${field}`,
			label,
			about,
			unit,
			least,
			step: 1,
			value: () => setting('director', field),
			onValue: (value) => setDraft((store) => void (store.director[field] = value)),
		})
	// A pick counts at once, like a module's switch; Save and restart sends it with the rest
	const picking = () => (open() === 'director-model' ? 'director' : 'memory')
	const choose = (to) =>
		setDraft((store) => {
			store[picking()].model = to.model ? formatAgent(to) : ''
		})
	const chosen = () => agentTo(setting(picking(), 'model'))
	const pending = createMemo(pendingSettings)
	const changes = () => pending().count
	/** Homeserver shows only once the account's own address led nowhere */
	const [lookupFailed, setLookupFailed] = createSignal(false)
	const save = busy(() => restart(pending().settings), {
		onError: (error) => {
			if (/homeserver/i.test(error.message)) setLookupFailed(true)
			report(error)
		},
	})
	const picker = () =>
		html`<div class="model-for">
				<${Show}
					when=${() => open() === 'director-model'}
					fallback=${html`<p>
						Writes and merges memory’s lines. Choose a cheaper model here without changing the
						thread’s agent.
					</p>`}
				>
					<p>
						Picks who answers a group message that names no one. A small, quick model does it best.
					</p>
				<//>
			</div>
			<${ModelPicker}
				getTo=${(runner) =>
					chosen().runner === runner.name ? chosen() : { runner: runner.name, model: runner.model }}
				selectedRunner=${() => chosen().runner}
				before=${html`<li class="models" role="presentation">
					<button
						type="button"
						role="option"
						class="ghost model"
						aria-pressed=${() => String(!chosen().model)}
						onClick=${() => choose(agentTo(''))}
					>
						<span
							>${() =>
								open() === 'director-model'
									? 'Haiku or Luna, else each thread’s agent'
									: 'Each thread’s agent'}</span
						>
						<${Show} when=${() => !chosen().model}><${Icon} name="check" /><//>
					</button>
				</li>`}
				onChoose=${choose}
				onConfigure=${choose}
			/>`
	const picksOff = () => running('director', 'picks') === false
	const typesafe = () => Boolean(running('director', 'typesafe'))
	/** Jev picks as saving would leave it: the server has its key and it isn't switched off */
	const jevOn = () => !picksOff() && typesafe() && setting('director', 'jev') !== false
	const jevNote = () =>
		picksOff()
			? 'Not used: director.picks is false in arbe.json, so nothing decides who answers.'
			: typesafe()
				? 'TypeSafe’s Jev decides who answers, better than a model does.'
				: 'TypeSafe’s Jev decides who answers, better than a model does. To use it, put TYPESAFE_API_KEY in ~/.config/arbe/.env and restart.'
	const ABOUT = {
		bots: 'Agents with a name and a home thread, called into any thread with @.',
		memory: 'One short line per message, so an agent reads the lines instead of every word.',
		director: 'Picks who answers a group message that names no one.',
		matrix: 'Invite its bot to a Matrix room and mention it to ask a bot here.',
	}
	const address = () => houseAddress() || location.origin
	const copyAddress = busy(() => copyText(address()))
	const sections = [
		{
			id: 'house',
			label: 'House',
			find: () => [
				{ id: 'identity', label: server().house, text: 'name rename copy address server' },
				{ id: 'version', label: 'Version', text: 'update about arbe desktop' },
				{ id: 'changes', label: 'Changes', text: 'what changed changelog news' },
				...(owns() ? [{ id: 'restart', label: 'Restart', text: 'server' }] : []),
				...(house() ? [{ id: 'log', label: 'Open house log', text: 'server crash startup' }] : []),
				...(joinHouse
					? [
							{
								id: 'join',
								label: 'Join another house',
								text: 'invite link switch server friend desktop',
							},
						]
					: []),
				{ id: 'story', label: 'Story', text: 'walkthrough' },
			],
			page: () =>
				html`<div class="house-page">
					<header>
						<div data-find="identity">
							<h3><${HouseName} owner=${owns} /></h3>
							<small class="mute selectable">${address}</small>
							<button
								type="button"
								class="ghost small"
								aria-label="Copy address"
								onClick=${(_e) => copyAddress()}
							>
								<${Busy} state=${copyAddress.state}>Copy<//>
							</button>
						</div>
						<${HouseVersion}
							owner=${owns}
							checkout=${checkout}
							onChanges=${(_e) => setOpen('changes')}
						/>
					</header>
					<footer>
						<${Show} when=${house}>
							<button
								type="button"
								class="ghost small"
								data-find="log"
								onClick=${(_e) => houseControls.openLog()}
							>
								Open house log
							</button>
						<//>
						<button
							type="button"
							class="ghost small"
							data-find="story"
							onClick=${(_e) => setChat(false)}
						>
							Story
						</button>
						<${Show} when=${() => joinHouse}>
							<button
								type="button"
								class="ghost small"
								data-find="join"
								onClick=${(_e) => joinHouse()}
							>
								Join another house…
							</button>
						<//>
					</footer>
					<${Show} when=${commandPath}>
						<details>
							<summary>arbe command</summary>
							Installed at <code>${commandPath}</code>. If <code>command -v arbe</code> finds
							nothing in your terminal, run <code>${commandPathHint}</code>.
						</details>
					<//>
				</div>`,
		},
		{
			id: 'sharing',
			label: 'Sharing',
			find: () => [
				{
					id: 'person-owner',
					label: 'Open on another device',
					text: 'owner you device link phone',
				},
				...(owns()
					? [
							{ id: 'invite', label: 'Invite someone', text: 'copy link guest people' },
							...invited().map((person) => ({
								id: `person-${person.name}`,
								label: person.name,
								text: 'invited link remove',
							})),
						]
					: [{ id: 'person-me', label: 'You', text: 'device link phone' }]),
			],
			page: () => html`<${Sharing} />`,
		},
		{
			id: 'runners',
			label: 'Runners',
			find: () => [
				{ id: 'add-runner', label: 'Add a runner', text: 'key command machine lend connect' },
				...runners.map((runner) => ({
					id: `runner-${runner.name}`,
					label: runner.name,
					text: 'runner revoke version outdated',
				})),
			],
			page: () =>
				html`<${Runners} onSharing=${() => (owns() ? () => setOpen('sharing') : undefined)} />`,
		},
		{
			id: 'shared-instructions',
			label: 'Shared instructions',
			find: () => [
				{
					id: 'shared-instructions',
					label: 'Shared instructions',
					text: 'every agent bot reads voice prompt',
				},
			],
			page: () =>
				html`<ul class="rows">
					<li data-find="shared-instructions">
						<div>
							<span>Shared instructions</span>
							<small>Every agent reads these; a bot reads its own on top.</small>
						</div>
						<textarea
							rows="8"
							aria-label="Shared instructions"
							disabled=${() => !editable()}
							value=${() => draft.sharedInstructions ?? sharedInstructions() ?? ''}
							onInput=${(event) =>
								setDraft((store) => void (store.sharedInstructions = event.currentTarget.value))}
						></textarea>
					</li>
				</ul>`,
		},
		{
			id: 'bots',
			label: 'Bots',
			find: () => [{ id: 'bots', label: 'Bots', text: ABOUT.bots }],
			page: () =>
				html`<ul class="rows">
					${moduleRow('bots', 'Bots', ABOUT.bots)}
				</ul>`,
		},
		{
			id: 'memory',
			label: 'Memory',
			find: () => [
				{ id: 'memory', label: 'Memory', text: ABOUT.memory },
				{
					id: 'memory-model',
					label: 'Writer model',
					text: 'memory model writes lines',
				},
				{
					id: 'memory-compact',
					label: 'Compacts past',
					text: 'compaction tokens threshold',
				},
			],
			page: () =>
				html`<ul class="rows">
					${moduleRow('memory', 'Memory', ABOUT.memory)}
					<${Show} when=${() => moduleOn('memory')}>
						${modelRow('memory', 'Writer model', 'Writes and merges memory’s lines.')}
						${numberRow({
							find: 'memory-compact',
							label: 'Compacts past',
							about: 'A thread longer than this gets its older turns written as lines.',
							unit: 'k tokens',
							least: 10,
							step: 10,
							value: () => Math.round(setting('memory', 'compactAt') / 1000),
							onValue: (thousands) =>
								setDraft((store) => void (store.memory.compactAt = thousands * 1000)),
						})}
					<//>
				</ul>`,
		},
		{
			id: 'memory-model',
			label: 'Memory’s model',
			parent: 'memory',
			page: picker,
		},
		{
			id: 'director',
			label: 'Director',
			find: () => [
				{ id: 'director', label: 'Director', text: ABOUT.director },
				{ id: 'director-jev', label: 'Jev', text: 'typesafe jev chooser key switch' },
				{ id: 'director-model', label: 'Model', text: 'director picks with' },
				{
					id: 'director-context',
					label: 'Reads the last',
					text: 'director messages context',
				},
				{
					id: 'director-timeout',
					label: 'Gives up after',
					text: 'director seconds timeout',
				},
				{
					id: 'director-burst',
					label: 'Waits for more',
					text: 'director seconds burst timing',
				},
			],
			page: () =>
				html`<ul class="rows">
					${moduleRow('director', 'Director', ABOUT.director)}
					<${Show} when=${() => moduleOn('director')}>
						<li data-find="director-jev">
							<div>
								<span>Jev</span>
								<small>${jevNote}</small>
							</div>
							<${Switch}
								on=${jevOn}
								title=${() => `Jev: ${jevOn() ? 'on' : 'off'}`}
								disabled=${() => !editable() || picksOff() || !typesafe()}
								onToggle=${(_on) => setDraft((store) => void (store.director.jev = !jevOn()))}
							/>
						</li>
						${modelRow('director', 'Model', 'A small, quick model does it best.', () =>
							picksOff()
								? 'Not used: director.picks is false in arbe.json.'
								: jevOn()
									? 'Not used while Jev is on.'
									: '',
						)}
						${directorRow('context', 'Reads the last', 'How many recent messages it reads before deciding.', 'messages', 1)}
						${directorRow('timeout', 'Gives up after', 'If it hasn’t decided by then, the thread’s agent answers.', 'seconds', 1)}
						${directorRow('burst', 'Waits for more', 'Messages sent in a quick run are read together.', 'seconds', 0)}
					<//>
				</ul>`,
		},
		{
			id: 'director-model',
			label: 'The director’s model',
			parent: 'director',
			page: picker,
		},
		{
			id: 'matrix',
			label: 'Matrix',
			find: () => [
				{ id: 'matrix', label: 'Matrix', text: ABOUT.matrix },
				{ id: 'matrix-user', label: 'Bot account', text: 'matrix bot user account' },
				{ id: 'matrix-password', label: 'Password', text: 'matrix password token sign in' },
				{ id: 'matrix-users', label: 'Who may ask', text: 'matrix allowed users invite' },
				{ id: 'matrix-bot', label: 'A mention asks', text: 'matrix default bot answers a mention' },
				{ id: 'matrix-rooms', label: 'Rooms', text: 'matrix rooms joined invite' },
			],
			page: () =>
				html`<ul class="rows matrix">
						${moduleRow('matrix', 'Matrix', ABOUT.matrix)}
						<${Show} when=${() => moduleOn('matrix')}>
							<${Show} when=${matrixStanding}>
								<li data-find="matrix-standing">
									<small>${matrixStanding}</small>
								</li>
							<//>
							<li data-find="matrix-user">
								<div>
									<span>Bot account</span>
									<${Dot} state=${() => (matrix()?.error ? 'error' : matrix()?.me ? 'on' : '')} />
								</div>
								<input
									class="small"
									aria-label="Bot account"
									autocomplete="off"
									placeholder="@arbe:matrix.org"
									disabled=${() => !editable()}
									value=${() => setting('matrix', 'user')}
									onChange=${(event) =>
										setDraft((store) => void (store.matrix.user = event.currentTarget.value))}
								/>
							</li>
							<${Show} when=${() => !matrix()?.signedIn || draft.matrix.user !== undefined}>
								${textRow({
									section: 'matrix',
									field: 'password',
									label: 'Password',
									about: 'Or an access token.',
									type: 'password',
								})}
							<//>
							<${Show} when=${() => lookupFailed() || draft.matrix.homeserver !== undefined}>
								${textRow({
									section: 'matrix',
									field: 'homeserver',
									label: 'Homeserver',
									about: '',
									placeholder: 'https://matrix.org',
								})}
							<//>
							${textRow({
								section: 'matrix',
								field: 'users',
								label: 'Who may ask',
								about: '',
								placeholder: '@you:matrix.org',
							})}
							<li data-find="matrix-rooms">
								<div><span>Rooms</span></div>
								<small>${() => matrix()?.rooms?.join(', ') || '—'}</small>
							</li>
						<//>
					</ul>
					<${Show} when=${() => moduleOn('matrix')}>
						<ul class="rows matrix">
							<li data-find="matrix-bot">
								<div><code>${handle} hello</code></div>
								<span aria-hidden="true">→</span>
								<select
									class="small"
									aria-label=${() => `${handle()} hello asks`}
									disabled=${() => !editable()}
									onChange=${(event) =>
										setDraft((store) => void (store.matrix.bot = event.currentTarget.value))}
								>
									<${For} each=${() => [...new Set([defaultBot(), ...bots.map((bot) => bot.name)])]}
										>${(name) =>
											html`<option value=${name} selected=${() => name === defaultBot()}>
												${name}
											</option>`}<//
									>
								</select>
							</li>
							<${Show} when=${otherBot}>
								<li>
									<div><code>${() => `${handle()} ${otherBot()} …`}</code></div>
									<span aria-hidden="true">→</span>
									<span class="asks">${otherBot}</span>
								</li>
							<//>
						</ul>
						<${Show} when=${() => startedThreads().length}>
							<ul class="rows matrix">
								<li><small>Threads it started</small></li>
								<${For} each=${startedThreads}>
									${(id) =>
										html`<li>
											<a
												class="row"
												href=${() => hrefOf(id)}
												onClick=${(event) => followThread(event, id)}
											>
												<${Dot} state=${() => threadOf(id)?.status} />
												<span>${() => threadOf(id)?.title}</span>
											</a>
										</li>`}
								<//>
							</ul>
						<//>
					<//>`,
		},
		{
			id: 'thread-view',
			label: 'Thread view',
			find: viewFinds,
			page: () => html`<${ThreadView} />`,
		},
		{
			id: 'modules',
			label: 'Modules',
			find: () =>
				listedModules().map((module) => ({
					id: `module-${module.name}`,
					label: module.name,
					text: server().about?.[module.name],
				})),
			page: () => html`
				<${Show} when=${() => overridden('MODULES')}>
					<p class="mute">${lockNote('MODULES')}</p>
				<//>
				<ul class="rows">
					<${For} each=${listedModules}
						>${(module) => {
							// Parsing every module's README at once is the list's whole first-render cost; a tick
							// later costs nothing the user notices and keeps the list itself light to mount.
							const [about, setAbout] = createSignal('')
							onSettled(() =>
								queueMicrotask(() => setAbout(aboutModule(server().about?.[module.name]))),
							)
							return html`
								<li data-find=${() => `module-${module.name}`}>
									<div
										onClick=${(event) => {
											// A link in the description opens itself, not the row; the name is the button for keys
											if (!event.target.closest('a')) expand(module)
										}}
									>
										<button type="button" aria-expanded=${() => String(expanded() === module.name)}>
											${() => module.name}
										</button>
										${
											// Its own template: the markdown it fills in would throw off the walk to what follows
											html`<small class="markdown" innerHTML=${about} />`
										}
									</div>
									${moduleSwitch(module.name)}
								</li>
							`
						}}<//
					>
				</ul>
			`,
		},
		{
			id: 'usage',
			label: 'Usage',
			module: 'usage',
			find: () => [
				{ id: 'usage', label: 'Open usage', text: 'tokens cost spend subscription limits' },
			],
			page: () =>
				html`<ul class="rows">
					<${Show} when=${owns}>
						<li data-find="limits">
							<div>
								<span>Share subscription limits</span
								><small
									>Everyone in this house, including guests and agents, can see the remaining
									allowance and reset times on participating runners.</small
								>
							</div>
							<${Switch}
								on=${() => setting('usage', 'limits')}
								title="Share subscription limits"
								disabled=${() => !editable()}
								onToggle=${(value) => setDraft((store) => void (store.usage.limits = value))}
							/>
						</li>
					<//>
					<li data-find="usage">
						<div>
							<span>Open usage</span>
							<small>Tokens and cost at list price, by day, thread and model.</small>
						</div>
						<button
							type="button"
							class="small"
							onClick=${(_event) => {
								panel.hidePopover()
								openUsage()
							}}
						>
							Open usage
						</button>
					</li>
				</ul>`,
		},
		{
			id: 'changes',
			label: 'What changed',
			parent: 'house',
			page: () => html`<${WhatChanged} />`,
		},
		{
			id: 'feedback',
			label: 'Send feedback',
			foot: true,
			find: () => [{ id: 'feedback', label: 'Send feedback', text: 'bug idea report' }],
			page: () => html`<${Feedback} />`,
		},
	]
	const shownSections = () =>
		sections.filter((section) => !section.module || moduleRunning(section.module))
	return html`
		<${Popover}
			class="settings"
			modal=${true}
			button=${() =>
				html`<button
					class="ghost small house-name"
					type="button"
					aria-label=${() => `Settings for ${server().house}`}
					title=${() => `${server().house}: settings`}
					hidden=${naming}
					ref=${withMenu(houseMenu)}
				>
					<${Icon} name="settings" />
					<span>${() => server().house}</span>
				</button>`}
			ref=${(el) => (panel = el)}
			onToggle=${(event) => {
				setSettingsOpen(event.newState === 'open')
				if (event.newState === 'open') {
					if (owns()) loadInvites()
				} else {
					setOpen('')
					forgetLink()
				}
			}}
		>
			<${Sections}
				title="Settings"
				sections=${shownSections}
				start="house"
				open=${open}
				onOpen=${setOpen}
				onClose=${(_event) => panel.hidePopover()}
			/>
			<${Show} when=${() => changes()}>
				<footer role="status">
					<span
						>${() =>
							restarting() === 'stopped'
								? 'The server stopped: start it again with arbe start.'
								: restarting()
									? 'Restarting…'
									: `${changes()} unsaved ${changes() === 1 ? 'change' : 'changes'}`}</span
					>
					<button
						type="button"
						class="ghost small"
						disabled=${() => !editable()}
						onClick=${(_event) => discard()}
					>
						Discard
					</button>
					<button
						type="button"
						class="small save"
						data-fuzz-skip
						disabled=${() => !editable()}
						aria-busy=${() => !editable()}
						onClick=${(_event) => save()}
					>
						<${Busy} state=${() => (restarting() ? 'busy' : save.state())}>Save and restart<//>
					</button>
				</footer>
			<//>
		<//>
		<${Show} when=${naming}>
			<${HouseName} owner=${owns} focused onDone=${(_e) => setNaming(false)} />
		<//>
	`
}

/** A chosen model as a button shows it; one with no runner of its own runs on each thread's */
const shown = (text) => {
	const to = agentTo(text)
	return to.runner ? writtenTo(to) : writtenTo({ ...to, runner: '' }).slice(0, -1)
}

/** Changes not saved yet, kept if the settings close before saving: module switches, then each section's fields */
const [draft, setDraft] = createStore({
	modules: {},
	usage: {},
	memory: {},
	director: {},
	matrix: {},
	sharedInstructions: undefined,
})
const EDITABLE_SECTIONS = ['usage', 'memory', 'director', 'matrix']
const discard = () =>
	setDraft((store) => {
		store.modules = {}
		for (const section of EDITABLE_SECTIONS) store[section] = {}
		store.sharedInstructions = undefined
	})
/** What the server runs for a field it may leave unset */
const DEFAULTS = {
	usage: { limits: false },
	memory: { model: '', compactAt: 100000 },
	director: {},
	matrix: { user: '', password: '', users: '', bot: 'Arbe', homeserver: '' },
}
const running = (section, field) =>
	server().settings?.[section]?.[field] ?? DEFAULTS[section][field]
/** A field as it will be saved: the draft's, else the server's */
const setting = (section, field) => draft[section][field] ?? running(section, field)
const sharedInstructions = () => server().settings?.sharedInstructions

const pendingSettings = () => {
	const modules = Object.entries(draft.modules)
	const settings = { modules: Object.fromEntries(modules) }
	let count = modules.length
	for (const section of EDITABLE_SECTIONS) {
		const fields = Object.entries(draft[section]).filter(
			([field, value]) => value !== running(section, field),
		)
		if (!fields.length) continue
		settings[section] = Object.fromEntries(fields)
		count += fields.length
	}
	const shared = draft.sharedInstructions
	if (shared !== undefined && shared !== sharedInstructions()) {
		settings.sharedInstructions = shared
		count++
	}
	return { settings, count }
}

/** The list's foot's Runners, with how many are online, opening Settings on them */
export function RunnersButton() {
	const online = () => runners.filter((runner) => runner.online).length
	return html`<button
		class="ghost small"
		type="button"
		aria-label=${() => `Runners, ${online()} online`}
		title=${() => `${online()} runner${online() === 1 ? '' : 's'} online`}
		onClick=${(_event) => openSettings('runners')}
	>
		<span>Runners</span>
		<small aria-hidden="true">${() => online()}</small>
	</button>`
}
