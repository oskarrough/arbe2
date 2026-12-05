/** The same thread row in the list, its family, and a bot's other threads. */
import html from '@solidjs/html'
import { homeShort } from './folder.js'
import { Icon } from './icons.js'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import {
	archivedThreads,
	archiveThread,
	pauseThread,
	bots,
	colorOf,
	current,
	feedView,
	followThread,
	fork,
	homeBot,
	hrefOf,
	inboxWaits,
	inboxQuestions,
	api,
	openInbox,
	openThread,
	page,
	renameThread,
	runners,
	server,
	sidebarReady,
	threadOf,
	threadRows,
} from './server.js'
import { Dot } from './dot.js'
import { doing, shortLabel, formatAgent, writtenTo } from './agent.js'
import { agoNow, lasted } from './time.js'
import { report } from './notice.js'
import { EditInPlace } from './edit-in-place.js'
import { copyText } from './copy-text.js'
import { withMenu } from './menu.js'
import { onPhone, openSide } from './side.js'
import { openTaskForm, ScheduledTaskList } from './schedule.js'
import { RunnersButton, Settings } from './settings.js'
import { BotItem, NewBot } from './bot.js'
import { SearchField } from '../modules/search/client.js'
import { cards, HoverCard, HoverFrame } from './hover-card.js'
import { FootUpdate } from './version.js'
import { addressOf } from './address.js'
import { followMessage, messageHref } from './thread.js'
import { questionName } from './markdown.js'

/** Whether New bot's name field shows at the top of the bots; jump.js opens it too */
export const [creatingBot, setCreatingBot] = createSignal(false)

/** Whether the Archived page has the list's place; New bot from Jump leaves it */
const [archivedPage, setArchivedPage] = createSignal(false)
export { setArchivedPage }

export function ThreadList() {
	const newestQuestion = createMemo(() => questionName(inboxQuestions[0]?.question.data.body))
	const archivedTitles = createMemo(
		() => new Map(threadRows().archived.map((row) => [row.id, row.title])),
	)
	/** Most recently answered first, anywhere, not only at home; a bot that's never answered sits last, oldest-made first */
	const sortedBots = () =>
		bots.toSorted((a, b) =>
			a.answeredAt && b.answeredAt
				? a.answeredAt < b.answeredAt
					? 1
					: -1
				: a.answeredAt
					? -1
					: b.answeredAt
						? 1
						: a.home - b.home,
		)
	return html`
		<nav class="thread-list" aria-label="Threads">
			<${HoverFrame} />
			<${Show}
				when=${() => !archivedPage()}
				fallback=${html`<${ArchivedPage} onBack=${(_e) => setArchivedPage(false)} />`}
			>
				<menu>
					<${Show} when=${() => server().modules.includes('search')}>
						<${SearchField} />
					<//>
					<${NewRow}
						label="Thread"
						title="New thread"
						current=${() => page().kind === 'threads' && !current()}
						onPick=${(_e) => openThread(null)}
					/>
					<${Show} when=${() => server().modules.includes('bots')}>
						<${NewRow} label="Bot" title="New bot" onPick=${(_e) => setCreatingBot(true)} />
					<//>
				</menu>
				<${Show} when=${() => sidebarReady()}>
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
										<small class="pill" aria-hidden="true">${inboxWaits}</small>
									<//>
									<${Show} when=${newestQuestion}>
										<small class="ask" id="inbox-ask">${newestQuestion}</small>
									<//>
								</button>
							</li>
						</menu>
					<//>
					<${Show} when=${() => server().modules.includes('bots')}>
						<h2>Bots</h2>
						<ul>
							<${Show} when=${() => creatingBot()}
								><${NewBot} onDone=${(_e) => setCreatingBot(false)}
							/><//>
							<${For} each=${sortedBots}>${(bot) => html`<${BotItem} bot=${() => bot} />`}<//>
						</ul>
						<h2>Threads</h2>
					<//>
					<ul>
						<${For}
							each=${() =>
								threadRows()
									.open.filter((row) => !homeBot(row.id) && !threadOf(row.parent))
									.map((row) => threadOf(row.id))
									.filter(Boolean)}
						>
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
				<${Settings} />
				<${RunnersButton} />
				<${Show} when=${() => server().modules.includes('schedule')}><${ScheduledTaskList} /><//>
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

/** A quiet line above a browser's sidebar foot, never in arbe desktop: its card shows the app and one download */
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

function ArchivedPage(props) {
	return html`
		<header>
			<button
				type="button"
				class="ghost small"
				aria-label="Back to threads"
				onClick=${() => props.onBack()}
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
				aria-current=${() => (props.current ? 'page' : undefined)}
				title=${() => props.title}
				aria-label=${() => props.title}
				onClick=${() => props.onPick()}
			>
				<span class="plus" aria-hidden="true"><${Icon} name="plus" /></span>
				<span>${() => props.label}</span>
			</button>
		</li>
	`
}

/**
 * A thread's menu, and a bot's, which is its home's: the same items in the same order on a row's right-click or long
 * press, the title pill and its "…", and Cmd-K. Only a row offers Open; the others are already on it. A row passes its
 * own onRename to edit itself in place; without one, Rename opens the details with the title or bot name field ready.
 * A bot's home leaves out what belongs to a thread: a new title, forking, mentions only and archiving; it adds Settings.
 */
export const threadMenu = (id, { open = true, onRename } = {}) => {
	const bot = !!homeBot(id)
	const archived = archivedThreads.some((row) => row.id === id)
	const paused = !!threadOf(id)?.paused
	return [
		open && { label: 'Open', run: () => openThread(id) },
		bot && {
			label: 'Settings',
			run: () => {
				openThread(id)
				openSide(id, 'details')
			},
		},
		{ label: 'Rename…', run: onRename ?? (() => rename(id)) },
		// The details' Regenerate: the model writes a new title, over one set by hand too
		!bot &&
			server().modules.includes('auto-title') && {
				label: 'Regenerate title',
				run: () => api(`/api/threads/${id}/auto-title`, {}),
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
		// Pausing stops the director picking, so it matters only where it picks between more than one
		!bot &&
			!archived &&
			server().modules.includes('director') &&
			(threadOf(id)?.agents.length ?? 0) > 1 && {
				label: paused ? 'Answer without mentions too' : 'Answer only when mentioned',
				run: () => pauseThread(id, !paused),
			},
		null,
		!bot && {
			label: archived ? 'Unarchive' : 'Archive',
			run: () => archiveThread(id, !archived),
		},
	]
}
/** Opens the thread with its details, its title or bot name field ready to type in */
export const rename = (id) => {
	openThread(id)
	openSide(id, 'details')
	const label = homeBot(id) ? 'Bot name' : 'Thread title'
	requestAnimationFrame(() => {
		const field = document.querySelector(`input[aria-label="${label}"]`)
		if (!(field instanceof HTMLInputElement)) return
		// It sits in the folded Settings
		const fold = field.closest('details')
		if (fold) fold.open = true
		field.focus()
		field.select()
	})
}

export function ThreadItem(props) {
	/** Whether this row's own title is open for editing, right where it sits; the row keeps its size either way */
	const [editing, setEditing] = createSignal(false)
	const address = () => props.address && addressOf(props.address)
	return html`
		<li
			title=${() => (cards ? undefined : props.thread.title)}
			style=${() => `--depth: ${props.depth ?? 0}`}
		>
			<a
				class="row"
				href=${() => (address() ? messageHref(address().thread, address().message) : hrefOf(props.thread.id))}
				aria-current=${() =>
					page().kind === 'threads' && props.thread.id === current() ? 'page' : undefined}
				onClick=${(event) => {
					if (editing()) event.preventDefault()
					else if (!address() || !followMessage(event)) followThread(event, props.thread.id)
				}}
				ref=${withMenu(() => threadMenu(props.thread.id, { onRename: () => setEditing(true) }))}
			>
				<${Dot} state=${() => props.state ?? props.thread.status} />
				<${Show} when=${editing} fallback=${html`<span>${() => props.thread.title}</span>`}>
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

/** A message's opening words as plain text: up to its first code block, without markdown's marks */
const excerpt = (body = '') =>
	(body.split(/^\s*(?:```|~~~)/m)[0].trim() || body)
		.replace(/`|\*\*|^\s*(?:#+|>|[-*]|\d+\.)\s/gm, '')
		.replace(/\s+/g, ' ')
		.trim()

/** What a thread's row can't say: its whole title, the last thing said in it, what a working one is doing or why a failed one stopped, and where its agents run */
function ThreadCard(props) {
	const agents = () => props.thread.agents.filter((agent) => agent.to)
	/** The thread's last two messages, read again as new ones land */
	const [said, setSaid] = createSignal(/** @type {any[]} */ ([]))
	createEffect(
		() => [props.thread.id, props.thread.latest],
		([id]) => {
			let gone = false
			api(`/api/threads/${id}?last=2`).then(
				({ entries }) =>
					gone ||
					setSaid(
						entries.filter((entry) => entry.kind === 'arbe.message').map((entry) => entry.data),
					),
				() => {},
			)
			return () => {
				gone = true
			}
		},
	)
	const last = () => said().findLast((message) => !message.error)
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
			const since = said().at(-1)?.createdAt
			return [tool() ? `running ${tool()}` : 'working', since && lasted(Date.parse(since))]
				.filter(Boolean)
				.join(', ')
		}
		if (props.thread.status !== 'error') return ''
		const error = said()
			.findLast((message) => message.error)
			?.body?.trim()
		return error?.split(/\n/)[0] || 'failed'
	}
	return html`
		<p>${() => props.thread.title}</p>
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
		<${For}
			each=${() => [
				...new Set(
					agents().map((agent) =>
						agent.to.model
							? formatAgent({
									...agent.to,
									thinkingLevel:
										agent.to.thinkingLevel === 'off' ? undefined : agent.to.thinkingLevel,
								})
							: writtenTo(agent.to),
					),
				),
			]}
		>
			${(to) => html`<small>${to}</small>`}
		<//>
		<${For}
			each=${() => [
				...new Set(
					agents()
						.map((agent) => workingIn(agent.to))
						.filter(Boolean),
				),
			]}
		>
			${(folder) => html`<small>${folder}</small>`}
		<//>
	`
}
