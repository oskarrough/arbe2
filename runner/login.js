/**
 * Logging this runner's pi in to a model provider from the page, as pi's /login does in a terminal. pi runs the flow
 * and saves the login where it keeps its own; the house only carries each step to the page and each answer back,
 * and keeps none of them. A flow that waits on a localhost callback also takes the address pasted, so a runner on
 * another machine than the browser can log in too.
 */
import { randomUUID } from 'node:crypto'
import { SettingsManager } from '@earendil-works/pi-coding-agent'

/** How long a step waits for something new before answering with what it has; the page asks again */
const WAIT = 25_000
/** A flow nobody has looked at for this long is cancelled, as when the page closed half way */
const ABANDONED = 15 * 60_000

/** The ops a runner adds for logins, over `models()`, the pi model runtime as it stands; a read-only runner refuses */
export function loginOps({ models, dir, readOnly, name }) {
	const flows = new Map()

	/** A step's view of a flow: what pi said so far, the prompt waiting on the person, or how it ended */
	const step = (id, flow) => ({
		login: id,
		version: flow.version,
		events: flow.events,
		prompt: flow.prompt?.shown,
		...(flow.done ? { done: true } : {}),
		...(flow.error ? { error: flow.error } : {}),
	})

	/** Answers once the flow changed since `version`; else after WAIT with no change */
	const next = (id, flow, version, signal) =>
		new Promise((resolve) => {
			if (flow.version !== version) return resolve(step(id, flow))
			const finish = () => {
				clearTimeout(timer)
				flow.waiters.delete(finish)
				signal?.removeEventListener('abort', finish)
				resolve(step(id, flow))
			}
			const timer = setTimeout(finish, WAIT)
			flow.waiters.add(finish)
			signal?.addEventListener('abort', finish, { once: true })
		})

	/** Wakes every step waiting on the flow */
	const changed = (flow) => {
		flow.version++
		for (const waiter of flow.waiters) waiter()
	}

	const cancel = (flow) => {
		flow.controller.abort(new Error('Login cancelled'))
		flow.prompt?.reject(new Error('Login cancelled'))
		flow.prompt = null
		flow.error ||= 'Login cancelled'
		changed(flow)
	}

	const touch = (id, flow) => {
		clearTimeout(flow.abandon)
		flow.abandon = setTimeout(() => {
			cancel(flow)
			flows.delete(id)
		}, ABANDONED)
	}

	return {
		/** Each provider pi can log in to here: its subscription sign-in, its key, and whether it has a login already */
		'login-providers': async () => {
			const runtime = models()
			return runtime
				.getProviders()
				.filter((provider) => provider.auth?.oauth || provider.auth?.apiKey?.login)
				.map(({ id, name, auth }) => ({
					id,
					name: name ?? id,
					...(auth.oauth
						? {
								oauth: auth.oauth.loginLabel ?? auth.oauth.name,
								...(auth.oauth.isSubscription ? { subscription: true } : {}),
							}
						: {}),
					...(auth.apiKey?.login ? { key: auth.apiKey.name } : {}),
					...(runtime.hasConfiguredAuth(id) ? { configured: true } : {}),
				}))
		},
		/** Starts a login, `type` oauth or api_key, and answers with its first step */
		'login-start': async ({ provider, type }, context) => {
			if (readOnly) throw new Error(`${name()} is read-only; log it in with pi on its machine`)
			// pi runs one login per provider at a time: one left open, as by a reloaded page, gives way
			for (const [other, open] of flows)
				if (open.provider === provider) {
					cancel(open)
					flows.delete(other)
				}
			const id = randomUUID()
			const flow = {
				provider,
				version: 0,
				events: [],
				prompt: null,
				asked: 0,
				done: false,
				error: '',
				waiters: new Set(),
				controller: new AbortController(),
				abandon: undefined,
			}
			flows.set(id, flow)
			touch(id, flow)
			models()
				.login(
					provider,
					type === 'api_key' ? 'api_key' : 'oauth',
					{
						signal: flow.controller.signal,
						notify: (event) => {
							flow.events.push(event)
							changed(flow)
						},
						prompt: ({ signal, ...shown }) =>
							new Promise((resolve, reject) => {
								// A flow cancelled while pi was getting to this prompt ends here
								if (flow.controller.signal.aborted || signal?.aborted)
									return reject(new Error('Login cancelled'))
								// Its id comes back with the answer, so an answer meant for an earlier prompt isn't taken for this one
								const asked = { shown: { ...shown, id: ++flow.asked }, resolve, reject }
								flow.prompt = asked
								// pi takes a prompt back when the flow moved on without it, as a callback beating a paste
								signal?.addEventListener(
									'abort',
									() => {
										if (flow.prompt !== asked) return
										flow.prompt = null
										reject(new Error('Login cancelled'))
										changed(flow)
									},
									{ once: true },
								)
								changed(flow)
							}),
					},
					{ getDeviceId: () => SettingsManager.create(dir).getOrCreateDeviceId() },
				)
				.then(
					() => {
						flow.done = true
					},
					(error) => {
						flow.error = error?.message || String(error)
					},
				)
				.finally(() => {
					flow.prompt = null
					changed(flow)
					clearTimeout(flow.abandon)
					// The last step stays a minute, for a page that asks once more
					setTimeout(() => flows.delete(id), 60_000)
				})
			return next(id, flow, 0, context.abortSignal)
		},
		/** An answer to prompt `asked`, `cancel`, or else the next step once the flow changed from `version` */
		'login-step': async ({ login, answer, asked, version = -1, cancel: stop }, context) => {
			const flow = flows.get(login)
			if (!flow) throw new Error('That login has ended; start again')
			touch(login, flow)
			if (stop) {
				cancel(flow)
				return step(login, flow)
			}
			if (answer !== undefined) {
				if (flow.prompt?.shown.id !== asked) return step(login, flow)
				const { resolve } = flow.prompt
				flow.prompt = null
				changed(flow)
				resolve(String(answer))
				return step(login, flow)
			}
			return next(login, flow, version, context.abortSignal)
		},
	}
}
