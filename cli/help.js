/** `arbe --help` and every command's own: what it does, how to call it, its options */

const houseOption = ['--house NAME', 'use the house called NAME on this machine (or ARBE_HOUSE)']
const globals = [houseOption, ['--server URL', 'use the house at URL (or ARBE_SERVER)']]

const quiet = (what) => ['-q, --quiet', `print ${what} only, one per line`]

/** `arbe server run` and `arbe server start` share these flags with `arbe house new`. */
const startOptions = [
	['--dir FOLDER', 'lend FOLDER instead; repeat for more'],
	['--no-runner', 'lend no folder'],
	['--address URL', 'the address its links use, when another machine serves it'],
]

const toHelp =
	"ask model@runner (see `arbe runner ls`), a runner, a bot's name, or nobody; repeat for bots"

const commands = {
	new: {
		summary: 'Start a thread and print the answers as they land',
		usage: 'arbe new MESSAGE [flags]\n  arbe thread new MESSAGE [flags]',
		about:
			"Prints the thread's link first, then waits for the answers. Without --to, its agent runs on a runner on this machine, outside a box, on that runner's default model. A runner on this machine works in this folder, one elsewhere in its own. Opening @s ask those bots instead, as in the page.",
		options: [
			['--to WHO', `${toHelp}. A short model name like neon:high picks a unique local match`],
			[
				'--thinking LEVEL',
				'how hard a model@runner thinks: off, minimal, low, medium, high, xhigh, max',
			],
			['--dir FOLDER', "its agent's folder (default: this one on this machine, else the runner's)"],
			['--title TITLE', "the thread's title (default: the message's start)"],
			['--no-wait', 'start it and return'],
			['--json', 'return at once with {thread, message, link, address} for the first message'],
		],
	},
	send: {
		aliases: ['s'],
		summary: 'Send a message to a thread and print the answers as they land',
		usage: 'arbe send THREAD MESSAGE [flags]',
		about:
			"Prints the thread's link first, then waits for the answers. THREAD must exist; arbe new MESSAGE starts one.",
		options: [
			['--to WHO', `${toHelp} (default: whom the thread last asked)`],
			[
				'--thinking LEVEL',
				'how hard a model@runner thinks: off, minimal, low, medium, high, xhigh, max',
			],
			['--steer', 'join the answer being written'],
			['--no-wait', 'send and return'],
			['--json', 'return at once with {thread, message, link, address} for the sent message'],
		],
	},
	thread: {
		aliases: ['t'],
		summary: 'Start, list, read, stop, archive, rename and fork threads',
		usage: 'arbe thread [command] [flags]',
		about:
			'`arbe thread` lists threads, just like `arbe thread ls`. A thread goes by its number or by the start of its code, the letters in bold. A start several codes share is an error that names them.',
	},
	'thread ls': {
		aliases: ['l', 'list'],
		summary: 'List threads',
		usage: 'arbe thread ls [flags]\n  arbe thread ls THREAD --under [flags]',
		about:
			'The 20 open threads with the newest messages, newest first: code, number, status, title and agents.',
		options: [
			['--last N', 'the newest N open threads'],
			['--all', 'every thread, archived ones included'],
			[
				'--under',
				'the status or latest answer of each open thread below THREAD (thread-status module)',
			],
			['--json', 'print each thread as a JSON line'],
			quiet('thread numbers'),
		],
	},
	'thread stop': {
		summary: "Stop a thread's agents",
		usage: 'arbe thread stop THREAD',
	},
	'thread archive': {
		summary: 'Archive a thread',
		usage: 'arbe thread archive THREAD [flags]',
		about:
			'It leaves the list and its scheduled tasks end. `arbe thread unarchive` brings it back.',
		options: [['--json', 'print {id, archived}']],
	},
	'thread unarchive': {
		summary: 'Bring an archived thread back',
		usage: 'arbe thread unarchive THREAD [flags]',
		options: [['--json', 'print {id, archived}']],
	},
	'thread rename': {
		summary: 'Give a thread another title',
		usage: 'arbe thread rename THREAD TITLE [flags]',
		options: [['--json', 'print {id, title}']],
	},
	'thread fork': {
		summary: 'Start a new thread from a point in this one',
		usage: 'arbe thread fork THREAD [flags]\n  arbe thread fork MESSAGE [flags]',
		about:
			"Prints the new thread's link. THREAD forks at its newest entry; MESSAGE, a thread/message address or a message's link, forks there, with everything up to it.",
		options: [
			['--title TITLE', "the fork's title (default: this one's, with (fork))"],
			['--json', 'print {thread, from, at, link}'],
		],
	},
	search: {
		summary: 'Find where something was said, in any thread',
		usage: 'arbe search WORDS [flags]',
		about:
			'With the search module on. Every word must match; "quoted words" match as a phrase. Each match is its address, thread, author and time, then the words around it with the match in [brackets]. `arbe read ADDRESS` prints it whole.',
		options: [['--json', 'print each match as a JSON line'], quiet('addresses')],
	},
	inbox: {
		summary: 'List the questions agents left open for you',
		usage: 'arbe inbox [flags]',
		about:
			'With the inbox module on. Each question is its address, its thread and who asks, then its first line. Answer one with `arbe send THREAD`.',
		options: [['--json', 'print each question as a JSON line'], quiet('addresses')],
	},
	schedule: {
		summary: 'List, pause, run and cancel scheduled tasks',
		usage: 'arbe schedule [command] [flags]',
		about:
			'With the schedule module on, `arbe schedule` lists tasks, just like `arbe schedule ls`. The first column is the task id. To set a new one, ask an agent in the thread it should come back to.',
	},
	'schedule ls': {
		aliases: ['l', 'list'],
		summary: 'List scheduled tasks',
		usage: 'arbe schedule ls [THREAD] [flags]',
		about:
			"Every task that hasn't ended, or only THREAD's: id, when it runs next, its thread and its instructions' first line.",
		options: [['--json', 'print each task as a JSON line'], quiet('task ids')],
	},
	'schedule cancel': {
		summary: 'End a task',
		usage: 'arbe schedule cancel TASK',
	},
	'schedule pause': {
		summary: 'Hold a task until you resume it',
		usage: 'arbe schedule pause TASK',
	},
	'schedule resume': {
		summary: 'Let a paused task go on',
		usage: 'arbe schedule resume TASK',
	},
	'schedule run': {
		summary: 'Run a task now, besides when it is due',
		usage: 'arbe schedule run TASK',
	},
	read: {
		aliases: ['r'],
		summary: 'Print a thread’s entries or one message whole',
		usage:
			'arbe read THREAD [flags]\n  arbe read MESSAGE\n  arbe thread read THREAD [flags]\n  arbe thread read MESSAGE',
		about:
			"Prints the thread's newest 20 entries. MESSAGE is thread/message, a message's number alone, or its link.",
		options: [
			['--agent NAME', 'read one agent’s work instead; use agent for the thread’s own'],
			['--query TEXT', 'entries containing TEXT, ignoring case'],
			['--last N', 'the newest N matching entries'],
			['--before ID', 'entries before ID'],
			['--after ID', 'every entry after ID unless limited by --last'],
			['--all', 'all matching entries'],
			['--json', 'print each entry as a JSON line'],
		],
	},
	wait: {
		aliases: ['w'],
		summary: "Wait until a thread's agents are done, then print their answers",
		usage: 'arbe wait THREAD [flags]',
		about:
			'Prints what came after the newest message that asked someone. A question left open for a person ends the wait.',
		options: [
			[
				'--under',
				'wait for this open thread and all open threads below it, printing only its answers',
			],
			['--after ID', 'print everything after message ID instead'],
			[
				'--for TIME',
				'stop waiting after TIME, like 90s, 5m, 1h30m or 2d, and exit 124; not the work',
			],
			['--json', 'print each entry as a JSON line'],
		],
	},
	server: {
		summary: 'Run, start or stop the server on this machine',
		usage: 'arbe server [command] [flags]',
		about:
			'Both run and start print the link that opens your house. Agents work in the folder you start it from.',
	},
	'server run': {
		summary: 'Run the server in the foreground until Ctrl-C',
		usage: 'arbe server run [flags]',
		options: startOptions,
	},
	'server start': {
		summary: 'Start the server in the background',
		usage: 'arbe server start [flags]',
		about: 'The log is arbe.log beside the store. Stop it with `arbe server stop`.',
		options: startOptions,
	},
	'server stop': {
		summary: 'Stop the server, as Ctrl-C would',
		usage: 'arbe server stop',
		about: 'To stop a thread, `arbe thread stop THREAD`.',
	},
	invite: {
		summary: 'Print the link that lets you, or someone you name, in',
		usage: 'arbe invite [NAME] [flags]\n  arbe invite [command]',
		about:
			"Without a name, run on the house's machine: the link brings a browser in as the owner. With a name, it makes a key with their name on it and the message to send them: join this machine on Tailscale, then open the link that brings their browser in as them. Asking again for the same name replaces their key.",
		options: [
			['--qr', 'print the link as a QR code to scan with a phone (without --json)'],
			['--json', 'print the invite as JSON, including the private link'],
			['--share LINK', 'keep this Tailscale share link for every invite after'],
		],
	},
	'invite ls': {
		aliases: ['l', 'list'],
		summary: 'List who holds an invite',
		usage: 'arbe invite ls [flags]',
		options: [['--json', 'print each invite as a JSON line'], quiet('names')],
	},
	'invite remove': {
		aliases: ['rm'],
		summary: 'Take an invite back',
		usage: 'arbe invite remove NAME',
		about: 'Its key opens nothing from the next request. NAME is theirs or the start of it.',
	},
	steps: {
		summary: 'Show what happened in a thread, step by step',
		usage: 'arbe steps THREAD [flags]',
		options: [
			['--message ID', 'only what happened to message ID'],
			['--last N', 'the newest N steps (default 20)'],
			['--all', 'all matching steps'],
			['--json', 'print each step as a JSON line'],
		],
	},
	events: {
		summary: 'Print what happens in the house, until Ctrl-C',
		usage: 'arbe events [THREAD] [flags]',
		about:
			'With THREAD, only its events. One line each: a new message, a run failing, an agent answering, a thread made or archived, a question asked or answered, a runner coming online or going offline.',
		options: [
			['--under', 'in THREAD and every thread below it'],
			['--json', 'print each event as a JSON line'],
		],
	},
	import: {
		summary: 'Start a thread from a pi session',
		usage: 'arbe import RUNNER [SESSION] [flags]',
		about:
			'With the pi-sessions module on. Without SESSION, lists the pi sessions in the runner\'s folder. SESSION is a path, an id, or the start of one; prints "thread N".',
		options: [
			['--dir FOLDER', 'look in FOLDER instead'],
			['--title TITLE', "the new thread's title"],
			['--json', 'print each session as a JSON line, or {thread} after importing'],
			quiet('session ids'),
		],
	},
	house: {
		aliases: ['h'],
		summary: 'Manage the houses on this machine',
		usage: 'arbe house [command]',
		about:
			'A machine can run several houses side by side, each with its own threads, settings, invites and runners. Every command uses the first house unless you name another with --house NAME or ARBE_HOUSE.',
	},
	'house new': {
		summary: 'Make a new house and start it',
		usage: 'arbe house new NAME [flags]',
		about:
			'NAME is lowercase letters, digits and dashes. From then on, arbe server start --house NAME starts it in the background.',
		options: [
			...startOptions,
			['-d, --detach', 'run in the background, logging to arbe.log beside its store'],
			['--json', 'run in the background and print the house as in house ls --json'],
		],
	},
	'house sql': {
		summary: 'Ask the running house about itself in SQL',
		usage: 'arbe house sql SELECT [flags]',
		about:
			"With the house module on. One read-only SQLite select over the house's threads, runs, questions, tool calls and costs, at most 200 rows, tab-separated under a line of column names. `arbe house sql schema` lists the views and tables with their columns.",
		options: [['--json', 'print each row as a JSON line, keyed by column']],
	},
	'house ls': {
		aliases: ['l', 'list'],
		summary: 'List the houses here: whether each is up, where, and its folder',
		usage: 'arbe house ls [flags]',
		options: [['--json', 'print each house as a JSON line'], quiet('names')],
	},
	'house remove': {
		aliases: ['rm'],
		summary: 'Permanently delete a stopped named house, after you confirm',
		usage: 'arbe house remove NAME',
	},
	runner: {
		summary: "Connect this machine to a house, or manage the house's runners",
		usage: 'arbe runner [flags]\n  arbe runner [command]',
		about:
			"On the house's machine, `arbe runner` alone connects this folder, named after it. Elsewhere, `arbe runner key NAME` on the house's machine prints the line to run here. Once it connects, `arbe runner --name NAME` alone starts it again with the same --server, --dir and --docker; a flag you give replaces the one it remembers.",
		options: [
			['--name NAME', "the runner's name, how threads address it (default: this folder's)"],
			['--dir FOLDER', 'the folder threads start in (default: this one); repeat to suggest more'],
			['--discover-dirs', 'offer git and jj checkouts beneath the folders'],
			['--read-only', 'refuse writes and commands'],
			[
				'--docker',
				'run in a Docker box that sees only these folders, with its own logins; --no-docker runs it here again',
			],
			['--login', 'with --docker, open a shell in the box to sign in to its models'],
			['--key KEY', 'the runner key (default: the one saved for its name, then ARBE_KEY)'],
			['--key-file FILE', 'read the saved key here instead of ~/.config/arbe/key.NAME'],
		],
	},
	'runner ls': {
		aliases: ['l', 'list'],
		summary: 'List the runners holding a key',
		usage: 'arbe runner ls [flags]',
		about:
			"Each one online, offline, outdated or updating, its machine, version and models. An outdated runner updates itself once it's idle.",
		options: [['--json', 'print each runner as a JSON line'], quiet('names')],
	},
	'runner key': {
		summary: 'Make a key for a runner, and the line that connects it',
		usage: 'arbe runner key NAME [flags]',
		options: [['--json', 'print the private key and connection commands as JSON']],
		about:
			"A new key replaces the runner's old one. The name is yours to pick; threads address that machine by it.",
	},
	'runner revoke': {
		aliases: ['rm'],
		summary: "Take a runner's key away",
		usage: 'arbe runner revoke RUNNER',
		about: 'It goes offline and leaves the list. RUNNER is its name or the start of it.',
	},
	'runner rename': {
		summary: 'Call a runner something else',
		usage: 'arbe runner rename RUNNER NEW',
		about: 'Threads, bots and tasks that use it follow, and a connected one keeps working.',
	},
	update: {
		aliases: ['upgrade'],
		summary: 'Update arbe and restart the house onto the new code',
		usage: 'arbe update',
		about:
			'For the owner. This arbe updates with bun, npm or pnpm. If the Arbe app installed it, it fetches the latest signed release even when the app is closed. Then the house: a release or a global install restarts into the newest, and a checkout restarts on the code on disk once it changed. A checkout is never pulled.',
	},
	backup: {
		summary: 'Copy the store and settings into a new folder',
		usage: 'arbe backup FOLDER [flags]',
		options: [['--json', 'print the folder, files and elapsed time as JSON']],
		about:
			"On the house's machine, safe while it runs, readable only by you. No owner key, runner keys or .env. To restore, see the README.",
	},
	checkouts: {
		summary: "Prune threads' finished checkouts now",
		usage: 'arbe checkouts prune [flags]',
		about:
			"With checkouts on, as the house does at startup and daily: removes clean, pushed checkouts whose threads aren't working; once a thread is archived or a day idle, removes its checkout with uncommitted or unpushed work too, its commits left in jj. Lists each one kept and why.",
		options: [
			['--dry-run', 'change nothing and estimate'],
			['--json', 'print the checkouts and counts as JSON'],
		],
	},
	help: {
		summary: 'Help about any command',
		usage: 'arbe help [command]',
	},
}

commands['thread new'] = { ...commands.new, aliases: ['n'] }
commands['thread read'] = { ...commands.read, aliases: [] }

/** @type {[string, string[]][]} */
const groups = [
	['Common commands', ['new', 'send', 'thread', 'read', 'wait', 'server', 'invite']],
	['Threads', ['search', 'inbox', 'schedule', 'steps', 'events', 'import']],
	['House', ['house', 'runner', 'update', 'backup', 'checkouts']],
	['Other', ['help']],
]

/** Rows of two columns, the first padded to the widest */
const columns = (rows) => {
	const width = Math.max(...rows.map(([left]) => left.length))
	return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join('\n')
}
/** Options as rex lines them up: a long flag without a short one leaves the short one's room */
const optionRows = (options) =>
	columns(options.map(([flags, text]) => [flags.startsWith('--') ? `    ${flags}` : flags, text]))
const named = (words) => [words.split(' ').at(-1), ...(commands[words].aliases ?? [])].join(', ')

/** A command's full words from what was typed, short names and aliases included, or null */
export function commandOf(typed) {
	const [first, second] = typed
	const top = Object.keys(commands).find(
		(words) =>
			!words.includes(' ') && (words === first || commands[words].aliases?.includes(first)),
	)
	if (!top) return null
	const verb = Object.keys(commands).find(
		(words) =>
			words.startsWith(`${top} `) &&
			(words.endsWith(` ${second}`) || commands[words].aliases?.includes(second)),
	)
	return verb ?? top
}

/** `arbe <command> --help`, or the whole list for none */
export function helpFor(typed = [], house = '') {
	const words = commandOf(typed)
	if (!words)
		return `Agents in threads, from a browser or this terminal.

Usage:
  arbe [command] [flags]

${groups
	.map(
		([heading, names]) =>
			`${heading}:\n${columns(names.map((words) => [named(words), commands[words].summary]))}`,
	)
	.join('\n\n')}

Options:
${optionRows([...globals, ['-h, --help', 'help for arbe'], ['-v, --version', "this copy's version and where it came from (also with --json)"]])}

A thread goes by its number or the start of its code; a runner or invite by the start of its
name, a pi session of its id. \`arbe COMMAND --help\` gives a command's options.

Every command exits 0 on success, 3 for a missing thread, message or runner, 4 if the house
can't be reached or refuses access, 124 when wait --for runs out, and 1 for anything else.
${house ? `\nHouse: ${house}` : ''}`.trimEnd()
	const command = commands[words]
	const verbs = Object.keys(commands).filter((other) => other.startsWith(`${words} `))
	return [
		command.summary,
		command.about,
		`Usage:\n  ${command.usage}`,
		verbs.length &&
			`Commands:\n${columns(verbs.map((verb) => [named(verb), commands[verb].summary]))}`,
		`Options:\n${optionRows([...(command.options ?? []), ['-h, --help', `help for ${words.split(' ').at(-1)}`]])}`,
		`Global options:\n${optionRows(words.split(' ')[0] === 'server' ? [houseOption] : globals)}`,
	]
		.filter(Boolean)
		.join('\n\n')
}
