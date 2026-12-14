/**
 * A thread's notes, a page of the side column: one sticky note the people in the thread and its agents keep together.
 * Read, its `- [ ]` lines are boxes to tick, and ticked ones fade until cleared; a click anywhere else on it writes
 * in it, as plain text. While you write, what others change lands in your text merged line by line, and yours is saved
 * as you pause, merged the same way on the server, so nobody's words are lost. Its foot adds a line to tick.
 */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from 'solid-js'
import { shortLabel } from '#client/agent.js'
import { inline } from '#client/markdown.js'
import { report } from '#client/components/notice.js'
import { PlainStep } from '#client/components/run.js'
import { Icon } from '#client/components/icons.js'
import { onPhone, openSide, sideOf } from '#client/side.js'
import { api, feedItem } from '#client/feed.js'
import { colorOf } from '#client/hues.js'
import { titleOf } from '#client/lists.js'
import { columns, current, followThread, hrefOf } from '#client/router.js'
import { me, server } from '#client/server.js'
import { closeNote, floatNote, isOut, pinned, pinNote, placeOf, track } from './float.js'
import { agoNow } from '#client/time.js'
import { lineOf, TICK } from './lines.js'
import { stateLabel } from './mentions.js'
import { merge } from './merge.js'

/** How long a pause in typing is before what you wrote is saved */
const PAUSE = 500

const notesOf = (id) => `/api/threads/${id}/notes`

/** Adds lines to a thread's notes, each one to tick */
export const addNotes = (id, text) =>
	api(notesOf(id), {
		add: text
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean)
			.map((line) => (TICK.test(line) ? line : `- [ ] ${line}`)),
	})

/** The same note switch in a thread's header and the phone's bar. */
export const noteToggle = (threadId) => html`
	<${Show} when=${() => threadId() && server().modules.includes('notes')}>
		<${NoteToggle} id=${threadId} />
	<//>
`

/** Quiet until the thread has notes or they float, then a post-it's yellow */
function NoteToggle(props) {
	const page = feedItem(() => `notes/${props.id}`)
	const written = () => Boolean(page()?.text?.trim())
	return html`
		<button
			type="button"
			class=${() => ['ghost note-toggle', { written: written() }]}
			aria-label="Floating note"
			title="Floating note"
			aria-pressed=${() => String(isOut(props.id))}
			onClick=${() => {
				const id = props.id
				if (isOut(id)) return closeNote(id)
				const side = sideOf(id)
				if (side && onPhone()) {
					openSide(id, null)
					requestAnimationFrame(() => floatNote(id))
				} else floatNote(id)
			}}
		>
			<${Icon} name="note" />
		</button>
	`
}

export function Notes(props) {
	// One thread for this page's whole life
	const id = untrack(() => props.id)
	const page = feedItem(() => `notes/${id}`)
	const text = createMemo(() => page()?.text ?? '')
	const mentions = createMemo(
		() => new Map(page()?.mentions?.map((row) => [row.link ? row.id : row.title, row])),
	)
	const links = {
		threadLink(title) {
			const row = mentions().get(title)
			return row && { id: row.id, title, href: hrefOf(row.id), label: stateLabel[row.state] }
		},
		threadLabel(id) {
			return stateLabel[mentions().get(id)?.state]
		},
	}
	const [editing, setEditing] = createSignal(false)
	const [looked, setLooked] = createSignal(null)
	const [visible, setVisible] = createSignal(!document.hidden)
	onSettled(() => {
		const show = () => setVisible(!document.hidden)
		document.addEventListener('visibilitychange', show)
		return () => document.removeEventListener('visibilitychange', show)
	})
	let showing
	// Keep the opening bookmark for this visit; the next visit starts from the latest revision actually shown.
	createEffect(
		() => [page()?.rev, me(), visible() && !editing()],
		([rev, reader, shown]) => {
			if (rev === undefined || !reader || !shown) return
			const key = `notes-seen/${reader}/${id}`
			const saved = localStorage.getItem(key)
			const previous = saved === null ? rev : Number(saved)
			if (showing !== key) {
				showing = key
				setLooked(Math.min(previous, rev))
			}
			if (saved !== String(rev)) localStorage.setItem(key, String(rev))
		},
	)
	const changed = createMemo(() => {
		const since = looked()
		const reader = me()
		const authors = new Map()
		const lines = new Map()
		if (since !== null) {
			for (const edit of page()?.lineEdits ?? []) {
				if (edit.rev <= since || edit.by === reader) continue
				authors.set(edit.by, (authors.get(edit.by) ?? 0) + edit.lines.length)
				for (const line of edit.lines) lines.set(line, edit.by)
			}
		}
		const summary = [...authors]
			.map(([by, count]) => `${shortLabel(by)} changed ${count} ${count === 1 ? 'line' : 'lines'}`)
			.join(' · ')
		return { lines, summary }
	})
	let box,
		/** The text as the server last had it, which what's typed is an edit of, and its revision */
		base = '',
		rev = 0,
		timer,
		saving = false,
		flight = Promise.resolve(),
		/** What a save was refused, so it isn't sent again until you change it */
		refused
	const write = (next, from = text()) =>
		api(notesOf(id), { text: next, base: from }).catch((error) => report(error))
	/** A newer revision of the notes, from the feed, or a save's answer, which is never older than what you had, merged
	 * into what you've typed since `typedFrom` */
	const heard = (now, typedFrom = base, answer = false) => {
		if (!box || now.rev < rev || (now.rev === rev && !answer)) return
		const merged = merge(typedFrom, box.value, now.text)
		base = now.text
		rev = now.rev
		if (merged !== box.value) replace(merged)
	}
	const save = () => {
		clearTimeout(timer)
		if (saving) return flight
		if (!box || box.value === base || box.value === refused) return Promise.resolve()
		saving = true
		return (flight = send(box.value))
	}
	const send = async (sent) => {
		try {
			// The answer has your text merged with everyone's: only what you typed since it went stays to merge in
			heard(await api(notesOf(id), { text: sent, base }), sent, true)
		} catch (error) {
			refused = sent
			report(error)
		} finally {
			saving = false
		}
		// What the feed brought while the save was out, newer than its answer
		if (page()) heard(page())
		if (box && box.value !== base) timer = setTimeout(save, PAUSE)
	}
	/** Puts `next` in the box, the caret kept on its line */
	const replace = (next) => {
		const at = box.selectionStart
		const line = box.value.slice(0, at).split('\n').length - 1
		const column = at - box.value.lastIndexOf('\n', at - 1) - 1
		box.value = next
		const lines = next.split('\n')
		const row = Math.min(line, lines.length - 1)
		const to =
			lines.slice(0, row).reduce((sum, one) => sum + one.length + 1, 0) +
			Math.min(column, lines[row].length)
		box.setSelectionRange(to, to)
	}
	// What others change while you type comes into your text, merged with what you haven't saved
	createEffect(
		() => (editing() ? page() : null),
		(now) => {
			// A save's answer is merged first; what came meanwhile follows it
			if (!now || saving || now.rev <= rev) return
			heard(now)
			if (box && box.value !== base) timer = setTimeout(save, PAUSE)
		},
	)
	/** Writes in the note, the caret at the end of line `at`, or of the whole */
	const edit = (at) => {
		base = text()
		rev = page()?.rev ?? 0
		setEditing(true)
		requestAnimationFrame(() => {
			if (!box) return
			box.value = base
			const lines = base.split('\n')
			const to =
				at === undefined
					? base.length
					: lines.slice(0, at + 1).reduce((sum, one) => sum + one.length + 1, 0) - 1
			box.focus()
			box.setSelectionRange(to, to)
		})
	}
	/** Done writing: the note reads again once what you wrote is saved; a refused save keeps you writing, to fix it */
	const done = async () => {
		// Twice: once for a save already out, once for what was typed while it was
		await save()
		await save()
		if (box && box.value === base) setEditing(false)
	}
	const toggle = (at) => {
		const lines = text().split('\n')
		lines[at] = lines[at].replace(/\[([ xX])\]/, (_, mark) => (mark === ' ' ? '[x]' : '[ ]'))
		write(lines.join('\n'))
	}
	const ticked = () =>
		text()
			.split('\n')
			.some((line) => lineOf(line).done)
	const clear = () =>
		write(
			text()
				.split('\n')
				.filter((line) => !lineOf(line).done)
				.join('\n'),
		)
	const [adding, setAdding] = createSignal('')
	let addingLine = false
	const add = async (event) => {
		event.preventDefault()
		const line = adding()
		if (addingLine || !line.trim()) return
		addingLine = true
		try {
			await addNotes(id, line)
			if (adding() === line) setAdding('')
		} catch (error) {
			report(error)
		} finally {
			addingLine = false
		}
	}
	const clearTicked = html`<${Show} when=${ticked}>
		<button
			type="button"
			class="ghost small"
			title="Clear the ticked lines"
			onClick=${(_event) => clear()}
		>
			Clear ticked
		</button>
	<//>`
	const pad = html`
		<div class="sticky">
			<${Show}
				when=${editing}
				fallback=${html`
					<div
						class="written"
						onClick=${(event) => {
							const link = event.target.closest('a')
							if (link?.dataset.thread) return followThread(event, Number(link.dataset.thread))
							if (link || event.target.closest('input')) return
							const row = event.target.closest('[data-line]')
							edit(row ? Number(row.dataset.line) : undefined)
						}}
					>
						<${Show} when=${() => changed().summary}>
							<p class="line-edits" role="status">${() => changed().summary}</p>
						<//>
						<${Show}
							when=${() => text().trim()}
							fallback=${html`<p class="empty">Nothing yet. Jot down what not to forget.</p>`}
						>
							<${For} each=${() => text().split('\n')} keyed=${false}>
								${(line, at) => html`<${Line} line=${line} at=${at} onToggle=${toggle} links=${links} by=${() => changed().lines.get(at)} />`}
							<//>
						<//>
					</div>
				`}
			>
				<textarea
					ref=${(element) => (box = element)}
					aria-label="Notes"
					spellcheck="true"
					onInput=${() => {
						refused = undefined
						clearTimeout(timer)
						timer = setTimeout(save, PAUSE)
					}}
					onBlur=${() => done()}
					onKeyDown=${(event) => {
						if (event.key !== 'Escape') return
						event.preventDefault()
						event.stopPropagation()
						box.blur()
					}}
				></textarea>
			<//>
			<form class="add" onSubmit=${add}>
				<span aria-hidden="true">+</span>
				<input
					type="text"
					aria-label="Add a line to tick"
					placeholder="Add a line"
					enterkeyhint="done"
					value=${adding}
					onInput=${(event) => setAdding(event.currentTarget.value)}
				/>
			</form>
			<${Show} when=${() => page()?.by}>
				<small class="by"
					><span style=${() => colorOf(page().by)}>${() => shortLabel(page().by)}</span>,
					${() => agoNow(Date.parse(page().at))}</small
				>
			<//>
		</div>
	`
	return html`<${Floating} id=${id} actions=${clearTicked}>${pad}<//>`
}

/** The note out of the column, over the thread: moved by its top edge, sized by its corner, pinned or dismissed from its top edge */
function Floating(props) {
	const id = untrack(() => props.id)
	const [bottom, setBottom] = createSignal(Infinity)
	createEffect(current, (thread) => {
		if (!matchMedia('(pointer: coarse)').matches) return
		const stage = document.querySelector('.stage')
		const composer = document.querySelector(`article.thread[data-thread="${thread}"] form.compose`)
		const sizes = new ResizeObserver(() => {
			const bounds = stage.getBoundingClientRect()
			setBottom(
				composer?.getClientRects().length
					? composer.getBoundingClientRect().top - bounds.top
					: bounds.height,
			)
		})
		sizes.observe(stage)
		if (composer) sizes.observe(composer)
		return () => sizes.disconnect()
	})
	const place = () => placeOf(id, bottom())
	const elsewhere = () => (onPhone() ? current() !== id : !columns().includes(id))
	return html`
		<section
			class="notes floating"
			aria-label="Notes"
			style=${() => ({
				left: `${place().x}px`,
				top: `${place().y}px`,
				width: `${place().w}px`,
				height: `${place().h}px`,
			})}
		>
			<header
				onPointerDown=${(event) => {
					if (event.button !== 0 || event.target.closest('button, a')) return
					event.preventDefault()
					track(id, event, 'move', place)
				}}
			>
				<${Show} when=${elsewhere}>
					<a href=${() => hrefOf(id)} onClick=${(event) => followThread(event, id)}
						>${() => titleOf(id)}</a
					>
				<//>
				${() => props.actions}
				<button
					type="button"
					class="ghost small"
					aria-pressed=${() => String(pinned() === id)}
					aria-label=${() => (pinned() === id ? 'Unpin: show it only in its thread' : 'Pin: keep it open in every thread')}
					title=${() => (pinned() === id ? 'Unpin: show it only in its thread' : 'Pin: keep it open in every thread')}
					onClick=${(_event) => pinNote(pinned() === id ? null : id)}
				>
					<${Icon} name="pin" />
				</button>
				<button
					type="button"
					class="ghost small"
					aria-label="Close the floating note"
					title="Close the floating note"
					onClick=${() => closeNote(id)}
				>
					<${Icon} name="close" />
				</button>
			</header>
			${() => props.children}
			<div
				class="corner"
				aria-hidden="true"
				onPointerDown=${(event) => {
					if (event.button !== 0) return
					event.preventDefault()
					track(id, event, 'resize', place)
				}}
			></div>
		</section>
	`
}

/** One line of the note as it reads */
function Line(props) {
	const seen = () => lineOf(props.line)
	return html`
		<div
			data-line=${() => props.at}
			data-changed=${() => (props.by ? '' : undefined)}
			title=${() => (props.by ? `Changed by ${shortLabel(props.by)}` : undefined)}
			style=${() => (props.by ? colorOf(props.by, '--note-author') : '')}
			class=${() => ({ tick: seen().tick, done: seen().done, heading: seen().heading, blank: !seen().text.trim() })}
		>
			<${Show} when=${() => seen().tick}>
				<input
					type="checkbox"
					checked=${() => seen().done}
					aria-label=${() => (seen().done ? `Untick ${seen().text}` : `Tick ${seen().text}`)}
					onChange=${(_event) => props.onToggle(props.at)}
				/>
			<//>
			<span innerHTML=${() => inline(seen().text, props.links) || '&nbsp;'}></span>
		</div>
	`
}

/** A notes call, after the agent's turn: who changed what, and the notes a click away */
export function NotesRow(props) {
	const said = () => {
		// The transcript keeps the raw call. Pi accepts a single item as a list and drops optional nulls.
		const items = (value) => [].concat(value ?? [])
		const { add, tick, edit, remove } = props.step.args ?? {}
		const change = (verb, lines) =>
			lines.length &&
			`${verb} ${lines.map((line) => `"${String(line).replace(TICK, '$3')}"`).join(', ')}`
		const did = [
			change('ticked', items(tick)),
			change('added', items(add)),
			change(
				'edited',
				items(edit).map((one) => one.line),
			),
			change('removed', items(remove)),
		]
			.filter(Boolean)
			.join(', ')
		return `${shortLabel(props.agent.name)} ${did || 'changed the notes'}${did ? ' in the notes' : ''}`
	}
	return html`
		<${PlainStep} icon="check" said=${said}>
			<div class="whole">
				<button type="button" class="ghost small" onClick=${(_event) => floatNote(props.thread)}>
					Show the notes
				</button>
			</div>
		<//>
	`
}
