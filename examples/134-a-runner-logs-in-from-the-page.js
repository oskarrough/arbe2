/** A runner logs in to a model provider through the house, with an API key typed on the page; pi keeps the key, the house doesn't. */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { api, base, check, configDir, db, done, home, runner, server } from './lib.js'

const srv = await server()
let said = ''
srv.stdout.on('data', (chunk) => (said += chunk))
srv.stderr.on('data', (chunk) => (said += chunk))
await runner('desk')
const providers = (await api('GET', '/api/runners/desk/logins')).json
const openrouter = providers.find(({ id }) => id === 'openrouter')
check(
	openrouter?.key && !openrouter.configured,
	'the runner offers an OpenRouter key login, not made yet',
)
check(
	providers.some(({ id, subscription }) => id === 'anthropic' && subscription),
	'and a subscription sign-in',
)

const key = 'k7q2zx-example-key-that-must-stay-on-the-runner'
const login = (body) => api('POST', '/api/runners/desk/login', body)
const first = (await login({ provider: 'openrouter', type: 'api_key' })).json
check(first.prompt?.type === 'secret', 'the login asks for the key, as a secret', first)
const answered = (await login({ login: first.login, answer: key, asked: first.prompt.id })).json
let step = answered
while (!step.done && !step.error)
	step = (await login({ login: first.login, version: step.version })).json
check(step.done, 'the key logs the runner in', step)

const available = (await api('GET', '/api/runners/desk/available')).json
check(
	available.some((model) => model.startsWith('openrouter/')),
	"OpenRouter's models are offered now",
)
const row = (await api('GET', '/api/runners')).json.find(({ name }) => name === 'desk')
check(row.hasModelLogin === true, 'the house knows the runner has a model login')

const saved = readFileSync(path.join(home, '.pi', 'agent', 'auth.json'), 'utf8')
check(saved.includes(key), "pi keeps the key in the runner's own auth.json")
const houseFiles = [
	...readdirSync(path.dirname(db))
		.filter((file) => file.startsWith(path.basename(db)))
		.map((file) => path.join(path.dirname(db), file)),
	...readdirSync(configDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => path.join(entry.parentPath, entry.name)),
]
check(
	houseFiles.every((file) => !readFileSync(file).includes(key)),
	"no file of the house's holds the key",
)
// A request that isn't JSON, its key left unquoted, is refused without the key in what the server prints
const cut = await fetch(`${base}/api/runners/desk/login`, {
	method: 'POST',
	headers: { 'content-type': 'application/json' },
	body: `{"answer": ${key}}`,
})
check(cut.status === 400, 'a broken request is refused')
check(!said.includes(key.slice(0, 8)), "the server's log never shows any of the key")
done()
