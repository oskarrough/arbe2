/** The bot's one painting, with a conversation that stays folded until you ask. */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import { feedItem, write } from '#client/feed.js'
import { isOwner } from '#client/server.js'
import { firstModel } from '#client/components/bot.js'
import { agent } from '#client/components/composer.js'
import { ModelButton } from '#client/components/model-picker.js'
import { exactTo } from '#client/to.js'
import { Body, showMessage } from '#client/components/thread.js'
import { Icon } from '#client/components/icons.js'
import { Dot } from '#client/components/dot.js'
import { report } from '#client/components/notice.js'
import { Busy, busy } from '#client/busy.js'
import { homeBot, markRead, threadOf } from '#client/lists.js'
import { entries, sendMessage, watchThread } from '#client/messages.js'
import { requestKey } from '#client/request-key.js'
import { openThread } from '#client/router.js'
import { HtmlRow } from '../html/client.js'

export function InboxBot() {
	const page = feedItem(() => 'inbox-bot')
	return html`<${Show} when=${() => page()?.home} keyed>
			${(home) => html`<${Window} home=${home} page=${() => page()} />`}
		<//>
		<${Show} when=${() => page()?.home === 0 && isOwner()}><${Start} /><//>`
}
function Start() {
	const [name, setName] = createSignal('Finch')
	const [to, setTo] = createSignal(null)
	const chosen = createMemo(() => to() ?? agent() ?? firstModel())
	const start = busy(() =>
		write('/api/inbox-bot', { name: name().trim(), to: exactTo({ ...chosen(), name: undefined }) }),
	)
	return html`<li class="inbox-bot">
		<form
			onSubmit=${(event) => {
				event.preventDefault()
				// Enter in the model search or login must not start the bot.
				if (!event.currentTarget.querySelector(':popover-open')) start()
			}}
		>
			<input
				class="bare"
				aria-label="Bot name"
				value=${name}
				onInput=${(event) => setName(event.currentTarget.value)}
			/>
			<${ModelButton} to=${chosen} onChange=${(next) => setTo(next)} />
			<button class="ghost small" disabled=${() => !chosen()?.model || !name().trim()}>
				<${Busy} state=${start.state}>Start Inbox bot<//>
			</button>
		</form>
	</li>`
}
function Window(props) {
	const home = () => props.home
	const bot = () => homeBot(home())
	const row = () => threadOf(home())
	const [open, setOpen] = createSignal(false)
	const [draft, setDraft] = createSignal('')
	let input
	const ask = async (event) => {
		event.preventDefault()
		const body = draft().trim()
		if (!body || !bot()) return
		const message = { key: requestKey(), body }
		setOpen(true)
		setDraft('')
		try {
			await sendMessage(home(), message, { ...message, to: bot().name })
		} catch (error) {
			setDraft((next) => [body, next].filter(Boolean).join(' '))
			report(error)
		}
	}
	createEffect(
		() => open() && home(),
		(id) => {
			if (!id) return
			const feed = watchThread(id)
			return () => feed.release()
		},
	)
	const exchange = createMemo(() =>
		(entries[home()] ?? [])
			.filter(({ data, voice }) => voice === 'mine' || data.answer || data.error)
			.slice(-2),
	)
	createEffect(
		() =>
			open() && row()?.unread?.answers[0].id === exchange().at(-1)?.id && row()?.unread && home(),
		(id) => {
			if (id && document.visibilityState === 'visible') markRead(id).catch(report)
		},
	)
	const follow = (thread, message) =>
		message ? showMessage(thread, message) : openThread(thread, { backTo: 'inbox' })
	const put = (text, replace) => {
		setDraft((previous) => (replace ? text : [previous, text].filter(Boolean).join(' ')))
		input.focus()
	}
	return html` <${Show} when=${() => props.page.html}>
			<${HtmlRow}
				thread=${home}
				title=${() => bot()?.name}
				page=${() => props.page}
				onThread=${follow}
				onDraft=${put}
			/>
		<//>
		<li class="inbox-bot">
			<${Show} when=${open}>
				<div class="exchange" aria-live="polite">
					<${For} each=${exchange}
						>${(entry) => html`<div class=${() => ({ mine: entry.voice === 'mine' })}><${Body} data=${() => entry.data} /></div>`}<//
					>
				</div>
			<//>
			<form onSubmit=${ask}>
				<button
					type="button"
					class="ghost small"
					title="Open conversation"
					onClick=${() => follow(home(), undefined)}
				>
					<${Dot} state=${() => row()?.status} />${() => bot()?.name}
				</button>
				<input
					ref=${(element) => {
						input = element
					}}
					class="bare"
					aria-label="Ask the Inbox bot"
					placeholder="Ask about your Inbox…"
					value=${draft}
					onInput=${(event) => setDraft(event.currentTarget.value)}
				/>
				<${Show}
					when=${() => draft().trim()}
					fallback=${() => html`<button type="button" class="ghost small" aria-label=${() => (open() ? 'Hide conversation' : 'Show conversation')} aria-expanded=${() => String(open())} onClick=${() => setOpen((previous) => !previous)}><${Icon} name="next" /></button>`}
				>
					<button type="submit" class="primary small" aria-label="Send">
						<${Icon} name="up" /></button
				><//>
			</form>
		</li>`
}
