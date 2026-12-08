/** With `sentry` on and a DSN set, the page reports its errors too: Sentry's own script, this pinned version, loaded only then. */
const SCRIPT = 'https://browser.sentry-cdn.com/11.24.0/bundle.min.js'
const INTEGRITY = 'sha384-Eo7fbontPhjMGXYtNMmwHAR72pLEdbLKsAwvNwoiH32QbAEBuSUr3eIAsgvlPGYO'

let started = false
/** Starts once, from the server's settings; a page loaded before the DSN was set picks it up on its reload after Save */
export function startSentry(/** @type {{dsn?: string, release?: string} | undefined} */ settings) {
	if (started || !settings?.dsn) return
	started = true
	const script = document.createElement('script')
	script.src = SCRIPT
	script.integrity = INTEGRITY
	script.crossOrigin = 'anonymous'
	script.onload = () =>
		/** @type {any} */ (window).Sentry.init({
			dsn: settings.dsn,
			release: settings.release,
			maxBreadcrumbs: 0,
			initialScope: { tags: { where: 'page' } },
			// As the server's, but the browser's name stays; the page's link can carry a sign-in key
			beforeSend(event) {
				event.request = { headers: { 'User-Agent': navigator.userAgent } }
				delete event.user
				return event
			},
		})
	document.head.append(script)
}

/** An error a boundary caught, which would otherwise never reach Sentry */
export function caught(error) {
	const { Sentry } = /** @type {any} */ (window)
	Sentry?.captureException(error)
}
