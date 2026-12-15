import { createMemo, createSignal, onSettled } from 'solid-js'

/** A plain click anchors a range but still follows the link. Shift-click takes a snapshot of the ids between the two clicks, not their positions. */
export function listSelection(visibleIds) {
	const [range, setRange] = createSignal(new Set())
	const selected = createMemo(() => {
		const ids = range()
		return ids.size ? new Set(visibleIds().filter((id) => ids.has(id))) : ids
	})
	let anchor
	const clear = () => {
		anchor = undefined
		if (range().size) setRange(new Set())
	}
	const click = (event, id) => {
		if (event.ctrlKey || event.metaKey || event.altKey || event.button !== 0) return false
		if (!event.shiftKey) {
			clear()
			anchor = id
			return false
		}
		const ids = visibleIds()
		const start = ids.indexOf(anchor)
		const end = ids.indexOf(id)
		if (start < 0 || end < 0) return false
		event.preventDefault()
		setRange(new Set(ids.slice(Math.min(start, end), Math.max(start, end) + 1)))
		return true
	}
	onSettled(() => {
		const escape = (event) => {
			if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) clear()
		}
		addEventListener('keydown', escape)
		return () => removeEventListener('keydown', escape)
	})
	return { selected, click, clear }
}
