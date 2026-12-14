/**
 * With `sentry` on and a DSN set, the page reports its errors and how fast it feels: Sentry's own script, this pinned
 * version, loaded only then. Three moments, timed the way `pnpm perf` times them, as spans named `threads listed` (a
 * page load until the thread list shows), `thread shown` (a page load until the thread it opened on shows its
 * messages) and `thread opened` (a click until that thread's messages show; `first` says whether this page had shown
 * it before), beside Sentry's own page-load and web vitals.
 */
const SCRIPT = 'https://browser.sentry-cdn.com/11.24.0/bundle.tracing.min.js'
const INTEGRITY = 'sha384-iS6PaWqIirUoAX6F+8egOrd3Lpm9Yq8mB8jNE9vOsm/C342IIPFz8NuUVGUB1VMZ'

/** Now, as Sentry takes it: milliseconds since 1970 */
const now = () => performance.timeOrigin + performance.now()
const listed = () => document.querySelector('nav.thread-list ul:not(.new-rows):not(.bots) li')
const shown = (id) =>
	document.querySelector(
		`article[data-thread="${id}"] ul[aria-label="Messages"] > li:not(.mute):not(.room)`,
	)
const threadIn = (url) => Number(new URL(url, location.href).searchParams.get('thread')) || null

/** Calls back with the time the next frame paints after `test` first holds, or gives up after 30 seconds */
function whenShown(test, done) {
	const begun = performance.now()
	const check = () => {
		if (test()) return requestAnimationFrame(() => setTimeout(() => done(now())))
		if (performance.now() - begun < 30000) requestAnimationFrame(check)
	}
	check()
}

/** The page load's two moments, watched from the start whether Sentry comes or not, and kept until it does */
const start = { thread: threadIn(location.href), listed: 0, shown: 0 }
whenShown(listed, (at) => (start.listed = at))
if (start.thread)
	whenShown(
		() => shown(start.thread),
		(at) => (start.shown = at),
	)

/** A link without its query or hash, where a sign-in key or a search's words can ride */
const bare = (url) => (typeof url === 'string' ? url.split(/[?#]/)[0] : url)

let started = false
/** Starts once, from the server's settings; a page loaded before the DSN was set picks it up on its reload after Save */
export function startSentry(/** @type {{dsn?: string, release?: string} | undefined} */ settings) {
	if (started || !settings?.dsn) return
	started = true
	const script = document.createElement('script')
	script.src = SCRIPT
	script.integrity = INTEGRITY
	script.crossOrigin = 'anonymous'
	script.onload = () => {
		const { Sentry } = /** @type {any} */ (window)
		Sentry.init({
			dsn: settings.dsn,
			release: settings.release,
			maxBreadcrumbs: 0,
			tracesSampleRate: 1,
			integrations: [Sentry.browserTracingIntegration({ instrumentNavigation: false })],
			initialScope: { tags: { where: 'page' } },
			// Every file the page fetches would be its own span; the page load's span already has the total
			ignoreSpans: [{ op: /^resource\./ }],
			// As the server's, but the browser's name stays; the page's link can carry a sign-in key
			beforeSend(event) {
				event.request = { headers: { 'User-Agent': navigator.userAgent } }
				delete event.user
				return event
			},
			// Each span goes with no query, where a key or a search's words ride, and nothing about who you are. The
			// page's referer is a link too, and rides as a list, so it goes whole rather than through bare.
			beforeSendSpan(span) {
				span.name = bare(span.name)
				for (const [field, value] of Object.entries(span.attributes ?? {}))
					if (/query|fragment|user|referer|client\.address/.test(field))
						delete span.attributes[field]
					else if (typeof value === 'string' && /^(\/|https?:)/.test(value))
						span.attributes[field] = bare(value)
				return span
			},
		})
		for (const error of queued) Sentry.captureException(error)
		queued.length = 0
		moments(Sentry)
	}
	document.head.append(script)
}

/** Errors caught before Sentry's script has loaded; flushed in `script.onload` */
const queued = []

function moments(Sentry) {
	const span = (name, from, to, attributes = {}) =>
		Sentry.startInactiveSpan({
			name,
			op: 'ui.arbe',
			startTime: from,
			forceTransaction: true,
			attributes,
		}).end(to)
	const load = performance.timeOrigin
	const seen = new Set([start.thread])
	const later = (key, name) =>
		start[key]
			? span(name, load, start[key])
			: whenShown(
					() => start[key],
					() => span(name, load, start[key]),
				)
	later('listed', 'threads listed')
	if (start.thread) later('shown', 'thread shown')
	// Every way a thread opens goes through the address: a click, the inbox, Cmd-K, Back
	let open = start.thread
	const opened = (url) => {
		const id = threadIn(url)
		if (!id || id === open) return
		open = id
		const from = now()
		const first = !seen.has(id)
		seen.add(id)
		whenShown(
			() => open === id && shown(id),
			(to) => span('thread opened', from, to, { first }),
		)
	}
	for (const method of /** @type {const} */ (['pushState', 'replaceState'])) {
		const own = history[method].bind(history)
		history[method] = (state, unused, url) => {
			own(state, unused, url)
			if (url) opened(url)
		}
	}
	addEventListener('popstate', () => opened(location.href))
}

/** An error a boundary caught, which would otherwise never reach Sentry */
export function caught(error) {
	const { Sentry } = /** @type {any} */ (window)
	console.error(error)
	if (Sentry) Sentry.captureException(error)
	else queued.push(error)
}
