#!/usr/bin/env node
/** One executable for the house, its runners and the CLI; each program reads its own arguments. */
// Old Node can't parse the rest, so this stays first and in old syntax; the imports below are dynamic.
if (Number(process.versions.node.split('.')[0]) < 24) {
	console.error(
		'arbe needs Node 24 or newer, and you have v' +
			process.versions.node +
			'. Get it at https://nodejs.org/en/download',
	)
	process.exit(1)
}

const { parseArgs } = await import('node:util')

/** The CLI's options that take a value, so `--title runner send hi` still reads as the CLI's `send` */
const CLI_VALUES = ['server', 'thread', 'to', 'thinking', 'dir', 'title', 'last', 'after', 'for']

/**
 * `--house <name>` means that house for the server, the CLI and a runner alike: its folder, its port. Given here, it
 * wins over an ARBE_SERVER the shell inherited, as an agent's does from its runner. Takes it out of the arguments.
 */
async function takeHouse(args) {
	const at = args.findIndex((arg) => arg === '--house' || arg.startsWith('--house='))
	if (at < 0) return
	const inline = args[at].startsWith('--house=')
	const { selectHouse } = await import('./server/modules.js')
	selectHouse(inline ? args[at].slice('--house='.length) : args[at + 1])
	args.splice(at, inline ? 1 : 2)
	process.argv.splice(2, Infinity, ...args)
}

async function printHelp() {
	const { houseUrl } = await import('./server/modules.js')
	console.log(`arbe start             start the house in this terminal, lending this folder as its runner
                       --dir a --dir b   agents work in these folders instead; threads start in the first
                       --no-runner       lend no runner from this machine
                       -d                in the background; what it prints goes to arbe.log beside its store
arbe stop              stop it, as Ctrl-C would
arbe link              the link that opens the house on your other devices, or the one command to run
                       first if nothing else can reach it yet
arbe runner …          connect this machine to a house (runner --help)
arbe house …           more houses on this machine, each its own: create, ls, remove (house --help)
arbe <command> …       talk to the house: send, threads, read, invite, update and the rest (send --help)
arbe send --json …     return the thread, link and message address; read --json or wait --json --for 10m
                       prints one message per line (flags and exit codes: wait --help)
arbe --version         show the version and where this copy came from

Any of these takes --house <name>, or ARBE_HOUSE, for that house rather than the machine's first.
Threads and the log live in $XDG_DATA_HOME/arbe (default ~/.local/share/arbe); settings and runner
keys in $XDG_CONFIG_HOME/arbe (default ~/.config/arbe). A named house keeps both in its own folder,
$XDG_DATA_HOME/arbe/houses/<name>. PORT, HOST, DB_PATH and MODULES set the server; docs/server.md
has the rest.

House: ${process.env.ARBE_SERVER ? `${process.env.ARBE_SERVER} (ARBE_SERVER)` : `${process.env.ARBE_HOUSE || "this machine's first"}, ${houseUrl()}`}`)
}

/** A mistyped ARBE_HOUSE stops here, before anything is made under its name */
async function refuseMissingHouse() {
	const { existsSync } = await import('node:fs')
	const { houseDir } = await import('./server/modules.js')
	const dir = houseDir()
	if (!dir || existsSync(dir)) return
	const name = process.env.ARBE_HOUSE
	// so the log below goes to the first house's folder, not a new one under the mistyped name
	delete process.env.ARBE_HOUSE
	throw new Error(`there's no house called ${name} here; arbe house create ${name} makes one`)
}

/**
 * `arbe start`'s own flags, as the server reads them: anything else is a typo or a newer arbe's, never a reason to
 * start a house. Whether to start in the background, or null after saying what's wrong.
 */
function startsDetached(args) {
	try {
		return parseArgs({
			args: args.slice(1),
			options: {
				dir: { type: 'string', multiple: true },
				'no-runner': { type: 'boolean' },
				detach: { type: 'boolean', short: 'd' },
			},
		}).values.detach
	} catch (error) {
		console.error(`${error.message.split('. To specify')[0]}. See arbe --help.`)
		process.exitCode = 1
		return null
	}
}

async function main() {
	const args = process.argv.slice(2)
	await takeHouse(args)
	// house.sh runs bare bin.js with its house token, even on a restart.
	if (!args.length && process.env.ARBE_DESKTOP_HOUSE) {
		args.push('start')
		process.argv.push('start')
	}
	if (!args.length || args[0] === '--help' || args[0] === '-h' || args[0] === 'help')
		return printHelp()
	if (args[0] === '--version' || args[0] === '-v') {
		const { copyAt, versionOf } = await import('./server/install.js')
		const copy = copyAt(import.meta.dirname)
		console.log(`arbe ${versionOf(copy)}, ${copy.what}`)
		return
	}
	if (process.env.ARBE_HOUSE && args[0] !== 'house') await refuseMissingHouse()

	// Every start, the house's own after a crash or a restart included, and every command: a checkout brought up to a
	// commit with a new package would otherwise stop on importing it
	const { installed } = await import('./server/install.js')
	const failed = await installed(
		import.meta.dirname,
		'start',
		args.includes('--json') ? console.error : console.log,
	)
	if (failed) throw new Error(`arbe didn't start, since ${failed}`)

	const {
		positionals: [command],
	} = parseArgs({
		args,
		strict: false,
		allowPositionals: true,
		options: Object.fromEntries(CLI_VALUES.map((name) => [name, { type: 'string' }])),
	})
	if (command === 'stop' && args[0] !== 'stop')
		throw new Error('arbe stop stops the house and takes nothing more but --house, after it')

	if (args[0] === 'house' || args[0] === 'stop') return void (await import('./cli/house.js'))
	if (args[0] === 'start') {
		const detach = startsDetached(args)
		if (detach === null) return
		// The server reads its flags after `start`, which stays, so a restart starts it again the same way
		return void (await import(detach ? './cli/house.js' : './server/server.js'))
	}
	if (args[0] === 'runner' && args[1] !== 'rename') {
		process.argv.splice(2, 1)
		return void (await import('./runner/runner.js'))
	}
	if (command) return void (await import('./cli/cli.js'))
	console.error(
		`arbe ${args.join(' ')} starts nothing: \`arbe start ${args.join(' ')}\` starts a house. See arbe --help.`,
	)
	process.exitCode = 1
}
await main().catch(async (error) => {
	const { errorLine } = await import('./lib/util.js')
	const { houseStore } = await import('./server/modules.js')
	const { appendFileSync } = await import('node:fs')
	const { inspect } = await import('node:util')
	try {
		const file = houseStore()
		appendFileSync(
			`${file.replace(/\.sqlite$/, '')}.log`,
			`${new Date().toISOString()} ${inspect(error)}\n`,
			{ mode: 0o600 },
		)
	} catch {
		/* A folder that refused the store may refuse its log too. */
	}
	console.error(errorLine(error))
	process.exit(1)
})
