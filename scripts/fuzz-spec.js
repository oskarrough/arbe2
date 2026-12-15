/** `pnpm fuzz` Bombadil spec: no errors, drafts survive navigation/reloads, sends settle, unique sidebar rows. */
import { always, eventually, next, now } from '@antithesishq/bombadil'
import { actions, extract, getFingerprint, weighted } from '@antithesishq/bombadil/browser'

export {
	noUncaughtExceptions,
	noUnhandledPromiseRejections,
	noConsoleErrors,
	noHttpErrorCodes,
} from '@antithesishq/bombadil/browser/defaults/properties'
export {
	clicks,
	inputs,
	scroll,
	navigation,
	waitOnce,
} from '@antithesishq/bombadil/browser/defaults/actions'

const DRAFT = 'article.thread.current form.compose textarea.draft'
const KEY = 'fuzz-drafts'

/** Disable controls marked `data-fuzz-skip` (e.g. restart); crashes belong to `pnpm fuzz --crash`. */
const skipped = extract((state) => {
	for (const el of state.document.querySelectorAll('[data-fuzz-skip]'))
		el.setAttribute('disabled', '')
	return true
})
export const serverStaysUp = always(() => skipped.current)

const readComposer = (state) => {
	const box = /** @type {HTMLTextAreaElement | null} */ (state.document.querySelector(DRAFT))
	if (!box) return null
	const thread = new URL(state.window.location.href).searchParams.get('thread') ?? 'new'
	return { thread, draft: box.value.toWellFormed() }
}
const actionKind = (action) => {
	if (!action) return null
	if (typeof action === 'string') return action
	if ('PressKey' in action) return `key ${action.PressKey.code}`
	if ('Click' in action) return `click ${action.Click.fingerprint.accessibleName ?? ''}`
	return Object.keys(action)[0]
}
const plain = (text) => (text ?? '').replace(/[^\p{L}\p{N}]/gu, '')

const composer = extract(readComposer)
const transcript = extract(
	(state) =>
		state.document.querySelector('article.thread.current > ul')?.textContent?.toWellFormed() ?? '',
)
const lastAction = extract((state) => actionKind(state.lastAction))

/** Draft bookkeeping lives in sessionStorage so it survives reloads; returns lost draft info or null. */
const lostDraft = extract((state) => {
	const storage = state.window.sessionStorage
	const read = () => JSON.parse(storage.getItem(KEY) ?? 'null')
	const write = (data) => storage.setItem(KEY, JSON.stringify(data))

	if (!state.document.documentElement.dataset.fuzzDrafts) {
		state.document.documentElement.dataset.fuzzDrafts = '1'
		state.document.addEventListener(
			'input',
			(event) => {
				const target = /** @type {HTMLElement} */ (event.target)
				const saved = target.matches?.('form.compose textarea.draft') && read()
				if (!saved) return
				const thread = target.closest('article.thread')?.getAttribute('data-thread') || 'new'
				saved.left[thread] = /** @type {HTMLTextAreaElement} */ (target).value.toWellFormed()
				if (saved.showing === thread) saved.loading = null
				write(saved)
			},
			true,
		)
		state.document.addEventListener(
			'submit',
			(event) => {
				const form = /** @type {HTMLElement} */ (event.target)
				const text = form.matches?.('form.compose')
					? (/** @type {HTMLTextAreaElement | null} */ (
							form.querySelector('textarea.draft')
						)?.value.toWellFormed() ?? '')
					: ''
				const saved = text.trim() && read()
				if (!saved) return
				saved.sent.push(text)
				write(saved)
			},
			true,
		)
	}

	const shown = readComposer(state)
	const kind = actionKind(state.lastAction) ?? ''
	const blank = (text) => (text.trim() ? text : '')
	const memory = read() ?? { left: {}, sent: [], showing: null, loading: null, before: null }

	if (memory.before && ['key 13', 'click Send'].includes(kind) && blank(memory.before.draft))
		memory.sent.push(blank(memory.before.draft))
	memory.before = shown
	if (!shown) {
		memory.showing = memory.loading = null
		write(memory)
		return null
	}

	const same = (expected, draft) =>
		blank(expected) === blank(draft) ||
		(memory.sent.includes(blank(expected)) && !blank(draft)) ||
		(memory.sent.includes(blank(draft)) && !blank(expected))
	const loaded = ['Reload', 'Back', 'Forward'].includes(kind)
	const came = loaded || memory.showing !== shown.thread
	memory.showing = shown.thread
	if (came) memory.loading = null

	const expected = came ? memory.left[shown.thread] : memory.loading?.expected
	let lost = null
	if (expected === undefined || same(expected, shown.draft)) memory.loading = null
	else if (loaded) lost = expected
	else if (came) memory.loading = { expected, by: Date.now() + 2000 }
	else if (/^(TypeText|key)/.test(kind)) memory.loading = null
	else if (Date.now() > memory.loading.by) lost = expected

	if (!memory.loading && !lost) memory.left[shown.thread] = shown.draft
	write(memory)
	return lost === null ? null : { thread: shown.thread, was: lost, now: shown.draft }
})
export const draftsSurvive = always(() => lostDraft.current === null)

export const sendSettles = always(() => {
	const before = composer.current
	const text = plain(before?.draft)
	const sendable = text.length > 0 && !before.draft.includes('@') && !/^\$\s/.test(before.draft)
	return now(() => sendable)
		.and(next(() => ['key 13', 'click Send'].includes(lastAction.current)))
		.implies(
			eventually(
				() =>
					plain(transcript.current).includes(text) || plain(composer.current?.draft).includes(text),
			).within(10, 'seconds'),
		)
})

const sidebar = extract((state) =>
	[...state.document.querySelectorAll('nav.thread-list a.row')]
		.map((row) => row.getAttribute('href') ?? '')
		.filter((href) => href.includes('thread=')),
)
export const sidebarListsOnce = always(
	() => sidebar.current.length === new Set(sidebar.current).size,
)

const box = extract((state) => {
	const el = state.document.querySelector(DRAFT)
	if (!el) return null
	const r = el.getBoundingClientRect()
	const point = { x: r.left + r.width / 2, y: r.top + r.height / 2 }
	const visible =
		r.width &&
		r.height &&
		point.x >= 0 &&
		point.y >= 0 &&
		point.x < state.window.innerWidth &&
		point.y < state.window.innerHeight
	return visible ? { fingerprint: getFingerprint(el), point } : null
})
export const writing = weighted([
	[3, actions(() => (box.current ? [{ Click: box.current }] : []))],
	[3, actions(() => [{ TypeText: { text: { Regexp: '[a-z]{2,8}( [a-z]{2,8}){0,4}' } } }])],
	[2, actions(() => [{ PressKey: { code: 13 } }])],
])
