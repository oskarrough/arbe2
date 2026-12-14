/** The sidebar and the thread row it shares with the details page. */
import html from '@solidjs/html'
import { homeShort } from '../folder.js'
import { Icon } from './icons.js'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { api, feedView } from '../feed.js'
import { colorOf } from '../hues.js'
import {
	archivedThreads,
	bots,
	homeBot,
	inboxQuestions,
	inboxWaits,
	setMentionsOnly,
	renameThread,
	runners,
	sidebarReady,
	threadOf,
	threadRows,
	regenerateTitle,
	shownTitle,
} from '../lists.js'
import {
	archiveThread,
	besideKey,
	columns,
	current,
	followThread,
	fork,
	hrefOf,
	openInbox,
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
import { onPhone, openSide } from '../side.js'
import { openTaskForm, ScheduledButton } from './schedule.js'
import { RunnersButton, Settings } from './settings.js'
import { BotItem, NewBot } from './bot.js'
import { openJump } from './jump.js'
import { cards, HoverCard, HoverFrame } from './hover-card.js'
import { FootUpdate } from './version.js'
import { addressOf } from '../address.js'
import { followMessage, messageHref } from './thread.js'
import { openPicker } from './composer.js'
import { excerpt, questionName } from '../markdown.js'
import { keyHint, onKey } from '../keys.js'

/** Whether New bot's name field shows at the top of the bots; jump.js opens it too */
const [creatingBot, setCreatingBot] = createSignal(false)

/** Whether the Archived page has the list's place; New bot from Jump leaves it */
const [archivedPage, setArchivedPage] = createSignal(false)
export { setCreatingBot, setArchivedPage }

/** What the sidebar's New does: open a new thread and its agent picker */
const startNewThread = (beside) => {
	const shown = columns().filter((id) => id !== null)
	openThread(null, beside && current() ? { beside: shown } : {})
	requestAnimationFrame(() => openPicker())
}
onKey('new', () => startNewThread(false))

export function ThreadList() {
	const newestQuestion = createMemo(() => questionName(inboxQuestions[0]?.question.data.body))
	const archivedTitles = createMemo(
		() => new Map(threadRows().archived.map((row) => [row.id, row.title])),
	)
	const sidebarThreads = () =>
		threadRows()
			.open.filter((row) => !homeBot(row.id) && !threadOf(row.parent))
			.map((row) => threadOf(row.id))
			.filter(Boolean)
	// Latest answer anywhere first; bots without an answer come last, oldest home first.
	const sortedBots = () =>
		bots.toSorted((left, right) => {
			if (!left.answeredAt) return right.answeredAt ? 1 : left.home - right.home
			if (!right.answeredAt) return -1
			return left.answeredAt < right.answeredAt ? 1 : -1
		})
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
									aria-pressed=${() => (onPhone() ? undefined : String(page().kind === 'inbox'))}
									aria-label=${() => {
										const waiting = inboxWaits()
										return waiting ? `Inbox, ${waiting} waiting` : 'Inbox'
									}}
									aria-describedby=${() => (newestQuestion() ? 'inbox-ask' : undefined)}
									onClick=${(_e) => {
										setArchivedPage(false)
										if (!onPhone() && page().kind === 'inbox') openThread(current())
										else openInbox()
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
					<${Show} when=${() => server().modules.includes('bots')}>
						<h2>
							Bots
							<button
								type="button"
								class="ghost small"
								title="New bot"
								aria-label="New bot"
								onClick=${(_e) => setCreatingBot(true)}
							>
								<${Icon} name="plus" />
							</button>
						</h2>
						<ul>
							<${Show} when=${creatingBot}><${NewBot} onDone=${(_e) => setCreatingBot(false)} /><//>
							<${For} each=${sortedBots}>${(bot) => html`<${BotItem} bot=${() => bot} />`}<//>
						</ul>
						<h2>Threads</h2>
					<//>
					<ul>
						<${For} each=${sidebarThreads}>
							${(thread) =>
								html`<${ThreadItem}
									thread=${() => thread}
									parentTitle=${() => archivedTitles().get(thread.parent)}
								/>`}
						<//>
						<${Show} when=${() => archivedThreads.length}>
							<li>
								<button type="button" class="row" onClick=${() => setArchivedPage(true)}>
									<span class="plus" aria-hidden="true"></span>
									Archived
									<small aria-hidden="true">${() => archivedThreads.length}</small>
								</button>
							</li>
						<//>
					</ul>
				<//>
			<//>
			<${GetApp} />
			<footer>
				<${RunnersButton} />
				<${Show} when=${() => server().modules.includes('schedule')}><${ScheduledButton} /><//>
				<${FootUpdate} />
			</footer>
		</nav>
	`
}

const LATEST = 'https://github.com/oskarrough/arbe2/releases/latest/download/'
const HIDE_APP = 'arbe.hideGetApp'
/** The app for this computer: an installer, a disk image, or on Linux the line that installs it where it updates itself */
const app = (() => {
	const platform = /** @type {any} */ (navigator).userAgentData?.platform ?? navigator.platform
	if (/^Win/i.test(platform)) return { os: 'Windows', href: `${LATEST}arbe-desktop-windows.exe` }
	if (/^Mac/i.test(platform) && navigator.maxTouchPoints < 2)
		return { os: 'macOS', href: `${LATEST}arbe-desktop-mac.dmg` }
	if (/Linux/i.test(platform) && !/Android/i.test(navigator.userAgent))
		return { os: 'Linux', command: `curl -fsSL ${LATEST}install.sh | sh` }
})()

/** A quiet line above a browser's sidebar foot, never in the Arbe app: its card shows the app and one download */
function GetApp() {
	const [hidden, setHidden] = createSignal(localStorage.getItem(HIDE_APP) === '1')
	const [copied, setCopied] = createSignal(false)
	const shown = () => app && cards && !(/** @type {any} */ (window).mygo) && !hidden()
	return html`<${Show} when=${shown}>
		<aside>
			<button type="button" class="ghost small">
				<${Icon} name="download" />
				<span>Get the app</span>
			</button>
			<${HoverCard}
				content=${() => html`
					<img
						src="/icons/app.png"
						alt="The Arbe app, a thread and its sidebar"
						width="640"
						height="400"
					/>
					<${Show}
						when=${() => app.href}
						fallback=${html`<button
							type="button"
							class="primary"
							title=${app.command}
							onClick=${() => copyText(app.command).then(() => setCopied(true), report)}
						>
							${() => (copied() ? 'Copied; paste it in a terminal' : 'Copy the install line for Linux')}
						</button>`}
					>
						<button type="button" class="primary" onClick=${() => location.assign(app.href)}>
							Download for ${app.os}
						</button>
					<//>
					<button
						type="button"
						class="ghost small"
						onClick=${() => {
							localStorage.setItem(HIDE_APP, '1')
							setHidden(true)
						}}
					>
						Don’t show again
					</button>
				`}
			/>
		</aside>
	<//>`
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

/** A thread's menu, on its row, a bot's row, the title pill and Jump. Only a row offers Open; only a thread's row renames in place. */
export const threadMenu = (id, { open = true, onRename } = {}) => {
	const bot = !!homeBot(id)
	const archived = archivedThreads.some((row) => row.id === id)
	const thread = threadOf(id)
	const mentionsOnly = !!thread?.mentionsOnly
	const openDetails = () => {
		openThread(id)
		openSide(id, 'details')
	}
	const renameInDetails = () => {
		openDetails()
		focusRenameField(id)
	}
	return [
		open && { label: 'Open', run: () => openThread(id) },
		bot && { label: 'Settings', run: () => (openDetails(), openSettingsFold()) },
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
	]
}

/** Opens the details' Settings fold and brings it into view */
function openSettingsFold() {
	requestAnimationFrame(() => {
		const fold = document.querySelector('details.fold.settings')
		if (!(fold instanceof HTMLDetailsElement)) return
		fold.open = true
		fold.scrollIntoView({ block: 'start', behavior: 'smooth' })
	})
}

function focusRenameField(id) {
	const label = homeBot(id) ? 'Bot name' : 'Thread title'
	requestAnimationFrame(() => {
		const field = document.querySelector(`input[aria-label="${label}"]`)
		if (!(field instanceof HTMLInputElement)) return
		const fold = field.closest('details')
		if (fold) fold.open = true
		field.focus()
		field.select()
	})
}

export function ThreadItem(props) {
	const [editing, setEditing] = createSignal(false)
	const address = () => props.address && addressOf(props.address)
	return html`
		<li
			title=${() => (cards ? undefined : props.thread.title)}
			style=${() => `--depth: ${props.depth ?? 0}`}
		>
			<a
				class="row"
				href=${() => {
					const target = address()
					return target ? messageHref(target.thread, target.message) : hrefOf(props.thread.id)
				}}
				aria-current=${() =>
					page().kind === 'threads' && props.thread.id === current() ? 'page' : undefined}
				onClick=${(event) => {
					if (editing()) event.preventDefault()
					else if (!address() || !followMessage(event)) followThread(event, props.thread.id)
				}}
				ref=${withMenu(() => threadMenu(props.thread.id, { onRename: () => setEditing(true) }))}
			>
				<${Dot} state=${() => props.state ?? props.thread.status} />
				<${Show}
					when=${editing}
					fallback=${html`<span>${() => shownTitle(props.thread.id, props.thread.title)}</span>`}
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
