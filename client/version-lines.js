/**
 * What changed between two versions of a bot's document, as the agent's history and the bot's page both tell it: lines
 * added and taken away, compared as sets, each with which side of the `---` line it sits on, so moving one across shows
 * as a change and reordering doesn't. A lesson's `seen 3×` and `last 12-10` are left out, so a save that only counted
 * a lesson again changes no line.
 */

/** The line in `learned` that what loads everywhere sits above */
export const LINE = '---'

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
