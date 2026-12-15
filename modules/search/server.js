/**
 * Search across every thread's messages, archived ones included, to find where something was said. New houses start with +search in their settings.
 *
 * `GET /api/search?q=<words>` answers up to 50 matches, best first: `[{thread, title, archived, message, author,
 * createdAt, snippet}]`, `message` being the entry id and `snippet` the words around the match, each matched word
 * between `\u0001` and `\u0002`. Every word must match, the last one as a prefix; "quoted words" match as a phrase. A word
 * matches from its start, and a run of Chinese or Japanese is one word. Agents get the same results as text through the
 * `search` tool. The index is the read model's (sql-tables.js): SQLite's full-text search over `arbe_messages`, kept with the
 * tables, so a start builds nothing. A search sees every message posted or withdrawn before it was asked; while the
 * tables are being made it waits for them, and if they can't be, it answers 503. The `search` feed view's one row
 * changes with each message, withdrawal and fork, so a search on screen asks again.
 */
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'

export const on = false

/** The most a search answers, and how many the `search` tool asks for when its agent doesn't say */
const LIMIT = 50
const TOOL_LIMIT = 20

/** What someone typed, as an FTS5 query and the spellings it must hold: each word or "phrase" quoted, so nothing in
 * it reads as syntax, the last word, still being typed, matching as a prefix; and a word like `C++` or `notes.md`,
 * whose marks the index can't see, matched as written too, and then not as a prefix, which would read every `c` word */
function matchOf(typed) {
	const text = typed.normalize('NFC')
	const parts = [...text.matchAll(/"([^"]*)"?|[^\s"]+/g)]
		.map(([whole, phrase]) => ({
			words: (phrase ?? whole).match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [],
			phrase: phrase !== undefined,
			literal: phrase === undefined && spelled(whole),
		}))
		.filter((part) => part.words.length)
	if (!parts.length) return undefined
	const last = parts.at(-1)
	const prefix = !last.phrase && !last.literal && !/\s$/.test(text)
	return {
		match: parts
			.map((part) => `"${part.words.join(' ')}"${part === last && prefix ? '*' : ''}`)
			.join(' '),
		literals: parts.flatMap((part) => part.literal || []),
	}
}

/** A word's marks that matter, once the punctuation around it is off: none for `decided?` or `don't`, `++` for `C++` */
function spelled(word) {
	const bare = word.replace(/^[([{'"‘“]+|[)\]}.,;:!?'"’”]+$/gu, '')
	return /[^\p{L}\p{M}\p{N}_'’-]/u.test(bare) && bare
}

/** A LIKE pattern for text anywhere in a message */
const within = (literal) => `%${literal.replace(/[\\%_]/g, String.raw`\$&`)}%`

/** Matches, best first, `literals` being how many spellings they must hold as written. A question's withdrawal is
 * never one, since it has no row of its own to land on (its why shows on the question), and it's left out before the
 * limit, so it never takes a match's place. A message withdrawn where a fork still shows it is found in that fork */
const find = (literals) => `
	select found.rowid as message, arbe_threads.id as thread, arbe_threads.title, arbe_threads.archived,
		arbe_messages.author, arbe_messages.at, found.snippet
	from (
		select rowid, rank, snippet(arbe_messages_fts, 0, char(1), char(2), '…', 24) as snippet
		from arbe_messages_fts where arbe_messages_fts match ?${String.raw` and body like ? escape '\'`.repeat(literals)}
			and rowid not in (select id from arbe_messages where kind = 'withdrew')
		order by rank limit ?
	) as found
	join arbe_messages on arbe_messages.id = found.rowid
	join arbe_threads on arbe_threads.id = coalesce(arbe_messages.shown_in_id, arbe_messages.thread_id)
	order by found.rank`

/** The entries a search can see change with */
const changesSearch = ({ kind, data }) =>
	kind === 'arbe.message' ||
	kind === 'arbe.withdrawal' ||
	(kind === 'arbe.trail' && data.kind === 'forked')

const ago = (createdAt) => {
	const minutes = Math.round((Date.now() - Date.parse(createdAt)) / 60000)
	if (!(minutes >= 1)) return 'now'
	if (minutes < 60) return `${minutes}m ago`
	if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`
	return `${Math.round(minutes / 1440)}d ago`
}

/** A match as the `search` tool tells it: where, who and when, then the words around it with the match in [brackets] */
const toolLine = (row) =>
	`thread ${row.thread} "${row.title}"${row.archived ? ' (archived)' : ''} · message ${row.thread}/${row.message} · ${row.author} · ${ago(row.createdAt)}\n  ${row.snippet.replace(/\s+/g, ' ').replaceAll('\u0001', '[').replaceAll('\u0002', ']')}`

export function server(core) {
	/** The best matches for what someone typed, from the read model's index as of the last commit */
	async function search(text, limit = LIMIT) {
		const query = matchOf(String(text ?? ''))
		if (!query) return []
		const { match, literals } = query
		const rows = await core.exact((all) =>
			all(find(literals.length), match, ...literals.map(within), limit),
		)
		return rows.map((row) => ({
			thread: row.thread,
			title: row.title,
			archived: Boolean(row.archived),
			message: row.message,
			author: row.author,
			createdAt: row.at ?? '',
			snippet: row.snippet,
		}))
	}

	/** The newest message, withdrawal or fork: the `search` feed's one row, so an open search knows to ask again */
	let latest = 0
	core.feed.define('search', {
		keyOf: () => 'search',
		all: () => [{ key: 'search', latest }],
		match: (change) => change.type === 'entry' && changesSearch(change.value),
	})

	const searchTool = defineTool({
		name: 'search',
		description:
			'Search every thread\'s messages, archived ones included, for where something was said or decided. Every word must match; "quoted words" match as a phrase. Answers the best matches, each with its thread, message address (thread/message), author, age and the words around the match in [brackets].',
		parameters: obj({
			query: str({ description: 'The words to find' }),
			limit: opt(
				num({ description: `How many matches, ${TOOL_LIMIT} by default, at most ${LIMIT}` }),
			),
		}),
		replay: 'safe',
		execute: async ({ query, limit }) => {
			const found = await search(query, Math.min(Math.max(1, limit ?? TOOL_LIMIT), LIMIT))
			const text = found.length
				? found.map(toolLine).join('\n')
				: 'No messages match all those words.'
			return { output: [{ type: 'text', text }] }
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.search', tools: [searchTool] }),
		serve: async (threadId, query, body) => {
			if (threadId !== undefined || body !== undefined)
				throw new Error('Search is GET /api/search?q=<words>')
			return search(query.get('q'))
		},
		entryStored: (entry) => {
			if (changesSearch(entry)) latest = Math.max(latest, entry.id)
		},
	}
}
