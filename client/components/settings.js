import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, createStore, For, onSettled, Show } from 'solid-js'
import { api, restarting, saveSettings } from '../feed.js'
import { bots, runners, threadOf } from '../lists.js'
import { followThread, hrefOf, openInsights } from '../router.js'
import { isOwner, server } from '../server.js'
import { forgetLinks, houseAddress, loadInvites, otherInvites, People } from './people.js'
import { ModelPicker } from './model-picker.js'
import { ModelsSettings } from './models-settings.js'
import { Sections } from './sections.js'
import { formatAgent, shownTo } from '../agent.js'
import { agentTo } from '../to.js'
import { busy, Busy } from '../busy.js'
import { report } from './notice.js'
import { Sheet } from './popover.js'
import { Dot, Switch } from './dot.js'
import { Icon } from './icons.js'
import { checkCheckout, HouseVersion, houseRestartShown, WhatChanged } from './version.js'
import { Feedback } from './feedback.js'
import { RunnerPage, Runners } from './runner.js'
import { Flow, providerLogo, Providers } from './login.js'
import { NewTaskButton, ScheduledTasks, setTaskForm, TaskForm, taskForm } from './schedule.js'
import { Appearance, appearanceFinds } from './appearance.js'
import { keyFinds, keyHint, Keybindings, onKey } from '../keys.js'
import { house, houseControls, joinHouse } from '../desktop.js'
import { EditInPlace } from './edit-in-place.js'
import { copyText } from '../copy-text.js'
import { AppOffer, appOffered, HomeScreenOffer, homeScreenOffered, screenName } from './get-app.js'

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

function HouseName() {
	return html`<${EditInPlace}
		class="bare"
		aria-label="Name"
		title="Rename this house"
		value=${() => server().house}
		onSave=${renameHouse}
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
	const [fromModules, setFromModules] = createSignal('')
	const openModule = (name) => {
		const id = ownPage(name)?.id
		if (!id) return
		setFromModules(id)
		setOpen(id)
	}
	const [settingsOpen, setSettingsOpen] = createSignal(false)
	onSettled(() =>
		onKey('settings', () => {
			if (!panel.matches(':popover-open')) openSettings()
		}),
	)
	const [openedOnce, setOpenedOnce] = createSignal(false)
	createEffect(
		() => settingsOpen() && server().checkout,
		(check) => {
			if (check) void checkCheckout()
		},
	)
	/** The page a shortcut opened Settings on, whose back closes Settings, to where it was opened from */
	let opened = ''
	openPage = (page) => {
		opened = page
		setFromModules('')
		setOpen(page)
		if (!panel.matches(':popover-open')) panel.showPopover()
	}
	/** Back from that page closes; picking another listed page makes the list the way back again */
	const openSection = (id, back = false) => {
		if (opened && (!id || (back && open() === opened))) return panel.hidePopover()
		if (!back) {
			setFromModules('')
			if (id && id !== opened && !sections.find((section) => section.id === id)?.parent) opened = ''
		}
		setOpen(id)
	}
	const showTaskForm = (form) => {
		setTaskForm(form)
		setOpen('task')
	}
	const [runnerName, setRunnerName] = createSignal('')
	const [provider, setProvider] = createSignal(null)
	const showRunner = (name) => {
		setRunnerName(name)
		setOpen('runner')
	}
	/** A module's name in words: its settings page's label where it has one, else its own name in sentence case */
	const moduleLabel = (name) =>
		sections.find((section) => section.id === name && section.module === name)?.label ??
		{ html: 'HTML' }[name] ??
		name[0].toUpperCase() + name.slice(1).replaceAll('-', ' ')
	const listedModules = () => [...server().modules, ...(server().off ?? [])]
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
	const moduleGroups = {
		Threads: {
			'auto-title': 'Names a new thread after the first answer unless you’ve named it yourself.',
			'thread-status': 'See what a thread is doing or what it last answered without opening it.',
			search: 'Find messages across all threads, including archived ones.',
			notes: 'Keep a shared scratchpad with your agent in each thread.',
			inbox: 'Collects questions that need your answer in one place.',
			'inbox-bot': 'Adds a Hands off bot to Inbox to follow up on loose ends across threads.',
		},
		'Bots and agents': {
			bots: 'Give an agent a name and a home thread, then invite it anywhere with @.',
			director: 'Picks who answers a group message when you don’t name anyone.',
			send: 'Lets agents ask other threads for help and get the answers back.',
			context: 'Gives agents the instructions and skills in their working folder.',
			memory: 'Lets agents read summaries of earlier messages and look up the originals.',
			dreams: 'Bots review conversations at night and remember what they learned.',
			'web-search': 'Lets agents look things up on the web.',
		},
		'Scheduled tasks': {
			schedule: 'Lets agents come back later or repeat work on a schedule.',
			script: 'Runs a script first to decide whether a task needs to wake an agent.',
			hooks: 'Starts a task when another service sends an event, like a push to GitHub.',
		},
		'In messages': {
			canvas: 'Draw with agents and other people on a shared canvas in each thread.',
			html: 'Shows interactive pages and widgets right in the conversation.',
			mermaid: 'Turns Mermaid code in messages into diagrams.',
		},
		'Working with code': {
			checkouts:
				'Lets each thread edit its own copy of a repository without disturbing other threads.',
			'pi-sessions': 'Continue a thread in pi or start a thread from a pi session.',
			'terminal-status': 'See what agents are doing in your runner’s terminal.',
		},
		House: {
			insights:
				'See what agents did, how long they took and what they cost. Agents can query every thread with SQL.',
			matrix: 'Ask your bots questions from a Matrix room.',
			sentry: 'Sends errors and performance data from this house to your Sentry project.',
			feedback: 'Send a bug report or an idea to the arbe team from Settings.',
		},
	}
	const MODULE_ABOUT = Object.assign({}, ...Object.values(moduleGroups))
	const moduleAbout = (name) => MODULE_ABOUT[name] ?? server().about?.[name]
	const moduleText = (name) =>
		html`<span>${moduleLabel(name)}<small>${() => moduleAbout(name)}</small></span>`
	const moduleFinds = (name, label, rows) => () => [
		{ id: name, label, text: MODULE_ABOUT[name] },
		...(moduleOn(name) ? rows() : []),
	]
	const address = () => houseAddress() || location.origin
	const copyAddress = busy(() => copyText(address()), { instant: true })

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
			group: 'This house',
			label: 'General',
			also: 'house name server address version',
			find: () => [
				{ id: 'identity', label: server().house, text: 'house name rename server' },
				{ id: 'address', label: 'Address', text: 'house copy link url server' },
				{ id: 'version', label: 'Version', text: 'house update about arbe app desktop' },
				{ id: 'changes', label: 'Changes', text: 'house what changed changelog news' },
				...(houseRestartShown() ? [{ id: 'restart', label: 'Restart', text: 'house server' }] : []),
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
				{ id: 'welcome', label: 'Read more about arbe', text: 'house welcome story walkthrough' },
			],
			page: () =>
				html`<div class="house-page">
					<header>
						<div data-find="identity">
							<${HouseName} />
							<${Show} when=${() => joinHouse}>
								<button type="button" class="small" data-find="join" onClick=${(_e) => joinHouse()}>
									Join another house
								</button>
							<//>
						</div>
						<div class="house-address" data-find="address">
							<span class="selectable">${address}</span>
							<button
								type="button"
								class="ghost small"
								aria-label="Copy address"
								onClick=${(_e) => copyAddress()}
							>
								<${Busy} state=${copyAddress.state}>Copy<//>
							</button>
						</div>
					</header>
					<footer>
						<${HouseVersion} onChanges=${(_e) => setOpen('changes')} />
						<div>
							<a data-find="welcome" href="https://arbe.house" target="_blank" rel="noopener"
								>Read more about arbe</a
							>
							<${Show} when=${house}>
								<button
									type="button"
									data-find="log"
									class="ghost small"
									onClick=${(_e) => houseControls.openLog()}
								>
									Open house log
								</button>
							<//>
						</div>
						<${Show} when=${commandPath}>
							<details>
								<summary>arbe command</summary>
								Installed at <code>${commandPath}</code>. If <code>command -v arbe</code> finds
								nothing in your terminal, run <code>${commandPathHint}</code>.
							</details>
						<//>
					</footer>
				</div>`,
		},
		{
			id: 'people',
			group: 'This house',
			label: 'People',
			also: 'share sharing invite guest device',
			find: () => [
				{
					id: 'person-owner',
					label: 'Open on another device',
					text: 'owner you device link phone',
				},
				...(!isOwner() ? [{ id: 'person-me', label: 'You', text: 'device link phone' }] : []),
				{ id: 'invite', label: 'Invite someone', text: 'copy link guest sharing' },
				...otherInvites().map(({ name }) => ({
					id: `person-${name}`,
					label: name,
					text: 'invited link remove',
				})),
			],
			page: () => html`<${People} />`,
		},
		{
			id: 'runners',
			group: 'This house',
			label: 'Runners',
			also: 'machines connect runner key',
			find: () => [
				{ id: 'add-runner', label: 'Add a runner', text: 'key command machine lend connect' },
				...runners.map((runner) => ({
					id: `runner-${runner.name}`,
					label: runner.name,
					text: 'runner rename revoke access version outdated login log in model providers folder',
				})),
			],
			page: () => html`<${Runners} onOpen=${showRunner} />`,
		},
		{
			id: 'runner',
			parent: 'runners',
			inner: true,
			get label() {
				return runnerName()
			},
			page: () =>
				html`<${RunnerPage}
					name=${runnerName}
					onRename=${(from, name) => {
						if (runnerName() === from) setRunnerName(name)
					}}
					onRevoke=${(name) => {
						if (open() === 'runner' && runnerName() === name) setOpen('runners')
					}}
					onLogIn=${(_event) => setOpen('log-in')}
				/>`,
		},
		{
			id: 'models',
			group: 'This house',
			label: 'Models',
			also: 'model rules provider reserve limits anyone people nobody',
			find: () => [
				{
					id: 'model-rules',
					label: 'Model rules',
					text: 'model provider anyone people only nobody',
				},
				{
					id: 'model-reserve',
					label: 'Reserve',
					text: 'subscription reserve agents stop percent used',
				},
			],
			page: () =>
				html`<${ModelsSettings}
					rules=${() => setting('models', 'rules')}
					reserve=${() => setting('models', 'reserve')}
					editable=${editable}
					onRules=${(next) => setDraftField('models', 'rules', next)}
					onReserve=${(next) => setDraftField('models', 'reserve', next)}
					onOpenInsights=${(_e) => openSection('insights')}
				/>`,
		},
		{
			id: 'scheduled',
			group: 'This house',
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
		{
			id: 'log-in',
			parent: 'runner',
			inner: true,
			label: 'Log in to a provider',
			page: () =>
				html`<${Providers}
					runner=${runnerName}
					onChoose=${(chosen) => {
						setProvider(chosen)
						setOpen('log-in-flow')
					}}
				/>`,
		},
		{
			id: 'log-in-flow',
			parent: 'log-in',
			inner: true,
			get label() {
				return `Connect ${provider()?.name}`
			},
			actions: () => providerLogo(provider()?.id),
			page: () =>
				html`<${Flow}
					runner=${runnerName()}
					chosen=${provider()}
					onDone=${(_e) => setOpen('runner')}
				/>`,
		},
		{
			id: 'shared-instructions',
			group: 'This house',
			label: 'Agent instructions',
			also: 'prompt agents shared instructions',
			find: () => [
				{
					id: 'shared-instructions',
					label: 'Agent instructions',
					text: 'shared instructions every agent bot reads voice prompt',
				},
			],
			page: rowsPage(
				() => html`
					${settingRow(
						'shared-instructions',
						'Use Arbe’s default',
						'',
						html`<${Switch}
								on=${() => setting('sharedInstructions', 'useDefault')}
								title="Use Arbe’s default instructions"
								disabled=${() => !editable()}
								onToggle=${(on) => setDraftField('sharedInstructions', 'useDefault', on)}
							/>
							<details>
								<summary>Read it</summary>
								<pre>${() => server().settings?.sharedInstructions?.default ?? ''}</pre>
							</details>`,
					)}
					${settingRow(
						'house-instructions',
						'Add your own',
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
			id: 'shared-bot-instructions',
			group: 'This house',
			label: 'Bot instructions',
			module: 'bots',
			also: 'prompt bots shared instructions',
			find: () => [
				{
					id: 'shared-bot-instructions',
					label: 'Bot instructions',
					text: 'shared bot instructions every bot reads lead spine prompt',
				},
			],
			page: rowsPage(
				() => html`
					${settingRow(
						'shared-bot-instructions',
						'Use Arbe’s default',
						'',
						html`<${Switch}
								on=${() => setting('sharedBotInstructions', 'useDefault')}
								title="Use Arbe’s default bot instructions"
								disabled=${() => !editable()}
								onToggle=${(on) => setDraftField('sharedBotInstructions', 'useDefault', on)}
							/>
							<details>
								<summary>Read it</summary>
								<pre>${() => server().settings?.sharedBotInstructions?.default ?? ''}</pre>
							</details>`,
					)}
					${settingRow(
						'house-bot-instructions',
						'Add your own',
						'',
						html`<textarea
							aria-label="Your house’s bot instructions"
							disabled=${() => !editable()}
							value=${() => setting('sharedBotInstructions', 'own')}
							onInput=${(event) =>
								setDraftField('sharedBotInstructions', 'own', event.currentTarget.value)}
						></textarea>`,
					)}
				`,
			),
		},
		{
			id: 'memory',
			group: 'Modules',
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
			group: 'Modules',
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
				{
					id: 'director-botReplyLimit',
					label: 'Bot reply limit',
					text: 'director bots replies answers',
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
						${directorRow('botReplyLimit', 'Bot reply limit', 'How many times bots can answer each other before waiting for a person.', 'replies', 1)}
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
			group: 'Modules',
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
			group: 'Modules',
			label: 'Sentry',
			module: 'sentry',
			also: 'errors crashes dsn',
			find: moduleFinds('sentry', 'Sentry', () => [
				{ id: 'sentry-dsn', label: 'DSN', text: 'sentry dsn client key keys errors crash reports' },
			]),
			page: sentryPage,
		},
		{
			id: 'insights',
			group: 'Modules',
			label: 'Insights',
			also: 'usage runs failures tokens cost spend limits',
			module: 'insights',
			find: () => [
				{
					id: 'insights',
					label: 'Open insights',
					text: 'usage runs failures tokens cost spend subscription limits',
				},
			],
			page: rowsPage(
				() => html`
					${settingRow(
						'limits',
						'Share subscription limits',
						'Everyone here, including guests and agents, can see limits and reset times on your local runners. Other runners opt in separately.',
						html`<${Switch}
							on=${() => setting('insights', 'limits')}
							title="Share subscription limits"
							disabled=${() => !editable()}
							onToggle=${(value) => setDraftField('insights', 'limits', value)}
						/>`,
					)}
					${settingRow(
						'insights',
						'Open insights',
						'Explore runs, questions and spending across the house.',
						html`<button
							type="button"
							class="small"
							onClick=${(_event) => {
								panel.hidePopover()
								openInsights()
							}}
						>
							Open insights
						</button>`,
					)}
				`,
			),
		},
		{
			id: 'modules',
			group: 'Modules',
			label: 'Manage modules',
			also: 'enable disable extensions',
			find: () => [
				{ label: 'Manage modules', text: 'enable disable extensions' },
				...listedModules().map((module) => ({
					id: `module-${module}`,
					label: moduleLabel(module),
					text: [MODULE_ABOUT[module], server().about?.[module]].join(' '),
				})),
			],
			page: () => html`
				<${Show} when=${() => overridden('MODULES')}>
					<p class="mute">${lockNote('MODULES')}</p>
				<//>
				<${For} each=${groupedModules}
					>${(group) =>
						html`<h3>${group.label}</h3>
							<ul class="rows modules">
								<${For} each=${() => group.names}>
									${(module) =>
										html`<li data-find=${`module-${module}`}>
											<${Show}
												when=${() => ownPage(module)}
												fallback=${html`<span class="row">${moduleText(module)}</span>`}
											>
												<button type="button" class="row" onClick=${(_e) => openModule(module)}>
													${moduleText(module)}<${Icon} name="next" />
												</button>
											<//>
											${moduleSwitch(module)}
										</li>`}
								<//>
							</ul>`}<//
				>
			`,
		},
		{
			id: 'appearance',
			group: 'This browser',
			label: 'Appearance',
			also: 'thread view transcript display theme light dark floating panels',
			find: appearanceFinds,
			page: () => html`<${Appearance} />`,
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
			id: 'app',
			group: 'This browser',
			label: 'Download desktop app',
			hidden: !appOffered,
			also: 'desktop app install download',
			page: () => html`<${AppOffer} />`,
		},
		{
			id: 'home-screen',
			group: 'This browser',
			label: `Add to ${screenName}`,
			hidden: !homeScreenOffered,
			also: 'install phone tablet home screen app',
			page: () => html`<${HomeScreenOffer} />`,
		},
		{
			id: 'changes',
			label: 'What changed',
			also: 'changelog version update news',
			parent: 'house',
			page: () => html`<${WhatChanged} />`,
		},
		{
			id: 'feedback',
			module: 'feedback',
			label: 'Send feedback',
			icon: 'feedback',
			also: 'bug report idea',
			foot: true,
			find: () => [{ id: 'feedback', label: 'Send feedback', text: 'bug idea report' }],
			page: () => html`<${Feedback} />`,
		},
	]
	const groupedModules = createMemo(() => {
		const remaining = new Set(listedModules())
		const groups = Object.entries(moduleGroups).map(([label, descriptions]) => ({
			label,
			names: Object.keys(descriptions).filter((name) => remaining.delete(name)),
		}))
		if (remaining.size) groups.push({ label: 'Other', names: [...remaining] })
		for (const group of groups)
			group.names.sort((left, right) => moduleLabel(left).localeCompare(moduleLabel(right)))
		return groups.filter((group) => group.names.length)
	})
	const ownPage = (name) =>
		shownSettingsSections().find(
			(section) => section.group === 'Modules' && section.module === name,
		)
	onSettled(() => {
		setSettingsSections(sections)
		return () => void setSettingsSections([])
	})
	return html`
		<${Sheet}
			class="settings"
			button=${() =>
				html`<button
					class="ghost round settings-gear"
					type="button"
					aria-label="Settings"
					title=${() => `Settings ${keyHint('settings')}`}
				>
					<${Icon} name="settings" />
				</button>`}
			ref=${(el) => {
				panel = el
				panel.addEventListener('beforetoggle', () => setOpenedOnce(true), { once: true })
			}}
			onToggle=${(event) => {
				setSettingsOpen(event.newState === 'open')
				if (event.newState === 'open') {
					const list = panel.querySelector('.panes > section:first-child > div')
					list?.scrollTo(0, 0)
					list?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
					loadInvites()
				} else {
					opened = ''
					setFromModules('')
					setOpen('')
					forgetLinks()
				}
			}}
		>
			<${Show} when=${openedOnce}>
				<${Sections}
					title="Settings"
					sections=${shownSettingsSections}
					start="house"
					backTo=${() => (fromModules() && fromModules() === open() ? 'modules' : undefined)}
					open=${open}
					onOpen=${(id, back) => openSection(id, back)}
					onClose=${(_event) => panel.hidePopover()}
					sheet=${true}
				/>
			<//>
			<${Show} when=${() => changes()}>
				<footer role="status">
					<span
						>${() =>
							restarting() === 'stopped'
								? 'The server stopped: start it again with arbe server run.'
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

/** Each section Settings can edit, with each field's value while the server has none: a new section goes here alone */
const DEFAULTS = {
	insights: { limits: false },
	memory: { model: '', compactAt: 100000 },
	director: {},
	models: { rules: {}, reserve: {} },
	matrix: { user: '', password: '', users: '', bot: 'Arbe', homeserver: '' },
	sentry: { dsn: '' },
	sharedInstructions: { useDefault: true, own: '' },
	sharedBotInstructions: { useDefault: true, own: '' },
}
const EDITABLE_SECTIONS = Object.keys(DEFAULTS)
/** Module switches, then each section's fields, none changed yet */
const nothingChanged = () =>
	/** @type {Record<'modules' | keyof typeof DEFAULTS, Record<string, any>>} */ (
		Object.fromEntries(['modules', ...EDITABLE_SECTIONS].map((section) => [section, {}]))
	)
/** Changes not saved yet, kept if the settings close before saving */
const [draft, setDraft] = createStore(nothingChanged())
const setDraftField = (section, field, value) =>
	setDraft((store) => void (store[section][field] = value))
const discard = () => setDraft((store) => void Object.assign(store, nothingChanged()))
const running = (section, field) =>
	server().settings?.[section]?.[field] ?? DEFAULTS[section][field]
const setting = (section, field) => draft[section][field] ?? running(section, field)

const sameSetting = (left, right) =>
	left === right ||
	(Boolean(left) &&
		Boolean(right) &&
		typeof left === 'object' &&
		typeof right === 'object' &&
		JSON.stringify(left) === JSON.stringify(right))

const pendingSettings = () => {
	const settings = {}
	const modules = Object.entries(draft.modules).filter(
		([name, on]) => on !== server().modules.includes(name),
	)
	if (modules.length) settings.modules = Object.fromEntries(modules)
	let count = modules.length
	for (const section of EDITABLE_SECTIONS) {
		const fields = Object.entries(draft[section]).filter(
			([field, value]) => !sameSetting(value, running(section, field)),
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
