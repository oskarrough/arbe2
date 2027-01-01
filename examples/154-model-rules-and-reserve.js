/** Model rules (anyone, people only, nobody) and subscription reserves apply live across picker, send, and schedules. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { createModels } from '@earendil-works/pi-ai/models'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import {
	api,
	answered,
	answers,
	call,
	check,
	configDir,
	done,
	localRunner,
	say,
	scriptedRunner,
	server,
	text,
	until,
} from './lib.js'

writeFileSync(path.join(configDir, 'arbe.json'), JSON.stringify({ insights: { limits: true } }))
await server({ MODULES: '+insights,+schedule,+send' })

const resetsAt = Date.now() + 86_400_000
const codexRemaining = 30 // 70% used

const codexProvider = fauxProvider({
	provider: 'openai-codex',
	models: [{ id: 'gpt-x' }, { id: 'gpt-mini' }],
})
codexProvider.setResponses(Array.from({ length: 10 }, () => say('codex ok')))
const codexModels = createModels()
codexModels.setProvider(codexProvider.provider)

await localRunner('codex', {
	models: codexModels,
	resolve: (asked) => ({
		model: codexProvider.getModel(asked.includes('mini') ? 'gpt-mini' : 'gpt-x'),
	}),
	echo: codexProvider,
	ops: {
		available: async () => ({ available: ['openai-codex/gpt-x', 'openai-codex/gpt-mini'] }),
		insights: async () => ({
			Codex: [{ label: 'Weekly', remaining: codexRemaining, resetsAt }],
		}),
	},
})

let nextSend = null
await scriptedRunner('lead', (request) => {
	if (request.messages.at(-1)?.role === 'toolResult') return say(text(request.messages.at(-1)))
	if (!nextSend) return say('ready')
	const target = nextSend
	nextSend = null
	return call('send', { body: 'do work', to: target })
})

// 1. Live settings save without restart: most-specific rule wins
const savedRules = await api('POST', '/api/settings', {
	models: {
		rules: {
			'openai-codex/*': 'nobody',
			'openai-codex/gpt-x': 'people',
		},
	},
})
check(
	savedRules.status === 201 && savedRules.json.restarts === false,
	'model rules save live without restart',
	savedRules.json,
)

const info = (await api('GET', '/api/server')).json
check(
	info.settings.models.rules['openai-codex/*'] === 'nobody' &&
		info.settings.models.rules['openai-codex/gpt-x'] === 'people',
	'GET /api/server exposes live model rules',
)

// 2. Models set to nobody disappear from the runner catalog and are refused for people
const catalog = (await api('GET', '/api/runners?name=codex&model=gpt')).json
check(
	catalog.includes('openai-codex/gpt-x@codex') && !catalog.includes('openai-codex/gpt-mini@codex'),
	'nobody models disappear from runner catalog while more specific rules stay',
	catalog,
)

const nobodyThread = await api('POST', '/api/threads', {
	title: 'Blocked nobody',
	body: 'hello',
	to: 'openai-codex/gpt-mini@codex',
})
check(
	nobodyThread.status === 403 && nobodyThread.json.error.includes('nobody'),
	'people are refused a model set to nobody',
	nobodyThread.json,
)

// 3. Models set to people only still work when a person asks
const peopleThread = await api('POST', '/api/threads', {
	title: 'Allowed for person',
	body: 'hello person',
	to: 'openai-codex/gpt-x@codex',
})
check(peopleThread.status === 201, 'people can still use a people-only model', peopleThread.json)
await answered(peopleThread.json.id)

// 4. Agents calling send are refused a people-only model before any thread is created
const threadCountBefore = (await api('GET', '/api/threads')).json.length
nextSend = 'openai-codex/gpt-x@codex'
const leadThread = (
	await api('POST', '/api/threads', {
		title: 'Lead tries people-only',
		body: 'delegate',
		to: 'echo/echo@lead',
	})
).json.id
const leadAnswer1 = answers(await answered(leadThread))[0].data.body
check(
	leadAnswer1.includes('people only'),
	'send refuses a people-only model with a clear reason',
	leadAnswer1,
)
check(
	(await api('GET', '/api/threads')).json.length === threadCountBefore + 1,
	'refused send does not create a child thread',
)

// 5. Repeating scheduled task skips when blocked by people-only rule
const repeatTask = (
	await api('POST', `/api/threads/${peopleThread.json.id}/schedule`, {
		instructions: 'check in',
		every: '1m',
	})
).json
await api('POST', `/api/threads/${peopleThread.json.id}/schedule/${repeatTask.id}`, { run: true })
await until(async () => {
	const tasks = (await api('GET', `/api/threads/${peopleThread.json.id}/schedule`)).json
	const task = tasks.find((each) => each.id === repeatTask.id)
	return task?.runs?.some((run) => run.skipped?.includes('people only'))
})
check(true, 'repeating scheduled task skips when blocked by people-only rule')
await api('DELETE', `/api/threads/${peopleThread.json.id}/schedule/${repeatTask.id}`)

// 5b. One-off scheduled task fails into the Inbox when blocked
const oneOffTask = (
	await api('POST', `/api/threads/${peopleThread.json.id}/schedule`, {
		instructions: 'one-off check',
		in: '1s',
	})
).json
check(Number.isInteger(oneOffTask.id), 'one-off scheduled task created', oneOffTask)
await until(async () => {
	const entries = (await api('GET', `/api/threads/${peopleThread.json.id}`)).json.entries
	return entries.some(
		(entry) =>
			entry.data.error &&
			entry.data.scheduledTask === oneOffTask.id &&
			entry.data.body.includes('people only'),
	)
})
check(true, 'one-off scheduled task fails into Inbox when blocked by people-only rule')

// 6. Reserve: set gpt-x back to anyone and set Codex reserve to 60% used (runner is at 70% used)
const savedReserve = await api('POST', '/api/settings', {
	models: {
		rules: {},
		reserve: { Codex: 60 },
	},
})
check(
	savedReserve.status === 201 && savedReserve.json.restarts === false,
	'subscription reserve saves live without restart',
	savedReserve.json,
)

// People can still use the rest past the reserve
const personPastReserve = await api('POST', `/api/threads/${peopleThread.json.id}/entries`, {
	body: 'still mine',
})
check(personPastReserve.status === 201, 'people can still use a model past its reserve')
await answered(peopleThread.json.id)

// Agent send is refused past the reserve with reason and reset time, without creating a thread
const countBeforeReserve = (await api('GET', '/api/threads')).json.length
nextSend = 'openai-codex/gpt-x@codex'
await api('POST', `/api/threads/${leadThread}/entries`, { body: 'delegate past reserve' })
const leadAnswer2 = answers(await answered(leadThread)).at(-1).data.body
const expectedReset = new Date(resetsAt).toISOString().slice(0, 16).replace('T', ' ') + 'Z'
check(
	leadAnswer2.includes('60% reserve') &&
		leadAnswer2.includes('70% used') &&
		leadAnswer2.includes(`resets ${expectedReset}`),
	'send past reserve returns the reason and reset time',
	leadAnswer2,
)
check(
	(await api('GET', '/api/threads')).json.length === countBeforeReserve,
	'send refused by reserve does not create a thread',
)

// Repeating scheduled task skips past reserve
const reserveTask = (
	await api('POST', `/api/threads/${peopleThread.json.id}/schedule`, {
		instructions: 'check in past reserve',
		every: '1m',
	})
).json
await api('POST', `/api/threads/${peopleThread.json.id}/schedule/${reserveTask.id}`, { run: true })
await until(async () => {
	const tasks = (await api('GET', `/api/threads/${peopleThread.json.id}/schedule`)).json
	const task = tasks.find((each) => each.id === reserveTask.id)
	return task?.runs?.some((run) => run.skipped?.includes('60% reserve'))
})
check(true, 'repeating scheduled task skips past reserve with reason')
await api('DELETE', `/api/threads/${peopleThread.json.id}/schedule/${reserveTask.id}`)

// Raising the reserve above current usage (80% > 70% used) lets agents through immediately
await api('POST', '/api/settings', { models: { reserve: { Codex: 80 } } })
nextSend = 'openai-codex/gpt-x@codex'
await api('POST', `/api/threads/${leadThread}/entries`, { body: 'delegate under reserve' })
const leadAnswers3 = answers(await answered(leadThread)).map((entry) => entry.data.body)
check(
	leadAnswers3.some((body) => /Sent to thread \d+/.test(body)),
	'raising the reserve above usage lets send through live without restart',
	leadAnswers3,
)

done()
