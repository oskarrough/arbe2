/** Open questions from `inbox`, and unread replies, failures and answers from `threads`. */
import html from '@solidjs/html'
import { createSignal, For, Show, untrack } from 'solid-js'
import {
	askerOf,
	colorOf,
	homeOf,
	isPerson,
	tintOf,
	current,
	dismissQuestion,
	feedItem,
	inboxQuestionKey,
	inboxQuestions,
	inboxTitle,
	inboxUnread,
	inboxWaits,
	markRead,
	openThread,
	server,
	threadRows,
	titleOf,
} from './server.js'
import { Body, Clamp, Images, links, showMessage, ThreadLink } from './thread.js'
import { authorLabel } from './agent.js'
import { Composer } from './composer.js'
import { topicsOf } from './recap.js'
import { inline, nameAt, questionName } from './markdown.js'
import { Notice, report } from './notice.js'
import { Stamp } from './time.js'
import { Icon } from './icons.js'
import { Dot } from './dot.js'

const [openQuestionKey, setOpenQuestionKey] = createSignal(null)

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
	"You've answered everything.",
	"They're on it.",
	"You're caught up.",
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
	'Clean slate.',
]

const IDLE_QUIET = [
	'Nothing is waiting on you, and nothing is running.',
	"Everything's done. Even the bots.",
	'The house is quiet.',
	'All threads at rest.',
	'Nothing running. Nothing owed.',
	'The candles are out. The work is done.',
	'Even the familiars are asleep.',
	'This inbox is no more. It has ceased to be. It is empty.',
	'Calm waters.',
	'A blank page, if you want one.',
	'Done is a fine place to be.',
	'Nothing in, nothing out.',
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

function brief(idle) {
	const waiting = inboxWaits()
	const { replies, finished } = inboxUnread()
	const answered = replies.length
	const done = finished.length
	const working = threadRows().open.filter(
		(row) =>
			row.status === 'working' ||
			(row.kind === 'question' && row.agents.some((agent) => agent.status === 'working')),
	).length
	return [
		waiting
			? `${count(waiting)} ${waiting === 1 ? 'thing is' : 'things are'} waiting on you.`
			: working
				? idle.working
				: idle.quiet,
		answered ? `${count(answered)} ${answered === 1 ? 'reply' : 'replies'}.` : '',
		done ? `${count(done)} finished.` : '',
		working ? `${count(working)} still working.` : '',
	]
		.filter(Boolean)
		.join(' ')
}

export function Inbox() {
	const idle = idleLines()
	return html`
		<article class="thread current inbox" aria-label="Inbox">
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
				<${For} each=${() => inboxUnread().replies} keyed=${(row) => row.id}>
					${(row) => html`<${UnreadAnswer} row=${row} reply />`}
				<//>
				<${For} each=${() => inboxUnread().failures} keyed=${(row) => row.id}>
					${(row) => html`<${FailedRun} row=${row} />`}
				<//>
				<${Show} when=${() => inboxUnread().finished.length}>
					<li class="band"><h3>Finished</h3></li>
				<//>
				<${For} each=${() => inboxUnread().finished} keyed=${(row) => row.id}>
					${(row) => html`<${UnreadAnswer} row=${row} />`}
				<//>
			</ul>
		</article>
	`
}

function InboxMeta(props) {
	return html`
		<small class="meta">
			${() => props.children}
			<${Show} when=${() => props.thread}>
				<span class="title"
					><${ThreadLink} id=${() => props.thread}>${() => titleOf(props.thread)}<//>,</span
				> <//
			><span
				title=${() => props.data.author}
				style=${() => tintOf(homeOf(props.data)) || (isPerson(props.data.author) ? colorOf(props.data.author) : '')}
				>${() => authorLabel(props.data.author)}</span
			>${() => props.says}<${Show} when=${() => props.thread}
				>${', '}<${Stamp} time=${() => timestamp(props.data)}
			/><//>
			<button
				type="button"
				class="ghost small dismiss"
				title=${() => props.dismissTitle}
				onClick=${() => props.onDismiss().catch(report)}
			>
				Dismiss
			</button>
		</small>
	`
}

function InboxQuestion(props) {
	const thread = untrack(() => props.item.thread)
	const id = untrack(() => props.item.question.id)
	const data = () => props.item.question.data
	const name = () => questionName(data().body) || 'A question'
	const key = untrack(() => inboxQuestionKey(props.item))
	const open = () => openQuestionKey() === key
	return html`
		<li class=${() => ({ question: true, open: open() })} data-thread=${thread} data-question=${id}>
			<div class="line">
				<${Dot} state="blocked" />
				<button
					type="button"
					class="ghost in"
					title=${() => (open() ? 'Fold the question' : 'Open the question')}
					aria-expanded=${() => String(open())}
					onClick=${() => setOpenQuestionKey((was) => (was === key ? null : key))}
				>
					${name}
				</button>
				<${ThreadLink} id=${thread}>${() => titleOf(thread)}<//>
				<small><${Stamp} time=${() => timestamp(data())} /></small>
			</div>
			<${Show} when=${open}>
				<${InboxMeta}
					onDismiss=${(_e) => dismissQuestion(props.item)}
					data=${data}
					says=" asks"
					dismissTitle="Close this question without answering it"
				/>
				<${Show} when=${() => server().modules.includes('recap')}>
					<${RecapLine} thread=${thread} />
				<//>
				<${Show} when=${() => nameAt(data().body).rest}>
					<${Body} data=${() => ({ ...data(), body: nameAt(data().body).rest })} />
				<//>
				<${Images} images=${() => data().images} />
				<${Composer}
					thread=${() => thread}
					inbox
					re=${() => id}
					question=${name}
					asks=${() => askerOf(props.item)}
				/>
			<//>
		</li>
	`
}

function FailedRun(props) {
	const thread = untrack(() => props.row.id)
	const failure = () => props.row.unread
	return html`
		<li class="question" data-thread=${thread}>
			<${InboxMeta}
				thread=${thread}
				onDismiss=${(_e) => markRead(thread)}
				data=${failure}
				says=" failed"
				dismissTitle="Mark it read"
			>
				<${Dot} state="error" />
			<//>
			<${Clamp}
				><${Body} data=${() => ({ ...failure(), body: failure().opening, error: true })}
			/><//>
		</li>
	`
}

function UnreadAnswer(props) {
	const thread = untrack(() => props.row.id)
	const answer = () => props.row.unread
	return html`
		<li class=${() => ({ finished: true, reply: Boolean(props.reply) })} data-thread=${thread}>
			<div class="line">
				<${Dot} state="done" />
				<${ThreadLink} id=${thread}>${() => titleOf(thread)}<//>
				<button
					type="button"
					class="ghost in"
					title="Read it in its thread"
					onClick=${() => showMessage(thread, answer().id)}
				>
					${() => answer().opening.replace(/\s+/g, ' ').trim() || 'An answer with no words'}
				</button>
				<small><${Stamp} time=${() => timestamp(answer())} /></small>
			</div>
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
