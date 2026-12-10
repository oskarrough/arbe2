const LOGINS = {
	anthropic: ["pi's Anthropic login", 'Run pi, then /login'],
	'openai-codex': ["pi's ChatGPT login", 'Run pi, then /login'],
	'claude-code': ['The Claude Code login', 'Run claude, then /login'],
}
/** Where each paid provider takes more credit */
const CREDIT = {
	openrouter: ['your OpenRouter account', 'Add credits at https://openrouter.ai/settings/credits'],
	anthropic: [
		'your Anthropic API account',
		'Buy credits at https://console.anthropic.com/settings/billing',
	],
	openai: [
		'your OpenAI API account',
		'Add credit at https://platform.openai.com/settings/organization/billing',
	],
	deepseek: ['your DeepSeek account', 'Top up at https://platform.deepseek.com/top_up'],
}
/** A paid provider refusing for want of money: OpenRouter's 402, Anthropic's low credit balance, OpenAI's insufficient_quota */
const OUT_OF_CREDIT =
	/(?<![\w-])402(?![\w-])|payment required|insufficient.?(?:balance|quota|credits?|funds)|credit balance is too low|more credits|available credits|exceeded your current quota|quota exceeded|out of budget|billing/i
/** A failed model call as one plain line people can act on, `auth` when it was a login; the whole detail goes to the
 * server log */
export async function modelError(detail, to, purpose, thread, runners) {
	console.error(
		`${purpose ?? 'model call'}: thread ${thread} on ${to.model}@${to.runner}: ${detail}`,
	)
	const provider = to.model.split('/')[0]
	const [login, fix] = LOGINS[provider] ?? [`The ${provider} login`, 'Run pi, then /login']
	const expired = /OAuth refresh|token expired|invalid_grant/i.test(detail)
	const missing = /No API key|Provider is not configured|not logged in/i.test(detail)
	const auth =
		expired ||
		missing ||
		/OAuth auth derivation|API key auth failed|authentication_error|invalid.{0,10}api.?key|\b401\b|unauthori[sz]ed|\/login/i.test(
			detail,
		)
	if (auth) {
		const status = runners.isOnline(to.runner)
			? await runners
					.call(
						to.runner,
						{ op: 'model-auth', model: to.model },
						{
							signal: AbortSignal.timeout(2000),
						},
					)
					.catch(() => undefined)
			: undefined
		const alternatives = status?.alternatives?.length
			? ` Try ${status.alternatives.join(' or ')}.`
			: ''
		const line =
			status?.configured === false || (missing && !status?.configured)
				? `${to.runner} has no login for ${provider}, so ${to.model} can't run.`
				: !missing &&
					  (status?.oauth || (status?.configured && provider === 'claude-code' && expired))
					? `${login} ${expired ? 'expired' : 'failed'} on ${to.runner}, so ${to.model} can't run. ${fix} on that runner.`
					: `Authentication failed for ${to.model} on ${to.runner}. Check that provider's credentials.`
		return Object.assign(new Error(line + alternatives), { auth })
	}
	const model = to.model.slice(provider.length + 1)
	const [account, topUp] = CREDIT[provider] ?? [`your ${provider} account`, `Top up ${provider}`]
	const line = OUT_OF_CREDIT.test(detail)
		? `${model} was refused: ${account} is out of credit or quota. ${topUp}, or pick another model.`
		: `${to.model} failed: ${
				detail
					.split(/\r?\n|; (?:details|stack)=|: (?=\w*Error\b)/)[0]
					.trim()
					.slice(0, 200) || 'no reason given'
			}`
	return Object.assign(new Error(line), { auth })
}
