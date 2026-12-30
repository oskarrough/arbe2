/**
 * What changed between two versions of a bot's document, as the agent's history and the bot's page both tell it: lines
 * added and taken away, compared as sets, each with which side of the `---` line it sits on, so moving one across shows
 * as a change and reordering doesn't. A lesson's `seen 3×` and `last 12-10` are left out, so a save that only counted
 * a lesson again changes no line.
 */

/** The line in `learned` that what loads everywhere sits above */
export const LINE = '---'

/** How many lessons load in every thread */
export const LOADED_LINES = 10

/**
 * `learned` as the bot is handed it: `loads` are the lines sent in every thread, in that order, and `waits` the rest,
 * next in line first. Every line above `---` loads, `pinned` of them; the ones below seen most, then latest, fill what's
 * left. In the week replay, ranking candidates by count then date covered 30% of later corrections, versus 18% with
 * only lines above the divider. Ties keep document order; a person's longer edit still loads every line above it.
 */
export function loadOrder(text = '') {
	const lines = text.split('\n')
	const divider = lines.findIndex((line) => line.trim() === LINE)
	const kept = (some) => some.filter((line) => line.trim())
	const above = kept(divider < 0 ? lines : lines.slice(0, divider))
	const ranked = kept(divider < 0 ? [] : lines.slice(divider + 1))
		.map((line) => ({
			line,
			seen: Number(/seen (\d+)×/.exec(line)?.[1] ?? 1),
			last: /last (\d\d-\d\d)/.exec(line)?.[1] ?? '',
		}))
		.sort((left, right) => right.seen - left.seen || right.last.localeCompare(left.last))
		.map(({ line }) => line)
	const room = Math.max(0, LOADED_LINES - above.length)
	return {
		pinned: above.length,
		loads: above.concat(ranked.slice(0, room)),
		waits: ranked.slice(room),
	}
}

/** A version's lines, each keyed with its side of the line, blank ones and the line itself left out */
export const sided = (text) => {
	let below = false
	return new Set(
		text.split('\n').flatMap((line) => {
			if (line.trim() === LINE) {
				below = true
				return []
			}
			return line.trim() ? [sideKey(below, withoutCounts(line))] : []
		}),
	)
}

/** A line without how often and when its lesson was seen */
export const withoutCounts = (line) => line.replace(/ · (?:seen \d+×|last \d\d-\d\d)(?= · |$)/g, '')

export const sideKey = (below, line) => `${below ? 'below' : 'above'}\u0000${line}`

/** The keys in `after` and not `before`, and those in `before` and not `after` */
export function linesChanged(before, after) {
	const was = sided(before)
	const is = sided(after)
	return {
		added: [...is].filter((key) => !was.has(key)),
		removed: [...was].filter((key) => !is.has(key)),
	}
}
