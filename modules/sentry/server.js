/**
 * Sends the house's errors, its runners' and its pages', to your Sentry project, each marked with the commit it came
 * from. Set the project's DSN in Settings → Sentry; without one nothing is sent. An error goes alone: no request, user
 * or breadcrumbs, so no message text or sign-in key. Another machine's runner reports once its own arbe.json has
 * `+sentry` and the same `sentry.dsn`.
 */
import path from 'node:path'
import { copyAt } from '../../server/install.js'

export const on = false

/** The commit this arbe runs, so an error points at what changed */
const release = () => copyAt(path.resolve(import.meta.dirname, '../..')).commit ?? undefined

/** Settings → Sentry, as saved: the project's DSN, or nothing */
export function configure(/** @type {any} */ given, /** @type {any} */ saved = {}) {
	const dsn = String(given?.dsn ?? saved.dsn ?? '').trim()
	return dsn ? { dsn } : {}
}

/** Starts Sentry in this process; it then reports uncaught errors and unhandled rejections on its own */
async function start(dsn, tags) {
	const Sentry = await import('@sentry/node')
	Sentry.init({
		dsn,
		release: release(),
		maxBreadcrumbs: 0,
		initialScope: { tags },
		beforeSend(event) {
			delete event.request
			delete event.user
			return event
		},
	})
	return Sentry
}

export async function server(core) {
	const dsn = core.config.sentry?.dsn ?? ''
	const Sentry = dsn ? await start(dsn, { where: 'server' }) : null
	return {
		settings: { dsn, release: dsn ? release() : undefined },
		/**
		 * A request that failed: one that answered 500, or a bug, like a TypeError, that a route answered with a 400.
		 * arbe's own refusals ("Thread not found") are a plain Error and stay out
		 */
		error(error, status) {
			if (status >= 500 || (error instanceof Error && error.constructor !== Error))
				Sentry?.captureException(error)
		},
	}
}

/** A runner reports with the DSN in its own arbe.json: the house's runner shares the house's, another machine sets its own */
export async function runner(core) {
	const dsn = core.config.sentry?.dsn
	if (dsn) await start(dsn, { where: 'runner', runner: core.name })
	return {}
}
