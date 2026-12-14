/** The house as its `server` view describes it: its modules, settings and code, and who this page is */
import { api, subscribeView } from './feed.js'
import { createEffect, createMemo, createRoot, createSignal } from 'solid-js'

/** What a fresh page shows before the server has answered once */
const DEFAULT_SERVER = {
	modules: [],
	off: [],
	about: {},
	settings: {
		overrides: [],
		director: {},
		memory: { model: '', compactAt: null },
	},
}

export const { server, behind, changes, clientVersion } = createRoot(() => {
	const serverSub = subscribeView('server')
	/** The `client` and `commit` of the first answer this page got: what it was loaded with */
	let loadedWith, loadedAt
	const server = createMemo(() => {
		const data = serverSub.rows()[0]
		if (!data) return DEFAULT_SERVER
		loadedWith ??= data.client
		loadedAt ??= data.commit
		return data
	})
	/** Whether a reload would bring newer client files or a server that changed since this page loaded; `stale`
	 * on the server says its own code changed since it started, which takes a restart */
	const behind = createMemo(() => {
		const now = server().client
		return Boolean(loadedWith && now && now !== loadedWith)
	})
	// The tab says which house, so two side by side tell apart
	createEffect(
		() => server().house,
		(house) => {
			document.title = house ? `${house} · arbe` : 'arbe'
		},
	)
	/** Client-only changes reload by themselves, once the tab is hidden or nobody has touched it for a minute; a server
	 * that changed waits for Update, since its new page may need its new code */
	createEffect(
		() => behind() && !server().stale,
		(due) => {
			if (!due) return
			if (document.visibilityState === 'hidden') return location.reload()
			let timer
			const reload = () => location.reload()
			const touched = () => {
				clearTimeout(timer)
				timer = setTimeout(reload, 60_000)
			}
			const left = () => document.visibilityState === 'hidden' && reload()
			const inputs = ['pointerdown', 'pointermove', 'keydown', 'wheel']
			touched()
			for (const name of inputs) addEventListener(name, touched, { capture: true, passive: true })
			document.addEventListener('visibilitychange', left)
			return () => {
				clearTimeout(timer)
				for (const name of inputs) removeEventListener(name, touched, { capture: true })
				document.removeEventListener('visibilitychange', left)
			}
		},
	)
	/** The commits since the one this page loaded on, or a global install's newer commits, `{subject, at}`, newest first */
	const [changes, setChanges] = createSignal([])
	createEffect(
		() => {
			const { commit, install, stale } = server()
			if (install?.newest) return commit
			return (behind() || stale) && commit && commit !== loadedAt && loadedAt
		},
		(since) => {
			if (!since) {
				setChanges([])
				return
			}
			api(`/api/changes?since=${since}`).then(
				({ commits }) => setChanges(commits),
				() => setChanges([]),
			)
		},
	)
	return { server, behind, changes, clientVersion: () => loadedWith }
})

/** Who the server takes this page for, to show which messages are yours; the server decides who writes, not this */
export const me = () => server().me ?? ''
export const isOwner = () => me() === server().settings?.owner
/** Guests write as `~name`, Matrix sends `@user:server`, and the owner writes by name. */
export const isPerson = (author) =>
	!!author &&
	(author.startsWith('~') || author.startsWith('@') || author === server().settings?.owner)
