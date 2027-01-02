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
import { api, feedView, write } from '../feed.js'
import { colorOf, hueOf, hues, paint } from '../hues.js'
import {
	archivedArrived,
	homeBot,
	bots,
	familyOf,
	runners,
	saveBot,
	threadOf,
	threadRows,
	titleOf,
} from '../lists.js'
import { messageHref, showMessage } from './thread.js'
import { conversations, Fold } from './run.js'
import { number } from './usage.js'
import { LINE, linesChanged, loadOrder, sideKey, withoutCounts } from '../version-lines.js'
import { current, followThread, forgetBot, hrefOf, openThread, page } from '../router.js'
import { formatAgent, liveOf, unmarked } from '../agent.js'
import { agent, openPicker } from './composer.js'
import { withMenu } from './menu.js'
import { Dot, Switch } from './dot.js'
import { report } from './notice.js'
import { EditInPlace } from './edit-in-place.js'
import { Busy, busy } from '../busy.js'
import {
	archiveThreads,
	openDescendants,
	previewThreads,
	ThreadItem,
	threadMenu,
} from './thread-list.js'
import { cards, HoverCard } from './hover-card.js'
import { agoNow } from '../time.js'
import { openSettings } from './settings.js'
import { server } from '../server.js'
import { ThreadTasks } from './schedule.js'

const botFamily = (bot) => new Set(familyOf(bot.home).map((member) => member.id))

/** Its own threads without the home, and the unarchived threads it's a member of elsewhere, not those it answered once as a visitor */
export function botThreadIds(bot) {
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
	return [...own, ...elsewhere].filter(threadOf)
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

/** A bot's document as a field: what it holds now, unless the field has focus, saved whole when it loses it */
function BotDocument(props) {
	let field
	const [text, setText] = createSignal('')
	createEffect(
		() => props.bot[props.doc] ?? '',
		(now) => {
			if (document.activeElement !== field) setText(now)
		},
	)
	return html`<textarea
		class="instructions"
		ref=${(el) => {
			field = el
			if (props.focused) queueMicrotask(() => el.focus())
		}}
		rows=${() => props.rows}
		aria-label=${() => props.label}
		placeholder=${() => props.placeholder}
		value=${() => text()}
		onInput=${(event) => setText(event.currentTarget.value)}
		onChange=${() => saveBot(props.bot.name, { [props.doc]: text() }).catch(report)}
		onBlur=${(_e) => props.onBlur?.()}
	></textarea>`
}

/** A version's lines, each with its key in version-lines.js sided, or none for a blank line or the line itself */
const keyed = (text) => {
	let below = false
	return text.split('\n').map((line) => {
		if (line.trim() === LINE) {
			below = true
			return { line, key: null }
		}
		return { line, key: line.trim() ? sideKey(below, withoutCounts(line)) : null }
	})
}

/**
 * Older text against newer, as the agent's history counts it (linesChanged): the newer text in order with its added
 * lines marked, each removed line just before the kept line it used to come before, and runs of kept lines far from a
 * change folded. `show` is how a line reads.
 */
export function lineDiff(before, after, show = (line) => line) {
	const { added, removed } = linesChanged(before, after)
	const gone = new Set(removed)
	const old = keyed(before)
	let at = 0
	const lines = []
	const flush = (until) => {
		for (; at < old.length && old[at].key !== until; at++)
			if (gone.has(old[at].key)) lines.push({ kind: 'removed', text: show(old[at].line) })
	}
	let fresh = []
	for (const { line, key } of keyed(after)) {
		if (key && added.includes(key)) {
			fresh.push({ kind: 'added', text: show(line) })
			continue
		}
		if (key && old.slice(at).some((one) => one.key === key)) {
			flush(key)
			at++
		}
		lines.push(...fresh, { kind: 'same', text: show(line) })
		fresh = []
	}
	flush(undefined)
	lines.push(...fresh)
	const shown = []
	for (let from = 0; from < lines.length;) {
		if (lines[from].kind !== 'same') {
			shown.push(lines[from++])
			continue
		}
		let end = from
		while (end < lines.length && lines[end].kind === 'same') end++
		const head = from === 0 ? 0 : 1
		const tail = end === lines.length ? 0 : 1
		if (end - from - head - tail < 2) shown.push(...lines.slice(from, end))
		else
			shown.push(
				...lines.slice(from, from + head),
				{
					kind: 'fold',
					text: lines
						.slice(from + head, end - tail)
						.map((line) => line.text)
						.join('\n'),
				},
				...lines.slice(end - tail, end),
			)
		from = end
	}
	return {
		lines: shown,
		added: added.length,
		removed: removed.length,
		countsOnly: !added.length && !removed.length && before !== after,
	}
}

/** A line as the page reads it: in learned, a lesson's text alone, as the list shows it */
const shownLine = (doc) => (line) => {
	if (doc !== 'learned') return line
	const lesson = lessonOf(line)
	return lesson.kind === 'lesson' ? lesson.text : line
}

/** Where `text` stops reading like the one of `others` it starts most like, from the word that differs on */
function newPart(text, others) {
	const shared = Math.max(
		0,
		...others.map((other) => {
			let at = 0
			while (at < text.length && text[at] === other[at]) at++
			return at
		}),
	)
	const from = text.lastIndexOf(' ', shared) + 1
	return from > 20 && from < text.length ? `…${text.slice(from)}` : text
}

/** What a save did in a few words: the first line it wrote or took away, or which lessons it only counted again */
function changeOf(doc, before, after) {
	const show = shownLine(doc)
	const { lines, added, removed, countsOnly } = lineDiff(before, after)
	const fresh = lines.find((line) => line.kind === 'added')
	const gone = lines.find((line) => line.kind === 'removed')
	if (countsOnly) {
		const had = new Set(before.split('\n'))
		const counted = after
			.split('\n')
			.filter((line) => !had.has(line) && line.trim() !== withoutCounts(line).trim())
			.map(show)
		return {
			verb: counted.length ? 'Counted' : 'Moved lines',
			gist: counted.join('; '),
			lines: [],
			added,
			removed,
		}
	}
	// A lesson whose quote or source alone changed reads the same both ways, so it shows whole
	const texts = (kind) =>
		new Set(lines.filter((line) => line.kind === kind).map((line) => show(line.text)))
	const [is, was] = [texts('added'), texts('removed')]
	const whole = (line) => {
		const text = show(line.text)
		return is.has(text) && was.has(text) ? line.text : text
	}
	return {
		verb: fresh && gone ? 'Changed' : fresh ? 'Added' : 'Removed',
		gist: newPart(
			fresh ? whole(fresh) : show(gone?.text ?? ''),
			fresh ? lines.filter((line) => line.kind === 'removed').map(whole) : [],
		),
		lines: lines
			.filter((line) => line.text.trim())
			.map((line) => ({
				...line,
				text:
					line.kind === 'fold'
						? line.text.split('\n').map(show).join('\n')
						: line.kind === 'same'
							? show(line.text)
							: whole(line),
			})),
		added,
		removed,
	}
}

/** A document's saves, newest first: when, by whom and what each one changed, and any but the newest can be put back */
function Versions(props) {
	const [versions, setVersions] = createSignal([])
	const read = ({ name, doc }) =>
		api(`/api/bots?versions=${encodeURIComponent(name)}&doc=${doc}`)
			.then(setVersions)
			.catch(report)
	createEffect(
		() => ({ name: props.bot.name, doc: props.doc, text: props.bot[props.doc] }),
		(saved) => void read(saved),
	)
	const restore = (n) =>
		api('/api/bots', { name: props.bot.name, doc: props.doc, restore: n }).catch(report)
	const rows = createMemo(() =>
		versions().map((version, at, all) => ({
			...version,
			now: at === 0,
			...(all[at + 1]
				? changeOf(props.doc, all[at + 1].text, version.text)
				: { verb: 'Oldest kept', gist: '', lines: [], added: 0, removed: 0 }),
		})),
	)
	const [open, setOpen] = createSignal(false)
	const earlier = () => rows().length - 1
	return html`<div class="document-head">
			<${Show}
				when=${() => props.lead}
				fallback=${() =>
					html`<small
						>${() => (rows().length ? `Changed ${savedAt(rows()[0])}${rows()[0].by ? ` by ${unmarked(rows()[0].by)}` : ''}` : '')}</small
					>`}
				><span>${() => props.lead}</span><//
			>
			<${Show} when=${() => earlier() > 0}
				><button
					type="button"
					class="ghost small"
					aria-expanded=${() => String(open())}
					onClick=${(_e) => setOpen(!open())}
				>
					${() => (earlier() === 1 ? '1 earlier version' : `${earlier()} earlier versions`)}
				</button><//
			>
			<${Show} when=${() => props.onEdit}
				><button type="button" class="ghost small" onClick=${(_e) => props.onEdit()}>
					Edit
				</button><//
			>
		</div>
		<${Show} when=${open}
			><ul class="versions">
				<${For} each=${rows} keyed=${(version) => version.n}
					>${(version) =>
						html`<${VersionRow} version=${version} onRestore=${(n) => restore(n)} />`}<//
				>
			</ul><//
		>`
}
const savedAt = (version) => (version.at ? when(Date.parse(version.at)) : 'before versions')

function VersionRow(props) {
	const version = () => props.version
	const [open, setOpen] = createSignal(false)
	return html`<li>
		<div class="version">
			<button
				type="button"
				class="ghost"
				aria-expanded=${() => (version().lines.length ? String(open()) : undefined)}
				disabled=${() => !version().lines.length}
				onClick=${(_e) => setOpen(!open())}
			>
				<small
					>${() => (version().at ? agoNow(Date.parse(version().at)) : '')}
					<span>${() => unmarked(version().by)}</span></small
				>
				<span class="gist"><span>${() => version().verb}</span> ${() => version().gist}</span>
				<small class="counts"
					><span class="added">${() => (version().added ? `+${version().added}` : '')}</span
					><span class="removed"
						>${() => (version().removed ? `−${version().removed}` : '')}</span
					></small
				>
			</button>
			<${Show} when=${() => !version().now} fallback=${html`<small>Now</small>`}
				><button type="button" class="ghost small" onClick=${(_e) => props.onRestore(version().n)}>
					Put back
				</button><//
			>
		</div>
		<${Show} when=${open}>
			<div class="line-diff">
				<${For} each=${() => version().lines}
					>${(line) =>
						line.kind === 'fold'
							? html`<${Fold} text=${() => line.text} />`
							: html`<div class=${() => line.kind}>
									<span aria-hidden="true"
										>${() => ({ added: '+', removed: '−', same: ' ' })[line.kind]}</span
									>${() => line.text}
								</div>`}<//
				>
			</div>
		<//>
	</li>`
}

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')

/**
 * One line of `learned`, read leniently: `- lesson · "quote" (who) · seen 3× · last 12-10 · 35817/252234`. A line
 * without a lesson to show as such is plain text; `---` is the line what loads everywhere sits above.
 */
export function lessonOf(line) {
	if (line.trim() === LINE) return { kind: 'line' }
	const match = /^\s*[-*]\s+(.*)$/.exec(line)
	if (!match) return { kind: 'plain', text: line }
	const [lesson, ...parts] = match[1].split(' · ')
	const found = { kind: 'lesson', text: lesson, quote: '', seen: 0, last: '', source: null }
	for (const part of parts) {
		const seen = /^seen (\d+)×$/.exec(part)
		const last = /^last (\d\d)-(\d\d)$/.exec(part)
		const source = /^(\d+)\/(\d+)\b/.exec(part)
		if (/^["“]/.test(part)) found.quote = part
		else if (seen) found.seen = Number(seen[1])
		else if (last && MONTHS[Number(last[1]) - 1])
			found.last = `${Number(last[2])} ${MONTHS[Number(last[1]) - 1]}`
		else if (source) found.source = { thread: Number(source[1]), message: Number(source[2]) }
		else found.text += ` · ${part}`
	}
	return found
}

/** One lesson: the words that taught it under it, then how often it came up, when last and where from */
function Lesson(props) {
	const lesson = () => props.lesson
	return html`<li>
		<span class="lesson"
			>${() => lesson().text}<${Show} when=${() => lesson().quote}
				><small title=${() => lesson().quote}>${() => lesson().quote}</small><//
			></span
		>
		<span class="seen"
			><i style=${() => ({ '--share': lesson().seen / props.most })}></i
			><small>${() => (lesson().seen ? `${lesson().seen}×` : '')}</small></span
		>
		<small>${() => lesson().last}</small>
		<small
			><${Show} when=${() => lesson().source}
				><a
					class="thread-link"
					href=${() => messageHref(lesson().source.thread, lesson().source.message)}
					onClick=${(event) => {
						event.preventDefault()
						showMessage(lesson().source.thread, lesson().source.message)
					}}
					>${() => titleOf(lesson().source.thread)}</a
				><//
			></small
		>
	</li>`
}

/** What a bot learned, split by what it's handed in every thread and what only waits; Edit swaps in the raw text */
function Learned(props) {
	const [editing, setEditing] = createSignal(false)
	const read = (lines) =>
		lines.map(lessonOf).map((lesson) => ({ quote: '', seen: 0, last: '', ...lesson }))
	const order = createMemo(() => {
		const { loads, waits } = props.lessons
		return { loads: read(loads), waits: read(waits) }
	})
	const most = () => Math.max(1, ...[...order().loads, ...order().waits].map(({ seen }) => seen))
	const list = (lessons) =>
		html`<ul class="learned">
			<${For} each=${lessons}
				>${(lesson) => html`<${Lesson} lesson=${() => lesson} most=${most} />`}<//
			>
		</ul>`
	const listed = () => !editing() && order().loads.length > 0
	const lead = () => {
		const count = order().loads.length
		return count
			? `${count} ${count === 1 ? 'lesson reaches' : 'lessons reach'} ${props.bot.name} in every thread`
			: ''
	}
	return html`<${Versions}
			bot=${() => props.bot}
			doc="learned"
			lead=${lead}
			onEdit=${() => (listed() ? () => setEditing(true) : undefined)}
		/>
		<${Show}
			when=${listed}
			fallback=${() =>
				html`<${BotDocument}
					bot=${() => props.bot}
					doc="learned"
					rows=${8}
					focused=${editing()}
					label="What the bot learned"
					placeholder="Lines above a --- line load in every thread, then the candidates below it seen most, 10 in all"
					onBlur=${(_e) => setEditing(false)}
				/>`}
		>
			${list(() => order().loads)}
			<${Show} when=${() => order().waits.length}
				><details class="fold waits">
					<summary>
						<span>${() => order().waits.length} kept but not sent</span
						><small>The ones seen most move up</small>
					</summary>
					${list(() => order().waits)}
				</details><//
			>
		<//>`
}

/** Dreams: a link to the bot's dreams thread and its nightly task there, or a button that starts them */
function BotDreams(props) {
	const tasks = feedView(() => (props.bot.dreams ? `schedule/${props.bot.dreams}` : null), {})
	const start = busy(() => api('/api/dreams', { bot: props.bot.name }).catch(report))
	return html`
		<h3>Dreams</h3>
		<${Show} when=${() => props.bot.dreams && threadOf(props.bot.dreams)}>
			<ul class="thread-family">
				<${ThreadItem} thread=${() => threadOf(props.bot.dreams)} />
			</ul>
			<${ThreadTasks} thread=${() => props.bot.dreams} />
		<//>
		<${Show} when=${() => !tasks().length}>
			<button
				type="button"
				class="ghost small"
				disabled=${() => start.state() === 'busy'}
				onClick=${(_e) => start()}
			>
				<${Busy} state=${start.state}>Dream nightly at 04:30<//>
			</button>
		<//>
	`
}

export function BotSettings(props) {
	const [showLearned, setShowLearned] = createSignal(false)
	const lessons = createMemo(() => loadOrder(props.bot.learned ?? ''))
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
			${props.place}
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
			<h3>Instructions</h3>
			<${Versions} bot=${() => props.bot} doc="instructions" />
			<${BotDocument}
				bot=${() => props.bot}
				doc="instructions"
				rows=${8}
				label="Bot instructions"
				placeholder="Who it is, in its words or yours"
			/>
			<details class="fold bot" onToggle=${(event) => setShowLearned(event.currentTarget.open)}>
				<summary>
					<h3>Learned (${() => lessons().loads.length + lessons().waits.length})</h3>
				</summary>
				<${Show} when=${showLearned}>
					<${Learned} bot=${() => props.bot} lessons=${lessons} />
				<//>
			</details>
			<button
				type="button"
				class="ghost small prompt-link"
				onClick=${(event) => props.onPrompt(event)}
			>
				See what the bot gets
			</button>
			<${Show} when=${() => server().modules.includes('dreams')}>
				<${BotDreams} bot=${() => props.bot} />
			<//>
		</div>
	`
}

/** Forget archives the home and dreams itself. Archiving hides questions but doesn't stop a run. */
export function ForgetBot(props) {
	const [confirming, setConfirming] = createSignal(false)
	const [include, setInclude] = createSignal(true)
	const home = () => props.bot.home
	const needsAttention = (id) => {
		const row = threadOf(id)
		return row?.busy || row?.status === 'waiting' || row?.status === 'error'
	}
	const blocked = () => needsAttention(home()) || needsAttention(props.bot.dreams)
	const canArchive = (id) => threadOf(id) && !homeBot(id) && !needsAttention(id)
	const plan = createMemo(() => {
		const children = confirming()
			? openDescendants(home()).filter((id) => id !== props.bot.dreams)
			: []
		const archive = children.filter(canArchive)
		return { archive, keep: children.length - archive.length }
	})
	const count = () => plan().archive.length
	const forget = busy(async () => {
		const name = props.bot.name
		if (include()) await archiveThreads(plan().archive, canArchive)
		if (homeBot(home())?.name !== name || blocked())
			throw new Error('The bot changed. Check its home before trying again.')
		await forgetBot(name)
	})
	const saving = () => forget.state() === 'busy'
	return html`<div class="forget">
		<${Show}
			when=${confirming}
			fallback=${html`<button
				type="button"
				disabled=${() => !archivedArrived()}
				onClick=${() => {
					setInclude(true)
					setConfirming(true)
				}}
			>
				Forget this bot
			</button>`}
		>
			<strong>Forget ${() => props.bot.name}?</strong>
			<span
				>Its instructions and lessons are lost. Its
				home${() => (props.bot.dreams ? ' and dreams thread are' : ' is')} archived. Work in
				progress continues.</span
			>
			<${Show} when=${() => server().modules.includes('schedule')}
				><span>Archiving a thread cancels its scheduled tasks.</span><//
			>
			<${Show} when=${() => plan().keep}
				><span
					>${() => (plan().keep === 1 ? '1 subthread stays' : `${plan().keep} subthreads stay`)}
					open with work, questions or errors.</span
				><//
			>
			<${Show} when=${() => count() > 0}
				><label
					><input
						type="checkbox"
						checked=${include}
						disabled=${saving}
						onChange=${(event) => setInclude(event.currentTarget.checked)}
					/><span
						>${() => `Archive ${count()} ${count() === 1 ? 'subthread' : 'subthreads'} too`}</span
					></label
				><//
			>
			<${Show} when=${blocked}
				><span
					>Finish work and check questions or errors in
					${() => (needsAttention(home()) ? 'the home' : 'the dreams thread')} first.</span
				><//
			>
			<div>
				<button
					type="button"
					class="ghost"
					disabled=${saving}
					ref=${(element) =>
						requestAnimationFrame(() => {
							element.focus()
							element.closest('.forget')?.scrollIntoView({ block: 'nearest' })
						})}
					onClick=${() => setConfirming(false)}
				>
					Cancel
				</button>
				<button
					type="button"
					data-danger
					disabled=${() => saving() || blocked()}
					onClick=${() => forget()}
				>
					<${Busy} state=${forget.state}>Forget bot<//>
				</button>
			</div>
		<//>
	</div>`
}

/** With no model picked yet, an online runner's default, else the first model it offers; its home's picker changes it */
export const firstModel = () => {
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

/** What a working thread is doing right now; its bare status is the dot's to show */
const doing = (thread) =>
	thread.status === 'working' && liveOf(thread) !== 'working' ? liveOf(thread) : ''

/** The bot's instructions, its live threads, and a line to all of them in its home */
function BotCard(props) {
	const threads = createMemo(() => botThreadIds(props.bot))
	return html`
		<${Show} when=${() => props.bot.instructions}>
			<small>${() => props.bot.instructions.split('\n')[0]}</small>
		<//>
		<ul class="rows">
			<${For} each=${() => previewThreads(threads())}>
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
					<small>${() => threads().length}</small>
				</a>
			</li>
		</ul>
	`
}

/** Who adds a section, by its key, where the module's name alone wouldn't say */
const SECTION_LABELS = {
	instructions: 'Arbe, about the thread',
	codemode: 'Arbe, about scripts',
	'shared-instructions': 'Agent instructions',
	'shared-bot-instructions': 'Bot instructions',
	bot: 'Its own instructions and who it is',
	'bot-learned': 'What it learned',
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
	const tokens = (text) => Math.ceil((text?.length ?? 0) / 4)
	const about = (count) => `≈${number.format(count)}`
	const agents = createMemo(() => threadOf(props.thread)?.agents ?? [])
	const [selected, setSelected] = createSignal(null)
	const agentHere = () =>
		agents().find((agent) => agent.conversation === selected()) ??
		agents().find((agent) => (props.bot ? agent.name === props.bot.name : !agent.to?.home)) ??
		agents()[0]
	const told = createMemo(() => {
		// Read again as its status moves, so after each of its turns
		const { conversation, status: _status } = agentHere() ?? {}
		return conversation === undefined
			? { at: null, sections: [], tools: [] }
			: api(`/api/conversations/${conversation}/prompt`)
	})
	const sections = createMemo(() => shownSections(told().sections, homeBot(agentHere()?.to?.home)))
	const tools = createMemo(() =>
		told().tools.toSorted((one, other) => tokens(other.description) - tokens(one.description)),
	)
	const descriptions = () => tools().reduce((sum, tool) => sum + tokens(tool.description), 0)
	const instructions = () => sections().reduce((sum, section) => sum + tokens(section.text), 0)
	const heaviest = () =>
		Math.max(
			1,
			...sections().map((section) => tokens(section.text)),
			...tools().map((tool) => tokens(tool.description)),
		)
	/** What the provider counted for that same turn, when its conversation is here to read */
	const context = () =>
		conversations[agentHere()?.conversation]?.findLast(
			(entry) => entry.kind === 'pi.assistant' && entry.model[0].timestamp === told().at,
		)?.model[0].usage?.totalTokens ?? 0
	const parts = () =>
		[
			{ label: 'Instructions', count: instructions() },
			{ label: 'Tool descriptions', count: descriptions() },
			{
				label: 'Conversation and the rest',
				count: Math.max(0, context() - instructions() - descriptions()),
			},
		].filter((part) => part.count)
	return html`
		<div class="prompt">
			<${Show} when=${() => agents().length > 1}>
				<select aria-label="Agent" onChange=${(event) => setSelected(Number(event.target.value))}>
					<${For} each=${agents}
						>${(agent) => html`<option value=${() => agent.conversation} selected=${() => agentHere() === agent}>${() => agent.name}</option>`}<//
					>
				</select><//
			>
			<${Loading} fallback=${html`<p class="mute">Reading what it got…</p>`}>
				<${Show}
					when=${() => told().at}
					fallback=${html`<p class="mute">Nothing yet. It shows here after the first answer.</p>`}
				>
					<div class="prompt-weights">
						<div>
							${() =>
								context()
									? `${number.format(context())} ${agentHere()?.contextWindow ? `of ${number.format(agentHere().contextWindow)} ` : ''}tokens in context`
									: `${about(instructions() + descriptions())} tokens before the conversation`}
						</div>
						<div class="split" aria-hidden="true">
							<${For} each=${parts}
								>${(part) => html`<i style=${{ 'flex-grow': part.count }}></i>`}<//
							>
						</div>
						<small class="legend">
							<${For} each=${parts}
								>${(part) => html`<span>${part.label} <span>${about(part.count)}</span></span>`}<//
							>
						</small>
					</div>
					<p class="mute">
						From its last turn, ${() => when(told().at)}. Agent instructions are in
						<a
							href="#"
							onClick=${(event) => {
								event.preventDefault()
								openSettings('instructions')
							}}
							>Settings</a
						>.
					</p>
					<h3>Instructions</h3>
					<${For} each=${sections}
						>${(section) => html`
							<details class="weight">
								<summary>
									<span
										>${sectionLabel(section)}
										<small
											>${() => (section.updated ? `updated ${when(section.updated)}` : '')}</small
										></span
									>
									<i
										class="track"
										style=${() => ({ '--share': tokens(section.text) / heaviest() })}
									></i>
									<span>${about(tokens(section.text))}</span>
								</summary>
								<pre>${section.text}</pre>
							</details>
						`}<//
					>
					<h3>Tools</h3>
					<${For} each=${tools}
						>${(tool) => html`
							<details class="weight tool">
								<summary>
									<span>${tool.name}</span>
									<i
										class="track"
										style=${() => ({ '--share': tokens(tool.description) / heaviest() })}
									></i>
									<span>${about(tokens(tool.description))}</span>
								</summary>
								<pre>${tool.description}</pre>
							</details>
						`}<//
					>
					<p class="mute">Its model’s provider may add text of its own, which arbe can’t see.</p>
				<//>
			<//>
		</div>
	`
}
