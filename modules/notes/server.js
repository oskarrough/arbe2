/**
 * Each thread's notes: one scratchpad the people in it and its agents keep together, things not to forget first. Free
 * text, where a `- [ ] ` line is one to tick. People edit it on its page beside the thread; agents read it in their
 * instructions before every request, so an edit reaches them at their next step without a message, and change it with
 * the `notes` tool. Two edits made from the same text merge line by line (merge.js), so neither loses words.
 */
import { arr, obj, opt, str } from '@earendil-works/pi-schema'
import { defineDoc, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { inline, threadMention } from '../../client/markdown.js'
import { lineOf } from './lines.js'
import { stateLabel } from './mentions.js'
import { lineEdits, merge } from './merge.js'

export const on = false

/** The most a pad holds, so a runaway agent can't fill every prompt in the thread */
const MOST = 20000

const MARK = /^\s*[-*] \[[ xX]\]\s?/

export function server(core) {
	const Notes = defineDoc({
		kind: 'arbe.notes',
		version: 1,
		scope: 'conversation',
		history: 'latest',
		fork: 'current',
		checkpointWhen: () => true,
		/** @returns {{ text: string, by: string, at: string, rev: number, lineEdits?: import('./merge.js').LineEdit[] }} */
		initial: () => ({ text: '', by: '', at: '', rev: 0 }),
	})

	const read = async (threadId) => {
		const doc = await core.snapshot(Notes, threadId)
		return {
			text: doc?.text ?? '',
			by: doc?.by ?? '',
			at: doc?.at ?? '',
			rev: doc?.rev ?? 0,
			lineEdits: doc?.lineEdits ?? [],
		}
	}

	/** One write: `change` turns the text as it is now into the next, or throws to leave it be */
	async function write(threadId, by, change) {
		await core.conversation(threadId)
		return core.commit(async (tx) => {
			const doc = await tx.doc(Notes, threadId)
			const next = change(doc.text)
			if (next.length > MOST) throw new Error(`The notes hold at most ${MOST} characters`)
			if (next !== doc.text) {
				const edit = { by, at: new Date().toISOString(), rev: doc.rev + 1 }
				const edits = lineEdits(
					doc.text,
					next,
					JSON.parse(JSON.stringify(doc.lineEdits ?? [])),
					edit,
				)
				Object.assign(doc, { ...edit, text: next })
				if (edits.length) doc.lineEdits = edits
				else delete doc.lineEdits
			}
			return { text: doc.text, by: doc.by, at: doc.at, rev: doc.rev ?? 0 }
		})
	}

	/** Resolve exactly the mentions the pad's inline markdown will turn into links. */
	async function mentionsOf(text, view) {
		const byTitle = text.includes('@"')
		if (view) view.mentionText = byTitle ? text : ''
		const titles = byTitle ? await core.titledThreads() : undefined
		const found = new Map()
		if (titles || text.includes('/?thread=')) {
			for (const line of text.split('\n')) {
				if (!line.includes('@"') && !line.includes('/?thread=')) continue
				inline(lineOf(line).text, {
					threadLink(title) {
						const id = titles?.get(title)
						if (id === undefined) return
						found.set(title, { title, id })
						return { id, title, href: '' }
					},
					threadLabel(id, link) {
						if (!found.has(id)) found.set(id, { title: link.text, id, link: link.raw })
					},
				})
			}
		}
		const ids = new Set([...found.values()].map(({ id }) => id))
		if (view) view.mentioned = ids
		if (!ids.size) return []
		const states = await core.threadStates(ids)
		return [...found.values()].flatMap((row) => {
			const state = states.get(row.id)
			return state ? [{ ...row, state }] : []
		})
	}

	const pad = async (id, view = undefined) => {
		const note = await read(id)
		return { ...note, mentions: await mentionsOf(note.text, view) }
	}

	core.feed.define('notes/', {
		keyOf: () => 'notes',
		async all(_viewer, param, _query, view) {
			const seq = core.feed.seq()
			const row = await pad(Number(param), view)
			// The feed ignores commits during a first read. Catch up before it sends its first frame.
			if (!view.ready && core.feed.seq() !== seq) view.touch(true)
			return [{ key: 'notes', ...row }]
		},
		match(change, param, view) {
			if (change.type === 'document') {
				const { kind } = change.record
				if (kind === Notes.definition.kind) return change.conversationId === Number(param)
				// A newly named thread can resolve a mention that had no target yet.
				if (
					kind === 'arbe.thread' &&
					change.kind === 'change' &&
					change.value.title &&
					view.mentionText?.includes(threadMention(change.value.title))
				)
					return true
			}
			if (!view.mentionText && !view.mentioned?.size) return false
			if (change.type === 'entry' && change.value.kind === 'arbe.trail')
				return view.mentioned?.has(change.value.data.thread)
			const touched = core.threadMatch(change)
			return touched === true || (touched && touched.some((id) => view.mentioned?.has(id)))
		},
	})

	const section = {
		key: 'notes',
		render: async (input) => {
			const home = await core.home(input.conversationId)
			if (!home) return undefined
			const { text, by, mentions } = await pad(home.thread)
			// Empty rather than gone, so it keeps its place for when someone writes
			if (!text.trim()) return ''
			return `Your thread's notes, a scratchpad the people here and you keep together; last changed by ${by}. Keep to what they say, and when something on them gets done, by anyone, tick its line with your \`notes\` tool.\n\n${text}${mentions.length ? `\n\nMentioned threads now:\n${mentions.map(({ title, link, state }) => `${link ?? threadMention(title)}: ${state === 'waiting' ? 'waiting on a person' : stateLabel[state].toLowerCase()}`).join('\n')}` : ''}`
		},
	}

	const tool = defineTool({
		name: 'notes',
		description:
			"Change your thread's notes, the scratchpad in your instructions that people here edit too: `add` lines at the end (start one with `- [ ] ` to make it tickable), `tick` lines done (by their text or how it starts), `edit` a line and `remove` lines (by their whole text). Leave people's lines to them unless asked.",
		parameters: obj({
			add: opt(arr(str())),
			tick: opt(arr(str())),
			edit: opt(arr(obj({ line: str(), text: str() }))),
			remove: opt(arr(str())),
		}),
		replay: 'unsafe',
		execute: async (args, api) => {
			const home = await core.home(api.conversationId)
			if (!home) throw new Error('Only an agent in a thread has notes')
			const missed = []
			const now = await write(home.thread, home.name ?? 'an agent', (text) => {
				const { next, missed: not } = edited(text, args)
				missed.push(...not)
				return next
			})
			return {
				output: [
					{
						type: 'text',
						text: `${missed.length ? `${missed.join('; ')}.\n\n` : ''}The notes now:\n${now.text || '(empty)'}`,
					},
				],
			}
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.notes', tools: [tool], sections: [section] }),
		/** The notes change as people type, so they go after every other module's section */
		volatility: 3,
		runner: () => core.feed.touch('notes'),
		async serve(threadId, query, body, user) {
			if (threadId === undefined) throw new Error("A thread's notes are at /api/threads/:id/notes")
			if (body === undefined) return pad(threadId)
			if (typeof body.text === 'string') {
				const base = typeof body.base === 'string' ? body.base : undefined
				if (body.text.length > MOST || (base?.length ?? 0) > MOST)
					throw new Error(`The notes hold at most ${MOST} characters`)
				return write(threadId, user, (now) =>
					base === undefined ? body.text : merge(base, body.text, now),
				)
			}
			return write(threadId, user, (text) => {
				const { next, missed } = edited(text, body)
				if (missed.length) throw new Error(missed.join('; '))
				return next
			})
		},
	}
}

/** The text with lines added, ticked, edited and removed, and what couldn't be found */
function edited(text, { add = [], tick = [], edit = [], remove = [] }) {
	const lines = text ? text.split('\n') : []
	const missed = []
	/** A line by its text, or for a tick by how it starts too; an edit or removal names it whole, so it can't reach a line
	 * someone changed since */
	const find = (named, whole = false) => {
		const want = bare(named)
		const exact = lines.findIndex((line) => bare(line) === want)
		if (exact >= 0) return exact
		if (whole) {
			missed.push(`no line "${named}"`)
			return -1
		}
		const starts = lines.flatMap((line, at) => (want && bare(line).startsWith(want) ? [at] : []))
		if (starts.length === 1) return starts[0]
		missed.push(starts.length ? `"${named}" starts ${starts.length} lines` : `no line "${named}"`)
		return -1
	}
	for (const named of tick) {
		const at = find(named)
		if (at >= 0) lines[at] = `- [x] ${bare(lines[at])}`
	}
	for (const { line, text } of edit) {
		const at = find(line, true)
		if (at >= 0) lines[at] = text
	}
	for (const named of remove) {
		const at = find(named, true)
		if (at >= 0) lines.splice(at, 1)
	}
	// Added lines follow the last line with words, not a trailing blank
	while (add.length && lines.length && !lines.at(-1).trim()) lines.pop()
	lines.push(...add.flatMap((line) => line.split('\n')))
	return { next: lines.join('\n'), missed }
}

const bare = (line) => line.replace(MARK, '').trim()
