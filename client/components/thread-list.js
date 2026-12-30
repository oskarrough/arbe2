/** The sidebar and the thread row it shares with the details page. */
import html from '@solidjs/html'
import { homeShort } from '../folder.js'
import { Icon } from './icons.js'
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { api, feedView } from '../feed.js'
import { colorOf, tintOf } from '../hues.js'
import {
	archivedArrived,
	archivedThreads,
	bots,
	homeBot,
	inboxHome,
	inboxQuestions,
	inboxWaits,
	setMentionsOnly,
	renameThread,
	runners,
	sidebarReady,
	threadOf,
	threadRecords,
	threadRows,
	regenerateTitle,
	shownTitle,
} from '../lists.js'
import {
	archiveThread,
	besideKey,
	closeInbox,
	columns,
	current,
	followThread,
	fork,
	hrefOf,
	openInbox,
	openInsights,
	openThread,
	page,
} from '../router.js'
import { server } from '../server.js'
import { Dot } from './dot.js'
import { doing, shortLabel, formatAgent, shownTo } from '../agent.js'
import { agoNow, lasted } from '../time.js'
import { report } from './notice.js'
import { EditInPlace } from './edit-in-place.js'
import { copyText } from '../copy-text.js'
import { withMenu } from './menu.js'
import { inboxBeside, onPhone, openSide } from '../side.js'
import { openTaskForm, ScheduledButton } from './schedule.js'
import { RunnersButton, Settings } from './settings.js'
import { BotItem, NewBot } from './bot.js'
import { WidgetPin } from '../../modules/html/client.js'
import { followWidget } from './thread.js'
import { openJump } from './jump.js'
import { listShut, sidebarFold, toggleList } from './panel-toggle.js'
import { cards, HoverCard, HoverFrame } from './hover-card.js'
import { GetApp } from './get-app.js'
import { FootUpdate } from './version.js'
import { addressOf } from '../address.js'
import { followMessage, messageHref } from './thread.js'
import { openPicker } from './composer.js'
import { excerpt, questionName } from '../markdown.js'
import { keyHint, onKey } from '../keys.js'
import { listSelection } from '../list-selection.js'
import { busy } from '../busy.js'

/** Whether New bot's name field shows at the top of the bots; jump.js opens it too */
const [creatingBot, setCreatingBot] = createSignal(false)

/** Whether the Archived page has the list's place; New bot from Jump leaves it */
const [archivedPage, setArchivedPage] = createSignal(false)
const botsFold = sidebarFold('arbe.bots-shut')
const threadsFold = sidebarFold('arbe.threads-shut')

export function startNewBot() {
	if (!onPhone() && listShut()) toggleList()
	setArchivedPage(false)
	botsFold.setShut(false)
	// A half-written name survives folding the list. Return to it instead of mounting another field.
	if (!creatingBot()) return setCreatingBot(true)
	onSettled(() => {
		const field = document.querySelector('.thread-list form.row input')
		if (field instanceof HTMLInputElement) field.focus()
	})
}

export function ThreadListLink(props) {
	return html`<li>
		<button type="button" class="row" onClick=${(event) => props.onOpen(event)}>
			<span class="plus" aria-hidden="true"></span>${() => props.label}<small aria-hidden="true"
				>${() => props.count}</small
			>
		</button>
	</li>`
}

export function SectionToggle(props) {
	return html`
		<button
			type="button"
			class="small"
			aria-expanded=${() => String(!props.fold.shut())}
			onClick=${() => {
				const shut = !props.fold.shut()
				if (shut) props.onCollapse?.()
				props.fold.setShut(shut)
			}}
		>
			<span>${() => props.label}</span>
			<${Icon} name="next" />
		</button>
	`
}

/** What the sidebar's New does: open a new thread and its agent picker */
const startNewThread = (beside) => {
	const shown = columns().filter((id) => id !== null)
	openThread(null, beside && current() ? { beside: shown } : {})
	requestAnimationFrame(() => openPicker())
}
onKey('new', () => startNewThread(false))

export function ThreadList() {
	const inboxOpen = () => page().kind === 'inbox' || inboxBeside()
	const hasBots = () => server().modules.includes('bots')
	const newestQuestion = createMemo(() => questionName(inboxQuestions[0]?.question.data.body))
	const archivedTitles = createMemo(
		() => new Map(threadRows().archived.map((row) => [row.id, row.title])),
	)
	const sidebarThreads = createMemo(() =>
		threadRows()
			.open.filter((row) => !homeBot(row.id) && !threadOf(row.parent))
			.map((row) => threadOf(row.id))
			.filter(Boolean),
	)
	const selection = listSelection(() => sidebarThreads().map((thread) => thread.id))
	const archiveSelected = busy(async () => {
		await archiveThreads([...selection.selected()])
		if (!selection.selected().size) selection.clear()
	})
	// Latest answer anywhere first; bots without an answer come last, oldest home first.
	const sortedBots = () => {
		const home = inboxHome()
		return bots
			.filter((bot) => bot.home !== home)
			.sort((left, right) => {
				if (!left.answeredAt) return right.answeredAt ? 1 : left.home - right.home
				if (!right.answeredAt) return -1
				return left.answeredAt < right.answeredAt ? 1 : -1
			})
	}
	return html`
		<nav class="thread-list" aria-label="Threads">
			<${HoverFrame} />
			<menu>
				<li><${Settings} /></li>
				<li class="search">
					<button
						type="button"
						class="row"
						title=${() => `Search ${keyHint('jump')}`}
						onClick=${(_e) => openJump()}
					>
						<span class="plus" aria-hidden="true"><${Icon} name="search" /></span>
						<span>Search</span>
					</button>
				</li>
				<${Show} when=${() => server().modules.includes('html')}><${WidgetPin} onThread=${followWidget}/><//>
 <${NewRow}
					label="New"
					title="New thread"
					// Ctrl or Cmd puts the new thread beside every pane open now, as it does a thread
					onPick=${(event) => startNewThread(besideKey(event))}
				/>
			</menu>
			<${Show} when=${() => !archivedPage()} fallback=${() => html`<${ArchivedPage} />`}>
				<${Show} when=${sidebarReady}>
					<${Show} when=${() => server().modules.includes('inbox')}>
						<menu>
							<li>
								<button
									type="button"
									class="row"
									aria-current=${() => (page().kind === 'inbox' ? 'page' : undefined)}
									aria-pressed=${() => (onPhone() ? undefined : String(inboxOpen()))}
									aria-label=${() => {
										const waiting = inboxWaits()
										return waiting ? `Inbox, ${waiting} waiting` : 'Inbox'
									}}
									aria-describedby=${() => (newestQuestion() ? 'inbox-ask' : undefined)}
									onClick=${(event) => {
										setArchivedPage(false)
										if (!onPhone() && inboxOpen() && !besideKey(event)) closeInbox()
										else openInbox(event)
									}}
								>
									<span class="plus" aria-hidden="true"></span>
									Inbox
									<${Show} when=${inboxWaits}>
										<small
											class=${() => ({ pill: true, failed: !inboxQuestions.length })}
											aria-hidden="true"
											>${inboxWaits}</small
										>
									<//>
									<${Show} when=${newestQuestion}>
										<small class="ask" id="inbox-ask">${newestQuestion}</small>
									<//>
								</button>
							</li>
						</menu>
					<//>
					<${Show} when=${hasBots}>
						<h2>
							<${SectionToggle} label="Bots" fold=${botsFold} />
							<button
								type="button"
								class="ghost small"
								title="New bot"
								aria-label="New bot"
								onClick=${startNewBot}
							>
								<${Icon} name="plus" />
							</button>
						</h2>
						<ul hidden=${botsFold.shut}>
							<${Show} when=${creatingBot}><${NewBot} onDone=${(_e) => setCreatingBot(false)} /><//>
							<${For} each=${sortedBots}>${(bot) => html`<${BotItem} bot=${() => bot} />`}<//>
						</ul>
						<h2>
							<${SectionToggle} label="Threads" fold=${threadsFold} onCollapse=${(_event) => selection.clear()} />
						</h2>
					<//>
					<ul hidden=${() => hasBots() && threadsFold.shut()}>
						<${For} each=${sidebarThreads}>
							${(thread) =>
								html`<${ThreadItem}
									thread=${() => thread}
									parentTitle=${() => archivedTitles().get(thread.parent)}
									selection=${selection}
								/>`}
						<//>
						<${Show} when=${() => archivedThreads.length}>
							<${ThreadListLink} label="Archived" count=${() => archivedThreads.length} onOpen=${(
								_event,
							) => {
								selection.clear()
								setArchivedPage(true)
							}} />
						<//>
					</ul>
				<//>
			<//>
			<${Show} when=${() => selection.selected().size} fallback=${() => html`<${GetApp} />`}>
				<aside>
					<button
						type="button"
						disabled=${() => archiveSelected.state() === 'busy'}
						onClick=${archiveSelected}
					>
						Archive selected (${() => selection.selected().size})
					</button>
					<button
						type="button"
						class="ghost"
						aria-label="Clear selection"
						onClick=${selection.clear}
					>
						<${Icon} name="close" />
					</button>
				</aside>
			<//>
			<footer>
				<${RunnersButton} />
				<${Show} when=${() => server().modules.includes('schedule')}><${ScheduledButton} /><//>
				<${FootUpdate} />
			</footer>
		</nav>
	`
}

function ArchivedPage() {
	return html`
		<header>
			<button
				type="button"
				class="ghost small"
				aria-label="Back to threads"
				onClick=${() => setArchivedPage(false)}
			>
				<${Icon} name="back" />
			</button>
			<h2>Archived</h2>
		</header>
		<ul class="thread-family">
			<${For} each=${() => archivedThreads}>
				${(thread) => html`<${ThreadItem} thread=${() => thread} archived />`}
			<//>
		</ul>
	`
}

function NewRow(props) {
	return html`
		<li>
			<button
				type="button"
				class="row"
				title=${() => props.title}
				aria-label=${() => props.title}
				onClick=${(event) => props.onPick(event)}
			>
				<span class="plus" aria-hidden="true"><${Icon} name="plus" /></span>
				<span>${() => props.label}</span>
			</button>
		</li>
	`
}

/** Open families stop at an archived parent. Walk both lists so its open children still count, deepest first. */
export function openDescendants(id) {
	const { open, archived } = threadRows()
	const children = Map.groupBy([...open, ...archived], (row) => row.parent)
	const descendants = []
	const visit = (parent) => {
		for (const child of children.get(parent) ?? []) {
			if (homeBot(child.id)) continue
			visit(child.id)
			if (!child.archived) descendants.push(child.id)
		}
	}
	visit(id)
	return descendants
}

/** Stop at the first failure so a parent never goes before its children. */
export async function archiveThreads(ids, canArchive = (_id) => true) {
	for (const [index, id] of ids.entries()) {
		try {
			if (!canArchive(id)) throw new Error('A subthread changed. Check the list before continuing.')
			await archiveThread(id, true)
		} catch (error) {
			throw new Error(`Archived ${index} of ${ids.length}. ${error.message}`, { cause: error })
		}
	}
}

/** A thread's menu, on its row, a bot's row, the title pill and Jump. Only a row offers Open; only a thread's row renames in place. */
export const threadMenu = (id, { open = true, onRename = undefined, jump = false } = {}) => {
	const bot = homeBot(id)
	const insights = server().modules.includes('insights')
	const archived = archivedThreads.some((row) => row.id === id)
	const thread = threadOf(id)
	const descendants = !bot && thread && archivedArrived() ? openDescendants(id) : []
	const mentionsOnly = !!thread?.mentionsOnly
	const openSettings = () => {
		openThread(id)
		openSide(id, 'details', 'settings')
	}
	const renameInDetails = () => {
		openSettings()
		requestAnimationFrame(() => {
			const field = document.querySelector(
				`.thread-settings[data-thread="${id}"] :is(.thread-title input, input.bot-name)`,
			)
			if (!(field instanceof HTMLInputElement)) return
			field.focus()
			field.select()
		})
	}
	return [
		open && { label: 'Open', run: () => openThread(id) },
		bot && { label: 'Settings', run: openSettings },
		insights &&
			bot && {
				label: jump ? 'Insights for this bot' : 'Insights',
				run: () => openInsights(new URLSearchParams({ who: bot.name }).toString()),
			},
		insights &&
			(!bot || jump) && {
				label: jump ? 'Insights for this thread' : 'Insights',
				run: () => {
					openThread(id)
					openSide(id, 'details', 'insights')
				},
			},
		{ label: 'Rename…', run: onRename ?? renameInDetails },
		!bot &&
			server().modules.includes('auto-title') && {
				label: 'Regenerate title',
				run: () => regenerateTitle(id),
			},
		!bot && {
			label: 'Fork',
			run: async () => {
				const { entries } = await api(`/api/threads/${id}?last=1`)
				const last = entries.at(-1)
				if (last) await fork(id, last.id)
			},
		},
		{
			label: 'Copy link',
			run: () => copyText(new URL(hrefOf(id), location.href).href),
		},
		server().modules.includes('schedule') && {
			label: 'Schedule a task…',
			run: () => openTaskForm(id),
		},
		// Mentions-only stops the director picking, so it matters only where it picks between more than one
		!bot &&
			!archived &&
			server().modules.includes('director') &&
			(thread?.agents.length ?? 0) > 1 && {
				label: mentionsOnly ? 'Answer without mentions too' : 'Answer only when mentioned',
				run: () => setMentionsOnly(id, !mentionsOnly),
			},
		null,
		!bot && {
			label: archived ? 'Unarchive' : 'Archive',
			run: () => archiveThread(id, !archived),
		},
		descendants.length > 0 && {
			label: `Archive with ${descendants.length} ${descendants.length === 1 ? 'subthread' : 'subthreads'}`,
			run: () => archiveThreads([...descendants, id]),
		},
	]
}

/** An answer or failure only needs a look while it's unread. */
export const stateOf = (thread) =>
	['waiting', 'working', 'offline'].includes(thread.status) || thread.unread
		? thread.status
		: 'idle'

const live = ['waiting', 'error', 'working', 'offline', 'done']
export const urgency = (state) => {
	const rank = live.indexOf(state)
	return rank < 0 ? live.length : rank
}

/** Details and the bot card show the same five, most urgent first, newest within a state. */
export const previewThreads = (ids) => {
	// Rank plain feed rows; only the five shown need live store fields.
	const records = threadRecords()
	return ids
		.map((id) => records.get(id))
		.filter((thread) => thread && live.includes(stateOf(thread)))
		.sort(
			(left, right) => urgency(left.status) - urgency(right.status) || right.latest - left.latest,
		)
		.slice(0, 5)
		.map((thread) => threadOf(thread.id))
}

export function ThreadItem(props) {
	const [editing, setEditing] = createSignal(false)
	const address = () => props.address && addressOf(props.address)
	const selected = () => props.selection?.selected().has(props.thread.id)
	return html`
		<li
			class=${() => ({ selected: selected() })}
			title=${() => (cards ? undefined : props.thread.title)}
			style=${() => `--depth: ${props.depth ?? 0}`}
		>
			<a
				class="row"
				aria-description=${() => (selected() ? 'Selected' : undefined)}
				href=${() => {
					const target = address()
					return target ? messageHref(target.thread, target.message) : hrefOf(props.thread.id)
				}}
				aria-current=${() =>
					page().kind === 'threads' && props.thread.id === current() ? 'page' : undefined}
				onClick=${(event) => {
					if (editing()) return event.preventDefault()
					if (props.selection?.click(event, props.thread.id)) return
					if (!address() || !followMessage(event)) followThread(event, props.thread.id)
				}}
				ref=${withMenu(() => threadMenu(props.thread.id, { onRename: () => setEditing(true) }))}
			>
				<${Dot} state=${() => props.state ?? props.thread.status} />
				<${Show}
					when=${editing}
					fallback=${html`<span style=${() => tintOf(props.thread.id)}>${() => shownTitle(props.thread.id, props.thread.title)}</span>`}
				>
					<${EditInPlace}
						class="bare"
						aria-label="Thread title"
						title="Rename this thread"
						focused
						value=${() => props.thread.title}
						onSave=${(next) => renameThread(props.thread.id, next)}
						onDone=${(_e) => setEditing(false)}
					/>
				<//>
				<${Show} when=${() => props.statusLabel}><small>${() => props.statusLabel}</small><//>
				<${Show} when=${() => props.parentTitle}>
					<small class="parent-title" title=${() => props.parentTitle}
						>${() => props.parentTitle}</small
					>
				<//>
				<${Show} when=${() => props.note}><small class="ask">${() => props.note}</small><//>
			</a>
			<${Show} when=${() => props.count}>
				<button
					type="button"
					class="small fold"
					aria-expanded=${() => String(!!props.open)}
					aria-label=${() => `${props.open ? 'Hide' : 'Show'} ${props.count} ${props.count === 1 ? 'quiet thread' : 'quiet threads'} under ${props.thread.title}`}
					onClick=${(event) => props.onFold(event)}
				>
					${() => props.count}
				</button>
			<//>
			<${Show} when=${() => !editing()}>
				<${HoverCard} content=${() => html`<${ThreadCard} thread=${() => props.thread} />`} />
			<//>
			<${Show} when=${() => !homeBot(props.thread.id) && !editing()}>
				<button
					type="button"
					class="small"
					title=${() => (props.archived ? 'Bring this thread back' : 'Archive this thread')}
					onClick=${() => archiveThread(props.thread.id, !props.archived).catch(report)}
				>
					${() => (props.archived ? 'Unarchive' : 'Archive')}
				</button>
			<//>
		</li>
	`
}

/** Where an agent works: its folder, under its runner's own when relative */
const workingIn = (to) => {
	const runner = runners.find((runner) => runner.name === to.runner)
	const root = runner?.dir
	const dir = to.dir ?? root
	if (!dir) return
	return homeShort(/^([/\\]|[A-Za-z]:)/.test(dir) || !root ? dir : `${root}/${dir}`, runner?.home)
}

function ThreadCard(props) {
	const agents = () => props.thread.agents.map((agent) => agent.to).filter(Boolean)
	const labels = () => [
		...new Set(
			agents().map((to) =>
				to.model
					? formatAgent({
							...to,
							thinking: to.thinking === 'off' ? undefined : to.thinking,
						})
					: shownTo(to),
			),
		),
	]
	const folders = () => [...new Set(agents().map(workingIn).filter(Boolean))]
	const [messages, setMessages] = createSignal(/** @type {any[]} */ ([]))
	createEffect(
		() => [props.thread.id, props.thread.latest],
		([id]) => {
			let gone = false
			api(`/api/threads/${id}?last=2`).then(
				({ entries }) =>
					gone ||
					setMessages(
						entries.filter((entry) => entry.kind === 'arbe.message').map((entry) => entry.data),
					),
				() => {},
			)
			return () => {
				gone = true
			}
		},
	)
	const last = () => messages().findLast((message) => !message.error)
	// A thread this page has open is already followed; any other is followed while its card shows, from its last message on
	const followed = feedView(
		() =>
			props.thread.status === 'working' &&
			!doing[props.thread.id] &&
			`agents/${props.thread.id}?from=${props.thread.latest}`,
	)
	const tool = () =>
		(doing[props.thread.id]
			? Object.values(doing[props.thread.id])
			: followed().flatMap((row) => (row.live ? [row.live] : []))
		)
			.map((live) => live.run && live.tools?.at(-1)?.name)
			.find(Boolean)
	const status = () => {
		if (props.thread.status === 'working') {
			const since = messages().at(-1)?.createdAt
			const name = tool()
			return [name ? `running ${name}` : 'working', since && lasted(Date.parse(since))]
				.filter(Boolean)
				.join(', ')
		}
		if (props.thread.status !== 'error') return ''
		const error = messages()
			.findLast((message) => message.error)
			?.body?.trim()
		return error?.split(/\n/)[0] || 'failed'
	}
	return html`
		<p>${() => shownTitle(props.thread.id, props.thread.title)}</p>
		<${Show} when=${last}>
			<div>
				<p>
					<span style=${() => colorOf(last().author)}>${() => shortLabel(last().author)}</span>
					<${Show} when=${() => props.thread.status !== 'working'}>
						<time>${() => agoNow(Date.parse(last().createdAt))}</time>
					<//>
				</p>
				<p>${() => excerpt(last().body)}</p>
			</div>
		<//>
		<${Show} when=${status}>
			<p data-status=${() => props.thread.status}>${status}</p>
		<//>
		<${For} each=${labels}>${(label) => html`<small>${label}</small>`}<//>
		<${For} each=${folders}>${(folder) => html`<small>${folder}</small>`}<//>
	`
}
