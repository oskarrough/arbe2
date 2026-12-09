/** What needs you, open questions from `inbox` and unread failures from `threads`; then unread answers, folded under Finished. */
import html from '@solidjs/html'
import { createEffect, createSignal, For, Show, untrack } from 'solid-js'
import { feedItem } from './feed.js'
import { colorOf, tintOf } from './hues.js'
import {
	askerOf,
	dismissQuestion,
	homeOf,
	inboxQuestionKey,
	inboxQuestions,
	inboxTitle,
	inboxUnread,
	inboxWaits,
	markRead,
	threadRows,
	titleOf,
} from './lists.js'
import { current, openThread } from './router.js'
import { isPerson, server } from './server.js'
import { Body, followMessage, Images, Lightbox, links, messageHref } from './thread.js'
import { lightboxes } from './images.js'
import { authorLabel } from './agent.js'
import { Composer } from './composer.js'
import { topicsOf } from './recap.js'
import { inline, nameAt, questionName } from './markdown.js'
import { Notice, report } from './notice.js'
import { Stamp } from './time.js'
import { Icon } from './icons.js'
import { Dot } from './dot.js'

const [openQuestionKey, setOpenQuestionKey] = createSignal(null)
/** Whether Finished is open; it stays open between visits while you catch up, and folds again once it's empty */
const [catchingUp, setCatchingUp] = createSignal(false)

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const count = (number) => WORDS[number] ?? String(number)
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

/** What needs you, counted; else one quiet line. Answers and finished threads wait under Finished, uncounted here. */
function brief(idle) {
	const waiting = inboxWaits() + inboxUnread().failures.length
	if (waiting)
		return `${count(waiting)} ${waiting === 1 ? 'thing is' : 'things are'} waiting on you.`
	const working = threadRows().open.some(
		(row) =>
			row.status === 'working' ||
			(row.status === 'waiting' && row.agents.some((agent) => agent.status === 'working')),
	)
	return working ? idle.working : idle.quiet
}

export function Inbox() {
	const idle = idleLines()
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
					class="close"
					title="Back to the thread"
					aria-label="Close"
					onClick=${() => openThread(current())}
				>
					<${Icon} name="close" />
				</button>
			</header>
			<ul>
				<li class="room"><${Notice} /></li>
				<li class="brief">${() => brief(idle)}</li>
				<${For} each=${() => inboxQuestions} keyed=${inboxQuestionKey}>
					${(item) => html`<${InboxQuestion} item=${item} />`}
				<//>
				<${For} each=${() => inboxUnread().failures} keyed=${(row) => row.id}>
					${(row) => html`<${FailedRun} row=${row} />`}
				<//>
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

function InboxQuestion(props) {
	const thread = untrack(() => props.item.thread)
	const id = untrack(() => props.item.question.id)
	const data = () => props.item.question.data
	const name = () => questionName(data().body) || 'A question'
	const key = untrack(() => inboxQuestionKey(props.item))
	const open = () => openQuestionKey() === key
	return html`
		<li
			class=${() => ({ mail: true, waits: true, open: open() })}
			data-thread=${thread}
			data-question=${id}
		>
			<${InboxRow} thread=${thread} message=${id} state="waiting" data=${data} preview=${name}>
				<button
					type="button"
					class="small"
					aria-label=${() => `${open() ? 'Close' : 'Answer'}: ${name()}`}
					aria-expanded=${() => String(open())}
					onClick=${() => setOpenQuestionKey((was) => (was === key ? null : key))}
				>
					${() => (open() ? 'Close' : 'Answer')}
				</button>
			<//>
			<${Show} when=${open}>
				<div class="question-detail">
					<div class="question-body">
						<small class="meta">
							<span
								title=${() => data().author}
								style=${() => tintOf(homeOf(data())) || (isPerson(data().author) ? colorOf(data().author) : '')}
							>
								${() => authorLabel(data().author)} asks
							</span>
							<button
								type="button"
								class="ghost small"
								title="Close this question without answering it"
								onClick=${() => dismissQuestion(props.item).catch(report)}
							>
								Dismiss
							</button>
						</small>
						<${Show} when=${() => server().modules.includes('recap')}>
							<${RecapLine} thread=${thread} />
						<//>
						<${Show} when=${() => nameAt(data().body).rest}>
							<${Body} data=${() => ({ ...data(), body: nameAt(data().body).rest })} />
						<//>
						<${Images} images=${() => data().images} />
					</div>
					<${Composer}
						thread=${thread}
						inbox
						re=${id}
						question=${name}
						asks=${() => askerOf(props.item)}
					/>
				</div>
			<//>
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

/** Where the thread stands, in one line: the recap's newest open topic, else its newest */
function RecapLine(props) {
	const page = feedItem(() => `recap/${props.thread}`)
	const line = () => {
		const topics = topicsOf(page()?.page ?? '')
		return (topics.findLast((topic) => !topic.done) ?? topics.at(-1))?.text
	}
	return html`
		<${Show} when=${line}>
			<p class="mute recap-line" innerHTML=${() => inline(line(), links)}></p>
		<//>
	`
}
