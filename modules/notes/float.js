/**
 * A thread's note taken out of the side column, floating over the thread as a post-it: where it was dropped and how big,
 * kept per thread in this browser, and whether it's out at all. A pinned note stays out in every thread. Wherever it was
 * left, it shows whole inside the window, also after the window shrinks.
 */
import { createSignal } from 'solid-js'

const KEY = 'notes-float'
const PIN = 'notes-pinned'
const MARGIN = 8
const LEAST = { w: 200, h: 140 }

const [floats, setFloats] = createSignal(JSON.parse(localStorage.getItem(KEY) ?? '{}'))
const [pinned, setPinned] = createSignal(Number(localStorage.getItem(PIN)) || null)
const [view, setView] = createSignal({ w: innerWidth, h: innerHeight })
addEventListener('resize', () => setView({ w: innerWidth, h: innerHeight }))

/** Changes how the thread's note floats; `save` false while a drag is still moving it */
const keep = (id, change, save = true) =>
	setFloats((all) => {
		const next = { ...all, [id]: { ...all[id], ...change } }
		if (save) localStorage.setItem(KEY, JSON.stringify(next))
		return next
	})

export const isOut = (id) => Boolean(floats()[id]?.out)
export { pinned }

/** Where a thread's note first lands: at the top right of its thread, below the header, ending above the composer */
const firstPlace = (id) => {
	const thread = document
		.querySelector(`article.thread[data-thread="${id}"]`)
		?.getBoundingClientRect()
	const compose = document
		.querySelector(`article.thread[data-thread="${id}"] form.compose`)
		?.getBoundingClientRect()
	const w = 320
	const right = thread?.right ?? innerWidth
	const y = (thread?.top ?? 0) + 64
	const bottom = (compose?.top ?? innerHeight) - 16
	return { x: right - w - 24, y, w, h: Math.max(LEAST.h, Math.min(480, bottom - y)) }
}

/** Where the note shows: as left, moved and shrunk only as far as it takes to stay whole in the window */
export const placeOf = (id, bottom) => {
	const { w: W, h: height } = view()
	const H = Math.max(2 * MARGIN + 44, Math.min(height, bottom))
	const saved = floats()[id] ?? {}
	const w = Math.min(Math.max(saved.w ?? 300, LEAST.w), W - 2 * MARGIN)
	const h = Math.min(Math.max(saved.h ?? 300, LEAST.h), H - 2 * MARGIN)
	const x = Math.min(Math.max(saved.x ?? 0, MARGIN), W - w - MARGIN)
	const y = Math.min(Math.max(saved.y ?? 0, MARGIN), H - h - MARGIN)
	return { x, y, w, h }
}

/** Opens the thread's floating note, where it was last left or, the first time, beside the thread */
export const floatNote = (id) =>
	keep(id, { ...(floats()[id]?.x === undefined && firstPlace(id)), out: true })
/** Closes the floating note; it's no longer pinned */
export const closeNote = (id) => {
	keep(id, { out: false })
	if (pinned() === id) pinNote(null)
}
/** Keeps the thread's note open in every thread, in place of any other pinned one; `null` unpins */
export const pinNote = (id) => {
	setPinned(id)
	if (id) localStorage.setItem(PIN, String(id))
	else localStorage.removeItem(PIN)
}

/** Follows a pointer from `start` on the note's top edge (move) or its corner (resize), saving where it's let go */
export const track = (id, start, kind, place) => {
	const from = place()
	const target = start.currentTarget
	target.setPointerCapture(start.pointerId)
	const at = (event, save) => {
		const dx = event.clientX - start.clientX
		const dy = event.clientY - start.clientY
		keep(
			id,
			kind === 'move' ? { x: from.x + dx, y: from.y + dy } : { w: from.w + dx, h: from.h + dy },
			false,
		)
		if (!save) return
		// What's kept is what shows, so a note pushed against the edge doesn't jump back on the next drag
		const { x, y, w, h } = place()
		keep(id, kind === 'move' ? { x, y } : { w, h })
	}
	const move = (event) => at(event, false)
	const end = (event) => {
		at(event, true)
		target.removeEventListener('pointermove', move)
		target.removeEventListener('pointerup', end)
		target.removeEventListener('pointercancel', end)
	}
	target.addEventListener('pointermove', move)
	target.addEventListener('pointerup', end)
	target.addEventListener('pointercancel', end)
}
