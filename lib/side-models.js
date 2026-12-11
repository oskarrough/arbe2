import { retryAssistantCall } from '@earendil-works/pi-ai/utils/retry'
import { agentTo } from '../client/to.js'
import { modelError } from './model-errors.js'

/**
 * The model for side work (memory's lines, recaps, the director's picks, titles), the fallback each uses when no model
 * is set: Haiku for Anthropic or Claude Code agents, Luna otherwise, then Claude Code's Haiku and Luna, on `to`'s runner,
 * else `to` itself. With `to`'s runner offline (`online` says), any online runner, so side work never waits for one
 * machine. `runners` is what each runner lists: the models it offers, those it has run and its `metered` providers. The
 * house never picks a metered provider, or one the runner merely ran once, on its own: only `to`'s own provider, which
 * someone chose, may be either.
 */
export function smallModel(to, runners, thinking, online) {
	return smallModels(to, runners, thinking, online)[0] ?? to
}
/** Every model `smallModel` could pick, best first, or of `preferred` instead, for a caller that moves on when one fails */
export function smallModels(
	to,
	runners,
	thinking,
	online = (_name) => true,
	preferred = undefined,
) {
	const provider = to.model.split('/')[0]
	const own =
		provider === 'anthropic' || provider === 'claude-code'
			? `${provider}/claude-haiku-5-5`
			: 'openai-codex/gpt-6-luna'
	const offers = (name, model) => {
		const runner = runners[name]
		const chosen = model.split('/')[0] === provider
		if (chosen && runner?.models?.[model]) return true
		return Boolean(
			runner?.offers?.includes(model) && (chosen || !runner.metered?.includes(model.split('/')[0])),
		)
	}
	const names = online(to.runner) ? [to.runner] : Object.keys(runners).filter(online)
	const models = preferred ?? [
		...new Set([own, 'claude-code/claude-haiku-5-5', 'openai-codex/gpt-6-luna']),
	]
	return models.flatMap((model) =>
		names.filter((name) => offers(name, model)).map((runner) => ({ runner, model, thinking })),
	)
}

/** A model arbe.json or the environment names for side work, on `runner` unless it names its own */
export const configuredModel = (name, runner) =>
	agentTo(name.includes('@') ? name : `${name}@${runner}`)

/** `to` as the server runs it, once its runner is online: what side work hands `complete` */
export async function addressOnline(core, to, signal) {
	await core.runners.online(to.runner, signal)
	return core.resolveTo(to, signal)
}

/**
 * A module's own model call, on the agent's runner: `retry` is Pi's retry policy, and what it spent goes to
 * `core.spent` as `purpose` in `thread`, failed or not, which the usage module records
 */
export async function complete(core, to, messages, { signal, retry = undefined, thread, purpose }) {
	const model = core.models.getModel(`runner:${to.runner}`, to.model)
	const call = () =>
		core.models.completeSimple(
			model,
			{ messages },
			{
				signal,
				...(to.thinking && to.thinking !== 'off' ? { reasoning: to.thinking } : {}),
			},
		)
	let reply
	try {
		reply = await (retry ? retryAssistantCall(call, retry, signal) : call())
	} catch (error) {
		if (signal?.aborted) throw error
		throw await modelError(error.stack ?? error.message, to, purpose, thread, core.runners)
	}
	if (reply.usage) await core.spent(thread, purpose, reply)
	if (reply.stopReason === 'aborted') throw new Error(reply.errorMessage ?? 'aborted')
	if (reply.stopReason === 'error')
		throw await modelError(
			reply.errorMessage ?? 'the model failed',
			to,
			purpose,
			thread,
			core.runners,
		)
	return reply
}
