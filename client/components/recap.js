/**
 * A thread's recap, as a column beside it: a checklist of where the thread stands, a row per topic, its links
 * scrolling the thread to the message behind it. A topic that names a thread whose agent is running right now shows
 * that thread's working dot, as the thread list does; the recap itself never says what's running. The column being open is what keeps the recap written; while it's rewritten,
 * the refresh button's icon turns.
 */
import html from '@solidjs/html'
import { For, Show, untrack } from 'solid-js'
import { PageTabs, SideToggle } from '../side.js'
import { Panes } from './panes.js'
import { Icon } from './icons.js'
import { Dot } from './dot.js'
import { api, feedItem } from '../feed.js'
import { threadOf } from '../lists.js'
import { followThread } from '../router.js'
import { inline } from '../markdown.js'
import { busy, Busy } from '../busy.js'
import { followMessage, links } from './thread.js'
import { addressOf } from '../address.js'

export function Recap(props) {
	// One thread for this column's whole life
	const id = untrack(() => props.id)
	const page = feedItem(() => `recap/${id}`)
	const rewrite = busy(() => api(`/api/threads/${id}/recap`, {}))
	// Turning while this column asked, or while the recap is rewritten after an answer
	const state = () => rewrite.state() || (page()?.writing ? 'busy' : '')
	const writing = () => state() === 'busy'
	return html`
		<aside class="side recap" aria-label="Recap">
			<${Panes}
				title="Recap"
				head=${html`<${PageTabs} id=${id} />`}
				actions=${html`<button
					type="button"
					class="ghost small"
					aria-label=${() => (writing() ? 'Writing the recap' : 'Write it now')}
					title=${() => (writing() ? 'Writing…' : 'Write the recap now')}
					disabled=${writing}
					aria-busy=${() => writing()}
					onClick=${(_event) => rewrite()}
				>
					<${Busy} state=${state}><${Icon} name="again" /><//>
				</button>`}
				closer=${(_) => html`<${SideToggle} id=${id} />`}
			>
				<${Show}
					when=${() => page()?.page}
					fallback=${html`<p class="mute">
						${() =>
							!page()
								? 'Reading…'
								: page().writing
									? 'Writing the recap…'
									: 'No recap yet. It is written after the next answer, or now with ↻.'}
					</p>`}
				>
					<${Page} text=${() => page().page} />
				<//>
				<${Show} when=${() => page()?.writtenAt}>
					<p class="mute">
						<small
							>${() =>
								`From messages 0 to ${page().through - 1}, ${new Date(page().writtenAt).toLocaleString()}`}</small
						>
					</p>
				<//>
			<//>
		</aside>
	`
}

/** A page's lines as topics: done or open, what it says, the messages behind it */
export const topicsOf = (page) =>
	page
		.split('\n')
		.map((line) => line.match(/^- \[([ x])\] (.*)$/))
		.filter(Boolean)
		.map(([, mark, text]) => ({
			done: mark === 'x',
			text: text
				.replace(MESSAGE_LINK, '')
				.replace(/[\s,;]+$/, '')
				.trim(),
			at: [...text.matchAll(MESSAGE_LINK)].map((link) => link[1]),
		}))
/** A recap's link to a message, `[#34](/?thread=12&message=34)`, its address the link */
const MESSAGE_LINK = /\[#\d+\]\((\/?\?thread=\d+&message=\d+)\)/g

/** The checklist; a link to a message scrolls its thread there, one to a thread opens it */
const Page = (props) => html`
	<ul
		class="rows"
		onClick=${(event) => {
			const link = event.target.closest('a')
			if (link?.dataset.thread) return followThread(event, Number(link.dataset.thread))
			followMessage(event)
		}}
	>
		<${For} each=${() => topicsOf(props.text)}>${(topic) => html`<${Topic} topic=${topic} />`}<//>
	</ul>
`

/** A topic's row: the check when done, else a dot that works while a thread it names does */
function Topic(props) {
	const said = inline(props.topic.text, links)
	const working = () =>
		[...said.matchAll(/data-thread="(\d+)"/g)].some(
			(link) => threadOf(Number(link[1]))?.status === 'working',
		)
	return html`
		<li class=${() => ({ mute: props.topic.done && !working() })}>
			<${Show}
				when=${() => props.topic.done && !working()}
				fallback=${html`<${Dot} state=${() => (working() ? 'working' : '')} />`}
			>
				<${Icon} name="check" />
			<//>
			<div>
				<${Text} html=${said} />
				<small
					>${props.topic.at.map((at) => [' ', html`<a href=${at}>#${addressOf(at)?.message}</a>`])}</small
				>
			</div>
		</li>
	`
}

const Text = (props) => html`<span innerHTML=${props.html} />`
