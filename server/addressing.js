import path from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { clampThinkingLevel } from '@earendil-works/pi-ai/models'
import { AgentDoc } from '@earendil-works/pi-durable'
import { AGENT, agentTo } from '../client/to.js'
import { requiredText } from '../lib/util.js'
import { closest, remoteEnv } from '../runner/protocol.js'

/** A folder as its runner's owner writes it, `~` for their home there */
const onRunner = (runner, dir) =>
	runner.home && (dir === runner.home || dir.startsWith(`${runner.home}/`))
		? `~${dir.slice(runner.home.length)}`
		: dir

/** The models a runner offers: its default, then those pi scopes */
export const offered = (runner) => [
	...new Set([runner.model, ...(runner.offers ?? [])].filter(Boolean)),
]

/** `dir` is relative to the runner's first folder, or any path on its machine, `~` included: the folders it offers are only shortcuts */
export const cwdOf = (runner, to) => {
	const dir = to.dir || '.'
	const home = dir === '~' || dir.startsWith('~/') ? runner.home : undefined
	return path.resolve(runner.dir, home ? path.join(home, dir.slice(1)) : dir)
}

/** An agent as the page shows it, from its `settings` as `arbe_agents` has them: its folder relative to its runner's
 * first, among the `runners` as known, and `who` it is, a bot's `name` and `home`, as `whoIs` tells */
export function placedTo({ runner, model, thinking, folder: dirPath }, runnersKnown, who) {
	const rel =
		runnersKnown[runner] && dirPath ? path.relative(runnersKnown[runner].dir, dirPath) : ''
	const dir = rel.startsWith('..') ? dirPath : rel
	return {
		runner,
		model,
		...(thinking ? { thinking } : {}),
		...(dir ? { dir } : {}),
		...who,
	}
}

/** Resolving whom a message asks: runners, models, thinking levels, folders, bots, and agents in a thread. */
export function createAddressing({
	runners,
	keys,
	known,
	commit,
	harness,
	Runners,
	provide,
	thread,
	home,
	hooks,
}) {
	/** The online runners' models most like `asked`, for an address that names none of them; a runner that offers
	 * none is asked what it's logged in for */
	async function nearestModels(asked) {
		const online = Object.entries(await known()).filter(([name]) => runners.isOnline(name))
		const lists = await Promise.all(
			online.map(async ([name, runner]) => {
				const refs = offered(runner).length
					? offered(runner)
					: ((
							await runners
								.call(name, { op: 'available' }, { signal: AbortSignal.timeout(2000) })
								.catch(() => null)
						)?.available ?? [])
				return refs.map((ref) => `${ref}@${name}`)
			}),
		)
		const refs = lists.flat()
		const near = closest(asked, refs)
		return near.length
			? `. Closest models: ${near.join(', ')}`
			: refs.length
				? `. Models: ${refs.slice(0, 5).join(', ')}`
				: ''
	}

	/** A level the model can use, as pi clamps one, so a level it can't use is never saved or shown; as asked for a model the server hasn't resolved */
	const clamped = async (to, level) => {
		const model = to.model && (await known())[to.runner]?.models?.[to.model]
		return model && level ? clampThinkingLevel(model, level) : level
	}

	/** What `pi --model asked` makes of it on the runner, kept with its models */
	async function resolveModel(name, runner, asked, signal, useDefaultThinking, prefer) {
		// A model by its own name, as an agent is written, is `prefer`'s if it has run that, else the one model of that
		// id it has run; with `prefer` an online runner says whether another provider offers it too
		const ids = Object.keys(runner.models ?? {}).filter((ref) => ref.split('/').pop() === asked)
		const only = ids.length === 1 ? runner.models[ids[0]] : undefined
		const had =
			runner.models?.[asked] ??
			(prefer && runner.models?.[`${prefer}/${asked}`]) ??
			(prefer && runners.isOnline(name) ? undefined : only)
		if (had && (!useDefaultThinking || !runners.isOnline(name)))
			return { model: `${had.provider}/${had.id}` }
		if (!runners.isOnline(name)) {
			if (!asked && runner.model && runner.models?.[runner.model])
				return {
					model: runner.model,
					...(useDefaultThinking && runner.thinking && { thinking: runner.thinking }),
				}
			throw new Error(`${name} is offline; name a model it has run`)
		}
		const { model, thinking, defaultThinking } = await runners.call(
			name,
			{ op: 'resolve', model: asked, ...(prefer && { prefer }) },
			{ signal },
		)
		const ref = `${model.provider}/${model.id}`
		if (!runner.models?.[ref]) {
			await commit(async (tx) => {
				;(await tx.doc(Runners))[name].models[ref] = model
			})
			provide(name, (await known())[name].models)
		}
		const level = thinking ?? (useDefaultThinking ? defaultThinking : undefined)
		return { model: ref, ...(level ? { thinking: level } : {}) }
	}

	/** `prefer`, a provider in use, takes a model id that several providers on the runner offer */
	async function resolveTo(
		to,
		signal,
		useDefaultThinking = true,
		prefer = undefined,
		checkoutThread = undefined,
	) {
		const { botAt, botAgent } = hooks
		if (typeof to === 'string') to = agentTo(to)
		// A bot by its home, as a pick made before a rename holds it, else by name; what `to` leaves out, it runs as now
		const bot =
			to?.home !== undefined
				? await botAt?.(to.home)
				: typeof to?.name === 'string' && (await botAgent?.(to.name))
		if ((to?.home !== undefined || to?.name !== undefined) && !bot)
			throw new Error(
				`${to.name ?? to.home} is no bot: only bots have names, and a thread's agent has none`,
			)
		if (bot) to = { ...bot, ...to }
		const name = requiredText(to?.runner, 'to.runner')
		if (!(await keys())[name])
			throw new Error(`No runner named ${name}${await nearestModels(to.model || name)}`)
		const runner = (await known())[name]
		if (!runner) throw new Error(`${name} hasn't connected yet`)
		/** @type {any} */
		const clean = {
			runner: name,
			...(await resolveModel(
				name,
				runner,
				typeof to.model === 'string' ? to.model.trim() : '',
				signal,
				useDefaultThinking,
				prefer,
			)),
		}
		for (const key of ['thinking', 'dir'])
			if (typeof to[key] === 'string' && to[key].trim()) clean[key] = to[key].trim()
		if (clean.thinking) clean.thinking = await clamped(clean, clean.thinking)
		if (bot) Object.assign(clean, { name: bot.name, home: bot.home })
		const cwd = cwdOf(runner, clean)
		// A folder someone names is checked on the spot unless the thread can recreate it before the run.
		if (clean.dir && runners.isOnline(name)) {
			const found = await remoteEnv(runners, name, runner.dir).exists(cwd, {
				...context,
				abortSignal: signal,
			})
			if (
				found.ok &&
				!found.value &&
				!(
					checkoutThread !== undefined &&
					(await hooks.checkoutHolding?.(checkoutThread, name, cwd))?.[1]?.kind === 'jj'
				)
			)
				throw new Error(
					`${clean.name ? `${clean.name}'s folder` : 'The folder'} ${onRunner(runner, cwd)} doesn't exist on ${name}`,
				)
		}
		return clean
	}

	/** Who the agent under `key` in a thread is: nothing for the thread's own, a bot's `name` and `home`, or a bot's name
	 * that was its key before bots had ids; `forgotten` unless that bot is one now. `names`, `{live, all}`, the bots' names
	 * by home, those now and every one, saves reading them for each */
	async function whoIs(key, names = undefined, tx = undefined) {
		if (!key || key === AGENT) return {}
		if (!/^\d+$/.test(key)) return { name: key, forgotten: true }
		const { homesOf, botLabels } = hooks
		const { live = {}, all = {} } = names ?? {
			live: await homesOf?.(tx),
			all: await botLabels?.(tx),
		}
		return {
			name: all[key] ?? `bot ${key}`,
			home: Number(key),
			...(live[key] === undefined && { forgotten: true }),
		}
	}

	/** `key`, its key in the thread, and `all`, the runners as known, when the caller has them, save looking them up */
	async function agentOf(id, key, tx, all) {
		const agent = tx ? await tx.doc(AgentDoc, id) : await harness.snapshot(AgentDoc, id, context)
		const runner = agent?.model?.provider?.match(/^runner:(.+)$/)?.[1]
		if (!runner) return null
		return placedTo(
			{ runner, model: agent.model.modelId, thinking: agent.thinkingLevel, folder: agent.cwd },
			tx ? await tx.doc(Runners) : (all ?? (await known())),
			await whoIs(key ?? (await home(id))?.key, undefined, tx),
		)
	}

	/**
	 * `12` is thread 12's agent and `12/ada` a bot there; a runner named only digits is `@12`. A model id several
	 * providers offer is `prefer`'s, the asking agent's provider, else the provider of the agent it switches.
	 */
	async function resolveIn(threadId, to, signal, prefer = undefined) {
		const { botAgent, botAt, botLabels } = hooks
		const [, at, rest] = (typeof to === 'string' && to.match(/^(\d+)(?:\/(.+))?$/)) || []
		if (at && Number(at) !== threadId) throw new Error(`${to} is in thread ${at}, not ${threadId}`)
		const text = at ? (rest ?? AGENT) : to
		const isText = typeof text === 'string'
		const agents = threadId !== undefined ? (await thread(threadId))?.agents : undefined
		// A bot asked by name or home runs as it does now, including the model it dreams on here.
		const name = isText ? !/[@=]/.test(text) && text : text?.name
		const home = text?.home ?? (name && (await botAgent?.(name))?.home)
		if (home) {
			const here = agents?.[home]
			const bot = here ? await botAt?.(home, here.conversation) : { home }
			return resolveTo(isText ? bot : { ...bot, ...text }, signal, true, prefer)
		}
		if (isText && agents?.[text]) return agentOf(agents[text].conversation, text)
		// A forgotten bot's agent stays where it was, under the name it had
		const labels = isText && agents ? ((await botLabels?.()) ?? {}) : {}
		const kept = Object.keys(agents ?? {}).find((key) => labels[key] === text)
		if (kept) return agentOf(agents[kept].conversation, kept)
		if (text === AGENT) throw new Error(`Thread ${threadId} has no agent yet`)
		const asked = isText ? agentTo(text) : text
		const key = asked?.name === undefined ? AGENT : (await botAgent?.(asked.name))?.home
		const agent = key && agents?.[key] ? await agentOf(agents[key].conversation, key) : null
		const resolved = await resolveTo(
			asked,
			signal,
			!agent?.thinking,
			prefer ?? agent?.model?.split('/')[0],
			key === AGENT && agent ? threadId : undefined,
		)
		if (!agent) return resolved
		// The agent is there already, so this switches it from this message on. What the ask leaves out stays as it was:
		// its thinking, as a runner alone resolves to pi's default thinking there, which no one asked for, and on the same
		// runner its folder.
		const { thinking, dir, ...model } = resolved
		const level = await clamped(
			resolved,
			asked?.thinking || (asked?.model && thinking) || agent.thinking || thinking,
		)
		const into = dir ?? (resolved.runner === agent.runner ? agent.dir : undefined)
		return { ...model, ...(level ? { thinking: level } : {}), ...(into ? { dir: into } : {}) }
	}

	const resolveEach = (to, threadId) =>
		Promise.all((to === null ? [] : [to].flat()).map((one) => resolveIn(threadId, one)))

	/** Whom asking an agent asks: a bot as it is now, which may be another runner or model than its agent here; else the agent */
	const askable = async (key, conversation) =>
		(key !== AGENT && (await hooks.botAt?.(key, conversation))) || agentOf(conversation, key)

	/** A thread's members as asking them asks them: bots as they are now, by their homes. A handover and Jev can include visitors. */
	const agentsHere = async (threadId, { includeVisitors = false } = {}) =>
		(
			await Promise.all(
				Object.entries((await thread(threadId)).agents)
					.filter(([, agent]) => !agent.removed && (includeVisitors || !agent.visiting))
					.map(([key, agent]) => askable(key, agent.conversation)),
			)
		).filter(Boolean)

	return { resolveTo, resolveEach, resolveIn, agentOf, whoIs, askable, agentsHere }
}
