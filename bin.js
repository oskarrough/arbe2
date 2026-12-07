#!/usr/bin/env node
/** One executable; each program still owns its arguments. */
// Old Node can't parse the rest, so this stays first and in old syntax; the imports below are dynamic.
if (Number(process.versions.node.split('.')[0]) < 24) {
	console.error('arbe needs Node 24 or newer, and you have v' + process.versions.node + '.')
	process.exit(1)
}
async function main() {
	const { parseArgs } = await import('node:util')

	const args = process.argv.slice(2)
	// --house <name> means that house for the server, the CLI and a runner alike: its folder, its port. Given here, it
	// wins over an ARBE_SERVER the shell inherited, as an agent's does from its runner.
	const at = args.findIndex((arg) => arg === '--house' || arg.startsWith('--house='))
	if (at >= 0) {
		const inline = args[at].startsWith('--house=')
		const { selectHouse } = await import('./server/modules.js')
		selectHouse(inline ? args[at].slice('--house='.length) : args[at + 1])
		args.splice(at, inline ? 1 : 2)
		process.argv.splice(2, Infinity, ...args)
	}
	// The desktop app's house, started by an app or a release from before `start`, which run plain bin.js
	if (!args.length && process.env.ARBE_DESKTOP_HOUSE) {
		args.push('start')
		process.argv.splice(2, 0, 'start')
	}
	if (!args.length || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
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
		return
	}
	if (args[0] === '--version' || args[0] === '-v') {
		const { copyAt, versionOf } = await import('./server/install.js')
		const copy = copyAt(import.meta.dirname)
		console.log(`arbe ${versionOf(copy)}, ${copy.what}`)
		return
	}
	if (process.env.ARBE_HOUSE && args[0] !== 'house') {
		const { existsSync } = await import('node:fs')
		const { houseDir } = await import('./server/modules.js')
		const dir = houseDir()
		if (dir && !existsSync(dir)) {
			const name = process.env.ARBE_HOUSE
			// so the log below goes to the first house's folder, not a new one under the mistyped name
			delete process.env.ARBE_HOUSE
			throw new Error(`there's no house called ${name} here; arbe house create ${name} makes one`)
		}
	}
	// Every start, the house's own after a crash or a restart included, and every command: a checkout brought up to a
	// commit with a new package would otherwise stop on importing it
	const { installed } = await import('./server/install.js')
	const failed = await installed(
		import.meta.dirname,
		'start',
		args.includes('--json') ? console.error : console.log,
	)
	if (failed) throw new Error(`arbe didn't start, since ${failed}`)
	// Skip CLI option values too: `--title runner send hi` still asks the CLI.
	const {
		positionals: [command, thread],
	} = parseArgs({
		args,
		strict: false,
		allowPositionals: true,
		options: Object.fromEntries(
			['server', 'thread', 'to', 'thinking', 'dir', 'title', 'last', 'after', 'for'].map((name) => [
				name,
				{ type: 'string' },
			]),
		),
	})
	// `arbe stop` stops the house; `arbe stop <thread>` is the CLI's, and stops that thread's agents
	if (args[0] === 'house' || (args[0] === 'stop' && thread === undefined))
		await import('./cli/house.js')
	else if (args[0] === 'start') {
		// Only the server's own flags, as its parser reads them: anything else is a typo or a newer arbe's, never a
		// reason to start a house
		let detach
		try {
			detach = parseArgs({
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
			return
		}
		// The server reads its flags after `start`, which stays, so a restart starts it again the same way
		await import(detach ? './cli/house.js' : './server/server.js')
	} else if (args[0] === 'runner' && args[1] !== 'rename') {
		process.argv.splice(2, 1)
		await import('./runner/runner.js')
	} else {
		if (command) return void (await import('./cli/cli.js'))
		// Flags alone used to start a house
		console.error(
			`arbe ${args.join(' ')} starts nothing: \`arbe start ${args.join(' ')}\` starts a house. See arbe --help.`,
		)
		process.exitCode = 1
	}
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
