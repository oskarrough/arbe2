import html from '@solidjs/html'
import {
	createEffect,
	createMemo,
	createSignal,
	For,
	Loading,
	onSettled,
	Show,
	snapshot,
} from 'solid-js'
import { api, write } from './feed.js'
import { colorOf, hueOf, hues, paint } from './hues.js'
import { bots, familyOf, runners, saveBot, threadOf, threadRows } from './lists.js'
import { current, followThread, forgetBot, hrefOf, openThread, page } from './router.js'
import { formatAgent, liveOf } from './agent.js'
import { agent, openPicker } from './composer.js'
import { withMenu } from './menu.js'
import { Dot, Switch } from './dot.js'
import { report } from './notice.js'
import { EditInPlace } from './edit-in-place.js'
import { Sure } from './sure.js'
import { Busy, busy } from './busy.js'
import { threadMenu } from './thread-list.js'
import { cards, HoverCard } from './hover-card.js'
import { agoNow } from './time.js'
import { openSettings } from './settings.js'

const botFamily = (bot) => new Set(familyOf(bot.home).map((member) => member.id))

/** Its own threads without the home, and the unarchived threads it's a member of elsewhere, not those it answered once as a visitor */
export function botThreads(bot) {
	const family = botFamily(bot)
	const own = [...family].filter((id) => id !== bot.home).sort((a, b) => b - a)
	const elsewhere = threadRows()
		.open.filter(
			(row) =>
				row.id !== bot.home &&
				!family.has(row.id) &&
				row.agents.some((agent) => agent.name === bot.name && !agent.visiting),
		)
		.map((row) => row.id)
	return { own: own.map(threadOf).filter(Boolean), elsewhere: elsewhere.map(threadOf) }
}

export function BotItem(props) {
	return html`
		<li>
			<a
				class="row"
				href=${() => hrefOf(props.bot.home)}
				aria-current=${() =>
					page().kind === 'threads' && props.bot.home === current() ? 'page' : undefined}
				title=${() => (cards ? undefined : props.bot.instructions.split('\n')[0])}
				onClick=${(event) => followThread(event, props.bot.home)}
				ref=${withMenu(() => threadMenu(props.bot.home))}
			>
				<${Dot} state=${() => props.bot.status} />
				<span style=${() => colorOf(props.bot.name)}>${() => props.bot.name}</span>
				<${Show} when=${() => props.bot.working}>
					<small title="Threads working">${() => props.bot.working}</small>
				<//>
			</a>
			<${HoverCard} content=${() => html`<${BotCard} bot=${() => props.bot} />`} />
		</li>
	`
}

export function BotSettings(props) {
	let instructionsField
	const [instructions, setInstructions] = createSignal('')
	createEffect(
		() => props.bot.instructions,
		(instructions) => {
			if (document.activeElement !== instructionsField) setInstructions(instructions)
		},
	)
	/** A new name keeps everything else; the old one stays in messages already written */
	const rename = async (next) => {
		if (bots.some((bot) => bot.name === next)) throw new Error(`${next} is another bot`)
		await saveBot(props.bot.name, { rename: next })
	}
	const holder = (hue) =>
		bots.find((bot) => bot.name !== props.bot.name && hueOf(bot.name) === hue)?.name
	const setColor = (color) => saveBot(props.bot.name, { color }).catch(report)
	return html`
		<div class="bot">
			<h3>Name</h3>
			<${EditInPlace}
				class="bot-name"
				aria-label="Bot name"
				autocomplete="off"
				autocapitalize="none"
				spellcheck="false"
				value=${() => props.bot.name}
				onSave=${rename}
			/>
			<h3>Instructions</h3>
			<textarea
				class="instructions"
				ref=${(el) => {
					instructionsField = el
				}}
				rows="8"
				aria-label="Bot instructions"
				placeholder="Who it is, in its words or yours"
				value=${() => instructions()}
				onInput=${(event) => setInstructions(event.currentTarget.value)}
				onChange=${() => saveBot(props.bot.name, { instructions: instructions() }).catch(report)}
			></textarea>
			<button
				type="button"
				class="ghost small prompt-link"
				onClick=${(event) => props.onPrompt(event)}
			>
				See what the bot gets
			</button>
			<h3>Model</h3>
			<button
				type="button"
				class="bot-model"
				title="The model it joins new threads with"
				onClick=${(event) => openPicker(event.currentTarget)}
			>
				${() => formatAgent(props.bot.to)}
			</button>
			<div class="hands">
				<${Switch}
					on=${() => props.bot.projectContext !== false}
					title="Its agents read the AGENTS.md files in their folder"
					onToggle=${(on) => saveBot(props.bot.name, { projectContext: on })}
					><span>AGENTS.md</span><//
				>
			</div>
			<h3>Colour</h3>
			<div class="colors">
				<button
					type="button"
					class="ghost small"
					aria-pressed=${() => String(!props.bot.customColor)}
					onClick=${() => setColor(null)}
				>
					<span class="dot" style=${() => `color: ${paint(props.bot.defaultColor)}`}></span>
					Default
				</button>
				<${For} each=${hues}
					>${(hue) =>
						html`<button
							type="button"
							class=${() => ['ghost small', { taken: !!holder(hue) }]}
							aria-pressed=${() => String(props.bot.customColor && props.bot.color === hue)}
							aria-label=${() => (holder(hue) ? `Hue ${hue}, ${holder(hue)}'s` : `Hue ${hue}`)}
							title=${() => (holder(hue) ? `${holder(hue)}'s colour` : '')}
							onClick=${() => setColor(hue)}
						>
							<span class="dot" style=${`color: ${paint(hue)}`}></span>
						</button>`}<//
				>
			</div>
		</div>
	`
}

/** Forget: the bot's instructions go and its home is archived; every other thread stays */
export function ForgetBot(props) {
	const forget = busy(() => forgetBot(props.bot.name))
	return html`
		<${Sure}
			class="forget"
			ask=${() => `Forget ${props.bot.name}?`}
			why="Its instructions go and its home is archived; every other thread stays."
			disabled=${() => forget.state() === 'busy'}
			onConfirm=${(_e) => forget()}
			><${Busy} state=${forget.state}>Forget this bot<//><//
		>
	`
}

/** With no model picked yet, an online runner's default, else the first model it offers; its home's picker changes it */
const firstModel = () => {
	const runner = runners.find((each) => each.online && (each.model || each.models?.length))
	return runner && { runner: runner.name, model: runner.model || runner.models[0] }
}

export function NewBot(props) {
	let input
	const [error, setError] = createSignal('')
	const [name, setName] = createSignal('')
	const [saving, setSaving] = createSignal(false)
	onSettled(() => input.focus())
	const submit = async (event) => {
		event.preventDefault()
		if (saving()) return
		const entered = name().trim()
		if (!entered) return setError('Required')
		if (bots.some((bot) => bot.name === entered)) return setError('Taken')
		if (!/^[\w.-]{1,40}$/.test(entered)) return setError('Invalid')
		setSaving(true)
		try {
			const pick = snapshot(agent() ?? agent(null)) ?? firstModel()
			if (!pick) throw new Error('No runner is online to run it')
			const { home } = await write('/api/bots', {
				name: entered,
				to: { ...pick, name: undefined },
			})
			openThread(home)
			props.onDone()
		} catch (failure) {
			setError(failure.message)
		} finally {
			setSaving(false)
		}
	}
	return html`
		<li>
			<form class="row" onSubmit=${submit}>
				<span class="dot" aria-hidden="true"></span>
				<input
					ref=${(el) => {
						input = el
					}}
					aria-label="Bot name"
					placeholder="a name"
					enterkeyhint="go"
					autocomplete="off"
					autocapitalize="none"
					spellcheck="false"
					class=${() => ['bare', { bad: !!error() }]}
					aria-invalid=${() => !!error()}
					title=${() => error() || 'How anyone asks it, in any thread'}
					value=${() => name()}
					onInput=${(event) => {
						setName(event.currentTarget.value)
						setError('')
					}}
					onBlur=${() => {
						if (!saving() && !name().trim()) props.onDone()
					}}
					onKeyDown=${(event) => {
						if (event.key === 'Escape') props.onDone()
					}}
				/>
				<button
					type="submit"
					class="ghost small"
					disabled=${() => saving()}
					aria-busy=${() => (saving() ? 'true' : undefined)}
				>
					<${Busy} state=${() => (saving() ? 'busy' : '')}>Create<//>
				</button>
				<${Show} when=${() => error()}>
					<small role="alert">${() => error()}</small>
				<//>
			</form>
		</li>
	`
}

/** A thread that needs a look: running, waiting on you or its runner, failed, or answered and unread by you */
const LIVE = ['working', 'waiting', 'offline', 'error', 'done']
const SHOWN = 5

/** A bot's open threads, and the live ones among them, working first */
const botCardThreads = (bot) => {
	const { own, elsewhere } = botThreads(bot)
	const open = [...own, ...elsewhere].filter((thread) => thread && !thread.archived)
	const live = open.filter((thread) => LIVE.includes(thread.status))
	return {
		count: open.length,
		live: [
			...live.filter((thread) => thread.status === 'working'),
			...live.filter((thread) => thread.status !== 'working'),
		].slice(0, SHOWN),
	}
}

/** What a working thread is doing right now; its bare status is the dot's to show */
const doing = (thread) =>
	thread.status === 'working' && liveOf(thread) !== 'working' ? liveOf(thread) : ''

/** The bot's instructions, its live threads, and a line to all of them in its home */
function BotCard(props) {
	const threads = () => botCardThreads(props.bot)
	return html`
		<${Show} when=${() => props.bot.instructions}>
			<small>${() => props.bot.instructions.split('\n')[0]}</small>
		<//>
		<ul class="rows">
			<${For} each=${() => threads().live}>
				${(thread) =>
					html`<li>
						<a
							class="row"
							href=${() => hrefOf(thread.id)}
							onClick=${(event) => followThread(event, thread.id)}
						>
							<${Dot} state=${() => thread.status} />
							<span>${() => thread.title}</span>
							<${Show} when=${() => doing(thread)}>
								<small>${() => doing(thread)}</small>
							<//>
						</a>
					</li>`}
			<//>
			<li>
				<a
					class="row"
					href=${() => hrefOf(props.bot.home)}
					onClick=${(event) => followThread(event, props.bot.home)}
				>
					<${Dot} />
					<span>All threads</span>
					<small>${() => threads().count}</small>
				</a>
			</li>
		</ul>
	`
}

/** Who adds a section, by its key, where the module's name alone wouldn't say */
const SECTION_LABELS = {
	instructions: 'Arbe, about the thread',
	codemode: 'Arbe, about scripts',
	'shared-instructions': 'Shared instructions',
	bot: 'Its own instructions and who it is',
	'bot-threads': 'Its other threads and bots',
	project: 'AGENTS.md, skills and folder',
}
/** A last turn's time in a sentence: just now, 4m ago, yesterday, on Mon 3 Nov */
const when = (time) => {
	const ago = agoNow(time)
	if (ago === 'now') return 'just now'
	if (/^\d/.test(ago)) return `${ago} ago`
	return ago === 'Yesterday' ? 'yesterday' : `on ${ago}`
}
/** The project section's parts, which pi reads as separate things: AGENTS.md files, skills, the folder */
const PROJECT_PARTS = { project_context: 'AGENTS.md', skills: 'Skills', cwd: 'Folder' }
/**
 * The bot section's parts, as the bots module writes it: its own instructions, then who it is. Cut where today's own
 * instructions are found in it as written; if they changed since, it stays whole.
 */
function botParts(section, bot) {
	const cut = section.text.startsWith('<bot>\n') ? '<bot>\n'.length : 0
	const own = bot?.instructions
	if (!own || !section.text.startsWith(`${own}\n\n`, cut)) return [{ ...section, open: true }]
	return [
		{
			...section,
			label: 'Its own instructions',
			open: true,
			text: section.text.slice(0, cut + own.length),
		},
		{ ...section, label: 'Arbe, who it is', text: section.text.slice(cut + own.length + 2) },
	]
}

/**
 * The sections as shown: the project one cut into its parts, each with its own label, as long as they rejoin into
 * its text exactly; the bot's into its own instructions and who it is; otherwise whole
 */
const shownSections = (sections, bot) =>
	sections.flatMap((section) => {
		if (section.key === 'bot') return botParts(section, bot)
		if (section.key !== 'project') return [section]
		const parts = [...section.text.matchAll(/<(project_context|skills|cwd)>[\s\S]*?<\/\1>/g)]
		if (parts.map((part) => part[0]).join('\n\n') !== section.text) return [section]
		return parts.map((part) => ({ ...section, label: PROJECT_PARTS[part[1]], text: part[0] }))
	})
const sectionLabel = (section) =>
	section.label ??
	SECTION_LABELS[section.key] ??
	(section.from === 'pi'
		? 'Pi'
		: section.from
			? `The ${section.from} module`
			: `${section.key}, from a module that’s off now`)

/**
 * The instructions a bot's agent in a thread ran on for its last turn, as the server replays them from the agent's
 * own conversation at that answer: each section in order, read-only, labelled by who adds it, then its tools
 */
export function Prompt(props) {
	/** The bot's agent here, or else the thread's own */
	const agentHere = () =>
		threadOf(props.thread)?.agents.find((agent) =>
			props.bot ? agent.name === props.bot.name : !agent.to?.home,
		)
	const told = createMemo(() => {
		// Read again as its status moves, so after each of its turns
		const { conversation, status: _status } = agentHere() ?? {}
		return conversation === undefined
			? { at: null, sections: [], tools: [] }
			: api(`/api/conversations/${conversation}/prompt`)
	})
	return html`
		<div class="prompt">
			<${Loading} fallback=${html`<p class="mute">Reading what it got…</p>`}>
				<${Show}
					when=${() => told().at}
					fallback=${html`<p class="mute">Nothing yet. It shows here after the first answer.</p>`}
				>
					<p class="mute">
						From its last turn, ${() => when(told().at)}. Shared instructions are in
						<a
							href="#"
							onClick=${(event) => {
								event.preventDefault()
								openSettings('shared-instructions')
							}}
							>Settings</a
						>.
					</p>
					<${For} each=${() => shownSections(told().sections, props.bot)}
						>${(section) => html`
							<details class="fold" open=${section.open}>
								<summary>
									<h3>${sectionLabel(section)}</h3>
									<small
										>${() =>
											section.updated
												? `updated ${when(section.updated)}`
												: `${section.text.length.toLocaleString()} characters`}</small
									>
								</summary>
								<pre>${section.text}</pre>
							</details>
						`}<//
					>
					<details class="fold">
						<summary>
							<h3>Tools</h3>
							<small>${() => told().tools.length}</small>
						</summary>
						<ul class="rows">
							<${For} each=${() => told().tools}
								>${(tool) =>
									html`<li>
										<div>
											<span>${tool.name}</span>
											<small>${tool.description}</small>
										</div>
									</li>`}<//
							>
						</ul>
					</details>
					<p class="mute">Its model’s provider may add text of its own, which arbe can’t see.</p>
				<//>
			<//>
		</div>
	`
}
