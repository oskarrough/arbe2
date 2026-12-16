/** A clean checkout goes when the run ends and comes back from main with the next message, even an inbox reply.
 * One with uncommitted changes stays, quietly; if its folder disappears, the agent is told on its next run. */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	check,
	configDir,
	dir,
	done,
	runner,
	server,
	until,
	view,
} from './lib.js'

const git = (...args) =>
	execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], {
		cwd: dir,
		encoding: 'utf8',
	})
git('init', '-q', '-b', 'main')
writeFileSync(`${dir}/notes.txt`, 'hello\n')
git('add', '.')
git('commit', '-qm', 'Start')
const origin = path.join(path.dirname(dir), 'origin.git')
execFileSync('git', ['clone', '-q', '--bare', dir, origin])
const repo = path.join(path.dirname(dir), 'repo')
execFileSync('jj', ['git', 'clone', origin, repo], { cwd: path.dirname(dir), stdio: 'pipe' })

mkdirSync(configDir, { recursive: true })
writeFileSync(
	path.join(configDir, 'arbe.json'),
	JSON.stringify({ checkouts: { prune: { runner: 'here', repo: realpathSync(repo) } } }),
)
await server({ MODULES: '+checkouts' })
await runner('here')

const to = { runner: 'here', model: 'echo/try', dir: repo }
const own = async (title, body) =>
	(await api('POST', '/api/threads', { title, body, to, checkout: 'own' })).json.id
const said = async (id, count = 1) => {
	const thread = await answered(id, count)
	return thread ? (answers(thread).at(-1)?.data.body ?? '') : ''
}
const checkout = async (id) => (await api('GET', `/api/threads/${id}/checkouts`)).json
const settled = (id, state) =>
	until(async () => ((await checkout(id)).state === state ? true : null), 30_000)

const reader = await own('Reader', 'shell cat notes.txt')
const read = await said(reader)
const at = (await checkout(reader)).path
check(
	read.includes('hello') && (await settled(reader, 'removed')) && !existsSync(at),
	'a read-only turn leaves nothing to keep, so its checkout goes as the run ends',
	JSON.stringify(await checkout(reader)),
)

writeFileSync(`${dir}/notes.txt`, 'new from main\n')
git('commit', '-qam', 'New notes')
git('push', '-q', origin, 'main')
execFileSync('jj', ['git', 'fetch'], { cwd: repo, stdio: 'pipe' })
await api('POST', `/api/threads/${reader}/entries`, { body: 'shell pwd && cat notes.txt && exit' })
const back = await said(reader, 2)
check(
	back.includes(at) && back.includes('new from main'),
	'its next message recreates the same folder from main@origin',
	back,
)

const watcher = await own('Watcher', 'shell pwd')
const folder = (await said(watcher)).trim()
check(
	(await settled(watcher, 'removed')) && !existsSync(folder),
	'the idle watcher lost its checkout',
)
// Hold each run at a fetch until cleanup has decided what to do with its checkout.
const gate = createServer().listen(0, '127.0.0.1')
await once(gate, 'listening')
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (gate.address()).port}`
const request = () => once(gate, 'request', { signal: AbortSignal.timeout(15_000) })
const { json: task } = await api('POST', '/api/schedule', {
	thread: watcher,
	instructions: 'think about the notes',
	in: '1h',
	script: `await fetch('${url}'); post((await tools.bash({ command: 'pwd && cat notes.txt' })).output.trim())`,
})
const fetching = request()
await api('POST', '/api/schedule', { run: task.id })
const [, script] = await fetching
const { json: pruned } = await api('POST', '/api/checkouts', { prune: true })
check(
	pruned.kept.some((one) => one.thread === watcher) &&
		existsSync(folder) &&
		(await view(watcher)).agents[0].status === 'idle',
	'pruning keeps the checkout while a script waits between tools, without making its agent busy',
	JSON.stringify(pruned),
)
script.end()
const run = await until(async () =>
	(await api('GET', '/api/schedule')).json.find((item) => item.id === task.id)?.runs.at(-1),
)
check(
	(await view(watcher)).entries.some((entry) => entry.data.found === `${folder}\nnew from main`),
	'its scheduled script runs bash in the recreated checkout before the agent wakes',
	JSON.stringify({ folder, run }),
)

// Archiving cancels the schedule, not the script already fetching. No agent will wake to finish cleanup.
await said(watcher, 2)
check(await settled(watcher, 'removed'), 'the read-only answer leaves a clean checkout')
const again = request()
await api('POST', '/api/schedule', { run: task.id })
const [, last] = await again
await api('POST', `/api/threads/${watcher}/archive`, { archived: true })
const held = await until(
	async () => (await checkout(watcher)).state === 'made' && existsSync(folder),
)
last.end()
check(
	held &&
		(await settled(watcher, 'removed')) &&
		!existsSync(folder) &&
		answers(await view(watcher)).length === 2,
	'archiving during a script removes the checkout once the script ends without waking the agent',
	JSON.stringify(await checkout(watcher)),
)

const reading = request()
const archived = await own('Reading', `shell node -e "fetch('${url}')" && cat notes.txt`)
const [, agent] = await reading
const { path: active } = await checkout(archived)
await api('POST', `/api/threads/${archived}/archive`, { archived: true })
const decided = await until(async () => (await checkout(archived)).state !== 'removing')
const survived = decided && existsSync(active)
agent.end()
gate.close()
const answer = await said(archived)
check(
	survived &&
		answer.includes('new from main') &&
		(await settled(archived, 'removed')) &&
		!existsSync(active),
	'archiving during a run leaves its checkout until the agent finishes reading',
	answer,
)

const asker = await own('Asker', 'ask Which colour?')
const removed = await settled(asker, 'removed')
const { path: askedAt } = await checkout(asker)
const { entries, agents } = await view(asker)
const question = entries.find((entry) => entry.data.waitingOnPerson)
check(
	question && removed && !existsSync(askedAt),
	'a checkout can go while its thread waits for an answer',
	JSON.stringify(entries),
)
const reply = await api('POST', `/api/threads/${asker}/entries`, {
	body: 'Blue',
	to: [agents[0].to],
	re: [question?.id],
	steer: true,
})
check(
	reply.status < 300 && (await said(asker)).includes('Blue'),
	'an answer to its inbox question wakes the thread',
	JSON.stringify(reply),
)

const writer = await own('Writer', 'shell echo draft > draft.txt && echo wrote')
await said(writer)
const { name } = await checkout(writer)
// Looking as the run ends records the edit in jj, which only that does here; then the checkout settles
const recorded = await until(
	async () =>
		execFileSync('jj', ['--ignore-working-copy', 'diff', '-r', `${name}@`, '--summary'], {
			cwd: repo,
			encoding: 'utf8',
		}).includes('draft.txt') || null,
	30_000,
)
const kept = (await settled(writer, 'made')) && (await checkout(writer))
const steps = (await api('GET', `/api/threads/${writer}/steps?all`)).json.map((step) => step.kind)
check(
	recorded &&
		kept &&
		existsSync(path.join(kept.path, 'draft.txt')) &&
		!steps.includes('checkout-kept'),
	'one with uncommitted changes stays as it was, saying nothing',
	JSON.stringify({ kept, steps }),
)

rmSync(kept.path, { recursive: true })
await api('POST', `/api/threads/${writer}/entries`, {
	body: 'shell pwd && cat notes.txt && test ! -e draft.txt && echo fresh && exit',
})
const rewritten = await said(writer, 2)
const { conversation } = (await view(writer)).agents[0]
const history = (await api('GET', `/api/conversations/${conversation}`)).json
check(
	rewritten.includes(kept.path) &&
		rewritten.includes('new from main\nfresh') &&
		JSON.stringify(history).includes('Your checkout was recreated. Any unpushed edits are gone.'),
	'a missing checkout is recreated even if its old workspace is still registered, and the agent is told',
	rewritten,
)

// Archived as its run ends, while pruning looks: pruning keeps a commit no remote has, archiving removes it anyway
const committer = await own(
	'Committer',
	'shell echo note > note.txt && jj commit -m Note && echo saved',
)
const committed = await said(committer)
const { path: kept2 } = await checkout(committer)
await api('POST', `/api/threads/${committer}/archive`, { archived: true })
check(
	committed.includes('saved') && (await settled(committer, 'removed')) && !existsSync(kept2),
	'archiving as the run ends still removes it, after pruning has looked',
	JSON.stringify(await checkout(committer)),
)

done()
