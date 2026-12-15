/** A restart loses nothing, and a runner that goes away is waited for */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	createThread,
	sendEntry,
	answered,
	answers,
	api,
	brief,
	check,
	conversationOf,
	dir,
	done,
	kill,
	person,
	quiet,
	runner,
	say,
	scriptedRunner,
	server,
	settled,
	sleep,
	text,
	until,
	view,
} from './lib.js'

let srv = await server()
let laptop = await runner('laptop')

const id = await createThread('test')
await sendEntry(id, 'hello', { runner: 'laptop', model: 'echo/echo' })
await answered(id)

laptop.kill()
await until(() => api('GET', '/api/runners').then((r) => r.json.every((x) => !x.online)))
await sendEntry(id, 'while away', { runner: 'laptop', model: 'echo/echo' }, 'ben')
const inputs = async () =>
	(await conversationOf(await view(id), 'echo/echo@laptop')).entries
		.filter((e) => e.kind === 'arbe.delivery')
		.map((e) => text(e.model[0]))
check(
	!(await inputs()).some((t) => t.includes('while away')),
	'the message is written, its delivery waits for the runner',
	JSON.stringify(await inputs()),
)
await kill(srv, 'SIGKILL')
srv = await server()
const queued = await view(id)
check(queued.status === 'offline', 'after restart the delivery waits for the runner', queued.status)

// A stop closes Pi on its way out, quickly, and the delivery still waits
srv.kill('SIGTERM')
check(
	await Promise.race([new Promise((r) => srv.on('exit', () => r(true))), sleep(3000)]),
	'a stopped server closes and exits',
)
srv = await server()
check((await view(id)).status === 'offline', 'after a stop the delivery still waits for the runner')

laptop = await runner('laptop', { wait: false })
const after = await answered(id, 2, 15000)
const ben = after?.entries.find((e) => e.data.author === person('ben'))
check(
	Boolean(ben) && answers(after).at(-1).data.re?.includes(ben.id),
	'after restart ben is answered and credited',
	brief(after),
)
await quiet()
check(
	answers(await view(id)).length === 2 &&
		(await inputs()).filter((t) => t.includes('while away')).length === 1,
	'delivered and answered once',
	JSON.stringify(await inputs()),
)

// A runner that goes away: the models pi has enabled in its folder are offered with the thinking levels each can use, and what it can't resolve is skipped
const awayDir = path.join(dir, 'away')
mkdirSync(path.join(awayDir, '.pi'), { recursive: true })
writeFileSync(
	path.join(awayDir, '.pi', 'settings.json'),
	JSON.stringify({ enabledModels: ['echo/e*', 'echo/try', 'claude-bridge/claude-opus-5-5'] }),
)
const away = await runner('away', { dir: awayDir })
const offered = (await api('GET', '/api/runners')).json.find((x) => x.name === 'away')
check(
	JSON.stringify(offered?.offers) === '["echo/echo","echo/try"]' &&
		!offered.models.includes('echo/echo'),
	'a runner offers the models enabled in pi, unresolved',
	JSON.stringify(offered),
)
check(
	JSON.stringify(offered?.levels?.['echo/echo']) === '["off"]' &&
		JSON.stringify(offered?.levels?.['echo/try']) === '["off","minimal","low","medium","high"]',
	'a runner says which thinking levels each model it offers can use',
	JSON.stringify(offered?.levels),
)
// A pi catalog of hundreds of models still connects, and its runner offers them all with their thinking levels
const catalogDir = path.join(dir, 'catalog')
const piDir = path.join(dir, 'pi-catalog')
mkdirSync(path.join(catalogDir, '.pi'), { recursive: true })
mkdirSync(piDir, { recursive: true })
const catalog = Array.from({ length: 400 }, (_, n) => ({
	id: `catalog-model-with-a-long-name-${n}`,
	reasoning: true,
}))
writeFileSync(
	path.join(piDir, 'models.json'),
	JSON.stringify({
		providers: {
			catalog: {
				baseUrl: 'http://127.0.0.1:1/v1',
				api: 'openai-completions',
				apiKey: 'none',
				models: catalog,
			},
		},
	}),
)
writeFileSync(
	path.join(catalogDir, '.pi', 'settings.json'),
	JSON.stringify({ enabledModels: ['catalog/*'] }),
)
const big = await runner('catalog', { dir: catalogDir, env: { PI_CODING_AGENT_DIR: piDir } })
const bigRow = (await api('GET', '/api/runners')).json.find((x) => x.name === 'catalog')
check(
	bigRow?.online &&
		bigRow.offers.length === 400 &&
		JSON.stringify(bigRow.levels['catalog/catalog-model-with-a-long-name-399']) ===
			'["off","minimal","low","medium","high"]',
	'a runner with hundreds of models comes online and offers them all',
	JSON.stringify({ online: bigRow?.online, offers: bigRow?.offers.length }),
)
big.kill()

const gone = await createThread('away')
await sendEntry(gone, 'hi', { runner: 'away', model: 'echo/echo' })
await answered(gone)
// A level the model can't use is saved as the nearest it can, as pi clamps it
await sendEntry(gone, 'think hard', { runner: 'away', model: 'echo/echo', thinking: 'max' })
await answered(gone)
const clampedTo = (await api('GET', `/api/threads/${gone}`)).json.agents?.[0]?.to
check(
	clampedTo?.thinking === 'off',
	"a thinking level the model can't use is saved as one it can",
	JSON.stringify(clampedTo),
)
await api('POST', `/api/threads/${gone}/read`, {})
away.kill()
await until(() =>
	api('GET', '/api/runners').then((r) => r.json.some((x) => x.name === 'away' && !x.online)),
)
const unknown = await sendEntry(gone, 'anyone?', { runner: 'away', model: 'other' })
check(
	unknown.status === 400 && /offline/.test(unknown.json.error),
	"an offline runner can't resolve a model it hasn't run",
	JSON.stringify(unknown),
)
// An agent is written with its model's own name, so that name finds a model the runner has run, even offline
const known = await sendEntry(gone, 'anyone?', 'echo@away')
check(
	known.status === 201 && known.json.to?.join() === 'echo:off@away',
	'an offline runner knows a model it has run by its own name, as an agent is written',
	JSON.stringify(known),
)
check(
	Boolean(await until(async () => (await view(gone)).status === 'offline')),
	'a thread waiting for an offline runner is offline',
)
await api('POST', `/api/threads/${gone}/stop`, {})
const stopped = await settled(gone)
check(
	stopped?.status === 'idle' && !stopped.entries.some((e) => e.data.error),
	'a stopped thread is idle, with no error entry',
	`${stopped?.status} ${JSON.stringify(stopped?.entries)}`,
)

// A queued answer can start while a returning runner is still reporting its models.
await sendEntry(gone, 'back yet?', 'echo@away')
const started = Promise.withResolvers()
const updating = Promise.withResolvers()
let answering
await scriptedRunner(
	'away',
	async (_request, { signal }) => {
		answering = signal
		started.resolve({ offers: ['echo/echo'] })
		await updating.promise
		return say('too late')
	},
	{
		query: [
			['version', 'old'],
			['updates', '1'],
		],
		ops: { models: () => started.promise },
		onTell: ({ op }) => {
			if (op === 'update') updating.resolve(answering?.aborted)
		},
	},
)
await until(async () =>
	(await api('GET', '/api/runners')).json.some(
		(row) => row.name === 'away' && row.offers.includes('echo/echo'),
	),
)
await api('POST', `/api/threads/${gone}/stop`, {})
check(await updating.promise, 'Stop reaches the last call before the runner is told to update')

// A model picker request in flight belongs to the old connection, not its replacement.
const picking = Promise.withResolvers()
const old = await scriptedRunner('picker', () => say('unused'), {
	ops: {
		available: async (_message, { abortSignal }) => {
			picking.resolve(undefined)
			await new Promise((resolve) => abortSignal.addEventListener('abort', resolve, { once: true }))
			return { available: ['old'] }
		},
	},
})
const available = () => api('GET', '/api/runners/picker/available')
const firstPick = available()
await picking.promise
old.close()
await scriptedRunner('picker', () => say('unused'), {
	ops: { available: async () => ({ available: ['echo/echo'] }) },
})
const lost = await firstPick
const nextPick = await available()
check(
	lost.status === 400 &&
		/connection lost/.test(lost.json.error) &&
		nextPick.json.join() === 'echo/echo',
	'reconnecting during a model picker request ends that request; the next one gets the new connection’s models',
	JSON.stringify([lost, nextPick]),
)

done()
