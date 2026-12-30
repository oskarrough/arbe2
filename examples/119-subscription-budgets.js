/** Subscription windows belong to the runner that read them, not to the house's ledger. */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
	configDir,
	base,
	dir,
	home,
	runner,
	kill,
	localRunner,
	api,
	call,
	check,
	done,
	say,
	scriptedRunner,
	server,
	servePort,
	until,
	answered,
	answers,
	text,
} from './lib.js'

const noSharing = await server({ MODULES: '+insights' })
check(
	(await api('GET', '/api/insights?limits')).status === 403,
	'enabling Insights alone does not share limits',
)
await kill(noSharing)
writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ insights: { limits: true } }))
await server({ MODULES: '+insights' })
const resetsAt = Date.now() + 86_400_000
const laptop = await scriptedRunner(
	'laptop',
	(request) =>
		request.messages.at(-1)?.role === 'toolResult'
			? say(text(request.messages.at(-1)))
			: call('runners', {}),
	{
		ops: {
			available: async () => ({ available: ['echo/echo', 'echo/beyond-shortlist'] }),
			insights: async () => ({
				Codex: [{ label: 'Weekly', remaining: 93, resetsAt, privateField: true }],
			}),
		},
	},
)
const budgets = async () => (await api('GET', '/api/insights?limits')).json
const rows = await budgets()
check(Array.isArray(rows), 'the house can read subscription windows independently of spend')
const codex = rows.find((row) => row.provider === 'Codex')
check(
	codex.runner === 'laptop' &&
		codex.status === 'current' &&
		codex.fetchedAt > 0 &&
		!('privateField' in codex.windows[0]) &&
		codex.windows[0].remaining === 93 &&
		codex.windows[0].resetsAt === resetsAt,
	'the runner reports what is left and when it resets',
)
check(
	rows.find((row) => row.provider === 'Claude').status === 'unknown',
	'no source is unknown, not zero',
)
const { id } = (
	await api('POST', '/api/threads', {
		title: 'Choose a runner',
		body: 'Which subscription has room?',
		to: 'echo/echo@laptop',
	})
).json
const listed = answers(await answered(id))[0].data.body
check(
	listed.includes('Weekly 93% left'),
	'the agent reads the same remaining allowance with runners',
)
check(!listed.includes('beyond-shortlist'), 'checking a budget leaves out the model catalog')
laptop.close()
await until(
	async () => !(await api('GET', '/api/runners')).json.find((row) => row.name === 'laptop').online,
)
const stale = (await budgets()).find((row) => row.provider === 'Codex')
check(
	stale.status === 'stale' && stale.fetchedAt === codex.fetchedAt,
	'an offline runner cannot make its last reading fresh',
)
// A local CLI's readings only go to its own house or one it names explicitly.
const buckets = [
	{ window: 'weekly', remaining_fraction: 0.74, reset_time: new Date(resetsAt).toISOString() },
	{
		window: '5h',
		remaining_fraction: 0.651,
		reset_time: new Date(Date.now() + 3_600_000).toISOString(),
	},
]
const fake = { command: { data: { groups: [{ name: 'Gemini', buckets }] } } }
writeFileSync(path.join(dir, 'agy'), `#!/bin/sh\nprintf '%s' '${JSON.stringify(fake)}'`, {
	mode: 0o700,
})
const env = { PATH: dir, MODULES: '+insights', CLAUDE_CONFIG_DIR: home, CODEX_HOME: home }
await runner('office', { env })
const office = (await budgets()).filter((row) => row.runner === 'office')
const windows = office.find((row) => row.provider === 'Antigravity').windows
check(
	windows[0]?.remaining === 74 &&
		windows[0].resetsAt === resetsAt &&
		windows[1]?.remaining === 65.1,
	'a separately started runner shares with its own house',
)
check(
	office.find((row) => row.provider === 'Codex').status === 'unknown',
	'a failed CLI read is unknown, not a refusal',
)
await runner('other-address', { env, args: ['--server', `http://127.0.0.1:${servePort}`] })
check(
	(await budgets()).find((row) => row.runner === 'other-address').status === 'not-shared',
	'the same house cannot use its proof at an unpublished address',
)
const remoteEnv = { ...env, DB_PATH: path.join(home, 'store.sqlite') }
writeFileSync(path.join(home, 'owner.key'), 'another house')
const guestRunner = await runner('remote', { env: remoteEnv })
const remote = async () =>
	(await budgets()).find((row) => row.runner === 'remote' && row.provider === 'Antigravity')
const refused = await remote()
check(
	refused.status === 'not-shared' && refused.windows.length === 0,
	'a runner does not share its CLI account with a house it never named',
)
await kill(guestRunner)
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ insights: { limits: true, limitsFor: [base] } }),
)
await runner('remote', { env: remoteEnv })
check(
	(await remote()).windows[0]?.remaining === 74,
	'the runner shares its CLI reading with the house it explicitly named',
)

await runner('reader', { env, args: ['--read-only'] })
check(
	(await budgets()).find((row) => row.runner === 'reader').status === 'not-shared',
	'even an explicitly named house gets no limits from a read-only runner',
)
mkdirSync(path.join(home, 'arbe'))
writeFileSync(path.join(home, 'arbe/arbe.json'), JSON.stringify({ insights: { limits: true } }))
await runner('separate', { env: { ...env, XDG_CONFIG_HOME: home } })
check(
	(await budgets()).find((row) => row.runner === 'separate').status === 'not-shared',
	'a different settings folder does not share by default, even with access to the owner key',
)

// An agent sent to a model whose subscription shows nothing left still goes, and hears when it resets
const subscription = fauxProvider({ provider: 'openai-codex', models: [{ id: 'gpt-x' }] })
subscription.setResponses(Array.from({ length: 5 }, () => say('on it')))
const models = createModels()
models.setProvider(subscription.provider)
await localRunner('codex', {
	models,
	resolve: () => ({ model: subscription.getModel() }),
	echo: subscription,
	ops: { insights: async () => ({ Codex: [{ label: 'Weekly', remaining: 0, resetsAt }] }) },
})
let sent = false
await scriptedRunner('asker', (request) =>
	request.messages.at(-1)?.role === 'toolResult'
		? say(text(request.messages.at(-1)))
		: sent
			? say('')
			: ((sent = true), call('send', { body: 'take this', to: 'openai-codex/gpt-x@codex' })),
)
check(
	(await budgets()).find((row) => row.runner === 'asker').status === 'unknown',
	'a missing handler is not an explicit refusal',
)
const asked = (
	await api('POST', '/api/threads', { title: 'Hand it on', body: 'go', to: 'echo/echo@asker' })
).json.id
const result = answers(await answered(asked))[0].data.body
check(
	/Sent to thread \d+/.test(result) &&
		result.includes('0% left') &&
		result.includes(`resets ${new Date(resetsAt).toISOString().slice(0, 16).replace('T', ' ')}Z`),
	'a send to a model whose subscription is used up goes, and says when it resets',
	result,
)
done()
