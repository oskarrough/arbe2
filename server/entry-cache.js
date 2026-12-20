import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { collect } from '../lib/durable.js'

const RECENT = 50

/** Publish before loading: commits can append while the read is pending. Failed reads may be tried again. */
async function loadEntries(cache, key, load) {
	let value = cache.get(key)
	if (!value) {
		value = { entries: [], ready: undefined }
		cache.set(key, value)
		const loading = value
		value.ready = load(value)
		value.ready.catch(() => cache.get(key) === loading && cache.delete(key))
	}
	await value.ready
	return value
}

/**
 * Each read thread's latest entries, then each it commits. `whole` while the cache holds them all.
 */
export function createEntryCache({ harness, conversation }) {
	const tails = new Map()

	const recent = (id) =>
		loadEntries(tails, id, async (tail) => {
			tail.whole = false
			tail.older = new Map()
			const handle = await harness.conversation(id, context)
			const page = handle
				? await handle.entries({ order: 'descending' }, RECENT, undefined, context)
				: { items: [], next: undefined }
			// Entries committed while it read came in already; each goes in once, in order
			const have = new Set(tail.entries.map((entry) => entry.id))
			tail.entries = [
				...page.items.filter((entry) => !have.has(entry.id)).reverse(),
				...tail.entries,
			]
				.sort((left, right) => left.id - right.id)
				.slice(-RECENT)
			tail.whole = !page.next && tail.entries.length < RECENT
		})

	const heardEntry = (entry) => {
		const tail = tails.get(entry.conversationId)
		if (!tail) return
		tail.entries.push(entry)
		if (tail.entries.length > RECENT) {
			// What leaves the newest goes on to the older ones kept of its kind
			for (const gone of tail.entries.splice(0, tail.entries.length - RECENT))
				tail.older.get(gone.kind)?.entries.push(gone)
			tail.whole = false
		}
	}

	/**
	 * A thread's entries of `kind` before its newest, oldest first, read once when a look finds nothing among the newest:
	 * they never change, and those that leave the newest join them
	 */
	async function older(id, kind) {
		const tail = await recent(id)
		const kept = await loadEntries(tail.older, kind, async (kept) => {
			const before = tail.entries[0]?.id
			const handle = await harness.conversation(id, context)
			const maxEntryId = /** @type {import("@earendil-works/pi-durable").EntryId} */ (before - 1)
			const found =
				handle && before !== undefined
					? await collect((cursor) =>
							handle.entries({ order: 'ascending', maxEntryId }, 500, cursor, context),
						)
					: []
			kept.entries = [...found.filter((entry) => entry.kind === kind), ...kept.entries]
		})
		return kept.entries
	}

	/** The first of `look`'s answers for a thread's entries, newest first: its newest kept in memory, any kind, then its
	 * older ones of `kind`, read once */
	async function back(id, kind, look) {
		const tail = await recent(id)
		for (let at = tail.entries.length - 1; at >= 0; at--) {
			const found = look(tail.entries[at])
			if (found) return found
		}
		if (!tail.entries.length) await conversation(id)
		if (tail.whole) return undefined
		const kept = await older(id, kind)
		for (let at = kept.length - 1; at >= 0; at--) {
			const found = look(kept[at])
			if (found) return found
		}
	}

	return { back, heardEntry }
}
