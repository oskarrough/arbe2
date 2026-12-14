import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, createStore, For, onSettled, Show } from 'solid-js'
import { api, restarting, saveSettings } from '../feed.js'
import { bots, runners, threadOf } from '../lists.js'
import { followThread, hrefOf, openUsage } from '../router.js'
import { isOwner, server } from '../server.js'
import { forgetLinks, houseAddress, loadInvites, otherInvites, Sharing } from './people.js'
import { ModelPicker } from './model-picker.js'
import { Sections } from './sections.js'
import { formatAgent, shownTo } from '../agent.js'
import { agentTo } from '../to.js'
import { busy, Busy } from '../busy.js'
import { report } from './notice.js'
import { Sheet } from './popover.js'
import { Dot, Switch } from './dot.js'
import { aboutModule } from '../markdown.js'
import { Icon } from './icons.js'
import { HouseVersion, houseRestartShown, WhatChanged } from './version.js'
import { Feedback } from './feedback.js'
import { Runners } from './runner.js'
import { Flow, Providers } from './login.js'
import { NewTaskButton, ScheduledTasks, setTaskForm, TaskForm, taskForm } from './schedule.js'
import { ThreadView, viewFinds } from './thread-view.js'
import { keyFinds, Keybindings } from '../keys.js'
import { house, houseControls, joinHouse } from '../desktop.js'
import { EditInPlace } from './edit-in-place.js'
import { copyText } from '../copy-text.js'

let openPage
export const openSettings = (page = '') => openPage?.(page)

const [settingsSections, setSettingsSections] = createSignal([])
export const shownSettingsSections = () => {
	const sections = settingsSections()
	const modules = server().modules
	return sections.filter((section) => {
		const module = section.module ?? sections.find((parent) => parent.id === section.parent)?.module
		return !section.hidden && (!module || modules.includes(module))
	})
}

const renameHouse = async (house) => (await api('/api/settings', { house })).house

function HouseName(props) {
	return html`<${EditInPlace}
		class="bare"
		aria-label="House name"
		title="Rename this house"
		focused=${props.focused}
		value=${() => server().house}
		onSave=${renameHouse}
		onDone=${(_e) => props.onDone?.()}
	/>`
}

const lockNote = (variable) => `Locked by ${variable} in the server’s environment.`
const rowsPage = (rows) => () =>
	html`<ul class="rows">
		${rows()}
	</ul>`
const settingRow = (find, label, about, control) =>
	html`<li data-find=${find}>
		<div>
			<span>${label}</span>
			${about ? html`<small>${about}</small>` : ''}
		</div>
		${control}
	</li>`

export function Settings() {
	let panel
	const [open, setOpen] = createSignal('')
	const [settingsOpen, setSettingsOpen] = createSignal(false)
	const [checkoutCheck, setCheckoutCheck] = createSignal(null)
	const shouldCheckCheckout = createMemo(() => settingsOpen() && Boolean(server().checkout))
	createEffect(shouldCheckCheckout, (check) => {
		setCheckoutCheck(null)
		if (!check) return
		let active = true
		api('/api/checkout/check', {}).then(
			(found) => active && setCheckoutCheck(found),
			() => active && setCheckoutCheck({ error: "Couldn't check" }),
		)
		return () => {
			active = false
		}
	})
	/** The page a shortcut opened Settings on, whose back closes Settings, to where it was opened from */
	let opened = ''
	openPage = (page) => {
		opened = page
		setOpen(page)
		if (!panel.matches(':popover-open')) panel.showPopover()
	}
	/** Back from that page closes; picking another listed page makes the list the way back again */
	const openSection = (id, back = false) => {
		if (opened && (!id || (back && open() === opened))) return panel.hidePopover()
		if (id && id !== opened && !sections.find((section) => section.id === id)?.parent) opened = ''
		setOpen(id)
	}
	const showTaskForm = (form) => {
		setTaskForm(form)
		setOpen('task')
	}
	/** The runner logging in from Runners, and the provider picked */
	const [logIn, setLogIn] = createSignal({ runner: '', chosen: null })
	const [expanded, setExpanded] = createSignal('')
	const expand = (module) => setExpanded((name) => (name === module.name ? '' : module.name))
	/** A module's name in words: its settings page's label where it has one, else its own name in sentence case */
	const moduleLabel = (name) =>
		sections.find((section) => section.id === name && section.module === name)?.label ??
		{ html: 'HTML' }[name] ??
		name[0].toUpperCase() + name.slice(1).replaceAll('-', ' ')
	const listedModules = () =>
		[...server().modules, ...(server().off ?? [])].map((name) => ({ name }))
	const commandPath = () => house()?.commandPath
	const commandPathHint = () => {
		const bin = (commandPath() ?? '').slice(0, -'/arbe'.length)
		return `export PATH="${bin.endsWith('/.local/bin') ? '$HOME/.local/bin' : bin}:$PATH"`
	}
	const overridden = (name) => server().settings?.overrides.includes(name)
	const editable = () => !restarting() && save.state() !== 'busy'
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
	const moduleRow = (name, label, about) =>
		settingRow(
			name,
			label,
			() => (overridden('MODULES') ? `${about} ${lockNote('MODULES')}` : about),
			moduleSwitch(name),
		)
	const modelRow = (section, label, about, idle = () => '') => {
		const find = `${section}-model`
		const override = `${section.toUpperCase()}_MODEL`
		const model = () => setting(section, 'model')
		const locked = () => overridden(override)
		return settingRow(
			find,
			label,
			() => idle() || (locked() ? `${about} ${lockNote(override)}` : about),
			html`<button
				type="button"
				class="small"
				disabled=${() => !editable() || locked() || Boolean(idle())}
				title=${() => model() || 'Haiku or Luna on each thread’s runner'}
				onClick=${() => setOpen(find)}
			>
				${() => (model() ? modelLabel(model()) : 'Haiku or Luna')}
			</button>`,
		)
	}
	const numberRow = ({ find, label, about, unit, least, step, value, onValue }) =>
		settingRow(
			find,
			label,
			about,
			html`<label>
				<input
					type="number"
					class="small"
					min=${least}
					step=${step}
					aria-label=${`${label}, in ${unit}`}
					disabled=${() => !editable()}
					value=${value}
					onChange=${(event) => {
						const text = event.currentTarget.value
						const typed = Number(text)
						if (text !== '' && typed >= least) onValue(typed)
					}}
				/>
				<span>${unit}</span>
			</label>`,
		)
	const directorRow = (field, label, about, unit, least) =>
		numberRow({
			find: `director-${field}`,
			label,
			about,
			unit,
			least,
			step: 1,
			value: () => setting('director', field),
			onValue: (value) => setDraftField('director', field, value),
		})
	const pending = createMemo(pendingSettings)
	const changes = () => pending().count
	/** Matrix's Homeserver field shows once Save couldn't find it from the bot's account */
	const [homeserverNotFound, setHomeserverNotFound] = createSignal(false)
	const save = busy(
		async () => {
			if (!(await saveSettings(pending().settings))) discard()
		},
		{
			onError: (error) => {
				if (/homeserver/i.test(error.message)) setHomeserverNotFound(true)
				report(error)
			},
		},
	)
	const modelPickerPage = (section) => () => {
		const director = section === 'director'
		const chosenModel = () => modelTo(setting(section, 'model'))
		const chooseModel = (to) => setDraftField(section, 'model', to.model ? formatAgent(to) : '')
		return html`<div class="model-for">
				<${Show}
					when=${director}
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
					chosenModel().runner === runner.name
						? chosenModel()
						: { runner: runner.name, model: runner.model }}
				selectedRunner=${() => chosenModel().runner}
				before=${html`<li class="models" role="presentation">
					<button
						type="button"
						role="option"
						class="ghost model"
						aria-pressed=${() => String(!chosenModel().model)}
						onClick=${() => chooseModel(agentTo(''))}
					>
						<span
							>${director ? 'Haiku or Luna, else each thread’s agent' : 'Each thread’s agent'}</span
						>
						<${Show} when=${() => !chosenModel().model}><${Icon} name="check" /><//>
					</button>
				</li>`}
				onChoose=${chooseModel}
				onConfigure=${chooseModel}
			/>`
	}
	const picksOff = () => running('director', 'picks') === false
	const typesafe = () => Boolean(running('director', 'typesafe'))
	const jevOn = () => !picksOff() && typesafe() && setting('director', 'jev') !== false
	const jevNote = () =>
		picksOff()
			? 'Not used: director.picks is false in arbe.json, so nothing decides who answers.'
			: typesafe()
				? 'TypeSafe’s Jev decides who answers, better than a model does.'
				: 'TypeSafe’s Jev decides who answers, better than a model does. To use it, put TYPESAFE_API_KEY in ~/.config/arbe/.env and restart.'
	const MODULE_ABOUT = {
		bots: 'Agents with a name and a home thread, called into any thread with @.',
		memory: 'One short line per message, so an agent reads the lines instead of every word.',
		director: 'Picks who answers a group message that names no one.',
		matrix: 'Invite its bot to a Matrix room and mention it to ask a bot here.',
		sentry:
			'Sends errors from the house, its runners and its pages, and how fast the pages feel, to your Sentry project.',
	}
	const moduleFinds = (name, label, rows) => () => [
		{ id: name, label, text: MODULE_ABOUT[name] },
		...(moduleOn(name) ? rows() : []),
	]
	const address = () => houseAddress() || location.origin
	const copyAddress = busy(() => copyText(address()))

	const matrix = () => server().settings?.matrix
	const matrixPasswordShown = () => !matrix()?.signedIn || draft.matrix.user !== undefined

	function sentryPage() {
		const project = () => /(\d+)\/?$/.exec(setting('sentry', 'dsn').trim())?.[1]
		// `:orgslug`, left as Sentry writes it, opens the org you signed in to last; with a project, straight to its keys
		const keys = () =>
			`https://sentry.io/orgredirect/organizations/:orgslug/settings/projects/${project() ? `${project()}/keys/` : ''}`
		const keysLink = () => html`<a href=${keys()} target="_blank" rel="noopener">Client Keys</a>`
		return html`<ul class="rows">
				${moduleRow('sentry', 'Sentry', MODULE_ABOUT.sentry)}
				<${Show} when=${() => moduleOn('sentry')}>
					${settingRow(
						'sentry-dsn',
						'DSN',
						() => html`From your project’s ${keysLink()}.`,
						html`<input
							type="url"
							class="small"
							aria-label="DSN"
							autocomplete="off"
							placeholder="https://…@….ingest.sentry.io/…"
							disabled=${() => !editable()}
							value=${() => setting('sentry', 'dsn')}
							onChange=${(event) => setDraftField('sentry', 'dsn', event.currentTarget.value)}
						/>`,
					)}
				<//>
			</ul>
			<p class="mute">
				Nothing leaves this house until you turn it on and paste a DSN. Then an error goes with its
				message and stack trace, the commit, and the machine and browser it ran on: never the
				request, who sent it or what came before.
			</p>`
	}

	function matrixPage() {
		const matrixStatus = () =>
			moduleRunning('matrix') && (matrix()?.error || (matrix()?.me ? '' : 'Signing in…'))
		const matrixHandle = () =>
			(matrix()?.me || setting('matrix', 'user') || '@arbe:matrix.org').split(':')[0]
		const defaultBot = () => setting('matrix', 'bot')
		// Use a named bot as the example when possible; Arbe reads like the house's name.
		const exampleBot = () =>
			(
				bots.find((bot) => bot.name !== defaultBot() && bot.name !== 'Arbe') ??
				bots.find((bot) => bot.name !== defaultBot())
			)?.name
		const matrixThreads = () => (matrix()?.threads ?? []).filter((id) => threadOf(id))
		const matrixInput = (field, label, type, placeholder) =>
			html`<input
				type=${type}
				class="small"
				aria-label=${label}
				autocomplete="off"
				placeholder=${placeholder}
				disabled=${() => !editable()}
				value=${() => setting('matrix', field)}
				onChange=${(event) => setDraftField('matrix', field, event.currentTarget.value)}
			/>`
		const matrixTextRow = (field, label, { about = '', type = 'text', placeholder = '' }) =>
			settingRow(`matrix-${field}`, label, about, matrixInput(field, label, type, placeholder))
		return html`<ul class="rows matrix">
				${moduleRow('matrix', 'Matrix', MODULE_ABOUT.matrix)}
				<${Show} when=${() => moduleOn('matrix')}>
					<${Show} when=${matrixStatus}>
						<li>
							<small>${matrixStatus}</small>
						</li>
					<//>
					<li data-find="matrix-user">
						<div>
							<span>Bot account</span>
							<${Dot} state=${() => (matrix()?.error ? 'error' : matrix()?.me ? 'on' : '')} />
						</div>
						${matrixInput('user', 'Bot account', undefined, '@arbe:matrix.org')}
					</li>
					<${Show} when=${matrixPasswordShown}>
						${matrixTextRow('password', 'Password', { about: 'Or an access token.', type: 'password' })}
					<//>
					<${Show} when=${() => homeserverNotFound() || draft.matrix.homeserver !== undefined}>
						${matrixTextRow('homeserver', 'Homeserver', { placeholder: 'https://matrix.org' })}
					<//>
					${matrixTextRow('users', 'Who may ask', { placeholder: '@you:matrix.org' })}
					<li data-find="matrix-rooms">
						<div><span>Rooms</span></div>
						<small>${() => matrix()?.rooms?.join(', ') || '—'}</small>
					</li>
				<//>
			</ul>
			<${Show} when=${() => moduleOn('matrix')}>
				<ul class="rows matrix">
					<li data-find="matrix-bot">
						<div><code>${matrixHandle} hello</code></div>
						<span aria-hidden="true">→</span>
						<select
							class="small"
							aria-label=${() => `${matrixHandle()} hello asks`}
							disabled=${() => !editable()}
							onChange=${(event) => setDraftField('matrix', 'bot', event.currentTarget.value)}
						>
							<${For} each=${() => [...new Set([defaultBot(), ...bots.map((bot) => bot.name)])]}
								>${(name) =>
									html`<option value=${name} selected=${() => name === defaultBot()}>
										${name}
									</option>`}<//
							>
						</select>
					</li>
					<${Show} when=${exampleBot}>
						<li>
							<div><code>${() => `${matrixHandle()} ${exampleBot()} …`}</code></div>
							<span aria-hidden="true">→</span>
							<span class="asks">${exampleBot}</span>
						</li>
					<//>
				</ul>
				<${Show} when=${() => matrixThreads().length}>
					<ul class="rows matrix">
						<li><small>Threads it started</small></li>
						<${For} each=${matrixThreads}>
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
			<//>`
	}

	const sections = [
		{
			id: 'house',
			group: 'House',
			label: 'House',
			also: 'name server address version',
			find: () => [
				{ id: 'identity', label: server().house, text: 'name rename copy address server' },
				{ id: 'version', label: 'Version', text: 'update about arbe app desktop' },
				{ id: 'changes', label: 'Changes', text: 'what changed changelog news' },
				...(houseRestartShown(checkoutCheck())
					? [{ id: 'restart', label: 'Restart', text: 'server' }]
					: []),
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
				{ id: 'welcome', label: 'Welcome page', text: 'story walkthrough about' },
			],
			page: () =>
				html`<div class="house-page">
					<header>
						<div data-find="identity">
							<h3><${HouseName} /></h3>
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
						<${HouseVersion} checkout=${checkoutCheck} onChanges=${(_e) => setOpen('changes')} />
					</header>
					<ul class="rows">
						<${Show} when=${house}>
							<li data-find="log">
								<button type="button" class="row" onClick=${(_e) => houseControls.openLog()}>
									Open house log <${Icon} name="next" />
								</button>
							</li>
						<//>
						<li data-find="welcome">
							<button type="button" class="row" onClick=${(_e) => location.assign('/welcome')}>
								Welcome page <${Icon} name="next" />
							</button>
						</li>
						<${Show} when=${() => joinHouse}>
							<li data-find="join">
								<button type="button" class="row" onClick=${(_e) => joinHouse()}>
									Join another house <${Icon} name="next" />
								</button>
							</li>
						<//>
					</ul>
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
			group: 'House',
			label: 'Sharing',
			also: 'share invite guest people device',
			find: () => [
				{
					id: 'person-owner',
					label: 'Open on another device',
					text: 'owner you device link phone',
				},
				...(!isOwner() ? [{ id: 'person-me', label: 'You', text: 'device link phone' }] : []),
				{ id: 'invite', label: 'Invite someone', text: 'copy link guest people' },
				...otherInvites().map(({ name }) => ({
					id: `person-${name}`,
					label: name,
					text: 'invited link remove',
				})),
			],
			page: () => html`<${Sharing} />`,
		},
		{
			id: 'runners',
			group: 'House',
			label: 'Runners',
			also: 'machines connect runner key',
			find: () => [
				{ id: 'add-runner', label: 'Add a runner', text: 'key command machine lend connect' },
				...runners.map((runner) => ({
					id: `runner-${runner.name}`,
					label: runner.name,
					text: 'runner revoke version outdated',
				})),
			],
			page: () =>
				html`<${Runners}
					onSharing=${(_event) => setOpen('sharing')}
					onLogIn=${(name) => {
						setLogIn({ runner: name, chosen: null })
						setOpen('log-in')
					}}
				/>`,
		},
		{
			id: 'scheduled',
			group: 'House',
			label: 'Scheduled tasks',
			module: 'schedule',
			also: 'tasks timers later every',
			find: () => [{ id: 'scheduled', label: 'Scheduled tasks', text: 'tasks later every daily' }],
			actions: () => html`<${NewTaskButton} onForm=${(form) => showTaskForm(form)} />`,
			page: () =>
				html`<${ScheduledTasks}
					onForm=${(form) => showTaskForm(form)}
					onLeave=${(_event) => panel.hidePopover()}
				/>`,
		},
		{
			id: 'task',
			parent: 'scheduled',
			inner: true,
			get label() {
				return taskForm()?.task ? 'Edit task' : 'New task'
			},
			page: () =>
				html`<${Show} when=${taskForm} keyed
					>${(form) =>
						html`<${TaskForm}
							form=${form}
							onDone=${(_event) => openSection('scheduled', true)}
							onOpen=${(_event) => panel.hidePopover()}
						/>`}<//
				>`,
		},
		// A runner's login, a page deeper than Runners: its providers, then the one picked
		{
			id: 'log-in',
			parent: 'runners',
			inner: true,
			get label() {
				return `Log ${logIn().runner} in`
			},
			page: () =>
				html`<${Providers}
					runner=${logIn().runner}
					onChoose=${(chosen) => {
						setLogIn((was) => ({ ...was, chosen }))
						setOpen('log-in-flow')
					}}
				/>`,
		},
		{
			id: 'log-in-flow',
			parent: 'log-in',
			inner: true,
			get label() {
				return logIn().chosen?.name ?? ''
			},
			page: () =>
				html`<div class="log-in-flow-page">
					<${Flow}
						runner=${logIn().runner}
						chosen=${logIn().chosen}
						onDone=${(_e) => setOpen('runners')}
					/>
				</div>`,
		},
		{
			id: 'shared-instructions',
			group: 'House',
			label: 'Shared instructions',
			also: 'prompt agents',
			find: () => [
				{
					id: 'shared-instructions',
					label: 'Shared instructions',
					text: 'every agent bot reads voice prompt',
				},
			],
			page: rowsPage(
				() => html`
					${settingRow(
						'shared-instructions',
						'Arbe’s default',
						'',
						html`<${Switch}
								on=${() => setting('sharedInstructions', 'useDefault')}
								title="Use Arbe’s default instructions"
								disabled=${() => !editable()}
								onToggle=${(on) => setDraftField('sharedInstructions', 'useDefault', on)}
							/>
							<textarea
								aria-label="Arbe’s default instructions"
								readonly
								value=${() => server().settings?.sharedInstructions?.default ?? ''}
							></textarea>`,
					)}
					${settingRow(
						'house-instructions',
						'Your house’s instructions',
						'',
						html`<textarea
							aria-label="Your house’s instructions"
							disabled=${() => !editable()}
							value=${() => setting('sharedInstructions', 'own')}
							onInput=${(event) =>
								setDraftField('sharedInstructions', 'own', event.currentTarget.value)}
						></textarea>`,
					)}
				`,
			),
		},
		{
			id: 'memory',
			unlisted: true,
			label: 'Memory',
			module: 'memory',
			also: 'compaction context',
			find: moduleFinds('memory', 'Memory', () => [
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
			]),
			page: rowsPage(
				() => html`
					${moduleRow('memory', 'Memory', MODULE_ABOUT.memory)}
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
							onValue: (thousands) => setDraftField('memory', 'compactAt', thousands * 1000),
						})}
					<//>
				`,
			),
		},
		{
			id: 'memory-model',
			label: 'Memory’s model',
			also: 'writer model',
			parent: 'memory',
			page: modelPickerPage('memory'),
		},
		{
			id: 'director',
			unlisted: true,
			label: 'Director',
			module: 'director',
			also: 'group replies jev',
			find: moduleFinds('director', 'Director', () => [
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
			]),
			page: rowsPage(
				() => html`
					${moduleRow('director', 'Director', MODULE_ABOUT.director)}
					<${Show} when=${() => moduleOn('director')}>
						${settingRow(
							'director-jev',
							'Jev',
							jevNote,
							html`<${Switch}
								on=${jevOn}
								title=${() => `Jev: ${jevOn() ? 'on' : 'off'}`}
								disabled=${() => !editable() || picksOff() || !typesafe()}
								onToggle=${(_on) => setDraftField('director', 'jev', !jevOn())}
							/>`,
						)}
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
				`,
			),
		},
		{
			id: 'director-model',
			label: 'The director’s model',
			also: 'reply picker model',
			parent: 'director',
			page: modelPickerPage('director'),
		},
		{
			id: 'matrix',
			unlisted: true,
			label: 'Matrix',
			module: 'matrix',
			also: 'rooms bridge sign in',
			find: moduleFinds('matrix', 'Matrix', () => [
				{ id: 'matrix-user', label: 'Bot account', text: 'matrix bot user account' },
				...(matrixPasswordShown()
					? [{ id: 'matrix-password', label: 'Password', text: 'matrix password token sign in' }]
					: []),
				{ id: 'matrix-users', label: 'Who may ask', text: 'matrix allowed users invite' },
				{ id: 'matrix-bot', label: 'A mention asks', text: 'matrix default bot answers a mention' },
				{ id: 'matrix-rooms', label: 'Rooms', text: 'matrix rooms joined invite' },
			]),
			page: matrixPage,
		},
		{
			id: 'sentry',
			unlisted: true,
			label: 'Sentry',
			module: 'sentry',
			also: 'errors crashes dsn',
			find: moduleFinds('sentry', 'Sentry', () => [
				{ id: 'sentry-dsn', label: 'DSN', text: 'sentry dsn client key keys errors crash reports' },
			]),
			page: sentryPage,
		},
		{
			id: 'thread-view',
			group: 'This browser',
			label: 'Thread view',
			also: 'transcript display',
			find: viewFinds,
			page: () => html`<${ThreadView} />`,
		},
		{
			id: 'keys',
			group: 'This browser',
			label: 'Keybindings',
			// A touch screen with no mouse or trackpad has no keyboard to bind, as a rule
			hidden: !matchMedia('(any-pointer: fine)').matches,
			also: 'keyboard shortcuts keys hotkeys',
			find: keyFinds,
			page: () => html`<${Keybindings} />`,
		},
		{
			id: 'modules',
			unlisted: true,
			label: 'Modules',
			also: 'enable disable extensions',
			find: () =>
				listedModules().map((module) => ({
					id: `module-${module.name}`,
					label: moduleLabel(module.name),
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
											${() => moduleLabel(module.name)}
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
			unlisted: true,
			label: 'Usage',
			also: 'tokens cost spend limits',
			module: 'usage',
			find: () => [
				{ id: 'usage', label: 'Open usage', text: 'tokens cost spend subscription limits' },
			],
			page: rowsPage(
				() => html`
					${settingRow(
						'limits',
						'Share subscription limits',
						'Everyone in this house, including guests and agents, can see the remaining allowance and reset times on participating runners.',
						html`<${Switch}
							on=${() => setting('usage', 'limits')}
							title="Share subscription limits"
							disabled=${() => !editable()}
							onToggle=${(value) => setDraftField('usage', 'limits', value)}
						/>`,
					)}
					${settingRow(
						'usage',
						'Open usage',
						'Tokens and cost at list price, by day, thread and model.',
						html`<button
							type="button"
							class="small"
							onClick=${(_event) => {
								panel.hidePopover()
								openUsage()
							}}
						>
							Open usage
						</button>`,
					)}
				`,
			),
		},
		{
			id: 'changes',
			label: 'What changed',
			also: 'changelog version update news',
			parent: 'house',
			page: () => html`<${WhatChanged} checkout=${checkoutCheck} />`,
		},
		{
			id: 'feedback',
			label: 'Send feedback',
			also: 'bug report idea',
			foot: true,
			find: () => [{ id: 'feedback', label: 'Send feedback', text: 'bug idea report' }],
			page: () => html`<${Feedback} />`,
		},
	]
	/** Every module, on or off, in the list itself; those with settings of their own lead on to them */
	const ownPage = (name) =>
		['memory', 'director', 'usage', 'matrix', 'sentry'].includes(name) &&
		shownSettingsSections().some((section) => section.id === name)
	const moduleList = () => html`
		<h2>Modules</h2>
		<${Show} when=${() => overridden('MODULES')}>
			<p class="mute">${lockNote('MODULES')}</p>
		<//>
		<ul class="rows modules">
			<${For} each=${listedModules}
				>${(module) => html`
					<li data-find=${() => `module-${module.name}`}>
						<${Show}
							when=${() => ownPage(module.name)}
							fallback=${html`<span class="row">${() => moduleLabel(module.name)}</span>`}
						>
							<button
								type="button"
								class="row"
								aria-current=${() => (open() === module.name ? 'page' : undefined)}
								onClick=${(_event) => openSection(module.name)}
							>
								${() => moduleLabel(module.name)}
								<${Icon} name="next" />
							</button>
						<//>
						${moduleSwitch(module.name)}
					</li>
				`}<//
			>
		</ul>
	`
	onSettled(() => {
		setSettingsSections(sections)
		return () => void setSettingsSections([])
	})
	return html`
		<${Sheet}
			class="settings"
			button=${() =>
				html`<button
					class="ghost small settings-gear"
					type="button"
					aria-label="Settings"
					title="Settings"
				>
					<${Icon} name="settings" />
				</button>`}
			ref=${(el) => (panel = el)}
			onToggle=${(event) => {
				setSettingsOpen(event.newState === 'open')
				if (event.newState === 'open') {
					loadInvites()
				} else {
					opened = ''
					setOpen('')
					forgetLinks()
				}
			}}
		>
			<${Sections}
				title="Settings"
				sections=${shownSettingsSections}
				start="house"
				open=${open}
				onOpen=${(id, back) => openSection(id, back)}
				after=${moduleList()}
				onClose=${(_event) => panel.hidePopover()}
				sheet=${true}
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
						data-fuzz-skip=${() => (pending().restarts ? '' : undefined)}
						disabled=${() => !editable()}
						aria-busy=${() => !editable()}
						onClick=${(_event) => save()}
					>
						<${Busy} state=${() => (restarting() ? 'busy' : save.state())}
							>${() => (pending().restarts ? 'Save and restart' : 'Save')}<//
						>
					</button>
				</footer>
			<//>
		<//>
	`
}

/** A model set for side work, as the server's configuredModel reads it: one with no `@` is a model, its runner left blank */
const modelTo = (text) => agentTo(text.includes('@') ? text : `${text}@`)

const modelLabel = (text) => {
	const to = modelTo(text)
	const label = shownTo(to)
	return to.runner ? label : label.slice(0, -1)
}

/** Changes not saved yet, kept if the settings close before saving: module switches, then each section's fields */
const [draft, setDraft] = createStore({
	modules: {},
	usage: {},
	memory: {},
	director: {},
	matrix: {},
	sentry: {},
	sharedInstructions: {},
})
const setDraftField = (section, field, value) =>
	setDraft((store) => void (store[section][field] = value))
const EDITABLE_SECTIONS = ['usage', 'memory', 'director', 'matrix', 'sentry', 'sharedInstructions']
const discard = () =>
	setDraft((store) => {
		store.modules = {}
		for (const section of EDITABLE_SECTIONS) store[section] = {}
	})
const DEFAULTS = {
	usage: { limits: false },
	memory: { model: '', compactAt: 100000 },
	director: {},
	matrix: { user: '', password: '', users: '', bot: 'Arbe', homeserver: '' },
	sentry: { dsn: '' },
	sharedInstructions: { useDefault: true, own: '' },
}
const running = (section, field) =>
	server().settings?.[section]?.[field] ?? DEFAULTS[section][field]
const setting = (section, field) => draft[section][field] ?? running(section, field)

const pendingSettings = () => {
	const settings = {}
	const modules = Object.entries(draft.modules).filter(
		([name, on]) => on !== server().modules.includes(name),
	)
	if (modules.length) settings.modules = Object.fromEntries(modules)
	let count = modules.length
	for (const section of EDITABLE_SECTIONS) {
		const fields = Object.entries(draft[section]).filter(
			([field, value]) => value !== running(section, field),
		)
		if (!fields.length) continue
		settings[section] = Object.fromEntries(fields)
		count += fields.length
	}
	const live = server().settings?.live ?? []
	return {
		settings,
		count,
		restarts: Object.keys(settings).some((section) => !live.includes(section)),
	}
}

export function RunnersButton() {
	const online = () => runners.filter((runner) => runner.online).length
	return html`<button
		class="ghost small"
		type="button"
		aria-label=${() => `Runners, ${online()} online`}
		title=${() => `${online()} runner${online() === 1 ? '' : 's'} online`}
		onClick=${(_event) => openSettings('runners')}
	>
		<${Icon} name="computer" />
		<small aria-hidden="true">${online}</small>
	</button>`
}
