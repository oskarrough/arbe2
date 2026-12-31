/** What needs you, open questions from `inbox` and unread failures from `threads`; then unread answers, folded under Finished. */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from 'solid-js'
import { api, feedView, feedItem } from '../feed.js'
import { activityGroups, recent, recentRows } from '../inbox.js'
import { server } from '../server.js'
import { shortLabel } from '../agent.js'
import { tintOf } from '../hues.js'
import { excerpt } from '../markdown.js'
import { messageText } from '../message-text.js'
import {
	inboxHome,
	inboxQuestionKey,
	inboxQuestions,
	inboxTitle,
	inboxUnread,
	inboxWaits,
	markRead,
	threadOf,
	threadRows,
	titleOf,
} from '../lists.js'
import { closeInbox, hrefOf, page, openThread } from '../router.js'
import { followTextLink, Lightbox, messageHref, QuestionCard, showMessage } from './thread.js'
import { lightboxes } from '../images.js'
import { Notice, report } from './notice.js'
import { agoNow, Stamp, withinHours } from '../time.js'
import { HtmlRow, PinButton } from '../../modules/html/client.js'
import { InboxBot } from '../../modules/inbox-bot/client.js'
import { Icon } from './icons.js'
import { Dot } from './dot.js'

/** Whether Finished is open; it stays open between visits while you catch up, and folds again once it's empty */
const [catchingUp, setCatchingUp] = createSignal(false)

const timestamp = ({ createdAt }) => createdAt && Date.parse(createdAt)

const IDLE_WORKING = [
	'Nothing is waiting on you.',
	'Nothing needs you right now.',
	'Your turn can wait.',
	'The ball is in their court.',
	'Nobody has asked you anything.',
	'You are not the bottleneck.',
	'The work is out of your hands for now.',
	"They're on it.",
	'Your desk is clear.',
	"They'll knock when they need you.",
	'Your silence is holding nothing up.',
	"The errands are running. You needn't.",
	'The familiars are at their work.',
	'Everything is in hand. Not yours, for once.',
	'The spells are cast. Now they simmer.',
	'Work proceeds. It does not require supervision, only patience.',
	'The road goes ever on. Without you, briefly.',
	'A watched thread never finishes.',
	"They'll arrive precisely when they mean to.",
	"Nothing's on fire. I checked.",
	'Second breakfast is not out of the question.',
	'Go look out of a window.',
	'Stand up. Nobody will mind.',
	'Plenty happening, none of it yours.',
	'Think your own thoughts for a while.',
	"Nobody's waiting. Make the most of it.",
	'All is proceeding as foreseen. Roughly.',
	'And now for something completely different: nothing.',
	'Not every hour needs a decision.',
	'Nothing requires your seal.',
	'The machinery hums. You may leave it to hum.',
	'No summons. Carry on.',
]

const IDLE_QUIET = [
	'Nothing is waiting on you, and nothing is running.',
	'The house is quiet.',
	'All threads at rest.',
	'Nothing running. Nothing owed.',
	'The candles are out. The work is done.',
	'Even the familiars are asleep.',
	'Calm waters.',
	'A blank page, if you want one.',
	'Done is a fine place to be.',
	'The fellowship has disbanded for the evening.',
	'Not all who wander are behind on email.',
	"Go outside. It'll keep.",
]

const lastLine = { working: '', quiet: '' }
/** A line for each kind of empty inbox, new on every visit and never the one before */
function idleLines() {
	const pick = (lines, key) => {
		const options = lines.filter((line) => line !== lastLine[key])
		return (lastLine[key] = options[Math.floor(Math.random() * options.length)])
	}
	return { working: pick(IDLE_WORKING, 'working'), quiet: pick(IDLE_QUIET, 'quiet') }
}

/** With nothing waiting on you, one quiet line; the title counts what waits. Answers and finished threads wait under Finished. */
function brief(idle) {
	const working = threadRows().open.some(
		(row) =>
			row.status === 'working' ||
			(row.status === 'waiting' && row.agents.some((agent) => agent.status === 'working')),
	)
	return working ? idle.working : idle.quiet
}

export function Inbox() {
	let list
	onSettled(() => animateActivity(list))
	const saved = feedItem(() => server().modules.includes('html') && 'html-inbox-pin')
	const pin = () => saved()?.pin
	const follow = (thread, message) =>
		message ? showMessage(thread, message) : openThread(thread, { backTo: 'inbox' })
	const idle = idleLines()
	const activity = () => server().modules.includes('insights')
	const finished = () => [...inboxUnread().replies, ...inboxUnread().finished]
	createEffect(
		() => finished().length,
		(left) => {
			if (!left) setCatchingUp(false)
		},
	)
	const [viewing, setViewing] = createSignal(null)
	const [images, setImages] = createSignal([])
	const openImages = (image, group) => {
		setImages(group.map((image) => ({ image })))
		setViewing(image)
	}
	return html`
		<article
			class=${() => ['thread inbox', { current: page().kind === 'inbox' }]}
			aria-label="Inbox"
			ref=${(element) => lightboxes.set(element, openImages)}
		>
			<header>
				<h2 class="inbox-title">${inboxTitle}</h2>
				<button
					type="button"
					class="ghost close"
					title="Close"
					aria-label="Close"
					onClick=${closeInbox}
				>
					<${Icon} name="close" />
				</button>
			</header>
			<ul ref=${(element) => (list = element)}>
				<li class="room"><${Notice} /></li>
				<${Show} when=${pin} keyed>
					${(widget) =>
						html` <li class="inbox-widget">
								<button
									class="ghost small"
									onClick=${() => openThread(widget.thread, { widget: widget.name, backTo: 'inbox' })}
								>
									${widget.name}<${Icon} name="expand" />
								</button>
								<${PinButton} widget=${widget} />
							</li>
							<${HtmlRow}
								compact=${true}
								widget=${widget}
								thread=${widget.thread}
								onThread=${follow}
							/>`}
				<//>
				<${Show} when=${() => pin()?.at !== 'inbox'}>
					<${InboxBot} />
					<${Show} when=${() => !inboxWaits() && !activity()}>
						<li class="brief">${() => brief(idle)}</li>
					<//>
					<${For} each=${() => inboxQuestions} keyed=${inboxQuestionKey}>
						${(item) => html`<${InboxQuestion} item=${item} />`}
					<//>
					<${For} each=${() => inboxUnread().failures} keyed=${(row) => row.id}>
						${(row) => html`<${FailedRun} row=${row} />`}
					<//>
					<${Show} when=${activity}><${Activity} /><//>
					<${Show} when=${() => finished().length}>
						<li class="band">
							<button
								type="button"
								class="ghost"
								aria-expanded=${() => String(catchingUp())}
								onClick=${() => setCatchingUp((was) => !was)}
							>
								<span>Finished</span>
								<small>${() => finished().length}</small>
								<${Icon} name="next" />
							</button>
						</li>
						<${Show} when=${catchingUp}>
							<${For} each=${finished} keyed=${(row) => row.id}>
								${(row) => html`<${FinishedThread} row=${row} />`}
							<//>
						<//>
					<//>
				<//>
			</ul>
			<${Lightbox} images=${images} image=${viewing} onPick=${setViewing} />
		</article>
	`
}

/** The row goes to the message; its separate action stays in the inbox. */
function InboxRow(props) {
	return html`
		<div class="inbox-row">
			<${Dot} state=${() => props.state} />
			<a
				draggable="false"
				data-thread=${() => (props.message ? undefined : props.thread)}
				href=${() => (props.message ? messageHref(props.thread, props.message) : hrefOf(props.thread))}
				onClick=${followTextLink}
			>
				<span class="thread-link" style=${() => props.tint}>${() => titleOf(props.thread)}</span>
				<${Show} when=${() => props.data}><${InboxWhen} data=${() => props.data} /><//>
				<${Show} when=${() => props.at}><small class="when">${() => agoNow(props.at)}</small><//>
				<${Show} when=${() => props.running}>
					<${WorkingThread} thread=${() => props.running} />
				<//>
				<${Show} when=${() => !props.running && props.preview}>
					<span class="preview" title=${() => props.preview}>${() => props.preview}</span>
				<//>
			</a>
			${() => props.children}
		</div>
	`
}

function InboxWhen(props) {
	return html`<small class="when">
		<${Stamp} time=${() => timestamp(props.data)} /><${Icon} name="next" />
	</small>`
}

/** A question, as in its thread, with its thread's title first */
function InboxQuestion(props) {
	const thread = untrack(() => props.item.thread)
	const id = untrack(() => props.item.question.id)
	return html`
		<li class="mail asks" data-thread=${thread} data-question=${id}>
			<${QuestionCard} item=${() => props.item} thread=${thread} />
		</li>
	`
}

/** One line per thread: its newest unread answer, which the line opens */
function FinishedThread(props) {
	const thread = untrack(() => props.row.id)
	const newest = () => props.row.unread.answers[0]
	return html`
		<li class="mail" data-thread=${thread}>
			<${InboxRow}
				thread=${thread}
				message=${() => newest().id}
				state="done"
				data=${newest}
				preview=${() => excerpt(newest().opening) || 'An answer with no words'}
			/>
		</li>
	`
}

/** A thread whose newest unread is a failure, with up to three lines, and a Dismiss that marks it read */
function FailedRun(props) {
	const thread = untrack(() => props.row.id)
	const unread = () => props.row.unread
	const newest = () => unread().answers[0]
	return html`
		<li class="mail failed" data-thread=${thread}>
			<${InboxRow} thread=${thread} message=${() => newest().id} state="error" data=${newest}>
				<ul class="answer-lines">
					<${For} each=${() => unread().answers} keyed=${(answer) => answer.id}>
						${(answer) => html`
							<li>
								<a
									class="answer-line"
									draggable="false"
									href=${() => messageHref(thread, answer().id)}
									onClick=${followTextLink}
								>
									<span class="preview"
										>${() => answer().opening || (answer().failed ? 'Run failed' : 'An answer with no words')}</span
									>
									<${InboxWhen} data=${answer} />
								</a>
							</li>
						`}
					<//>
					<${Show} when=${() => unread().more}>
						<li><small>+${() => unread().more} more</small></li>
					<//>
				</ul>
				<button
					type="button"
					class="ghost small"
					title="Mark it read"
					onClick=${() => markRead(thread).catch(report)}
				>
					Dismiss
				</button>
			<//>
		</li>
	`
}

const [earlier, setEarlier] = createSignal(false)

/** A thread changes elements when it crosses a heading. Follow its id, relative to the first
 * heading so a question opening above Activity doesn't move every row twice. */
function animateActivity(list) {
	let positions = new Map()
	const move = () => {
		const previous = positions
		positions = new Map()
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
		const rows = list.querySelectorAll(':scope > [data-activity]')
		for (const row of rows) {
			positions.set(row.dataset.activity, {
				top: row.offsetTop - rows[0].offsetTop,
				left: row.offsetLeft - rows[0].offsetLeft,
			})
		}
		for (const row of rows) {
			const from = previous.get(row.dataset.activity)
			const { top, left } = positions.get(row.dataset.activity)
			if (!from || (from.top === top && from.left === left)) continue
			row.animate(
				[{ translate: `${from.left - left}px ${from.top - top}px` }, { translate: '0 0' }],
				{ duration: 230, easing: 'ease-out', composite: 'add' },
			)
		}
	}
	move()
	const changes = new MutationObserver(move)
	changes.observe(list, { childList: true })
	return () => changes.disconnect()
}

function Activity() {
	const [messages, setMessages] = createSignal(null)
	const open = createMemo(() => {
		const home = inboxHome()
		const { open } = threadRows()
		return home ? open.filter((row) => row.id !== home) : open
	})
	const latest = createMemo(() => open().reduce((last, row) => Math.max(last, row.latest), 0))
	createEffect(latest, (through) => {
		let gone = false
		api(`/api/insights?sql=${encodeURIComponent(recent)}`).then(
			({ rows }) => {
				if (!gone)
					setMessages({
						through,
						rows: rows.map(([id, message, at, body]) => ({
							id,
							message,
							at: Date.parse(at),
							body,
						})),
					})
			},
			(error) => {
				if (gone) return
				setMessages((previous) => previous && { ...previous, through })
				report(error)
			},
		)
		return () => {
			gone = true
		}
	})
	// Don't drop a finished thread into its old place while its answer is on the way.
	const periods = createMemo((previous) => {
		if (previous && messages() && messages().through !== latest()) return previous
		return activityGroups(open(), messages()?.rows ?? [], withinHours)
	})
	return html`
		<${Show} when=${() => periods().working.length}>
			<li class="activity-heading" data-activity="active">Active</li>
			<${For} each=${() => periods().working} keyed=${(row) => row.id}>
				${(row) => html`<${ActivityRow} row=${row} />`}
			<//>
		<//>
		<${Show} when=${() => periods().hour.length}>
			<li class="activity-heading" data-activity="hour">Last hour</li>
			<${RecentThreads} messages=${() => periods().hour} />
		<//>
		<${Show} when=${() => periods().older.length}>
			<li class="band" data-activity="earlier">
				<button
					type="button"
					class="ghost"
					title="From 1 to 24 hours ago"
					aria-expanded=${() => String(earlier())}
					onClick=${() => setEarlier((was) => !was)}
				>
					<span>Earlier</span>
					<small>${() => periods().older.length}</small>
					<${Icon} name="next" />
				</button>
			</li>
			<${Show} when=${earlier}><${RecentThreads} messages=${() => periods().older} /><//>
		<//>
		<${Show}
			when=${() => messages() && !periods().working.length && !periods().hour.length && !periods().older.length && !inboxWaits()}
		>
			<li class="brief">No activity in the last 24 hours.</li>
		<//>
	`
}

function RecentThreads(props) {
	const [folds, setFolds] = createSignal(new Map())
	const rows = createMemo(() => recentRows(props.messages, folds()))
	return html`
		<${For} each=${rows} keyed=${(row) => row.id}>
			${(row) =>
				html`<${ActivityRow} row=${row}>
					<${Show} when=${() => row().count > 0}>
						<button
							type="button"
							class="ghost small"
							aria-expanded=${() => String(row().expanded)}
							onClick=${() => setFolds((previous) => new Map(previous).set(row().id, !row().expanded))}
						>
							${() => (row().expanded ? 'Fold' : `${row().count} more`)}
						</button>
					<//>
				<//>`}
		<//>
	`
}

function ActivityRow(props) {
	const row = () => props.row
	const preview = () =>
		row().body
			? excerpt(row().body.replace(/\[([^\]]+)\]\([^)]*(?:\)|$)/g, '$1'))
			: row().workers === 1
				? '1 active thread'
				: `${row().workers} active threads`
	return html`<li
		class="mail recent"
		data-activity=${() => row().id}
		style=${() => ({ '--depth': Math.min(3, row().depth) })}
	>
		<${InboxRow}
			thread=${() => row().id}
			message=${() => row().message}
			state=${() => (row().running ? 'working' : threadOf(row().id)?.status)}
			tint=${() => tintOf(row().id)}
			at=${() => row().at}
			running=${() => row().running && row().thread}
			preview=${preview}
			>${() => props.children}<//
		>
	</li>`
}

/** Only follow the active threads, and only while this page is open. */
function WorkingThread(props) {
	const thread = () => props.thread
	const agents = feedView(() => `agents/${thread().id}?from=${thread().latest}`)
	const step = (agent) => {
		const live = agents().find((row) => row.agent === agent.conversation && row.live)?.live
		const tool = live?.tools?.at(-1)
		if (tool?.name === 'send' && (tool.args?.title || tool.args?.thread))
			return `Asking ${tool.args.title ?? titleOf(tool.args.thread)}`
		if (tool) return `Running ${tool.name}`
		if (!live?.run) return 'Working'
		return messageText(live.message) ? 'Writing' : 'Thinking'
	}
	const status = createMemo(() =>
		thread()
			.agents.filter((agent) => agent.status === 'working')
			.map((agent) =>
				agent.name === thread().title ? step(agent) : `${shortLabel(agent.name)} · ${step(agent)}`,
			)
			.join(' · '),
	)
	return html`<span class="preview" title=${status}>${status}</span>`
}
