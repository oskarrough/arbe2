import WebSocket from 'ws'
import {
	appendFileSync,
	chmodSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { fauxProvider } from '@earendil-works/pi-ai/providers/faux'
import { clampThinkingLevel, getSupportedThinkingLevels } from '@earendil-works/pi-ai/models'
import {
	createAgentSessionFromServices,
	createAgentSessionServices,
	createCodemodeExtension,
	getAgentDir,
	resolveCliModel,
	resolveModelScopeWithDiagnostics,
	SessionManager,
	SettingsManager,
} from '@earendil-works/pi-coding-agent'
import {
	configDir,
	dataDir,
	dockerBridge,
	serverFor,
	insteadOfHouse,
	localServer,
	load,
	ownerKeyHere,
	readConfig,
	renameModules,
	whereHouse,
} from '../server/modules.js'
import { box, boxLogin } from './box.js'
import { loginOps } from './login.js'
import { closest, runnerBundle, serveRunner } from './protocol.js'

// Prefer the installed pi's default; an internal path change must not stop the runner.
const { DEFAULT_THINKING_LEVEL } = await import(
	new URL('./core/defaults.js', import.meta.resolve('@earendil-works/pi-coding-agent')).href
).catch(() => ({ DEFAULT_THINKING_LEVEL: 'medium' }))

const argv = process.argv.slice(2)
// --server, --dir and --docker have no defaults here: what's left out comes from the key saved for its name, below
const { values: args } = (() => {
	try {
		return parseArgs({
			args: argv,
			allowNegative: true,
			options: {
				server: { type: 'string' },
				name: { type: 'string' },
				dir: { type: 'string', multiple: true },
				'discover-dirs': { type: 'boolean', default: false },
				'read-only': { type: 'boolean', default: false },
				docker: { type: 'boolean' },
				login: { type: 'boolean', default: false },
				key: { type: 'string' },
				'key-file': { type: 'string' },
				help: { type: 'boolean', short: 'h' },
			},
		})
	} catch (error) {
		console.log(`${error.message}. \`arbe runner --help\` lists the options.`)
		process.exit(1)
	}
})()
if (args.help) {
	console.log(`arbe runner [options]

  On the server's machine, \`arbe runner\` alone connects this folder, named after it.
  Elsewhere, \`arbe runner key <name>\` on the server's machine prints the line to run here.
  Once it connects, \`arbe runner --name <name>\` alone starts it again with the same
  --server, --dir and --docker; a flag you give replaces the one it remembers.

  --server url      server to dial (ARBE_SERVER, else this machine's house, --house's or its first)
  --name name       runner's name, how threads address it (this folder's name)
  --dir folder      folder threads start in (current folder); repeat to suggest more
  --discover-dirs   offer git and jj checkouts beneath the folders
  --read-only       refuse writes and commands
  --docker          run in a Docker box that sees only these folders, with its own logins;
                    --no-docker runs it here again
  --login           with --docker, open a shell in the box to sign in to its models
  --key key         runner key (else the one saved for its name, then ARBE_KEY)
  --key-file file   read the saved key here instead of ~/.config/arbe/key.<name>
  -h, --help        print these options

  arbe runner ls, key <name>, revoke <name> and rename <old> <new> manage the house's runners.`)
	process.exit(0)
}
const startDir = path.resolve(args.dir?.[0] ?? process.cwd())
/** Named after its folder, as a runner's name is a word: anything else becomes a dash; a rename in the house wins (below) */
let name =
	args.name ||
	path.basename(startDir).replace(/[^\w.-]+/g, '-') ||
	os.hostname().replace(/[^\w.-]+/g, '-')
/** A word as a shell reads it back: quoted when it holds anything but plain characters */
const quoted = (word) =>
	/^[\w@%+=:,./~-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`
/** The `arbe runner` that starts this one again, with its flags but never its key, `more` in place of those it names */
const again = (...more) => {
	const kept = []
	for (let index = 0; index < argv.length; index++) {
		const [flag, value] = argv[index].split('=')
		if (![...more, '--key'].includes(flag)) kept.push(argv[index])
		else if (value === undefined) index++
	}
	// bin.js took --house out of the arguments; the line names it again, or it would reach the default house
	const house = process.env.ARBE_HOUSE ? ['--house', process.env.ARBE_HOUSE] : []
	if (!args.server && !more.includes('--server') && insteadOfHouse(server))
		kept.push('--server', server)
	return ['arbe runner', ...[...house, ...kept, ...more].map(quoted)].join(' ')
}
/** What every clash over a name ends with: the line that starts this one under another */
const ownName = (whose = 'this one') =>
	`Give ${whose} its own name:\n  ${again('--name', `${name}-2`)}`
const stop = (message) => {
	console.log(message.replace(/\n\s*/g, ' '))
	process.exit(1)
}
const config = configDir()
const keyFile = args['key-file'] || path.join(config, `key.${name}`)
const lent = Boolean(process.env.ARBE_LENT)
/** Started by an updater that can update it */
const launched = process.env.ARBE_LAUNCHER === '1'
const piCommand = process.env.ARBE_RUNNER_PI || 'pi'
delete process.env.ARBE_RUNNER_PI
const inherited = process.env.ARBE_KEY
const ownerKeyGiven = process.env.ARBE_OWNER_KEY
// Agents' commands inherit this process's environment: they get neither key nor the mark of the server's own runner
delete process.env.ARBE_KEY
delete process.env.ARBE_OWNER_KEY
delete process.env.ARBE_LENT
// Its agents need the house's address, not the settings that bind its listeners or start its desktop house.
if (lent)
	for (const name of ['PORT', 'SERVE_PORT', 'HOOK_PORT', 'HOST', 'ARBE_DESKTOP_HOUSE'])
		delete process.env[name]
/** A saved key, with the folder and name it was saved for; the connect-runner script saves the key alone */
const saved = (() => {
	try {
		const text = readFileSync(keyFile, 'utf8').trim()
		return text.startsWith('{') ? JSON.parse(text) : { key: text }
	} catch {
		return undefined
	}
})()
// It starts as it last connected, when named, or in the folder its key was saved in; flags given replace what's kept
const remembered =
	!lent && !args['key-file'] && (args.name || saved?.dir === startDir) ? saved : undefined
args.docker ??= remembered?.docker ?? false
const roots = [
	...new Set((args.dir ?? remembered?.dirs ?? [process.cwd()]).map((dir) => path.resolve(dir))),
]
const dir = roots[0]
const server = new URL(serverFor(args.server, remembered?.server, 'localhost')).origin
const local = localServer(server)
// What agents run carries the server they work for, so it can tell their requests from the owner's on the same machine,
// and so their `arbe` talks to the house they work in, not whichever one this machine starts first
process.env.ARBE_AGENT_OF = server
process.env.ARBE_SERVER = server
/**
 * The keys to try, in turn: one given by flag or file alone; else the one saved for this name on this server, then
 * ARBE_KEY. A key saved for another server is never tried, and one saved before keys named their server comes after
 * ARBE_KEY, so a new house's key isn't shadowed by an old one's. The server's own runner has only the key the server
 * gave it.
 */
const keys = lent
	? [inherited]
	: args.key
		? [args.key]
		: args['key-file']
			? [saved?.key]
			: saved?.server === server
				? [saved.key, inherited]
				: [inherited, saved?.server ? undefined : saved?.key]
// Renamed in the house, it comes back under its new name, whatever started it
if (saved?.name && saved.key && saved.name !== name) name = saved.name
const tried = keys.filter(Boolean)
args.key = tried.shift() ?? ''
// A name taken from the folder belongs to the folder its key was saved in; another folder by that name is another runner
if (!args.name && saved?.dir && saved.dir !== dir && args.key === saved.key)
	stop(`${name} is the runner for ${saved.dir}. ${ownName('this folder')}`)
/** Its terminal's lines, kept beside the server's store; the server's own runner prints into the server's log */
const logFile = path.join(dataDir(), `runner.${name}.log`)
if (!lent) {
	// Only its owner reads it: it can hold what agents ran and printed
	appendFileSync(logFile, '', { mode: 0o600 })
	chmodSync(logFile, 0o600)
	for (const method of /** @type {const} */ (['log', 'error'])) {
		const print = console[method]
		console[method] = (...parts) => {
			print(...parts)
			appendFileSync(logFile, `${new Date().toISOString()} ${parts.join(' ')}\n`)
		}
	}
}

/** A runner by this name, holding a key, when this one started */
let taken
/** Before it dials: the server answers, nobody else holds the name, and on the server's machine it makes its own key */
async function ready() {
	const list = await fetch(`${server}/api/runners`)
		.then(async (res) => ({ ok: res.ok, json: await res.json().catch(() => []) }))
		.catch(() =>
			stop(
				`No arbe server answers at ${server}. Start one with \`arbe\`, or name yours:\n  ${again('--server', 'http://<host>:3000')}`,
			),
		)
	const holder = list.ok && list.json.find((runner) => runner.name === name)
	if (holder?.online)
		stop(
			`A runner named ${name} is already online${holder.dir ? `, in ${holder.dir}` : ''}. ${ownName()}`,
		)
	taken = holder
	if (!args.key) await mint()
}
/**
 * A key of its own, under a name nobody else's runner holds: on the server's machine whoever runs this is the owner,
 * by the owner key beside the store. A name that holds a key is another machine's or folder's, offline for now: it
 * takes that over only when named on purpose.
 */
async function mint() {
	if (taken && !args.name)
		stop(
			`A runner named ${name} already exists${taken.dir ? `, in ${taken.dir}` : ''}, offline for now. ${ownName()}\nor take its name over, which replaces its key:\n  ${again('--name', name)}`,
		)
	if (taken) console.log(`This replaces ${name}'s key: the runner that had it can't connect again.`)
	const ownerKey = ownerKeyGiven || (local ? ownerKeyHere() : '')
	const res = await fetch(`${server}/api/runners`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			...(ownerKey && { authorization: `Bearer ${ownerKey}` }),
		},
		body: JSON.stringify({ name }),
	}).catch(() => undefined)
	if (!res?.ok)
		stop(
			`${name} needs a key. Add it under Runners on the house's page, or on the server's machine run\n  arbe runner key ${name}\nthen run the line it prints here.`,
		)
	args.key = (await res.json()).key
	saveKey()
}
/** A key that got in remembers how the runner started. Only the owner reads it; a reader never sees half. */
function writeKey(file) {
	const next = `${file}.${process.pid}`
	const kept = { key: args.key, server, dir, dirs: roots, docker: args.docker, name }
	writeFileSync(next, JSON.stringify(kept), { mode: 0o600 })
	renameSync(next, file)
}
function saveKey() {
	if (lent || args['key-file']) return
	mkdirSync(config, { recursive: true })
	writeKey(keyFile)
}
// In a box, the runner inside dials the house itself; this one only builds and starts it
if (args.login && !args.docker)
	stop(`--login signs a Docker box in. Add --docker:\n  ${again('--docker')}`)
if (args.docker) {
	const real = (folder) => {
		try {
			return realpathSync.native(folder)
		} catch {
			return path.resolve(folder)
		}
	}
	const inside = (folder, root) => !/^\.\.(\/|$)/.test(path.relative(root, folder))
	// Your home holds your keys, and arbe's folders the owner key: a box that sees them is you
	for (const root of roots.map(real))
		for (const [what, folder] of [
			['your home folder', os.homedir()],
			["arbe's data", dataDir()],
			["arbe's settings", config],
		])
			if (inside(real(folder), root))
				stop(
					`A box can't have ${root}: it holds ${what}, which would make its agents you. Name the project folder:\n  ${again('--dir', '~/code/project')}`,
				)
	if (args.login) process.exit(boxLogin(name))
	// A box reaches the house over the network, never this machine's localhost, where it would count as the owner: a house
	// here through its Serve port on Docker's bridge
	const where = whereHouse()
	const bridge = local && dockerBridge()
	if (local && !(bridge && where.servePort && Number(new URL(server).port) === where.port))
		stop(
			`A box reaches the house over the network, never this machine's localhost, where it would count as the owner. Name the house's tailnet address, as Runners shows it:\n  ${again('--server', 'https://<machine>.ts.net')}`,
		)
	await ready()
	saveKey()
	process.exit(
		await box({
			server: bridge ? `http://${bridge}:${where.servePort}` : server,
			name,
			key: args.key,
			dirs: roots,
			loginLine: again('--login'),
			flags: [
				...(args['read-only'] ? ['--read-only'] : []),
				...(args['discover-dirs'] ? ['--discover-dirs'] : []),
			],
		}),
	)
}
/** The house renamed it: it answers to `to` from now on, and its key is kept under both names, so it starts as `to` again */
function renamed(to) {
	name = to
	console.log(`${name} is this runner's name now`)
	if (lent) return
	writeKey(keyFile)
	if (!args['key-file']) writeKey(path.join(config, `key.${name}`))
}

const echo = fauxProvider({
	provider: 'echo',
	models: [{ id: 'echo' }, { id: 'try', reasoning: true }],
})
const providerFiles = [getAgentDir(), path.join(dir, '.pi')].flatMap((folder) =>
	['settings.json', 'extensions', 'models.json', 'auth.json'].map((file) =>
		path.join(folder, file),
	),
)
const revision = () =>
	providerFiles.map((file) => statSync(file, { throwIfNoEntry: false })?.mtimeMs).join(':')
let loaded = revision()
/** pi's own models and logins, as pi reads them, with the providers its extensions add, such as claude-code */
async function loadModels() {
	const services = await createAgentSessionServices({
		cwd: dir,
		resourceLoaderOptions: {
			// The bridge lists tools from this session; the house still executes the calls.
			extensionFactories: [
				{ name: 'codemode', factory: createCodemodeExtension(), replaceable: true, builtin: true },
			],
		},
	})
	const { modelRuntime: models, diagnostics } = services
	for (const diagnostic of diagnostics)
		if (diagnostic.type === 'error') console.log(`pi: ${diagnostic.message}`)
	models.registerNativeProvider(echo.provider)
	await models.refresh({ allowNetwork: false })
	return { services, models }
}
const first = await loadModels()
let models = first.models
/**
 * One Pi session in memory, never on disk, started as `pi` starts one and kept for the runner's life: extensions such
 * as the Antigravity bridge serve their models only to a session that has had `session_start`. Agents' turns run on the
 * server; a turn an extension starts here itself only reaches echo. A read-only runner starts none, since
 * Antigravity's own tools would write past the read-only guard.
 */
if (!args['read-only']) {
	const { session } = await createAgentSessionFromServices({
		services: first.services,
		sessionManager: SessionManager.inMemory(dir),
		model: echo.getModel(),
		thinkingLevel: 'off',
	})
	await session.bindExtensions({ onError: (error) => console.log(`pi: ${error.error}`) })
}
let refreshing
async function refreshModels() {
	if (refreshing) return refreshing
	const current = revision()
	if (loaded === current) return false
	refreshing = loadModels()
		.then((next) => {
			models = next.models
			loaded = current
			return true
		})
		.finally(() => {
			refreshing = undefined
		})
	return refreshing
}

/**
 * What `pi --model pattern` runs. A model id more than one logged-in provider offers is `prefer`'s, the provider
 * already in use, when it offers it; else it's refused with the choices written out, since providers differ in cost.
 * A model someone `named` by part of its id is looked for among those offered first. One pi doesn't know, or knows
 * only from a provider without a login here, is refused with the closest of those offered.
 */
function resolve(pattern, prefer, named = false) {
	const settings = SettingsManager.create(dir)
	const asked = pattern
		? { cliModel: pattern }
		: { cliProvider: settings.getDefaultProvider(), cliModel: settings.getDefaultModel() }
	const usable = named ? scoped.filter((model) => models.hasConfiguredAuth(model.provider)) : []
	const choices = usable.length ? usable : named ? models.getAvailableSnapshot() : []
	const among = (list) =>
		resolveCliModel({
			cliModel: pattern,
			// Only these two are read when no key is given inline
			modelRuntime: /** @type {any} */ ({ getModels: () => list, hasConfiguredAuth: () => true }),
		})
	const exact = (model) =>
		[model.id, modelRef(model)].some((ref) => ref.toLowerCase() === pattern.toLowerCase())
	const guess = named && pattern && !models.getModels().some(exact) ? among(choices) : undefined
	let found =
		guess?.model && !guess.warning ? guess : resolveCliModel({ ...asked, modelRuntime: models })
	const offering = pattern && !found.model ? sharedBy(pattern) : []
	if (offering.includes(prefer))
		found = resolveCliModel({ cliProvider: prefer, cliModel: pattern, modelRuntime: models })
	else if (offering.length > 1 && !(named && !models.hasConfiguredAuth(offering[0])))
		throw new Error(
			`${pattern} is offered by more than one provider on ${name}; ask for one: ${offering.map((provider) => `${provider}/${pattern}@${name}`).join(', ')}`,
		)
	if (named && pattern && !(found.model && models.hasConfiguredAuth(found.model.provider))) {
		const provider = models
			.getModels()
			.find((model) => pattern.startsWith(`${model.provider}/`))?.provider
		const near = closest(pattern, choices.map(modelRef))
		const listed = near.length ? near : choices.slice(0, 5).map(modelRef)
		throw new Error(
			`${pattern} isn't a model ${name} can run${provider && !models.hasConfiguredAuth(provider) ? `: it has no login for ${provider}` : ''}. ${near.length ? 'Closest' : 'It offers'}: ${listed.map((ref) => `${ref}@${name}`).join(', ')}`,
		)
	}
	if (!found.model)
		throw new Error(
			found.error?.replace(
				'Use --list-models to see available models.',
				'Choose a model listed under Runners.',
			) ?? `${name} has no default model in pi; name one`,
		)
	return {
		model: found.model,
		...(found.thinkingLevel ? { thinking: found.thinkingLevel } : {}),
		defaultThinking: clampThinkingLevel(
			found.model,
			settings.getModelThinkingLevel(found.model.provider, found.model.id) ??
				settings.getDefaultThinkingLevel() ??
				DEFAULT_THINKING_LEVEL,
		),
	}
}
/** The logged-in providers offering a model by that id, or every one when none is logged in */
function sharedBy(id) {
	const all = [
		...new Set(
			models
				.getModels()
				.filter((model) => model.id.toLowerCase() === id.toLowerCase())
				.map((model) => model.provider),
		),
	]
	const usable = all.filter((provider) => models.hasConfiguredAuth(provider))
	return (usable.length ? usable : all).sort()
}
const modelRef = ({ provider, id }) => `${provider}/${id}`
/** pi's default model and its thinking, or why it has none */
const defaultModel = () => {
	try {
		const { model, thinking, defaultThinking } = resolve('')
		return { model, thinking: thinking ?? defaultThinking }
	} catch (error) {
		return { error: error.message }
	}
}

/** Sent to the server, which asks a runner its updater started to update when the server's differs */
const { version } = await runnerBundle(path.dirname(import.meta.dirname)).catch(() => ({
	version: '',
}))

const modulesRenamed = renameModules()
if (modulesRenamed) console.log(modulesRenamed)
const settings = await readConfig()
const modules = await load(
	'runner',
	{ name, server, dir, lent, readOnly: args['read-only'], config: settings.config },
	settings,
)

function folders() {
	const found = []
	const list = (at) => {
		try {
			return readdirSync(at, { withFileTypes: true })
		} catch {
			return []
		}
	}
	const scan = (at, depth) => {
		for (const item of list(at)) {
			if (!item.isDirectory() || item.name.startsWith('.') || item.name === 'node_modules') continue
			const sub = path.join(at, item.name)
			if (list(sub).some((entry) => entry.name === '.git' || entry.name === '.jj')) found.push(sub)
			else if (depth > 1) scan(sub, depth - 1)
		}
	}
	if (args['discover-dirs']) for (const root of roots) scan(root, 2)
	return [...new Set([...roots, ...found.sort()])].slice(0, 500)
}

/** Providers whose OAuth login still bills per token: Anthropic's draws API credits, OpenRouter's is an API key */
const BILLED = ['anthropic', 'openrouter']

/**
 * Which models are billed per token: their provider is logged in with an API key rather than a subscription's OAuth,
 * or is one of `BILLED`, and pi lists a cost above zero. Sent as those providers, and their models that cost nothing,
 * which are few.
 */
async function billing(available) {
	const auths = Object.fromEntries(
		await Promise.all(
			[...new Set(available.map(({ provider }) => provider))].map(async (provider) => [
				provider,
				(await models.checkAuth(provider).catch(() => undefined))?.type,
			]),
		),
	)
	const keyed = available.filter(
		({ provider }) => auths[provider] === 'api_key' || BILLED.includes(provider),
	)
	const paid = (model) => Object.values(model.cost ?? {}).some((cost) => cost > 0)
	return {
		metered: [...new Set(keyed.filter(paid).map(({ provider }) => provider))],
		free: keyed.filter((model) => !paid(model)).map(modelRef),
	}
}

/** Model ids more than one logged-in provider offers, which the page writes with their provider */
function shared(available) {
	const providers = new Map()
	for (const { provider, id } of available)
		providers.set(id, new Set(providers.get(id)).add(provider))
	return [...providers].filter(([, of]) => of.size > 1).map(([id]) => id)
}

/** The models pi scopes here, as last offered */
let scoped = []
let warnedOffers = false
const offers = async () => {
	try {
		const { scopedModels } = await resolveModelScopeWithDiagnostics(
			SettingsManager.create(dir).getEnabledModels() ?? [],
			models,
		)
		scoped = scopedModels.map(({ model }) => model)
	} catch (error) {
		if (!warnedOffers) console.error(`${name}: couldn't list models: ${error.message}`)
		warnedOffers = true
	}
	const { model } = defaultModel()
	const leveled = [...(model ? [model] : []), ...scoped]
	const available = await models.getAvailable().catch(() => null)
	return {
		...(await billing(available ?? [])),
		shared: shared(available ?? []),
		...(available && { hasModelLogin: available.some(({ provider }) => provider !== 'echo') }),
		offers: [...new Set(scoped.map(modelRef))],
		levels: Object.fromEntries(
			leveled.map((model) => [modelRef(model), getSupportedThinkingLevels(model)]),
		),
	}
}

/** This process: its reconnects replace its own connection, never another runner's by the same name */
const instance = randomUUID()
let warnedDefault = false
/** A new key was made once after the saved ones were turned away */
let remade = false
/** Made once, so a login under way outlives a reconnect */
const logins = loginOps({
	models: () => models,
	dir,
	readOnly: args['read-only'],
	name: () => name,
})

async function connect() {
	why = ''
	const { model, thinking, error } = defaultModel()
	const query = new URLSearchParams({
		runner: name,
		host: os.hostname(),
		home: os.homedir(),
		dir,
		model: model ? modelRef(model) : '',
		thinking: thinking ?? '',
		modelError: error ?? '',
		version,
		instance,
		...(launched ? { updates: '1' } : {}),
		...(args['read-only'] ? { readOnly: '1' } : {}),
		...(process.env.ARBE_BOX ? { box: '1' } : {}),
	})
	// Once, not at every reconnect; threads that name a model still work
	if (!warnedDefault) {
		const available = await models.getAvailable().catch(() => null)
		if (available && !available.some(({ provider }) => provider !== 'echo'))
			console.log(`No model login. Run ${quoted(piCommand)}, then /login.`)
		else if (error)
			console.log(
				`pi's default model doesn't resolve: ${error}. Threads that name no model fail on ${name} until you set one in pi (/model).`,
			)
		warnedDefault = true
	}
	for (const folder of folders()) query.append('folder', folder)
	const socket = new WebSocket(`${server.replace(/^http/, 'ws')}/ws?${query}`, {
		headers: { authorization: `Bearer ${args.key}` },
		handshakeTimeout: 10_000,
	})
	const runner = serveRunner({
		get name() {
			return name
		},
		dir,
		get models() {
			return models
		},
		resolve,
		echo,
		ops: {
			...Object.fromEntries(
				modules.filter((module) => module.call).map((module) => [module.name, module.call]),
			),
			/** The models pi has scoped here, offered first, the thinking levels of each and of the default, as pi's
			 * Shift+Tab cycles them, and what bills per use; a message, since a catalog of hundreds won't fit the socket's URL */
			models: offers,
			'model-auth': async ({ model }) => {
				await refreshModels()
				const slash = model.indexOf('/')
				const provider = model.slice(0, slash)
				const id = model.slice(slash + 1)
				const { configured, source } = models.getProviderAuthStatus(provider)
				return {
					configured: configured || source === 'stored',
					oauth: models.isUsingOAuth(provider),
					alternatives: [
						...new Set(
							models
								.getAvailableSnapshot()
								.filter((other) => other.id === id && other.provider !== provider)
								.map((other) => `${other.provider}/${other.id}@${name}`),
						),
					].sort(),
				}
			},
			...logins,
			/** Every model pi is logged in for, beyond the scoped ones it offers first */
			available: async () => {
				const changed = await refreshModels()
				return {
					offered: changed ? await offers() : undefined,
					available: [...new Set((await models.getAvailable()).map(modelRef))],
				}
			},
		},
		readOnly: args['read-only'],
		send: (text) => socket.readyState === WebSocket.OPEN && socket.send(text),
		onTell: (message) => {
			if (message.op === 'ready') return online(message.house)
			if (message.op === 'update') return update()
			if (message.op === 'renamed') return renamed(message.name)
			return modules.find((module) => module.name === message.op)?.told?.(message)
		},
	})
	const online = (house) => {
		clearTimeout(givingUp)
		saveKey()
		// The server's own runner: the server already printed its row
		if (lent) return
		if (shown) return console.log(`${name} back online`)
		shown = true
		const home = (file) =>
			file.startsWith(os.homedir()) ? `~${file.slice(os.homedir().length)}` : file
		console.log(
			[
				`Connected to ${house ?? server} as ${name}${process.env.ARBE_BOX ? ', in a box' : ''}${args['read-only'] ? ', read-only' : ''}.`,
				...roots.map((root, index) => `  ${index ? '      ' : 'folder'}  ${home(root)}`),
				`  log     ${home(logFile)}`,
				'Ctrl+C to stop',
			].join('\n'),
		)
	}
	/** The house pings every 15 seconds; silence for longer than two means the connection died, as after sleep */
	let silence
	const heard = () => {
		clearTimeout(silence)
		silence = setTimeout(() => socket.terminate(), 40_000)
	}
	socket.on('open', heard)
	socket.on('ping', heard)
	socket.onmessage = ({ data }) => runner.receive(data)
	socket.onclose = ({ code, reason }) => {
		clearTimeout(silence)
		runner.stopAll()
		for (const module of modules) module.disconnected?.()
		if (code === 4001) {
			// A key turned away before it ever got in: the next one, then on the server's machine a new one, once
			if (!shown && !lent && tried.length) {
				args.key = tried.shift()
				return connect()
			}
			if (!shown && !lent && !remade) {
				remade = true
				return mint().then(connect)
			}
			stop(
				`${reason}. On the server's machine run\n  arbe runner key ${name}\nthen run the line it prints here.`,
			)
		}
		// Another process holds the name
		if (code === 4009) stop(`A runner named ${name} is already online. ${ownName()}`)
		// Until it first gets in, it retries quietly, and says why once it's taken a while
		if (shown) console.log(`disconnected from ${server}; retrying…`)
		else why = reason || `the connection closed (${code})`
		setTimeout(connect, 2000)
	}
	socket.onerror = ({ message }) => {
		if (!shown) why = message
	}
}
let shown = false
/** Why the last try to connect failed, before the first one got in */
let why = ''
const givingUp = lent
	? undefined
	: setTimeout(
			() =>
				console.log(
					`Not connected to ${server} as ${name} after 30 seconds: ${why || "the house didn't answer"}. Still trying; Ctrl+C to stop.`,
				),
			30_000,
		)

let warned = false
function update() {
	if (launched) {
		console.log(`${name}: the server runs a newer runner; updating…`)
		process.exit(75)
	}
	if (!warned)
		console.log(
			`${name}: the server runs a newer runner; to update, Ctrl+C and run again:\n  ${again()}`,
		)
	warned = true
}

await ready()
connect()
