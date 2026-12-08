/** With `sentry` on and a DSN set, the page reports its errors too: Sentry's own script, this pinned version, loaded only then. */
const SCRIPT = 'https://browser.sentry-cdn.com/11.24.0/bundle.min.js'
const INTEGRITY = 'sha384-Eo7fbontPhjMGXYtNMmwHAR72pLEdbLKsAwvNwoiH32QbAEBuSUr3eIAsgvlPGYO'

/** As the server's: nothing from requests, which carry messages and the key that signs you in */
const NO_DATA = {
	userInfo: false,
	cookies: false,
	httpHeaders: false,
	httpBodies: [],
	urlQueryParams: false,
}

/** A link without its query or hash, where a sign-in key can ride */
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
		const Sentry = /** @type {any} */ (window).Sentry
		Sentry.init({
			dsn: settings.dsn,
			release: settings.release,
			dataCollection: NO_DATA,
			initialScope: { tags: { where: 'page' } },
			beforeSend(event) {
				if (event.request?.url) event.request.url = bare(event.request.url)
				return event
			},
			beforeBreadcrumb(crumb) {
				for (const field of ['url', 'from', 'to'])
					if (crumb.data?.[field]) crumb.data[field] = bare(crumb.data[field])
				return crumb
			},
			// Console lines and clicked elements' text can carry a message's text
			integrations: (defaults) =>
				defaults
					.filter((integration) => integration.name !== 'Breadcrumbs')
					.concat(Sentry.breadcrumbsIntegration({ console: false, dom: false })),
		})
	}
	document.head.append(script)
}

/** An error a boundary caught, which would otherwise never reach Sentry */
export function caught(error) {
	const Sentry = /** @type {any} */ (window).Sentry
	Sentry?.captureException?.(error)
}
