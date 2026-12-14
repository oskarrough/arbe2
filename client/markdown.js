/**
 * A message's markdown as HTML. Raw HTML in it shows as written, and links go only to the web or mail.
 * A thread mentioned as `@"its title"` becomes a link to it when `links.threadLink(title)` knows it; the longest known title wins.
 * A bot mentioned as `@name` shows in its colour when `links.botColor(name)` gives one, the style its name has everywhere else.
 */
import { marked } from 'marked'

/** @typedef {import('marked').MarkedOptions & { mermaid?: boolean, selectableLinks?: boolean, threadLink?: (title: string) => { href: string, id: number, title: string, label?: string }, threadLabel?: (id: number, link: import('marked').Tokens.Link) => string | undefined, botColor?: (name: string) => string }} LinkOptions */

const escape = (text) =>
	text.replace(
		/[&<>"']/g,
		(char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
	)
/** A mouse drag in message prose selects the link's words instead of carrying its URL. */
const dragAttribute = (options) => (options.selectableLinks ? ' draggable="false"' : '')
const SAFE = /^(https?:|mailto:|#|\/(?!\/))/i

/** Keep a picked thread's title literal inside its Markdown link, even when the title contains a link itself. */
export function threadLinkText({ title, id }) {
	const label = title.replace(/\s*[\r\n]+\s*/g, ' ').replace(/[\\[\]()`*_~<>&@!]/g, String.raw`\$&`)
	return `[${label}](/?thread=${id})`
}

/** A thread mentioned by name, as people and agents can write it */
export const threadMention = (title) => `@"${title}"`

marked.use({
	gfm: true,
	extensions: [
		{
			name: 'threadMention',
			level: 'inline',
			start: (src) => src.indexOf('@"'),
			tokenizer(src) {
				if (!src.startsWith('@"')) return
				const line = src.split('\n', 1)[0]
				for (
					let close = line.lastIndexOf('"');
					close > 1;
					close = line.lastIndexOf('"', close - 1)
				) {
					const link = /** @type {LinkOptions} */ (this.lexer.options).threadLink?.(
						line.slice(2, close),
					)
					if (link)
						return {
							type: 'threadMention',
							raw: line.slice(0, close + 1),
							...link,
						}
				}
			},
			renderer({ href, id, title, label }) {
				return `<a${dragAttribute(this.parser.options)} class="thread-link" href="${escape(href)}" data-thread="${id}">${escape(title)}${label ? ` <small>${escape(label)}</small>` : ''}</a>`
			},
		},
		{
			name: 'botMention',
			level: 'inline',
			// Only an @ that starts a word, so an email address stays one
			start: (src) => src.match(/(?<![\w.@])@[\w]/)?.index,
			tokenizer(src) {
				const name = src.match(/^@([\w.-]+)/)?.[1].replace(/\.+$/, '')
				const style = name && /** @type {LinkOptions} */ (this.lexer.options).botColor?.(name)
				if (style) return { type: 'botMention', raw: `@${name}`, name, style }
			},
			renderer: ({ name, style }) =>
				`<span class="mention" style="${escape(style)}">@${escape(name)}</span>`,
		},
	],
	breaks: true,
	renderer: {
		code(token) {
			if (
				!(/** @type {LinkOptions} */ (this.options).mermaid) ||
				!/^mermaid(?:\s|$)/i.test(token.lang ?? '')
			)
				return false
			// Marked accepts an unfinished fence too; only an explicit closing fence gets a diagram.
			const opening = token.raw.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
			const closing = token.raw.trimEnd().match(/\n {0,3}(`{3,}|~{3,})$/)?.[1]
			if (!opening || !closing?.startsWith(opening)) return false
			return `<pre data-mermaid><code class="language-mermaid">${escape(token.text)}\n</code></pre>\n`
		},
		html: ({ text, block }) => (block ? `<p>${escape(text.trim())}</p>\n` : escape(text)),
		link(link) {
			const { href, title, tokens } = link
			const label = this.parser.parseInline(tokens)
			if (!SAFE.test(href.trim())) return label
			const thread = /^\/\?thread=([1-9]\d*)$/.exec(href)?.[1]
			const state =
				thread && /** @type {LinkOptions} */ (this.options).threadLabel?.(Number(thread), link)
			return `<a${dragAttribute(this.options)}${state ? ' class="thread-link"' : ''} href="${escape(href)}"${title ? ` title="${escape(title)}"` : ''}${thread ? ` data-thread="${thread}"` : ' target="_blank" rel="noopener noreferrer"'}>${label}${state ? ` <small>${escape(state)}</small>` : ''}</a>`
		},
		image: ({ href, text }) =>
			/^https?:/i.test(href.trim())
				? `<img src="${escape(href)}" alt="${escape(text)}">`
				: escape(text),
	},
})

export const markdown = (text, links = {}) => marked.parse(text ?? '', { async: false, ...links })

/** One line of markdown as HTML, without the paragraph around it */
export const inline = (text, links = {}) =>
	marked.parseInline(text ?? '', { async: false, ...links })

/** A module's README, one line, in Settings' module list: `inline`, not the full block parser every module paid for
 * on every mount, and cached by text, since the list re-renders its rows on every server update though the
 * description never changed. */
const aboutCache = new Map()
export const aboutModule = (text = 'Your own module.') => {
	if (!aboutCache.has(text)) aboutCache.set(text, inline(text))
	return aboutCache.get(text)
}

/** Where a question's name ends: its first line of words */
const nameAt = (body) => {
	const lines = (body ?? '').split('\n')
	const at = lines.findIndex((line) => line.trim())
	return {
		name: at < 0 ? '' : lines[at],
		rest: lines
			.slice(at + 1)
			.join('\n')
			.trim(),
	}
}
/** A message as one line of plain words for a preview: up to its first code fence, without the markdown around them */
export const excerpt = (body = '') =>
	(body.split(/^\s*(?:```|~~~)/m)[0].trim() || body)
		.replace(/`|\*\*|^\s*(?:#+|>|[-*]|\d+\.)\s/gm, '')
		.replace(/\s+/g, ' ')
		.trim()

/** A question's name as written, markdown and all */
export const questionLine = (body) => nameAt(body).name

/** What a question says after its name, as markdown */
export const questionRest = (body) => nameAt(body).rest

/** A question's name, its first line of words, as plain words without the markdown around them */
export function questionName(body) {
	const line = nameAt(body)
		.name.replace(/^\s*(#{1,6}|>|[-*+]|\d+[.)])\s+/, '')
		.replace(/\s+#+\s*$/, '')
	if (!line.trim()) return ''
	const words = document.createElement('template')
	words.innerHTML = inline(line)
	for (const image of words.content.querySelectorAll('img')) image.replaceWith(image.alt)
	return words.content.textContent.trim()
}
