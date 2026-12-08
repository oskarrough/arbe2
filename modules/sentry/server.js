/**
 * Sends the house's errors, its runners' and its pages', to your Sentry project, each marked with the commit it came
 * from. Set the project's DSN in Settings → Sentry; without one nothing is sent. Message text stays out: no console
 * lines, clicked text, personal details or replays go with an error.
 */
import os from 'node:os'
import path from 'node:path'
import { copyAt } from '../../server/install.js'

export const on = false

/**
 * Nothing from requests goes with an error: their bodies carry messages, their cookie and headers the key that signs
 * you in, and a link's query can too
 */
const NO_DATA = {
	userInfo: false,
	cookies: false,
	httpHeaders: false,
	httpBodies: [],
	urlQueryParams: false,
	graphQL: { document: false, variables: false },
	genAI: { inputs: false, outputs: false },
	mcp: { inputs: false, outputs: false },
	databaseQueryData: false,
}

/** A link without its query or hash, where a sign-in key can ride */
const bare = (url) => (typeof url === 'string' ? url.split(/[?#]/)[0] : url)

const DSN = /^https:\/\/[\w-]+@[\w.-]+(:\d+)?\/\d+$/

/** The commit this arbe runs, so an error points at what changed */
const release = () => copyAt(path.resolve(import.meta.dirname, '../..')).commit ?? undefined

/** Settings → Sentry, as saved: the project's DSN, checked, or nothing */
export function configure(/** @type {any} */ given, /** @type {any} */ saved = {}) {
	if (typeof given !== 'object' || given === null) throw new Error('sentry takes settings')
	const next = { ...saved }
	if (given.dsn !== undefined) {
		const dsn = typeof given.dsn === 'string' ? given.dsn.trim() : ''
		if (dsn && !DSN.test(dsn))
			throw new Error(
				"That isn't a Sentry DSN: copy it from the project's Settings → Client Keys, like https://abc123@o1.ingest.sentry.io/456",
			)
		if (dsn) next.dsn = dsn
		else delete next.dsn
	}
	return next
}

/** Starts Sentry in this process; it then reports uncaught errors and unhandled rejections on its own */
async function start(dsn, where, tags) {
	const Sentry = await import('@sentry/node')
	Sentry.init({
		dsn,
		release: release(),
		serverName: os.hostname(),
		dataCollection: NO_DATA,
		includeLocalVariables: false,
		// A console line can carry a message's text
		integrations: (defaults) => defaults.filter((integration) => integration.name !== 'Console'),
		initialScope: { tags: { where, ...tags } },
		beforeSend(event) {
			if (event.request)
				event.request = { method: event.request.method, url: bare(event.request.url) }
			return event
		},
		beforeBreadcrumb(crumb) {
			if (crumb.data?.url) crumb.data.url = bare(crumb.data.url)
			return crumb
		},
	})
	return Sentry
}

export async function server(core) {
	const dsn = core.config.sentry?.dsn ?? ''
	const Sentry = dsn ? await start(dsn, 'server') : null
	return {
		settings: { dsn, release: dsn ? release() : undefined },
		/** A request that broke and answered 500 */
		error(error) {
			Sentry?.captureException(error)
		},
	}
}

/** A runner reports with the DSN in its own arbe.json: the house's runner shares the house's, another machine sets its own */
export async function runner(core) {
	const dsn = core.config.sentry?.dsn
	if (dsn) await start(dsn, 'runner', { runner: core.name })
	return {}
}
