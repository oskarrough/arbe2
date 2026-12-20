/** A house runs its own agent in a folder with spaces and keeps the conversation and files across a restart. */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

// Only the scripted model, even on a machine with a house and provider logins.
const windows = process.platform === 'win32'
const scratch = path.resolve(import.meta.dirname, '..', '.work')
mkdirSync(scratch, { recursive: true })
const { ProgramFiles } = process.env
for (const name of Object.keys(process.env))
	if (!/^(PATH|SystemRoot|windir|ComSpec|PATHEXT|LANG|LC_\w+)$/i.test(name))
		delete process.env[name]
if (windows) {
	// Pi looks for Git Bash here first; never let it fall through to the WSL launcher.
	const programs = [path.dirname(process.execPath), ProgramFiles].find(
		(root) => root && existsSync(path.join(root, 'Git', 'bin', 'bash.exe')),
	)
	if (!programs) throw new Error('This example needs Git Bash beside Node or in Program Files.')
	process.env.ProgramFiles = programs
	process.env.PATH = [
		path.join(programs, 'Git', 'usr', 'bin'),
		path.join(process.env.SystemRoot, 'System32'),
	].join(path.delimiter)
}
process.env.TMP = process.env.TEMP = process.env.TMPDIR = scratch
const {
	answered,
	answers,
	api,
	check,
	conversationOf,
	createThread,
	done,
	home,
	kill,
	sendEntry,
	server,
	text,
	tmp,
	until,
	view,
} = await import('./lib.js')
const folder = path.join(home, 'Local files')
mkdirSync(folder)
const env = {
	HOME: home,
	USERPROFILE: home,
	APPDATA: home,
	LOCALAPPDATA: home,
	PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'),
	TMP: tmp,
	TEMP: tmp,
	TMPDIR: tmp,
}
console.log(`Node ${process.version} ${process.platform} ${process.arch}`)
const start = async () => {
	const house = await server(env, { args: ['--dir', folder] })
	const runner = await until(
		async () =>
			(await api('GET', '/api/runners')).json.find(
				(row) => row.own && row.online && row.hasModelLogin !== undefined,
			),
		30_000,
	)
	if (!runner) throw new Error('The local runner did not come online.')
	if (runner.hasModelLogin || runner.home !== home || runner.dir !== folder)
		throw new Error('Expected only the scratch home and folder, without logins.')
	return { house, runner: runner.name }
}
const first = await start()
check(Boolean(first.runner), 'the house started its own runner without a model login')
const id = await createThread('Local files')
await sendEntry(id, 'look around', { runner: first.runner, model: 'echo/try' })
const thread = await answered(id, 1, 30_000)
if (!thread) throw new Error('No answer from echo/try.')
const conversation = await conversationOf(thread, `echo/try@${first.runner}`)
const tools = conversation.entries
	.flatMap((entry) => entry.model ?? [])
	.filter((message) => message.role === 'toolResult')
const result = (name) => tools.find((message) => message.toolName === name)
for (const name of ['write', 'read', 'edit', 'bash']) {
	const message = result(name)
	check(message && !message.isError, name, message ? text(message) : 'not called')
}
check(
	text(result('read')).includes('# Notes\n\nasked: look around'),
	'read returned the original text',
)
const edited = '# Notes, edited\n\nasked: look around'
check(text(result('bash')).includes(edited), 'Bash saw the edit in Local files')
await kill(first.house)
const second = await start()
check(
	second.runner === first.runner && answers(await view(id))[0]?.id === answers(thread)[0].id,
	'the answer survived a restart',
)
check(
	readFileSync(path.join(folder, 'notes.md'), 'utf8').trim() === edited,
	'the edited file is still there',
)
await sendEntry(id, 'shell uname -s; cat notes.md')
const again = await answered(id, 2, 30_000)
const output = again && answers(again)[1].data.body
await kill(second.house)
check(
	output?.endsWith(edited) && (!windows || /^(MINGW|MSYS|UCRT)/.test(output)),
	windows
		? 'the same thread read it in Git Bash, not WSL'
		: 'the same thread can still read it in Bash',
	output,
)
done()
