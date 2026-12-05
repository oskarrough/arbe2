/** The server's settings, as sections: Sharing, the shared instructions, memory's and the director's
 * options, every module on or off, and House. Saving restarts the server. */
import { copyText } from './copy-text.js'
import html from '@solidjs/html'
import { createSignal, createStore, For, onSettled, Show, snapshot } from 'solid-js'
import { me, openUsage, restart, restarting, runners, server, setChat } from './server.js'
import { forgetLink, houseAddress, invited, loadInvites, Sharing } from './people.js'
import { ModelPicker } from './model-picker.js'
import { Sections } from './sections.js'
import { agentTo, formatAgent, writtenTo } from './agent.js'
import { busy, Busy } from './busy.js'
import { Popover } from './popover.js'
import { Switch } from './dot.js'
import { aboutModule } from './markdown.js'
import { Icon } from './icons.js'
import { HouseVersion, WhatChanged } from './version.js'
import { Feedback } from './feedback.js'
import { Runners } from './runner.js'
import { house, houseControls, joinHouse } from './desktop.js'

let openPage
/** Opens Settings on its list, from Jump */
export const openSettings = () => openPage?.('')
/** Opens Settings on What changed, from Jump */
export const openVersion = () => openPage?.('changes')
/** Opens Settings on Runners, from the list's foot and Jump */
export const openRunners = () => openPage?.('runners')
/** Opens Settings on Shared instructions, from an agent's prompt */
export const openSharedInstructions = () => openPage?.('shared-instructions')
/** Opens Settings on Send feedback, from Jump */
export const openFeedback = () => openPage?.('feedback')

/** Where the environment holds a setting, said once beside what it holds */
const lockNote = (variable) => `Locked by ${variable} in the server’s environment.`

export function Settings() {
	let panel
	// The open section or page, '' for the list
	const [open, setOpen] = createSignal('')
	openPage = (page) => {
		setOpen(page)
		if (!panel.matches(':popover-open')) panel.showPopover()
	}
	// One module open at a time: its whole description
	const [expanded, setExpanded] = createSignal('')
	const expand = (module) => setExpanded((name) => (name === module.name ? '' : module.name))
	const all = () => [
		...server().modules.map((name) => ({ name, on: true })),
		...(server().off ?? []).map((name) => ({ name, on: false })),
	]
	const owns = () => me() === server().settings?.owner
	const commandPath = () => house()?.commandPath
	const commandPathHint = () => {
		const bin = (commandPath() ?? '').slice(0, -'/arbe'.length)
		return `export PATH="${bin.endsWith('/.local/bin') ? '$HOME/.local/bin' : bin}:$PATH"`
	}
	const overridden = (name) => server().settings?.overrides.includes(name)
	const editable = () => owns() && !restarting() && save.state() !== 'busy'
	const on = (module) => draft.modules[module.name] ?? module.on
	const moduleOn = (name) => on(all().find((module) => module.name === name) ?? { name, on: false })
	const toggle = (module) =>
		setDraft((store) => {
			if (on(module) === module.on) store.modules[module.name] = !module.on
			else delete store.modules[module.name]
		})
	/** A module's own switch, in its row in Modules and atop its section */
	const moduleSwitch = (name) => {
		const module = () => all().find((each) => each.name === name) ?? { name, on: false }
		return html`<${Switch}
			on=${() => on(module())}
			title=${() => `${name}: ${on(module()) ? 'on' : 'off'}`}
			disabled=${() => !editable() || overridden('MODULES')}
			onToggle=${(_on) => toggle(module())}
		/>`
	}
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
	const save = busy(() =>
		restart({
			modules: snapshot(draft.modules),
			...Object.fromEntries(
				SECTIONS.map((section) => [section, changesIn(section)]).filter(
					([, changed]) => Object.keys(changed).length,
				),
			),
			...(sharedChanged() && { sharedInstructions: draft.sharedInstructions }),
		}),
	)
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
	}
	const address = () => houseAddress() || location.origin
	const copyAddress = busy(() => copyText(address()))
	const sections = [
		{
			id: 'house',
			label: 'House',
			find: () => [
				{ id: 'identity', label: server().house || 'This house', text: 'name copy address server' },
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
							<h3>${() => server().house || 'This house'}</h3>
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
						<${HouseVersion} owner=${owns} onChanges=${(_e) => setOpen('changes')} />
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
							value=${() => draft.sharedInstructions ?? server().settings?.sharedInstructions ?? ''}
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
			id: 'modules',
			label: 'Modules',
			find: () =>
				all().map((module) => ({
					id: `module-${module.name}`,
					label: module.name,
					text: server().about?.[module.name],
				})),
			page: () => html`
				<${Show} when=${() => overridden('MODULES')}>
					<p class="mute">${lockNote('MODULES')}</p>
				<//>
				<ul class="rows">
					<${For} each=${all}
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
		sections.filter(
			(section) =>
				(!section.owner || owns()) &&
				(!section.module || server().modules.includes(section.module)),
		)
	return html`
		<${Popover}
			class="settings"
			modal=${true}
			button=${() =>
				html`<button class="ghost small" type="button" aria-label="Settings" title="Settings">
					<${Icon} name="settings" />
				</button>`}
			ref=${(el) => (panel = el)}
			onToggle=${(event) => {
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
				sections=${() => shownSections()}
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
	sharedInstructions: undefined,
})
const SECTIONS = ['usage', 'memory', 'director']
/** Drops every change not saved yet */
const discard = () =>
	setDraft((store) => {
		store.modules = {}
		for (const section of SECTIONS) store[section] = {}
		store.sharedInstructions = undefined
	})
/** What the server runs for a field it may leave unset */
const DEFAULTS = {
	usage: { limits: false },
	memory: { model: '', compactAt: 100000 },
	director: {},
}
const running = (section, field) =>
	server().settings?.[section]?.[field] ?? DEFAULTS[section][field]
/** A field as it will be saved: the draft's, else the server's */
const setting = (section, field) => draft[section][field] ?? running(section, field)
/** A section's fields that differ from what the server runs */
const changesIn = (section) =>
	Object.fromEntries(
		Object.entries(draft[section]).filter(([field, value]) => value !== running(section, field)),
	)
/** Whether the shared instructions differ from what the server runs */
const sharedChanged = () =>
	draft.sharedInstructions !== undefined &&
	draft.sharedInstructions !== server().settings?.sharedInstructions
/** How many switches and fields differ from what the server runs */
const changes = () =>
	Object.keys(draft.modules).length +
	SECTIONS.reduce((count, section) => count + Object.keys(changesIn(section)).length, 0) +
	(sharedChanged() ? 1 : 0)

/** The list's foot's Runners, with how many are online, opening Settings on them */
export function RunnersButton() {
	const online = () => runners.filter((runner) => runner.online).length
	return html`<button
		class="ghost small"
		type="button"
		aria-label=${() => `Runners, ${online()} online`}
		title=${() => `${online()} runner${online() === 1 ? '' : 's'} online`}
		onClick=${(_event) => openRunners()}
	>
		<span>Runners</span>
		<small aria-hidden="true">${() => online()}</small>
	</button>`
}
