/** Whose colour a name or a writer wears: a bot's hue, or a person's from their name */
import { bots, homeBot } from './lists.js'
import { isPerson } from './server.js'

export const hues = Array.from(
	{ length: 8 },
	(_, index) => Math.round(50 + index * 137.508) % 360,
).sort((a, b) => a - b)
export const paint = (hue) => `light-dark(oklch(0.56 0.15 ${hue}), oklch(0.74 0.13 ${hue}))`
/** People's hues sit halfway between the bots', so a person never wears a bot's colour */
const personHues = hues.map((hue, index) => ((hue + (hues[index + 1] ?? hues[0] + 360)) / 2) % 360)
/** A person's hue, from their name alone, so every device agrees and nothing is stored */
const personHue = (author) => {
	let hash = 0
	for (const char of author.replace(/^~/, '').replace(/\+.*$/, '').toLowerCase())
		hash = (hash * 31 + char.codePointAt(0)) | 0
	return personHues[Math.abs(hash) % personHues.length]
}
/** A bot's colour, or a person's, as a style for `property`: the server sends a bot's effective hue; an agent has none */
export const hueOf = (name) =>
	bots.find((bot) => bot.name === name)?.color ?? (isPerson(name) ? personHue(name) : undefined)
export const colorOf = (name, property = 'color') => {
	const hue = hueOf(name)
	return hue === undefined ? '' : `${property}: ${paint(hue)}`
}
/** A writer's colour by their bot's home, as a style for `property`: none once that bot is forgotten, or for anyone else.
 * A name can pass to another bot; a home can't */
export const tintOf = (home, property = 'color') => {
	const hue = home === undefined ? undefined : homeBot(home)?.color
	return hue === undefined ? '' : `${property}: ${paint(hue)}`
}
