/** What needs you, open questions from `inbox` and unread failures from `threads`; then unread answers, folded under Finished. */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js'
import { api, feedView } from '../feed.js'
import { server } from '../server.js'
import { shortLabel } from '../agent.js'
import { tintOf } from '../hues.js'
import { excerpt } from '../markdown.js'
import { messageText } from '../message-text.js'
import {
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
import { current, followThread, hrefOf, openThread } from '../router.js'
import { followMessage, Lightbox, messageHref, QuestionCard } from './thread.js'
import { lightboxes } from '../images.js'
import { Notice, report } from './notice.js'
import { agoNow, Stamp, withinHours } from '../time.js'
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
	const idle = idleLines()
	const activity = () => server().modules.includes('house')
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
			class="thread current inbox"
			aria-label="Inbox"
			ref=${(element) => lightboxes.set(element, openImages)}
		>
			<header>
				<h2 class="title">
					<button type="button" class="ghost thread-name">
						<span>${inboxTitle}</span>
					</button>
				</h2>
				<button
					type="button"
					class="ghost close"
					title="Back to the thread"
					aria-label="Close"
					onClick=${() => openThread(current())}
				>
					<${Icon} name="close" />
				</button>
			</header>
			<ul>
				<li class="room"><${Notice} /></li>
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
				class="thread-link"
				href=${() => messageHref(props.thread, props.message)}
				onClick=${followMessage}
				>${() => titleOf(props.thread)}</a
			>
			<${InboxWhen} data=${() => props.data} />
			<${Show} when=${() => props.preview}>
				<span class="preview">${() => props.preview}</span>
			<//>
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
				preview=${() => newest().opening || 'An answer with no words'}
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
									href=${() => messageHref(thread, answer().id)}
									onClick=${followMessage}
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

/** One message per open thread, including read answers and children that have no sidebar row. */
const recent = `select thread.id as thread_id, message.id, message.at, substr(message.body, 1, 320) as body
	from arbe_threads thread join arbe_messages message on message.id = (
		select max(id) from arbe_messages where thread_id = thread.id and not withdrawn
		and kind in ('said', 'question', 'answer', 'error') and body != '')
	where not thread.archived and julianday(message.at) >= julianday('now','-1 day')
	order by message.id desc`

const [earlier, setEarlier] = createSignal(false)

function Activity() {
	const [messages, setMessages] = createSignal(null)
	const open = createMemo(() => threadRows().open)
	const latest = createMemo(() => open().reduce((last, row) => Math.max(last, row.latest), 0))
	createEffect(latest, () => {
		let gone = false
		api(`/api/house?sql=${encodeURIComponent(recent)}`).then(
			({ rows }) => {
				if (!gone)
					setMessages(
						rows.map(([id, message, at, body]) => ({ id, message, at: Date.parse(at), body })),
					)
			},
			(error) => {
				if (!gone) report(error)
			},
		)
		return () => {
			gone = true
		}
	})
	// A parent belongs with its active children. Its recent message goes there too, not in both lists.
	const periods = createMemo(() => {
		const available = new Map(open().map((row) => [row.id, row.parent]))
		const running = new Set(
			open()
				.filter((row) => row.agents.some((agent) => agent.status === 'working'))
				.map((row) => row.id),
		)
		const shown = new Set(running)
		for (const id of running) {
			const parent = available.get(id)
			if (available.has(parent)) shown.add(parent)
		}
		const parents = new Map()
		const hour = []
		const older = []
		for (const row of messages() ?? []) {
			if (!available.has(row.id) || running.has(row.id) || !withinHours(row.at, 24)) continue
			if (shown.has(row.id)) {
				parents.set(row.id, row)
				continue
			}
			const group = withinHours(row.at, 1) ? hour : older
			group.push({ ...row, parent: available.get(row.id) })
		}
		const threads = open().filter((row) => shown.has(row.id))
		const children = Map.groupBy(threads, (row) => row.parent)
		const branch = (thread, depth) => {
			const below = children.get(thread.id) ?? []
			return [
				{
					...parents.get(thread.id),
					id: thread.id,
					thread,
					depth,
					running: running.has(thread.id),
					workers: below.length,
				},
				...below.flatMap((child) => branch(child, depth + 1)),
			]
		}
		const working = threads.filter((row) => !shown.has(row.parent)).flatMap((row) => branch(row, 0))
		return { working, hour, older }
	})
	return html`
		<${Show} when=${() => periods().working.length}>
			<li class="activity-heading">Active</li>
			<${For} each=${() => periods().working} keyed=${(row) => row.id}>
				${(row) => html`<${ActivityRow} row=${row} />`}
			<//>
		<//>
		<${Show} when=${() => periods().hour.length}>
			<li class="activity-heading">Last hour</li>
			<${RecentThreads} messages=${() => periods().hour} />
		<//>
		<${Show} when=${() => periods().older.length}>
			<li class="band">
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
	const rows = createMemo(() => {
		const shown = props.messages
		// A recent answer lifts its whole branch. Keep short branches open.
		const ids = new Set(shown.map((row) => row.id))
		const children = Map.groupBy(shown, (row) => row.parent)
		const branch = (row, depth) => {
			const below = branches(children.get(row.id) ?? [], depth + 1)
			const count = below.reduce((sum, child) => sum + child.count + 1, 0)
			const expanded = folds().get(row.id) ?? count <= 3
			return {
				count,
				latest: Math.max(row.message, below[0]?.latest ?? 0),
				rows: [
					{ ...row, depth, count, expanded },
					...(expanded ? below.flatMap((child) => child.rows) : []),
				],
			}
		}
		const branches = (list, depth) =>
			list.map((row) => branch(row, depth)).sort((left, right) => right.latest - left.latest)
		return branches(
			shown.filter((row) => !ids.has(row.parent)),
			0,
		).flatMap((group) => group.rows)
	})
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
	return html`<li class="mail recent" style=${() => ({ '--depth': Math.min(3, row().depth) })}>
		<div class="inbox-row">
			<${Dot} state=${() => (row().running ? 'working' : threadOf(row().id)?.status)} />
			<a
				class="thread-link"
				style=${() => tintOf(row().id)}
				href=${() => (row().message ? messageHref(row().id, row().message) : hrefOf(row().id))}
				onClick=${(event) => (row().message ? followMessage(event) : followThread(event, row().id))}
				>${() => titleOf(row().id)}</a
			>
			<${Show} when=${() => row().at}><small class="when">${() => agoNow(row().at)}</small><//>
			<${Show}
				when=${() => row().running}
				fallback=${() => html`<span class="preview" title=${preview}>${preview}</span>`}
			>
				<${WorkingThread} thread=${() => row().thread} />
			<//>
			${() => props.children}
		</div>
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
