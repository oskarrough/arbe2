/**
 * Search across every thread's messages, archived ones included, to find where something was said. Off by default;
 * MODULES=+search turns it on.
 *
 * `GET /api/search?q=<words>` answers up to 50 matches, best first: `[{thread, title, archived, message, author,
 * createdAt, snippet}]`, `message` being the entry id and `snippet` the words around the match, each matched word
 * between `\u0001` and `\u0002`. Every word must match, the last one as a prefix; "quoted words" match as a phrase. A word
 * matches from its start, and a run of Chinese or Japanese is one word. Agents get the same results as text through the
 * `search` tool. The index is the read model's (read.js): SQLite's full-text search over `arbe_messages`, kept with the
 * tables, so a start builds nothing. A search sees every message posted or withdrawn before it was asked; while the
 * tables are being made it waits for them, and if they can't be, it answers 503. The `search` feed view's one row
 * changes with each message and withdrawal, so a search on screen asks again.
 */
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineExtension, defineTool } from '@earendil-works/pi-durable'

export const on = false

const LIMIT = 50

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
	return {
		match: parts
			.map((part) =>
				part === last && !part.phrase && !part.literal && !/\s$/.test(text)
					? `"${part.words.join(' ')}"*`
					: `"${part.words.join(' ')}"`,
			)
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

const ago = (createdAt) => {
	const minutes = Math.round((Date.now() - Date.parse(createdAt)) / 60000)
	if (!(minutes >= 1)) return 'now'
	if (minutes < 60) return `${minutes}m ago`
	if (minutes < 48 * 60) return `${Math.round(minutes / 60)}h ago`
	return `${Math.round(minutes / 1440)}d ago`
}

export function server(core) {
	/** Matches, best first; a message withdrawn where a fork still shows it is found in that fork. A question's withdrawal
	 * has no row of its own to land on; its why shows on the question */
	const find = (literals) => `
		select found.rowid as message, arbe_threads.id as thread, arbe_threads.title, arbe_threads.archived,
			arbe_messages.author, arbe_messages.at, found.snippet
		from (
			select rowid, rank, snippet(arbe_messages_fts, 0, char(1), char(2), '…', 24) as snippet
			from arbe_messages_fts where arbe_messages_fts match ?${String.raw` and body like ? escape '\'`.repeat(literals)}
			order by rank limit ?
		) as found
		join arbe_messages on arbe_messages.id = found.rowid
		join arbe_threads on arbe_threads.id = coalesce(arbe_messages.shown_in_id, arbe_messages.thread_id)
		where arbe_messages.kind != 'withdrew'
		order by found.rank`

	/** The best matches for what someone typed, from the read model's index as of the last commit */
	async function search(text, limit = LIMIT) {
		const query = matchOf(String(text ?? ''))
		if (!query) return []
		const { match, literals } = query
		const rows = await core.caughtUp((all) =>
			all(find(literals.length), match, ...literals.map(within), limit),
		)
		if (!rows)
			throw Object.assign(new Error('Search is down with the read tables'), { status: 503 })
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

	/** The newest message or withdrawal: the `search` feed's one row, so an open search knows to ask again */
	let latest = 0
	const entryStored = (entry) => {
		if (entry.kind === 'arbe.message' || entry.kind === 'arbe.withdrawal')
			latest = Math.max(latest, entry.id)
	}
	core.feed.define('search', {
		keyOf: () => 'search',
		all: () => [{ key: 'search', latest }],
		match: (change) =>
			change.type === 'entry' &&
			(change.value.kind === 'arbe.message' || change.value.kind === 'arbe.withdrawal'),
	})

	async function serve(threadId, query, body) {
		if (threadId !== undefined || body !== undefined)
			throw new Error('Search is GET /api/search?q=<words>')
		return search(query.get('q'))
	}

	const searchTool = defineTool({
		name: 'search',
		description:
			'Search every thread\'s messages, archived ones included, for where something was said or decided. Every word must match; "quoted words" match as a phrase. Answers the best matches, each with its thread, message id, author, age and the words around the match in [brackets].',
		parameters: obj({
			query: str({ description: 'The words to find' }),
			limit: opt(num({ description: `How many matches, ${20} by default, at most ${LIMIT}` })),
		}),
		replay: 'safe',
		execute: async ({ query, limit }) => {
			const found = await search(query, Math.min(Math.max(1, limit ?? 20), LIMIT))
			const text = found.length
				? found
						.map(
							(row) =>
								`thread ${row.thread} "${row.title}"${row.archived ? ' (archived)' : ''} · message ${row.message} · ${row.author} · ${ago(row.createdAt)}\n  ${row.snippet.replace(/\s+/g, ' ').replaceAll('\u0001', '[').replaceAll('\u0002', ']')}`,
						)
						.join('\n')
				: 'No messages match all those words.'
			return { output: [{ type: 'text', text }] }
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.search', tools: [searchTool] }),
		serve,
		entryStored,
	}
}
