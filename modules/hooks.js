/**
 * Outside events run scheduled tasks: a GitHub push or failed CI run, or any service's POST, reaches a task set `on` one
 * at POST /hooks/<task id>. Off by default, and needs schedule: MODULES=+hooks.
 *
 * The outside listener has no page, socket or house login. The task's secret lives in its own doc, never in the
 * transcript. GitHub signs the body, not the headers, so the body determines the kind of event.
 *
 * The listener's port is HOOK_PORT, or the first free one after the Serve port. To let the outside in, publish only
 * that, on a port that carries nothing else, since Funnel makes a whole port public:
 * `tailscale funnel --bg --https=8443 --set-path /hooks http://127.0.0.1:<HOOK_PORT>/hooks`.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineDoc, defineSignal } from '@earendil-works/pi-durable'

export const on = false

// The Hooked signal's version: an older hook has to be scheduled again.
const GENERATION = 3
export const Hooked = defineSignal({
	name: 'arbe.hooked',
	version: GENERATION,
	schema: obj({
		from: str(),
		facts: obj({
			repo: opt(str()),
			branch: opt(str()),
			before: opt(str()),
			after: opt(str()),
			pusher: opt(str()),
			commits: opt(num()),
			workflow: opt(str()),
			workflow_id: opt(num()),
			conclusion: opt(str()),
			url: opt(str()),
			event: opt(str()),
			bytes: opt(num()),
		}),
		said: opt(str()),
	}),
})
const Hook = defineDoc({
	kind: 'arbe.hook',
	version: 1,
	scope: 'task',
	checkpointWhen: () => true,
	initial: () => ({ secret: '', generation: 0, events: 0, raw: false }),
})

const LIFETIME = 500 // Every event stays in the task record.
const RATE = 30
const PROBES = 120
const SAID = 2000

const newSecret = () => `awh_${randomBytes(24).toString('base64url')}`
export async function issue(tx, taskId) {
	const doc = await tx.doc(Hook, taskId)
	doc.secret = newSecret()
	doc.generation = GENERATION
}
const sha256 = (text) => createHash('sha256').update(text).digest()
const same = (given, secret) => timingSafeEqual(sha256(given), sha256(secret))
const fail = (status, message) => Object.assign(new Error(message), { status })
const WRONG_SECRET = "That is not this hook's secret"

function requireCurrentHook(doc) {
	if (!doc.secret || doc.generation !== GENERATION)
		throw fail(410, 'This hook is from an older arbe; cancel it and schedule a new task')
}

function requireRoom(doc) {
	if (doc.events >= LIFETIME)
		throw fail(429, `This hook took its ${LIFETIME} events; schedule a new task`)
}

/** A fact as GitHub gives it if it fits its own shape, else `(unusual)`: no free text reaches the agent this way */
const fact = (value, shape) =>
	typeof value === 'string' && shape.test(value) ? value : value == null ? undefined : '(unusual)'
const SHAPES = {
	repo: /^[\w.-]{1,100}\/[\w.-]{1,100}$/,
	branch: /^[\w./-]{1,100}$/,
	commit: /^[0-9a-f]{7,64}$/,
	login: /^[\w.[\]-]{1,60}$/,
	workflow: /^\.github\/workflows\/[\w.-]{1,100}\.ya?ml$/,
	url: /^https:\/\/github\.com\/[\w./-]{1,200}$/,
	event: /^[\w.:-]{1,64}$/,
}

function githubEvent(on, payload) {
	if (!payload || typeof payload !== 'object') return undefined
	if (typeof payload.zen === 'string' && payload.hook_id !== undefined) return { ignored: 'ping' }
	const repo = fact(payload.repository?.full_name, SHAPES.repo)
	if (
		typeof payload.ref === 'string' &&
		typeof payload.after === 'string' &&
		Array.isArray(payload.commits) &&
		payload.pusher
	) {
		if (on !== 'push') return { ignored: 'push' }
		return {
			from: 'GitHub push',
			facts: {
				repo,
				branch: fact(payload.ref.replace(/^refs\/(heads|tags)\//, ''), SHAPES.branch),
				before: fact(payload.before, SHAPES.commit),
				after: fact(payload.after, SHAPES.commit),
				pusher: fact(payload.pusher.name, SHAPES.login),
				commits: payload.commits.length,
			},
			text: String(payload.head_commit?.message ?? ''),
		}
	}
	const run = payload.workflow_run ?? payload.check_suite
	if (run && typeof run === 'object' && typeof payload.action === 'string') {
		if (
			on !== 'ci' ||
			payload.action !== 'completed' ||
			!['failure', 'timed_out'].includes(run.conclusion)
		)
			return { ignored: 'ci' }
		const workflowId = run.workflow_id ?? run.app?.id
		return {
			from: 'GitHub CI',
			facts: {
				repo,
				workflow: fact(run.path, SHAPES.workflow),
				workflow_id: Number.isSafeInteger(workflowId) ? workflowId : undefined,
				conclusion: run.conclusion,
				url: fact(run.html_url, SHAPES.url),
			},
			text: String(run.display_title ?? ''),
		}
	}
	return undefined
}

export function server(core) {
	if (!core.modulesOn.includes('schedule'))
		throw new Error('hooks needs schedule: MODULES=+hooks, without -schedule')
	const hookOf = (taskId) =>
		core.commit(async (tx) => JSON.parse(JSON.stringify(await tx.doc(Hook, taskId))))
	const eventsByTask = new Map()
	const triesByAddress = new Map()
	function admit(windows, key, cap, what) {
		const minute = (windows.get(key) ?? []).filter((at) => at > Date.now() - 60_000)
		if (minute.length >= cap) throw fail(429, `At most ${cap} ${what} a minute; try again`)
		minute.push(Date.now())
		windows.set(key, minute)
	}

	/** A live task on events, or a 404 that says nothing more */
	async function liveHookTask(taskId, threadId = undefined) {
		const record = await core.task(taskId)
		if (
			record?.kind !== 'arbe.scheduled-task' ||
			record.input.schedule.on === undefined ||
			record.state.status === 'terminal' ||
			record.abortRequested ||
			(threadId !== undefined && record.conversationId !== threadId)
		)
			throw fail(404, 'No hook here')
		return record
	}

	// Check what we can from the headers before reading the body.
	async function webhook(id, { headers, body }) {
		const record = await liveHookTask(id)
		const hook = await hookOf(id)
		requireCurrentHook(hook)
		// Paused, it takes nothing; the sender can try again later
		if (record.state.checkpoint?.paused) return { ignored: 'paused' }
		const { on } = record.input.schedule
		const gitHub = on !== 'hook'
		const signature = headers['x-hub-signature-256']
		const secret =
			headers.authorization !== undefined
				? /^Bearer (.+)$/.exec(String(headers.authorization))?.[1]
				: headers['cf-webhook-auth']
		if (
			gitHub
				? typeof signature !== 'string'
				: typeof secret !== 'string' || !secret || !same(secret, hook.secret)
		)
			throw fail(403, WRONG_SECRET)
		requireRoom(hook)
		if (gitHub) {
			// Funnel adds the last address. Unsigned tries spend that caller's budget, not the task's.
			const address = String(headers['x-forwarded-for'] ?? 'here')
				.split(',')
				.at(-1)
				.trim()
			admit(triesByAddress, address, PROBES, 'tries')
		} else admit(eventsByTask, id, RATE, 'events')

		const raw = await body()
		let event
		if (gitHub) {
			const expected = `sha256=${createHmac('sha256', hook.secret).update(raw).digest('hex')}`
			if (!same(String(signature), expected)) throw fail(403, WRONG_SECRET)
			admit(eventsByTask, id, RATE, 'events')
			let payload
			try {
				payload = JSON.parse(raw.toString('utf8'))
			} catch {
				throw fail(400, 'A GitHub webhook here sends JSON')
			}
			event = githubEvent(on, payload)
			if (!event) throw fail(400, 'Not an event GitHub sends')
			if (event.ignored) return event
		} else
			event = {
				from: 'hook',
				facts: {
					event: fact(headers['x-hook-event'] ?? 'call', SHAPES.event),
					bytes: raw.length,
				},
				text: raw.toString('utf8').trim(),
			}
		const idempotency = !gitHub && headers['idempotency-key']
		const digest = sha256(idempotency ? `key ${idempotency}` : raw).toString('hex')
		const receipt = `hook ${id}/${digest}`
		if (await core.receipt(receipt, 'hook')) return { repeat: id }

		return core.once(receipt, 'hook', async (tx) => {
			const doc = await tx.doc(Hook, id)
			// A secret rotated while this one was on its way: what it was signed with no longer counts
			requireCurrentHook(doc)
			if (!same(hook.secret, doc.secret)) throw fail(403, WRONG_SECRET)
			requireRoom(doc)
			const facts = Object.fromEntries(
				Object.entries(event.facts).filter(([, value]) => value !== undefined),
			)
			const sent = await tx.signal(id, Hooked, `event-${doc.events}`, {
				from: event.from,
				facts,
				...(doc.raw && event.text ? { said: event.text.slice(0, SAID) } : {}),
			})
			if (sent !== 'delivered') throw fail(404, 'No hook here')
			doc.events += 1
			return { accepted: id }
		})
	}

	/**
	 * GET `?task=N`: where task N's hook is, its secret, and whether its sender's text gets through;
	 * POST `{rotate: N}`: a new secret, the old one refused from then on; POST `{task: N, raw}`: let the sender's text
	 * through to the agent, or stop it. A hook from an older generation answers 410: schedule a new task.
	 */
	async function serve(threadId, query, body) {
		if (threadId === undefined) throw new Error('Hooks live in a thread')
		const taskId = Number(body === undefined ? query.get('task') : (body.rotate ?? body.task))
		if (!Number.isInteger(taskId)) throw new Error('task, or rotate, is the task id')
		if (body !== undefined && body.rotate === undefined && typeof body.raw !== 'boolean')
			throw new Error('raw is true or false')
		const record = await liveHookTask(taskId, threadId)
		const doc = await core.commit(async (tx) => {
			const doc = await tx.doc(Hook, taskId)
			requireCurrentHook(doc)
			if (body?.rotate !== undefined) doc.secret = newSecret()
			else if (body !== undefined) doc.raw = body.raw
			return { secret: doc.secret, raw: doc.raw }
		})
		const { on } = record.input.schedule
		return {
			task: taskId,
			on,
			path: `/hooks/${taskId}`,
			...doc,
			...(on === 'hook'
				? { send: `Authorization: Bearer ${doc.secret}` }
				: {
						github: `a webhook with content type application/json, ${on === 'push' ? 'push events' : 'workflow runs'}, and this secret`,
					}),
		}
	}

	return { webhook, serve }
}
