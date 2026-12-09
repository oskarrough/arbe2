/**
 * Two edits of a thread's notes made from the same text, merged line by line, as the server merges a write that started
 * from text someone has changed since, and a page merges what lands while its person types. Where both changed the
 * same lines differently, both versions stay, theirs first: nobody's words are dropped.
 */

/** What changed from `base` to `next`, as runs of base lines `[from, to)` each replaced by `lines` */
function changes(base, next) {
	// Lines both start and end with need no table, which keeps the usual edit, a line or two, cheap
	let head = 0
	while (head < base.length && head < next.length && base[head] === next[head]) head++
	let tail = 0
	while (
		tail < base.length - head &&
		tail < next.length - head &&
		base[base.length - 1 - tail] === next[next.length - 1 - tail]
	)
		tail++
	const middle = base.slice(head, base.length - tail),
		into = next.slice(head, next.length - tail)
	if (!middle.length && !into.length) return []
	// Too big a middle to compare line by line is one change, which a clash keeps both sides of
	if (middle.length * into.length > CELLS)
		return [{ from: head, to: base.length - tail, lines: into, approximate: true }]
	return table(middle, into).map((hunk) => ({
		...hunk,
		from: hunk.from + head,
		to: hunk.to + head,
	}))
}

/** The most cells one comparison fills, about 16 MB */
const CELLS = 4_000_000

function table(base, next) {
	const n = base.length,
		m = next.length
	// The longest run of lines both share, from each pair of positions to the end
	const common = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
	for (let i = n - 1; i >= 0; i--)
		for (let j = m - 1; j >= 0; j--)
			common[i][j] =
				base[i] === next[j]
					? common[i + 1][j + 1] + 1
					: Math.max(common[i + 1][j], common[i][j + 1])
	const hunks = []
	let i = 0,
		j = 0,
		hunk
	const flush = () => {
		if (hunk) hunks.push(hunk)
		hunk = undefined
	}
	while (i < n || j < m) {
		if (i < n && j < m && base[i] === next[j]) {
			flush()
			i++
			j++
		} else if (j < m && (i === n || common[i][j + 1] >= common[i + 1][j])) {
			hunk ??= { from: i, to: i, lines: [] }
			hunk.lines.push(next[j++])
		} else {
			hunk ??= { from: i, to: i, lines: [] }
			hunk.to = ++i
		}
	}
	flush()
	return hunks
}

/** @typedef {{by: string, at: string, rev: number}} Edit */
/** @typedef {Edit & {lines: number[]}} LineEdit */

/** Keep the last edit of each current line, not copies of earlier text or edits to lines that are gone. */
export function lineEdits(text, next, edits, stamp) {
	const base = text.split('\n')
	const previous = new Map()
	for (const edit of edits) for (const line of edit.lines) previous.set(line, edit)
	/** @type {Map<Edit, LineEdit>} */
	const current = new Map()
	const mark = (line, edit) => {
		if (!edit) return
		if (!current.has(edit)) current.set(edit, { ...edit, lines: [] })
		current.get(edit).lines.push(line)
	}
	let from = 0
	let into = 0
	const keepTo = (end) => {
		while (from < end) mark(into++, previous.get(from++))
	}
	for (const hunk of changes(base, next.split('\n'))) {
		keepTo(hunk.from)
		from = hunk.to
		for (const line of hunk.lines) {
			// A large diff only knows the whole middle changed, not which lines did.
			if (!hunk.approximate && line.trim()) mark(into, stamp)
			into++
		}
	}
	keepTo(base.length)
	return [...current.values()]
}

const inserts = (hunk, at) => hunk.from === hunk.to && hunk.from === at

/** `mine` and `theirs`, both edited from `base`, as one text */
export function merge(base, mine, theirs) {
	if (mine === theirs || mine === base) return theirs
	if (theirs === base) return mine
	const lines = base.split('\n')
	const all = [
		...changes(lines, theirs.split('\n')).map((hunk) => ({ ...hunk, theirs: true })),
		...changes(lines, mine.split('\n')),
	].sort((one, other) => one.from - other.from || one.to - other.to)
	const out = []
	let at = 0
	for (let k = 0; k < all.length;) {
		// Hunks that touch the same base lines, or insert at the same place, go together
		let to = all[k].to
		const group = [all[k++]]
		while (
			k < all.length &&
			(all[k].from < to || (inserts(all[k], to) && group.some((hunk) => inserts(hunk, to))))
		) {
			to = Math.max(to, all[k].to)
			group.push(all[k++])
		}
		const from = group[0].from
		out.push(...lines.slice(at, from))
		const side = (own) => {
			const result = []
			let here = from
			for (const hunk of own) {
				result.push(...lines.slice(here, hunk.from), ...hunk.lines)
				here = hunk.to
			}
			return [...result, ...lines.slice(here, to)]
		}
		const theirsHere = group.filter((hunk) => hunk.theirs)
		if (!theirsHere.length || theirsHere.length === group.length) out.push(...side(group))
		else {
			// Each of their lines stands in for one of ours that says the same, so a line you both added shows once and
			// one you added twice stays twice
			const others = side(theirsHere)
			const ours = side(group.filter((hunk) => !hunk.theirs))
			const left = new Map()
			for (const line of others) left.set(line, (left.get(line) ?? 0) + 1)
			const yours = ours.filter((line) => {
				const count = left.get(line)
				if (!count) return true
				left.set(line, count - 1)
				return false
			})
			out.push(...others, ...yours)
		}
		at = to
	}
	out.push(...lines.slice(at))
	return out.join('\n')
}
