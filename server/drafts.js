import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { scopedKey } from '../lib/util.js'
import { imageList } from './images.js'

/** The scope a thread's messages are posted under, so a retry with the same key posts once */
export const sendScope = (id) => `post ${id}`

/** A person's draft in a thread, or `new`, the one for a thread they haven't started yet */
export const draftOf = (id, person) => `${id}/${person}`
export const NEW = 'new'
/** Where a draft's key is spent: posting its message, or for the new-thread draft, creating the thread */
const spentUnder = (id, key) => scopedKey(id === NEW ? 'create thread' : sendScope(id), key)
/** A draft as its pages take it: null once it holds nothing */
export const shownDraft = ({ key, text, images, pick }) =>
	text || images.length || pick ? JSON.parse(JSON.stringify({ key, text, images, pick })) : null

/** A draft whose message went out under `key` empties, so it never comes back; `fields` are what else it loses */
export const emptySent = (draft, key, fields = {}) => {
	Object.assign(draft, { key: '', text: '', images: [], sent: key }, fields)
	delete draft.page
}

/** A pick as the composer keeps it, `{agent, bots}`: any small object, or null */
function pickOf(pick) {
	if (pick === null) return null
	if (typeof pick !== 'object' || Array.isArray(pick) || JSON.stringify(pick).length > 10000)
		throw new Error('pick is an object of at most 10 kB, or null')
	return pick
}

/** People's drafts: what each is writing in each thread, saved as they type */
export function createDrafts({ harness, commit, conversation, Draft, Receipts }) {
	/** The asker's draft in a thread, or with `new` the one for their next thread */
	async function draftIn(id, person) {
		if (id !== NEW) await conversation(id)
		const draft = await harness.snapshot(Draft, draftOf(id, person), context)
		return { draft: draft ? shownDraft(draft) : null }
	}

	/**
	 * Saves what a person is writing as they type: the fields given replace those kept, under the draft's `key`. A save
	 * under a key whose message was already sent changes nothing and says `sent`, so a late save never brings it back.
	 * Their pages hear it on `draft/<id>`; `page` names the one that saved, which ignores its own.
	 */
	async function saveDraft(id, person, input) {
		if (id !== NEW) await conversation(id)
		if (input.key === undefined)
			throw new Error('key is required: the key its message will be posted with')
		const sentKey = spentUnder(id, input.key)
		if ('text' in input && (typeof input.text !== 'string' || input.text.length > 100000))
			throw new Error('text is a string of at most 100,000 characters')
		const changes = {
			...('text' in input && { text: input.text }),
			...('images' in input && { images: imageList(input.images) ?? [] }),
			...('pick' in input && { pick: pickOf(input.pick) }),
		}
		const page = typeof input.page === 'string' ? input.page.slice(0, 100) : undefined
		return commit(async (tx) => {
			if ((await tx.doc(Receipts, sentKey, null)).receipt) return { draft: null, sent: true }
			const draft = await tx.doc(Draft, draftOf(id, person), null)
			Object.assign(draft, changes, { key: input.key })
			delete draft.sent
			if (page) draft.page = page
			else delete draft.page
			return { draft: shownDraft(draft) }
		})
	}

	return { draftIn, saveDraft }
}
