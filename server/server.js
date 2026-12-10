#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
	appendFileSync,
	chmodSync,
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	watch as watchFiles,
	writeFileSync,
} from 'node:fs'
import {
	chmod,
	lstat,
	mkdir,
	mkdtemp,
	open,
	readFile,
	rename,
	stat,
	writeFile,
} from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import {
	clampThinkingLevel,
	createModels,
	getSupportedThinkingLevels,
} from '@earendil-works/pi-ai/models'
import { getCurrentSystemMessage } from '@earendil-works/pi-ai/utils/transcript'
import {
	AgentDoc,
	configure,
	createRegistry,
	defineDoc,
	defineDocFamily,
	defineExtension,
	defineTask,
	defineTool,
	Harness,
	InboxDoc,
	LiveDoc,
	section,
	SubmissionSettled,
} from '@earendil-works/pi-durable'
import { num, obj, opt, str } from '@earendil-works/pi-schema'
import {
	createBashTool,
	createEditTool,
	createReadTool,
	createWriteTool,
	DEFAULT_IMAGE_LIMITS,
} from '@earendil-works/pi-durable/tools'
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node'
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode'
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import {
	renderToolOutputType,
	renderToolSample,
	toCodemodeIdentifier,
} from '@earendil-works/pi-codemode/declarations'
import {
	about,
	builtIn,
	leftovers,
	load,
	loadEnvFile,
	readConfig,
	renameModules,
	houseDir,
	houseStore,
	whereHouse,
	withHouseFolder,
	dockerBridge,
	configureModule,
} from './modules.js'
import { addressOf } from '../client/address.js'
import { agentTo } from '../client/to.js'
import { messageText } from '../client/message-text.js'
import { EVENTS } from '../client/events.js'
import { WebSocketServer } from 'ws'
import { marked } from 'marked'
import {
	AGENT,
	writtenTo,
	storedTo,
	writtenBy,
	collect,
	firstIn,
	firstLine,
	field,
	keyOf,
	said,
	byAgent,
	summoned,
	personName,
	ownerName,
	finished,
	directorTimes,
	MENTIONS_ONLY,
	stepText,
	eventText,
	runnerEvent,
	inScope,
	errorLine,
	plainError,
	serveLine,
	unreachable,
} from '../lib/util.js'
import { addressed, serveImage } from './images.js'
import { openImageStorage } from './image-store.js'
import { watchVersion } from './version.js'
import { commitsOf, fetchNewest, findInstall, installed, newestOf } from './install.js'
import { createFeed } from './feed.js'
import { createSqlTables } from './sql-tables.js'
import {
	closest,
	createRunners,
	remoteEnv,
	runnerBundle,
	runnerProvider,
} from '../runner/protocol.js'

/** The folder arbe is in, with bin.js at its top */
const root = path.dirname(import.meta.dirname)
/** The checkout's .git folder, resolving a worktree's gitdir pointer, or null when this isn't a checkout */
function resolveGitDir() {
	const dot = path.join(root, '.git')
	if (!existsSync(dot)) return null
	try {
		const match = /^gitdir:\s*(.+)$/.exec(readFileSync(dot, 'utf8').trim())
		return match ? path.resolve(root, match[1].trim()) : null
	} catch (error) {
		return error.code === 'EISDIR' ? dot : null
	}
}
const gitDir = resolveGitDir()
/** Reads HEAD directly from .git without spawning git, falling back to `git rev-parse HEAD` for packed refs */
async function gitHead() {
	if (!gitDir) return null
	try {
		const head = (await readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim()
		if (/^[0-9a-f]{40}$/i.test(head)) return head
		const ref = /^ref:\s*(.+)$/.exec(head)?.[1]?.trim()
		if (ref) {
			const sha = (text) => (/^[0-9a-f]{40}$/i.test(text?.trim() ?? '') ? text.trim() : null)
			const direct = sha(await readFile(path.join(gitDir, ref), 'utf8').catch(() => null))
			if (direct) return direct
			const common = await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => null)
			if (common) {
				const shared = await readFile(path.resolve(gitDir, common.trim(), ref), 'utf8').catch(
					() => null,
				)
				if (sha(shared)) return sha(shared)
			}
		}
	} catch {}
	return (await git('rev-parse', 'HEAD')) || null
}
/** Capture HEAD before the store opens: a pull during startup must not replace the commit we started on. */
const startedCommit = await gitHead()

/**
 * @typedef {{ runner: string, model: string, thinking?: import("@earendil-works/pi-ai").ThinkingLevel, dir?: string, name?: string, home?: number, forgotten?: true }} To  An agent as it runs:
 *   the thread's own, or with `name` and `home`, a bot, `forgotten` once it's no bot. Asking one as another model, thinking or runner changes it in place.
 * @typedef {object} Message  The data of every thread entry.
 * @property {string} author  A human's name, a bot's as it was then, or the thread's agent as `model:thinking@runner` when it wrote.
 * @property {import("@earendil-works/pi-durable").ConversationId} [conversation]  The conversation of the agent that wrote it, on
 *   all an agent writes but answers, which hold it in `answer`; older messages have none.
 * @property {string} body
 * @property {string} [createdAt]  When it was written, as an ISO time, which append stamps; a pi session's message keeps pi's. Older messages have none.
 * @property {{ type: 'image', mimeType: string, data: string }[]} [images]  As pi's ImageContent, base64; the agent sees them with the words.
 * @property {string[]} [to]  Whom it asks: a bot by its home's id, the thread's agent as `model:thinking@runner`; older messages name bots.
 * @property {number} [from]  The thread it came from.
 * @property {number[]} [re]  What it answers: messages here, or with `from`, posts there; a person's, the questions here it answers.
 * @property {{ conversation: import("@earendil-works/pi-durable").ConversationId, entry: number }} [answer]  The agent's entry it copies.
 * @property {true} [waitingOnPerson]  An agent's explicit question, open until a person answers it, naming it in `re`, dismisses it, or its asker withdraws it.
 * @property {number} [withdraws]  The question its author asked and takes back, with why in `body`: it closes it.
 * @property {true} [posted]  A bot's own message in a thread it's in, or opens, with its send tool: an agent's, as its answers are.
 * @property {number} [scheduledTask]  The scheduled task that posted it, when its time came: an agent's own instructions
 *   back to it, or a person's, as they set them.
 * @property {string} [found]  What that task's script found before the run, which the agent reads beside the instructions.
 * @property {true} [error]  The agent gave no answer.
 * @property {true} [stopped]  Its author pressed Stop while the thread was working; the body says `stopped`.
 * @typedef {{ name: string, conversation: import("@earendil-works/pi-durable").ConversationId, to: To | null, status: string, contextWindow?: number, visiting?: true }} Agent  An agent or bot, as a thread view shows it; `visiting`, a bot an @mention asked that isn't a member.
 * @typedef {{ conversation: import("@earendil-works/pi-durable").ConversationId, after: number, earlier?: number[], skip?: number[], admission?: { admit: number, deliver: number }, note?: string, visiting?: true }} Recipient
 *   A thread doc's row for its agent, under `agent`, or a bot, under its home's id: its conversation; what it hasn't
 *   seen, as a position, every message for it after `after` but those in `skip`, and the few at or before it in
 *   `earlier`, held back while the director picked or given back by a Stop; its latest input's tasks; and what to tell
 *   it about a change before its next one.
 */

// ── Start-up: store lock and port ─────────────────────────────────────────

/** Secrets like TYPESAFE_API_KEY, if set there; a shell var still wins */
const envFile = loadEnvFile()

/** One store, whatever the port */
const file = houseStore()
const lock = `${file}.lock`
const alive = (pid) => {
	try {
		return process.kill(pid, 0)
	} catch (error) {
		return error.code === 'EPERM'
	}
}
// A replacement process must wait for the old one to release both the store and the listening ports.
const restartingFrom = Number(process.env.ARBE_RESTART_FROM)
delete process.env.ARBE_RESTART_FROM
if (Number.isSafeInteger(restartingFrom) && restartingFrom > 0) {
	const deadline = Date.now() + 5000
	while (alive(restartingFrom)) {
		if (Date.now() >= deadline) throw new Error('The previous house process did not exit')
		await sleep(25)
	}
}
const holder = withHouseFolder(houseDir(), () => {
	const pid = Number(existsSync(lock) && readFileSync(lock, 'utf8'))
	if (pid && pid !== process.pid && alive(pid)) return pid
	writeFileSync(lock, String(process.pid))
	return 0
})
if (holder) {
	console.error(
		`${file} is served by process ${holder}; stop it, or DB_PATH=other.sqlite for another store`,
	)
	process.exit(1)
}

/** Everything the server prints, with the time, plus how it ended, next to its store: arbe.sqlite logs to arbe.log */
const logFile = `${file.replace(/\.sqlite$/, '')}.log`
const logged = (text) => {
	const time = new Date().toISOString()
	const lines = String(text).replace(/\n$/, '').split('\n')
	try {
		appendFileSync(logFile, lines.map((line) => `${time} ${line}\n`).join(''))
	} catch {}
}
for (const stream of [process.stdout, process.stderr]) {
	const write = stream.write.bind(stream)
	stream.write = (chunk, ...rest) => (logged(chunk), write(chunk, ...rest))
}
logged(`started, process ${process.pid}`)
process.on('uncaughtExceptionMonitor', (error, origin) =>
	console.error(`${origin}: ${error?.stack ?? error}`),
)
process.on('unhandledRejection', (reason) =>
	console.error(`unhandledRejection: ${/** @type {any} */ (reason)?.stack ?? reason}`),
)
process.on('exit', (code) => logged(`exited with code ${code}`))
process.on('exit', () => Number(readFileSync(lock, 'utf8')) === process.pid && rmSync(lock))

// A stop during startup still runs the exit handlers, which free the store's lock
const startupStop = () => process.exit(0)
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, startupStop)

/**
 * A store Pi last opened before its schema 3 can still be in shapes this server no longer converts; the last release
 * that converts them starts it once first.
 */
const PI_SCHEMA_CONVERTED = 3
const LAST_CONVERTING_RELEASE = 'v0.5.13'
if (existsSync(file)) {
	const db = new DatabaseSync(file, { readOnly: true })
	let stored
	try {
		stored = db.prepare('select version from durable_schema').get()?.version
	} catch (error) {
		if (!/no such table/.test(error.message)) throw error
	} finally {
		db.close()
	}
	if (stored < PI_SCHEMA_CONVERTED) {
		console.error(
			`${file} is from an older arbe; start arbe ${LAST_CONVERTING_RELEASE} on it once to convert it, then update`,
		)
		process.exit(1)
	}
}
/**
 * A store from when house events named messages by bare ids: the scheduled tasks still waiting on them, the events
 * they hold and haven't run on yet, and their scripts, which read `event.answer` as a number. Each message is
 * `{id, author, opening}` now (core.houseEvent), and a script reads `event.answer?.id`. Converted before the store
 * opens, under its lock and in one transaction, after a copy of the store goes beside it. Once only: the store's
 * `user_version` says it's done (EVENT_MESSAGES), even for a new store, so a script written for the new shape is never
 * rewritten. A script still reading them some other way, as `const { answer } = input.event`, is named to check by hand.
 */
const EVENT_MESSAGES = 1
function convertEventScripts() {
	const db = new DatabaseSync(file)
	try {
		if (Number(db.prepare('pragma user_version').get()?.user_version) >= EVENT_MESSAGES) return
		let tasks = []
		try {
			tasks = db
				.prepare(
					`select id, record from tasks where status != 'terminal' and kind in ('arbe.scheduled-task', 'arbe.script-run')`,
				)
				.all()
		} catch (error) {
			if (!/no such table/.test(error.message)) throw error
		}
		if (!tasks.length) return void db.exec(`pragma user_version = ${EVENT_MESSAGES}`)
		const entry = db.prepare('select record from entries where id = ?')
		const message = (id) => {
			if (typeof id !== 'number') return id
			const row = entry.get(id)
			const data = row ? JSON.parse(String(row.record)).data : undefined
			return { id, author: data?.author, opening: firstLine(data?.body) }
		}
		const event = (value) =>
			value && EVENTS[value.kind]?.of === 'thread'
				? {
						...value,
						...(value.entry !== undefined && { entry: message(value.entry) }),
						...(value.answer !== undefined && { answer: message(value.answer) }),
						...(Array.isArray(value.held) && { held: value.held.map(message) }),
					}
				: value
		const script = (code) => {
			if (typeof code !== 'string') return code
			const names = [
				String.raw`input\.event`,
				...[...code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*input\.event\b/g)].map(
					([, name]) => name.replace(/\$/g, String.raw`\$`),
				),
				...(/\{[^}]*\bevent\b[^}]*\}\s*=\s*input\b/.test(code) ? ['event'] : []),
			]
			let converted = code
			for (const name of names)
				converted = converted
					.replace(
						new RegExp(
							`((?<![\\w$])${name}\\s*\\??\\.\\s*)(answer|entry)\\b(?!\\s*\\??\\.\\s*(?:id|author|opening)\\b)`,
							'g',
						),
						'$1$2?.id',
					)
					.replace(
						new RegExp(
							`((?<![\\w$])${name}\\s*\\??\\.\\s*held)\\b(?!\\?\\.map\\(\\(\\{ id \\}\\) => id\\))`,
							'g',
						),
						'$1?.map(({ id }) => id)',
					)
			return converted
		}
		/** Whether a script still names a message field outside the forms the rewrite leaves */
		const unsure = (code) =>
			typeof code === 'string' &&
			/\b(answer|entry|held)\b/.test(
				code.replace(/(answer|entry)\?\.id\b|held\?\.map\(\(\{ id \}\) => id\)/g, ''),
			)
		const changed = []
		const check = []
		for (const { id, record } of tasks) {
			const task = JSON.parse(String(record))
			const before = JSON.stringify(task)
			if (task.kind === 'arbe.script-run') {
				if (task.input?.input?.event) {
					task.input.code = script(task.input.code)
					task.input.input.event = event(task.input.input.event)
				}
			} else if (EVENTS[task.input?.schedule?.when?.event]?.of === 'thread') {
				task.input.script = script(task.input.script)
				if (unsure(task.input.script)) check.push(id)
				const checkpoint = task.state?.checkpoint
				if (checkpoint?.script !== undefined) checkpoint.script = script(checkpoint.script)
				if (checkpoint?.event) checkpoint.event = event(checkpoint.event)
				for (const [key, memo] of Object.entries(task.memos ?? {}))
					if (key.startsWith('pi.signal.arbe.happened/') && !memo.consumed && memo.value)
						memo.value = event(memo.value)
			}
			const after = JSON.stringify(task)
			if (after !== before) changed.push([id, after])
		}
		if (!changed.length) return void db.exec(`pragma user_version = ${EVENT_MESSAGES}`)
		const backup = [
			`${file}.before-event-messages`,
			`${file}.before-event-messages-${Date.now()}`,
		].find((name) => !existsSync(name))
		db.prepare('vacuum into ?').run(backup)
		db.exec('begin immediate')
		try {
			const update = db.prepare('update tasks set record = ? where id = ?')
			for (const [id, after] of changed) update.run(after, id)
			db.exec(`pragma user_version = ${EVENT_MESSAGES}`)
			db.exec('commit')
		} catch (error) {
			db.exec('rollback')
			throw error
		}
		console.log(
			`converted scheduled tasks ${changed.map(([id]) => id).join(', ')} to house events naming each message as {id, author, opening}${check.length ? `; check the scripts of ${check.join(', ')} by hand` : ''}; the store as it was is in ${backup}`,
		)
	} finally {
		db.close()
	}
}
convertEventScripts()
const modulesRenamed = renameModules()
if (modulesRenamed) console.log(modulesRenamed)

/**
 * A store from when a thread that answers only @mentions was "paused": its thread documents' `paused`, its trail's
 * `paused` and `resumed` steps, and the pick its messages said meanwhile. Each is `mentionsOnly`, a `mentions-only`
 * step `{mentionsOnly}` and MENTIONS_ONLY now. Converted like convertEventScripts, once, and the store's `user_version` says so.
 */
const MENTIONS_ONLY_STORED = 2
function convertMentionsOnly() {
	const db = new DatabaseSync(file)
	try {
		if (Number(db.prepare('pragma user_version').get()?.user_version) >= MENTIONS_ONLY_STORED)
			return
		const count = (sql, ...params) => {
			try {
				return Number(db.prepare(`select count(*) as n ${sql}`).get(...params)?.n)
			} catch (error) {
				if (/no such table/.test(error.message)) return 0
				throw error
			}
		}
		const docs = `from document_revisions where json_type(content, '$.paused') is not null
			and document_id in (select id from documents where kind = 'arbe.thread')`
		const steps = `from entries where record ->> '$.kind' = 'arbe.trail' and record ->> '$.data.kind' in ('paused', 'resumed')`
		const picks = `from entries where record ->> '$.kind' in ('arbe.message', 'arbe.route', 'arbe.trail') and record ->> '$.data.picked' = ?`
		const old = 'Paused: only @mentions and named recipients get an answer.'
		const found = [
			count(docs),
			count(steps),
			count(picks, old),
			count(`${docs} and content ->> '$.paused'`),
		]
		if (!found.some(Boolean)) return void db.exec(`pragma user_version = ${MENTIONS_ONLY_STORED}`)
		const backup = [
			`${file}.before-mentions-only`,
			`${file}.before-mentions-only-${Date.now()}`,
		].find((name) => !existsSync(name))
		db.prepare('vacuum into ?').run(backup)
		db.exec('begin immediate')
		try {
			db.exec(`update document_revisions
				set content = json_set(json_remove(content, '$.paused'), '$.mentionsOnly', json(content -> '$.paused'))
				where rowid in (select rowid ${docs})`)
			db.exec(`update entries
				set record = json_set(record, '$.data.kind', 'mentions-only', '$.data.mentionsOnly', json(iif(record ->> '$.data.kind' = 'paused', 'true', 'false')))
				where id in (select id ${steps})`)
			db.prepare(
				`update entries set record = json_set(record, '$.data.picked', ?) where id in (select id ${picks})`,
			).run(MENTIONS_ONLY, old)
			db.exec(`pragma user_version = ${MENTIONS_ONLY_STORED}`)
			db.exec('commit')
		} catch (error) {
			db.exec('rollback')
			throw error
		}
		console.log(
			`renamed paused to mentionsOnly in ${found[0]} threads, ${found[3]} of them on, ${found[1]} paused or resumed trail steps and ${found[2]} messages' picks; the store as it was is in ${backup}`,
		)
	} finally {
		db.close()
	}
}
convertMentionsOnly()
/**
 * A store from when arbe called how hard an agent thinks `thinkingLevel`, and a runner's levels by model
 * `thinkingLevels`: they're `thinking` and `levels` now. Renamed in the bots, the runners, people's drafts and
 * scheduled tasks still to run, every revision of each, so a delta never writes the old name back; pi's own agent
 * documents keep pi's name. Once, before the store opens, under its lock, in one transaction, after a copy of the store
 * goes beside it; `user_version` says it's done (THINKING).
 */
const THINKING = 3
function convertThinking() {
	const db = new DatabaseSync(file)
	try {
		if (Number(db.prepare('pragma user_version').get()?.user_version) >= THINKING) return
		const names = { thinkingLevel: 'thinking', thinkingLevels: 'levels' }
		const renamed = (value) =>
			Array.isArray(value)
				? value.map(renamed)
				: value && typeof value === 'object'
					? Object.fromEntries(
							Object.entries(value).map(([key, inner]) => [names[key] ?? key, renamed(inner)]),
						)
					: value
		// A delta's ops name the keys they change in their paths, as well as in the values they set
		const revision = (content, delta) =>
			delta
				? content.map(([op, ...rest]) => [
						op,
						...rest.map((part, index) =>
							index === 0 && Array.isArray(part) && op !== 'r'
								? part.map((key) => names[key] ?? key)
								: renamed(part),
						),
					])
				: renamed(content)
		const all = (sql) => {
			try {
				return db.prepare(sql).all()
			} catch (error) {
				if (/no such table/.test(error.message)) return []
				throw error
			}
		}
		const revisions = all(
			`select document_id, seq, kind, content from document_revisions where document_id in (select id from documents where kind in ('arbe.bots', 'arbe.runners', 'arbe.draft') and retired_at is null) and content like '%thinkingLevel%'`,
		).flatMap(({ document_id, seq, kind, content }) => {
			const after = JSON.stringify(revision(JSON.parse(String(content)), kind === 'delta'))
			return after === String(content) ? [] : [[after, document_id, seq]]
		})
		const tasks = all(
			`select id, record from tasks where status != 'terminal' and kind = 'arbe.scheduled-task' and record like '%thinkingLevel%'`,
		).map(({ id, record }) => {
			// Only whom it asks: its script's own state may name anything
			const task = JSON.parse(String(record))
			if (task.input?.to) task.input.to = renamed(task.input.to)
			const checkpoint = task.state?.checkpoint
			if (checkpoint?.to) checkpoint.to = renamed(checkpoint.to)
			for (const memo of Object.values(task.memos ?? {}))
				if (memo?.value?.edit?.to) memo.value.edit.to = renamed(memo.value.edit.to)
			return [JSON.stringify(task), id]
		})
		if (!revisions.length && !tasks.length) return void db.exec(`pragma user_version = ${THINKING}`)
		const backup = [`${file}.before-thinking`, `${file}.before-thinking-${Date.now()}`].find(
			(name) => !existsSync(name),
		)
		db.prepare('vacuum into ?').run(backup)
		db.exec('begin immediate')
		try {
			const update = db.prepare(
				'update document_revisions set content = ? where document_id = ? and seq = ?',
			)
			for (const row of revisions) update.run(...row)
			const task = db.prepare('update tasks set record = ? where id = ?')
			for (const row of tasks) task.run(...row)
			db.exec(`pragma user_version = ${THINKING}`)
			db.exec('commit')
		} catch (error) {
			db.exec('rollback')
			throw error
		}
		console.log(
			`renamed thinkingLevel to thinking in ${revisions.length} saved bots, runners and drafts and ${tasks.length} scheduled tasks; the store as it was is in ${backup}`,
		)
	} finally {
		db.close()
	}
}
convertThinking()

/** `--dir` folders for the server's own runner, the first where threads start; `--no-runner` lends no runner */
const { values: flags } = parseArgs({
	// After `arbe start`, which bin.js leaves in place so a restart starts the same way
	args: process.argv.slice(process.argv[2] === 'start' ? 3 : 2),
	options: {
		dir: { type: 'string', multiple: true, default: [process.cwd()] },
		'no-runner': { type: 'boolean', default: false },
	},
})
/** A named house keeps the ports it had, which `arbe house create` picked; the machine's first starts at 3000 */
const assigned = houseDir() ? whereHouse() : undefined
/** PORT, or where it was, or 3000, and up to the first free one; PORT=0 lets the system pick */
let port = Number(assigned?.port ?? (process.env.PORT || 3000))
const free = (candidate) =>
	new Promise((resolve) => {
		const probe = http.createServer().once('error', () => resolve(false))
		probe.listen(candidate, '127.0.0.1', () => probe.close(() => resolve(true)))
	})
if (port && !assigned) while (!(await free(port))) port++
/** The listener `tailscale serve` points at: SERVE_PORT, or the first free port after the main one; 0 when PORT is */
/** Docker's bridge on this machine, if it has one */
const bridge = dockerBridge()
let servePort = Number(assigned?.servePort ?? (process.env.SERVE_PORT || (port && port + 1)))
if (servePort && !assigned && !process.env.SERVE_PORT) while (!(await free(servePort))) servePort++
/** The line that shares this house on the tailnet, as links, invites and Settings show it */
const serveAt = () => serveLine(servePort, process.env.ARBE_HOUSE)

// ── Who's asking ──────────────────────────────────────────────────────────

/** The owner's key, written beside the store at first start: whoever can read the data folder is the owner */
const ownerKeyFile = path.join(path.dirname(file), 'owner.key')
if (!existsSync(ownerKeyFile))
	writeFileSync(ownerKeyFile, `aok_${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 })
const ownerKey = readFileSync(ownerKeyFile, 'utf8').trim()
/** The cookie a browser keeps its key in, the owner's or an invite's; per port, since cookies ignore ports */
const keyCookie = () => `arbe_key_${port}`
const isOwnerKey = (given) =>
	timingSafeEqual(
		createHash('sha256').update(given).digest(),
		createHash('sha256').update(ownerKey).digest(),
	)
const loopbackHost = (req) => {
	try {
		return loopback(new URL(`http://${req.headers.host}`).hostname)
	} catch {
		return false
	}
}
/** A name the page is reached by that this listener answers to: on the main one, any while HOST opens it to the network,
 * else only this machine's own; Serve's, a tailnet name, this machine's or Docker's bridge, as boxes dial it. A page on another name, as DNS rebinding
 * makes one, gets nothing. */
function answersTo(req, serve) {
	if (loopbackHost(req)) return true
	if (serve)
		return (
			/\.ts\.net(:\d+)?$/.test(String(req.headers.host)) ||
			req.headers.host === `${bridge}:${servePort}`
		)
	return Boolean(process.env.HOST) && !loopback(process.env.HOST)
}
/** The house key a browser keeps for this port */
const cookieKey = (req) => {
	const name = `${keyCookie()}=`
	return String(req.headers.cookie ?? '')
		.split(/;\s*/)
		.find((pair) => pair.startsWith(name))
		?.slice(name.length)
}
const bearerKey = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
const keyIn = (req) => bearerKey(req) ?? cookieKey(req)
function senderForKey(key) {
	if (!key) return null
	if (isOwnerKey(key)) return owner
	const name = inviteNamesByKeyHash.get(sha256(key))
	// The owner may have taken this invite's name since it was made.
	return name && name !== owner ? personName(name) : null
}
/**
 * Who sent a request, from how it arrived, never from a name it gives: the owner's key, as a bearer or the cookie, is
 * the owner anywhere, and an invite's key is its guest. Without one, only a request straight from this machine, on the
 * main listener and not through a proxy, is the owner. A tailnet login alone is nobody: null.
 */
function whoSent(req, serve) {
	const sender = senderForKey(keyIn(req))
	if (sender) return sender
	if (serve) return null
	const proxied = ['x-forwarded-for', 'forwarded', 'tailscale-user-login'].some(
		(header) => header in req.headers,
	)
	return loopback(req.socket.remoteAddress ?? '') && loopbackHost(req) && !proxied ? owner : null
}
/**
 * Whether a request comes from an agent's command, on this machine, working for this server: a runner marks what its
 * agents run with ARBE_AGENT_OF, the server they work for. Such a request reads but writes nothing, with the owner's key
 * or without, so an agent never speaks as a person. Asked once per connection; only Linux says whose a connection is.
 */
const agentConnections = new WeakMap()
function fromAgent(req) {
	const { socket } = req
	if (!loopback(socket.remoteAddress ?? '')) return false
	if (!agentConnections.has(socket)) agentConnections.set(socket, agentPeer(socket))
	return agentConnections.get(socket)
}
function agentPeer(socket) {
	const hex = (number) => `:${number.toString(16).toUpperCase().padStart(4, '0')}`
	let inode
	for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
		let text = ''
		try {
			text = readFileSync(table, 'utf8')
		} catch {
			continue
		}
		for (const line of text.split('\n').slice(1)) {
			const fields = line.trim().split(/\s+/)
			if (fields[1]?.endsWith(hex(socket.remotePort)) && fields[2]?.endsWith(hex(socket.localPort)))
				inode = fields[9]
		}
	}
	if (!inode || inode === '0') return false
	const link = `socket:[${inode}]`
	// Only a process marked as working for this server can make it an agent's, so only those have their sockets looked at
	return readdirSync('/proc').some((pid) => {
		if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false
		try {
			const marked = readFileSync(`/proc/${pid}/environ`, 'utf8')
				.split('\0')
				.find((pair) => pair.startsWith('ARBE_AGENT_OF='))
				?.slice('ARBE_AGENT_OF='.length)
			if (!marked || ![port, servePort].includes(Number(new URL(marked).port || 80))) return false
			return readdirSync(`/proc/${pid}/fd`).some((fd) => {
				try {
					return readlinkSync(`/proc/${pid}/fd/${fd}`) === link
				} catch {
					return false
				}
			})
		} catch {
			return false
		}
	})
}
const agentRefused =
	'An agent writes here only through its own tools, never as a person. Put what you have to say, images as `![](path)`, in your answer; to reach another thread, use the send tool.'
const nobody = (req) =>
	cookieKey(req)
		? // Only a key that once opened the house becomes the cookie
			'Your invite to this house was taken back'
		: 'This house lets in only people with a key'
// ── Docs and tasks ────────────────────────────────────────────────────────

const KIND = 'arbe.message'
/** Whom the director picked for a message saved before it chose: `{message, to, picked, pickedNobody?}`, read as that message's own */
const ROUTE = 'arbe.route'
/** A message its author took back before any agent read it: `{message}`; the message reads as `withdrawn` from then on */
const WITHDRAWAL = 'arbe.withdrawal'
const WITHDRAWN = 'withdrawn'
/**
 * One step of a message's story, written in the commit that takes it: `{thread, entry, at, kind, …}`, `entry` the
 * message it's about. They go in a conversation of the thread's own, its `trail`, so reading messages never reads them;
 * the thread's trail reads them back (GET /api/threads/:id/trail).
 */
const TRAIL = 'arbe.trail'
/** An agent's input in its conversation; `held` names the thread messages it gave */
const DELIVERY = 'arbe.delivery'
/** Our docs are small, so every change stores the whole doc and a read replays nothing */
const base = () => true
/**
 * @template {Record<string, import("@earendil-works/chord/json").JsonValue>} Value
 * @param {string} kind
 * @param {() => Value} initial
 */
const sessionDoc = (kind, initial) =>
	defineDoc({ kind, version: 1, scope: 'session', checkpointWhen: base, initial })
const Runners = sessionDoc('arbe.runners', () => ({}))
const Keys = sessionDoc('arbe.keys', () => ({}))
/** The guest who last keyed a runner, even after revocation. Uninviting them revokes those keys. */
const Makers = sessionDoc('arbe.makers', () => ({}))
/** Invites by name. `key` is a hash; `seed` lets us make the link again without keeping its key in the store. */
const Invites = sessionDoc('arbe.invites', () => ({}))
/** The name the server's own runner got the first time, kept so a new hostname doesn't make it another runner */
const Lent = sessionDoc('arbe.lent', () => ({ name: '' }))
/** `agents` holds a {@link Recipient} for the thread's one agent, at `AGENT`, and for each bot, by name */
const Thread = defineDoc({
	kind: 'arbe.thread',
	version: 1,
	scope: 'conversation',
	history: 'latest',
	fork: 'initial',
	checkpointWhen: base,
	initial: () => ({
		title: '',
		parent: null,
		createdAt: '',
		hidden: false,
		reads: {},
		agents: {},
		tools: null,
		/** With memory on, whether this thread remembers; null takes memory's default */
		memory: null,
		/** Each person's Pick task still deciding for their newest message, by author; their next message takes it over */
		picks: {},
		/** Only @mentions and named recipients get an answer while it's on */
		mentionsOnly: false,
		/** Messages waiting for the director's pick: no agent takes them as context until it's routed them */
		unpicked: [],
		/** With inbox on, the questions dismissed from it: their message ids */
		dismissed: [],
		/** A store from before bots had ids, converted: each bot name its older messages say, to the key it went under */
		aliases: null,
		/** The conversation its trail's steps go in, from its first; a fork starts its own */
		trail: null,
	}),
})
const Receipts = defineDocFamily({
	kind: 'arbe.receipt',
	version: 1,
	scope: 'session',
	family: true,
	checkpointWhen: base,
	initial: () => ({ receipt: null }),
})
/**
 * What one person is writing in one thread, keyed `{thread}/{person}`: its text, images and pick, under the `key` its
 * message will be posted with. Saved as they type, so a change stores only what changed and a checkpoint now and then.
 */
const Draft = defineDocFamily({
	kind: 'arbe.draft',
	version: 1,
	scope: 'session',
	family: true,
	checkpointWhen: (value, ops, info) => info.deltasSinceBase >= 50,
	/** @returns {{ key: string, text: string, images: any[], pick: any, page?: string, sent?: string }} */
	initial: () => ({ key: '', text: '', images: [], pick: null }),
})
const now = () => new Date().toISOString()
/**
 * Writes one step of the trail, inside the commit that takes it, starting the thread's trail conversation with its
 * first; `entry` may be undefined for a step of no message
 */
async function trailed(tx, threadId, entry, kind, data = {}) {
	const row = await tx.doc(Thread, threadId)
	if (!row.trail) {
		const anchor = await tx.createTask(Anchor, null, { ...own, conversationId: threadId })
		row.trail = (await tx.createConversation({ ownership: { kind: 'task', taskId: anchor } })).id
	}
	return tx.appendEntry(row.trail, {
		kind: TRAIL,
		data: {
			thread: threadId,
			...(entry === undefined ? {} : { entry }),
			at: Date.now(),
			kind,
			...data,
		},
	})
}
const ownerless = { ownership: { kind: /** @type {const} */ ('ownerless') } }
const own = { ownership: { kind: /** @type {const} */ ('conversation') } }
const waiting = (on, phase) => ({
	status: /** @type {const} */ ('waiting'),
	on,
	policy: /** @type {const} */ ('allSettled'),
	checkpoint: { phase },
})

/** Owns an agent's conversation, so stopping the thread stops the agent */
const Anchor = defineTask({
	name: 'arbe.anchor',
	version: 1,
	initial: () => ({ phase: 'own' }),
	phases: { own: (task, rt, ctx) => rt.commit(() => finished(), ctx) },
	abort: (task, rt, ctx) => rt.commit(() => finished('aborted'), ctx),
})

/**
 * Admissions are ordered by Pi task dependencies, independently of how long the answers take. An input takes what its
 * agent hasn't seen, up to the message that asked, in the commit that submits it: until then its position stays,
 * so a failed or stopped admission has nothing to give back. With `turn`, the Deliver of the agent named before it, it
 * starts once that answer has landed and takes it too, with any other agent's answer since; a person's newer message
 * asks on its own.
 */
const Admit = defineTask({
	name: 'arbe.admit',
	version: 1,
	initial: ({ after, turn }) => ({ phase: after || turn ? 'wait' : 'ask' }),
	phases: {
		wait: ({ input: { after, turn } }, rt, ctx) =>
			rt.commit(() => waiting([after?.admit, turn].filter(Boolean), 'ask'), ctx),
		async ask(
			{ id, conversationId: threadId, input: { agent, upTo, steer, turn }, state },
			rt,
			ctx,
		) {
			await reachable(agent, rt.signal)
			const row = await thread(threadId)
			const recipient = recipientOf(row, agent)
			const { note } = recipient
			const since = await messages(threadId, { after: readFrom(recipient) })
			const unpicked = new Set(row.unpicked ?? [])
			const pending = since.filter(
				(entry) =>
					forAgent(entry, recipient) &&
					unseen(recipient, entry.id) &&
					!unpicked.has(entry.id) &&
					(entry.id <= upTo || (turn && byAgent(entry.data))),
			)
			const held = pending.map(({ id }) => id)
			if (!held.length) return rt.commit(() => finished('completed', { held }), ctx)
			await beforeRun?.(threadId, agent, rt.signal)
			const mine = await Promise.all(
				pending.map((entry) => skillCommand(row, entry, agent, rt.signal)),
			)
			const { writers } = await factsOf(threadId)
			const people = (upTo) =>
				[...writers]
					.filter(([author, at]) => at !== null && at <= upTo && keyOf(author) !== AGENT)
					.map(([author]) => author)
			/** One person's words come as typed; once a second has written, each person's come tagged, and the agent hears whose the untagged ones were */
			const plain = people(Math.max(...held)).length < 2
			const before = people(Math.min(...held) - 1)
			const joined =
				!plain && before.length === 1 && `[Every message above without a tag is ${before[0]}'s.]`
			const asked = await questionsAnswered(threadId, mine)
			const key = agentKey(row, agent)
			const say = (entry) => {
				const words = said(entry, plain && person(row, entry), asked)
				const { from, re, author, to } = entry.data
				return reply &&
					entry.conversationId === threadId &&
					from &&
					from !== row.parent &&
					!re &&
					to?.some((stored) => memberKey(row, stored) === key)
					? `${words}\n\n[Your answer here stays here. To reply to ${author}, use \`send\` with \`thread: ${from}\`.]`
					: words
			}
			const told = catchUp ? await catchUp(threadId, mine, agent, say) : mine.map(say).join('\n\n')
			const text = [note, joined, told].filter(Boolean).join('\n\n')
			const images = mine.flatMap((entry) => entry.data.images ?? [])
			const content = images.length ? [...(text ? [{ type: 'text', text }] : []), ...images] : text
			const handle = await rt.conversation(agent, ctx)
			const entry = { kind: DELIVERY, data: { held } }
			const deliver = await deliverOf(threadId, id)
			await rt.commit(async (tx) => {
				// A message withdrawn while this read the thread is no longer unseen: read it again without
				const currentRow = await tx.doc(Thread, threadId)
				const current = recipientOf(currentRow, agent)
				if (held.some((id) => !unseen(current, id)))
					return {
						status: 'running',
						checkpoint: {
							phase: 'ask',
							again: (/** @type {any} */ (state).checkpoint.again ?? 0) + 1,
						},
					}
				const submission = await handle.admit(tx, {
					type: 'input',
					content,
					entry,
					requestId: String(id),
					...(deliver && { notify: { taskId: deliver, key: ANSWERED } }),
					whenBusy: steer ? 'steer' : 'followUp',
				})
				hand(current, held, since)
				if (note && current.note === note) delete current.note
				await trailed(tx, threadId, Math.max(...held), 'started', {
					agent: await nameIn(tx, currentRow, agent),
					held,
					...(deliver && { run: deliver }),
				})
				return finished('completed', { submission, held, ...(note ? { note } : {}) })
			}, ctx)
		},
	},
	abort: (task, rt, ctx) => rt.commit(() => finished('aborted'), ctx),
})

/** A person's `/skill:name` message as the agent reads it, expanded on its runner in its folder as pi does */
async function skillCommand(row, entry, agent, signal) {
	if (!expand || !entry.data.body?.startsWith('/skill:') || !person(row, entry)) return entry
	const { model, cwd } = await harness.snapshot(AgentDoc, agent, context)
	const runner = model.provider.replace(/^runner:/, '')
	const body = await expand(entry.data.body, runner, cwd, signal)
	return { ...entry, data: { ...entry.data, body } }
}

/** The Deliver that tells the thread what admission `admit` brings; it waits on it, so it's still waiting */
async function deliverOf(threadId, admit) {
	const deliver = await firstIn(
		(cursor) =>
			storage.scanTasks(
				{ conversationId: threadId, kind: Deliver.definition.name, status: 'waiting' },
				100,
				cursor,
				context,
			),
		(task) => /** @type {any} */ (task.input).admit === admit,
	)
	return deliver?.id
}

/** The key a Deliver sleeps on until its submission settles */
const ANSWERED = 'answered'

/**
 * A durable wait observes admission faults too; onReport is only diagnostic. While the agent answers, Deliver sleeps
 * until Pi signals the submission settled, so crashes meanwhile don't count against it, however long the answer takes.
 */
const Deliver = defineTask({
	name: 'arbe.deliver',
	version: 1,
	initial: () => ({ phase: 'wait' }),
	phases: {
		wait: ({ input: { admit } }, rt, ctx) => rt.commit(() => waiting([admit], 'tell'), ctx),
		async tell(task, rt, ctx) {
			const {
				conversationId: threadId,
				input: { admit, agent, upTo },
			} = task
			const [result] = /** @type {any[]} */ (await rt.outcomes([admit], ctx))
			const submitted = result.status === 'completed' ? result.result : null
			if (submitted && !submitted.submission) return rt.commit(() => finished(), ctx)
			const submission =
				submitted?.submission && (await harness.submission(submitted.submission, ctx))
			const state = submission && (await submission.status(ctx))
			if (state?.notify && state.status !== 'done' && state.status !== 'unanswered')
				return rt.commit(
					() => ({
						status: 'sleeping',
						signals: [SubmissionSettled.key(ANSWERED)],
						checkpoint: { phase: 'tell' },
					}),
					ctx,
				)
			const settled = submission
				? await submission.wait(ctx)
				: { id: admit, status: 'unanswered', reason: result.error?.detail?.reason ?? result.status }
			const told = await outcome(threadId, agent, settled, submitted?.held ?? [upTo])
			await rt.commit(async (tx) => {
				await tell(tx, task, settled, submitted, told)
				return finished()
			}, ctx)
		},
	},
	/** Pi's abort of the thread withdrew its input if still queued. */
	abort: (task, rt, ctx) =>
		rt.commit(async (tx) => {
			const {
				conversationId: threadId,
				input: { admit, agent, upTo },
			} = task
			const submitted = /** @type {any} */ ((await tx.task(admit)).state.outcome?.result)
			const record = submitted?.submission && (await tx.submissionByRequest(agent, String(admit)))
			if (record && record.entry === undefined && record.reason !== WITHDRAWN)
				await restore(tx, threadId, agent, submitted)
			const held = submitted?.held ?? [upTo]
			if (held.length) await endRun(tx, task, held, 'stopped')
			return finished('aborted')
		}, ctx),
})

// ── State, Pi harness and snapshots ───────────────────────────────────────

const feed = createFeed()
/** Which runners are online or updating, and the name each goes by */
const presence = feed.source(0)
/**
 * The calls under way to runners, which only the runners view shows. Most last a few ms, so a runner's row is reread
 * a moment after its calls change: one still running shows by then, and one already done never flashed
 */
const runnerCalls = feed.sourceMap((_id, call) => call.connection.name, 300)
const runners = createRunners({ changed: () => presence.value++, calls: runnerCalls })
/** How often the house pings each runner; one that misses a ping is offline, so silence ends within two of these */
const RUNNER_PING = 15_000
const bundleLoading = runnerBundle(root)
const updaterLoading = readFile(new URL('../runner/runner-updater.js', import.meta.url))
const version = feed.source({ client: '', stale: false })
const versionLoading = watchVersion(version)
/** What the server view, Settings', shows that no commit carries */
const serverSources = [version]

const models = createModels()
/** Tokens past which a module compacts each agent early; Pi reads it from the start, before the modules load */
// oxlint-disable-next-line prefer-const -- settings reads this before modules load
let compactAt
const registry = createRegistry()
// The coding tools, whose bash tells a command who runs it, whatever the model: cli.js posts as that agent
registry.install(
	defineExtension({
		name: 'coding-tools',
		tools: [
			createReadTool(),
			createWriteTool(),
			createEditTool(),
			anyRunner(
				createBashTool({
					prepare: async (execution, api, context) => {
						const { model, thinkingLevel } = await api.agent(context)
						Object.assign(execution.env, {
							PI_SESSION_ID: String(api.conversationId),
							...(model && { PI_MODEL: model.modelId.replace(/^[^/]+\//, '') }),
							...(thinkingLevel &&
								thinkingLevel !== 'off' && { PI_REASONING_LEVEL: thinkingLevel }),
						})
					},
				}),
			),
			defineTool({
				name: 'runners',
				description:
					"List the house's runners, the machines agents work and run commands on: name, machine, online, folder, and the models each online one offers, to `send` to as provider/model@runner.",
				parameters: obj({}),
				replay: 'safe',
				execute: async (_args, api, { abortSignal }) => {
					const own = api.env?.id.replace(/^runner:/, '')
					const all = await known()
					const lines = await Promise.all(
						Object.entries(all).map(
							async ([name, runner]) =>
								[
									name,
									`machine ${runner.host || '?'}`,
									runners.isOnline(name) ? 'online' : 'offline',
									`folder ${runner.dir}`,
									runner.readOnly && 'read-only',
									name === own && '(yours)',
									await limitsLine?.(name, abortSignal),
								]
									.filter(Boolean)
									.join(', ') + (runners.isOnline(name) ? modelLines(runner) : ''),
						),
					)
					return { output: [{ type: 'text', text: lines.join('\n') }] }
				},
			}),
		],
	}),
)
/** A runner's models by provider, one line each, its default marked */
function modelLines(runner) {
	const byProvider = Map.groupBy(offered(runner), (ref) => ref.slice(0, ref.indexOf('/')))
	return [...byProvider]
		.map(
			([provider, refs]) =>
				`\n  ${provider}: ${refs.map((ref) => ref.slice(provider.length + 1) + (ref === runner.model ? ' (default)' : '')).join(', ')}`,
		)
		.join('')
}
// Scripts that call the other tools, so a run of calls costs the model one turn
const codemode = createCodemodeExtension({
	sandbox: new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 }),
})
registry.install({ ...codemode, sections: [section('codemode', scriptTools)] })
/**
 * The tools scripts can call, each once: the model already reads the declaration of every tool it's offered, so those
 * are only named, with what a script gets back when that isn't a string. Tools only scripts can call are declared
 * whole, as far as about 3,000 tokens go; deferred and internal ones are left to `searchTools()`.
 * @param {import('@earendil-works/pi-durable').PromptInput} input
 */
function scriptTools({ agent }) {
	const offered = new Set(agent.tools.map((tool) => tool.name))
	const callable = agent.callable.filter(
		(tool) => !tool.name.startsWith('pi.codemode.') && !tool.deferred,
	)
	/** @param {any} tool */
	const declared = (tool) => ({
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters,
		outputSchema: tool.structuredOutputSchema ?? { type: 'string' },
	})
	const named = (tool) => {
		const id = toCodemodeIdentifier(tool.name)
		return id === tool.name ? `\`${id}\`` : `\`${id}\` (\`${tool.name}\`)`
	}
	const own = callable.filter((tool) => offered.has(tool.name))
	const returns = own.flatMap((tool) => {
		const schema = /** @type {any} */ (tool.structuredOutputSchema)
		if (!schema) return []
		const type = renderToolOutputType(schema)
		const fields = Object.keys(schema.properties ?? {}).map(
			(field) => `${field}${schema.required?.includes(field) ? '' : '?'}`,
		)
		const brief = !type.includes('\n')
			? type
			: fields.length
				? `{ ${fields.join(', ')} }`
				: `see describeTool(${JSON.stringify(tool.name)})`
		return [`- ${named(tool)}: \`${brief}\``]
	})
	let room = 3000 * 4
	const only = callable
		.filter((tool) => !offered.has(tool.name))
		.map((tool) => ({
			tool,
			text: `### ${named(tool)}\n${renderToolSample(declared(tool)).trim()}`,
		}))
		.sort((a, b) => a.text.length - b.text.length)
		.filter(({ text }) => (room -= text.length) >= 0)
		.map(({ text }) => text)
	const unlisted =
		agent.callable.filter((tool) => !tool.name.startsWith('pi.codemode.')).length >
		own.length + only.length
	if (!own.length && !only.length) return undefined
	return [
		own.length &&
			`Scripts call your tools as \`await tools.<name>(args)\`, with the arguments you'd give them: ${own.map(named).join(', ')}. Each resolves to a string${returns.length ? ', except:' : '.'}`,
		returns.join('\n'),
		only.length && `Scripts can also call these, which you can't:\n\n${only.join('\n\n')}`,
		unlisted && 'Find the rest with `searchTools()`.',
	]
		.filter(Boolean)
		.join('\n\n')
}
registry.install(defineExtension({ name: 'arbe', tasks: [Anchor, Admit, Deliver] }))
/** `bash` with an optional `runner`: the command runs there, in its folder; the conversation stays where it is */
function anyRunner(bash) {
	const { command, timeout } = bash.parameters.properties
	return defineTool({
		...bash,
		description: `${bash.description} Give \`runner\` to run it on another runner, in its folder (\`runners\` lists them).`,
		parameters: obj(
			{
				command: str(command),
				timeout: opt(num(timeout)),
				runner: opt(str({ description: 'Another runner to run it on; yours by default' })),
			},
			{ open: true },
		),
		async execute(args, api, context) {
			const own = api.env?.id.replace(/^runner:/, '')
			const name = /** @type {any} */ (args).runner
			if (!name || name === own) return bash.execute(args, api, context)
			const all = await known()
			if (!all[name]) throw new Error(`No runner named ${name}; \`runners\` lists them`)
			if (!runners.isOnline(name)) throw new Error(`${name} is offline`)
			const env = remoteEnv(runners, name, all[name].dir)
			return bash.execute(args, Object.create(api, { env: { value: env } }), context)
		},
	})
}
/**
 * Pi's settings, worked out again only when a runner's models or compactAt change (`provide`): Pi asks for them on
 * every document it reads, and going through every model for compactingAt each time was most of what a list cost
 */
let harnessed
const harnessSettings = () =>
	(harnessed ??= {
		afterFailedRun: /** @type {const} */ ('continue'),
		/** RESTART_LIMIT=n: how many crashes in a row end a task; Pi's own limit unless set */
		...(Number(process.env.RESTART_LIMIT) >= 1 && {
			restartLimit: Number(process.env.RESTART_LIMIT),
		}),
		...(compactAt && { compaction: compactingAt(compactAt) }),
	})
const provide = (name, runnerModels) => {
	models.setProvider(runnerProvider(runners, name, runnerModels))
	harnessed = undefined
}

const [bundle, updater, storage] = await Promise.all([
	bundleLoading,
	updaterLoading,
	openImageStorage(file),
])
const harness = await Harness.open(
	storage,
	{
		models,
		registry,
		env: async ({ conversationId, cwd, read }) => {
			const runner = (
				await read.snapshot(AgentDoc, conversationId, context)
			)?.model?.provider?.replace(/^runner:/, '')
			return runner ? remoteEnv(runners, runner, cwd) : undefined
		},
		/** A failed run doesn't strand the messages queued behind it: the next run takes them */
		settings: () => harnessSettings(),
		onReport: (report) => {
			console.error(`pi-durable: ${report.kind}:`, report.error)
			if (report.kind === 'task_faulted') faulted(report).catch((error) => console.error(error))
		},
	},
	context,
)
/** The house as SQL tables, told of every commit from the moment Pi opens: tasks it resumes commit at once */
const sqlTables = createSqlTables(file, harness)
harness.closed.then(
	(end) =>
		end.kind === 'failed' &&
		(console.error('pi-durable: storage failed, exiting:', end.error), process.exit(1)),
)
/**
 * A stop closes the harness, so the tasks it cuts off wait to resume, and Pi doesn't count them as crashed. Closing
 * waits for running task code to return, so one that ignores its abort signal could wait forever: a deadline forces
 * the exit anyway, and a second signal, while that first close is still working, skips straight to it.
 */
let stopping
const CLOSE_DEADLINE = 5_000
/** What a runner coming or going set off in the modules, which a stop lets finish before the store closes */
const heard = new Set()
/**
 * The feeds and what the runners set off stop reading first, then Pi closes, then the SQL tables are told of every commit
 * it published, so the next start keeps them
 */
const close = async () => {
	await Promise.all([feed.stop(), Promise.allSettled(heard)])
	await sqlTables.stop(() => harness.close(context))
}
for (const signal of ['SIGINT', 'SIGTERM']) {
	process.off(signal, startupStop)
	process.on(signal, () => {
		console.error(`stopped by ${signal}`)
		if (stopping) return process.exit(0)
		stopping = Promise.race([
			close(),
			new Promise((resolve) => setTimeout(resolve, CLOSE_DEADLINE)).then(() =>
				console.error(`the harness didn't close within ${CLOSE_DEADLINE}ms; exiting anyway`),
			),
		]).finally(() => process.exit(0))
	})
}

/**
 * Each read thread's newest RECENT entries, then each it commits, so a list's status and open question read no entries;
 * `whole` while they are all it has
 */
const RECENT = 50
const tails = new Map()
/** Publish before loading: commits can append while the read is pending. Failed reads may be tried again. */
async function loadEntries(cache, key, load) {
	let value = cache.get(key)
	if (!value) {
		value = { entries: [], ready: undefined }
		cache.set(key, value)
		const loading = value
		value.ready = load(value)
		value.ready.catch(() => cache.get(key) === loading && cache.delete(key))
	}
	await value.ready
	return value
}
const recent = (id) =>
	loadEntries(tails, id, async (tail) => {
		tail.whole = false
		tail.older = new Map()
		const handle = await harness.conversation(id, context)
		const page = handle
			? await handle.entries({ order: 'descending' }, RECENT, undefined, context)
			: { items: [], next: undefined }
		// Entries committed while it read came in already; each goes in once, in order
		const have = new Set(tail.entries.map((entry) => entry.id))
		tail.entries = [...page.items.filter((entry) => !have.has(entry.id)).reverse(), ...tail.entries]
			.sort((a, b) => a.id - b.id)
			.slice(-RECENT)
		tail.whole = !page.next && tail.entries.length < RECENT
	})
const heardEntry = (entry) => {
	const tail = tails.get(entry.conversationId)
	if (!tail) return
	tail.entries.push(entry)
	if (tail.entries.length > RECENT) {
		// What leaves the newest goes on to the older ones kept of its kind
		for (const gone of tail.entries.splice(0, tail.entries.length - RECENT))
			tail.older.get(gone.kind)?.entries.push(gone)
		tail.whole = false
	}
}
/**
 * A thread's entries of `kind` before its newest, oldest first, read once when a look finds nothing among the newest:
 * they never change, and those that leave the newest join them
 */
async function older(id, kind) {
	const tail = await recent(id)
	const kept = await loadEntries(tail.older, kind, async (kept) => {
		const before = tail.entries[0]?.id
		const handle = await harness.conversation(id, context)
		const maxEntryId = /** @type {import("@earendil-works/pi-durable").EntryId} */ (before - 1)
		const found =
			handle && before !== undefined
				? await collect((cursor) =>
						handle.entries({ order: 'ascending', maxEntryId }, 500, cursor, context),
					)
				: []
		kept.entries = [...found.filter((entry) => entry.kind === kind), ...kept.entries]
	})
	return kept.entries
}
/** Each read conversation's record, as its commits change it */
const records = new Map()
async function conversationRecord(id) {
	if (!records.has(id)) records.set(id, await storage.conversation(id, context))
	return records.get(id)
}
harness.observeCommits({
	advance: ({ changes }) => {
		for (const change of changes) {
			if (change.type === 'entry') heardEntry(change.value)
			if (change.type === 'conversation' && !change.value.owner)
				records.set(change.value.id, change.value)
		}
	},
	end: () => {},
})

function setOffers(runner, offered) {
	Object.assign(runner, {
		offers: offered.offers ?? [],
		levels: offered.levels ?? {},
		metered: offered.metered ?? [],
		free: offered.free ?? [],
		shared: offered.shared ?? [],
		...(typeof offered.hasModelLogin === 'boolean' && { hasModelLogin: offered.hasModelLogin }),
	})
}
/** What each runner said when it last connected; a runner whose key is gone stays here, so its agents can wait for its name */
const known = async () => (await harness.snapshot(Runners, context)) ?? {}
const keys = async () => (await harness.snapshot(Keys, context)) ?? {}
const thread = (id) => harness.snapshot(Thread, id, context)
/** Each commit's work for once it's stored, best-effort: a commit that throws runs none of it */
const afterCommits = new WeakMap()
const commit = async (fn) => {
	const after = []
	const result = await harness.commit(async (tx) => {
		after.length = 0
		afterCommits.set(tx, after)
		return fn(tx)
	}, context)
	for (const run of after) run()
	return result
}
/** Runs `run` once the commit `tx` belongs to is stored; outside the server's own commits, never */
const afterCommit = (tx, run) => afterCommits.get(tx)?.push(run)
const conversation = async (id) => {
	const found = (await thread(id)) && (await harness.conversation(id, context))
	if (!found) throw Object.assign(new Error('Thread not found'), { status: 404 })
	return found
}

/** Every conversation, newest first: threads, and the agents' they own (`owner`) */
const conversations = () =>
	collect((cursor) => commit((tx) => tx.scanConversations({ order: 'descending' }, 500, cursor)))

/** Every thread, newest first */
const threadIds = () => [...placed.keys()].sort((a, b) => b - a)

// ── Small helpers ─────────────────────────────────────────────────────────

/** Who sent each request, settled before it's handled */
const senders = new WeakMap()
const user = (req) => senders.get(req)

/** The address this request reached the server at, as a runner on another machine dials it */
const origin = (req) =>
	`${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${String(req.headers.host).replace(/[^\w.:[\]-]/g, '')}`
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const say = (label, text) => console.log(`  ${label.padEnd(8)} ${text}`)
const tilde = (dir) => (dir?.startsWith(os.homedir()) ? `~${dir.slice(os.homedir().length)}` : dir)
/** A folder as its runner's owner writes it, `~` for their home there */
const onRunner = (runner, dir) =>
	runner.home && (dir === runner.home || dir.startsWith(`${runner.home}/`))
		? `~${dir.slice(runner.home.length)}`
		: dir
const loopback = (address) =>
	/^(127\.|::ffff:127\.)/.test(address) || ['::1', '[::1]', 'localhost'].includes(address)

// ── Addressing: whom a message asks ───────────────────────────────────────

/** `prefer`, a provider in use, takes a model id that several providers on the runner offer */
async function address(to, signal, useDefaultThinking = true, prefer = undefined) {
	if (typeof to === 'string') to = agentTo(to)
	// A bot by its home, as a pick made before a rename holds it, else by name; what `to` leaves out, it runs as now
	const bot =
		to?.home !== undefined
			? await botAt?.(to.home)
			: typeof to?.name === 'string' && (await botAgent?.(to.name))
	if ((to?.home !== undefined || to?.name !== undefined) && !bot)
		throw new Error(
			`${to.name ?? to.home} is no bot: only bots have names, and a thread's agent has none`,
		)
	if (bot) to = { ...bot, ...to }
	const name = field(to?.runner, 'to.runner')
	if (!(await keys())[name])
		throw new Error(`No runner named ${name}${await nearest(to.model || name)}`)
	const runner = (await known())[name]
	if (!runner) throw new Error(`${name} hasn't connected yet`)
	/** @type {Partial<To>} */
	const clean = {
		runner: name,
		...(await modelOn(
			name,
			runner,
			typeof to.model === 'string' ? to.model.trim() : '',
			signal,
			useDefaultThinking,
			prefer,
		)),
	}
	for (const key of ['thinking', 'dir'])
		if (typeof to[key] === 'string' && to[key].trim()) clean[key] = to[key].trim()
	if (clean.thinking) clean.thinking = await clamped(clean, clean.thinking)
	if (bot) Object.assign(clean, { name: bot.name, home: bot.home })
	const cwd = folder(runner, clean)
	// A folder someone names is checked on the spot; one an agent already works in is checked when it runs
	if (clean.dir && runners.isOnline(name)) {
		const found = await remoteEnv(runners, name, runner.dir).exists(cwd, {
			...context,
			abortSignal: signal,
		})
		if (found.ok && !found.value)
			throw new Error(
				`${clean.name ? `${clean.name}'s folder` : 'The folder'} ${onRunner(runner, cwd)} doesn't exist on ${name}`,
			)
	}
	return clean
}
/** The models a runner offers: its default, then those pi scopes */
const offered = (runner) => [...new Set([runner.model, ...(runner.offers ?? [])].filter(Boolean))]
/** The online runners' models most like `asked`, for an address that names none of them; a runner that offers
 * none is asked what it's logged in for */
async function nearest(asked) {
	const online = Object.entries(await known()).filter(([name]) => runners.isOnline(name))
	const lists = await Promise.all(
		online.map(async ([name, runner]) => {
			const refs = offered(runner).length
				? offered(runner)
				: ((
						await runners
							.call(name, { op: 'available' }, { signal: AbortSignal.timeout(2000) })
							.catch(() => null)
					)?.available ?? [])
			return refs.map((ref) => `${ref}@${name}`)
		}),
	)
	const refs = lists.flat()
	const near = closest(asked, refs)
	return near.length
		? `. Closest models: ${near.join(', ')}`
		: refs.length
			? `. Models: ${refs.slice(0, 5).join(', ')}`
			: ''
}
/** A level the model can use, as pi clamps one, so a level it can't use is never saved or shown; as asked for a model the server hasn't resolved */
const clamped = async (to, level) => {
	const model = to.model && (await known())[to.runner]?.models?.[to.model]
	return model && level ? clampThinkingLevel(model, level) : level
}
const addresses = (to, threadId) =>
	Promise.all((to === null ? [] : [to].flat()).map((to) => whom(threadId, to)))
/**
 * `12` is thread 12's agent and `12/ada` a bot there; a runner named only digits is `@12`. A model id several
 * providers offer is `prefer`'s, the asking agent's provider, else the provider of the agent it switches.
 */
async function whom(threadId, to, signal, prefer = undefined) {
	const [, at, rest] = (typeof to === 'string' && to.match(/^(\d+)(?:\/(.+))?$/)) || []
	if (at && Number(at) !== threadId) throw new Error(`${to} is in thread ${at}, not ${threadId}`)
	const text = at ? (rest ?? AGENT) : to
	const agents = threadId !== undefined ? (await thread(threadId))?.agents : undefined
	// A bot asked by name runs as the bot is now, so changing its runner or model reaches the threads it's already in
	const bot = typeof text === 'string' && !/[@=]/.test(text) && (await botAgent?.(text))
	if (bot) return address(bot, signal)
	if (typeof text === 'string' && agents?.[text]) return agentOf(agents[text].conversation, text)
	// A forgotten bot's agent stays where it was, under the name it had
	const labels = typeof text === 'string' && agents ? ((await botLabels?.()) ?? {}) : {}
	const kept = Object.keys(agents ?? {}).find((key) => labels[key] === text)
	if (kept) return agentOf(agents[kept].conversation, kept)
	if (text === AGENT) throw new Error(`Thread ${threadId} has no agent yet`)
	const asked = typeof text === 'string' ? agentTo(text) : text
	const key = asked?.name === undefined ? AGENT : (await botAgent?.(asked.name))?.home
	const agent = key && agents?.[key] ? await agentOf(agents[key].conversation, key) : null
	const resolved = await address(
		asked,
		signal,
		!agent?.thinking,
		prefer ?? agent?.model?.split('/')[0],
	)
	if (!agent) return resolved
	// The agent is there already, so this switches it from this message on. What the ask leaves out stays as it was:
	// its thinking, as a runner alone resolves to pi's default thinking there, which no one asked for, and on the same
	// runner its folder.
	const { thinking, dir, ...model } = resolved
	const level = await clamped(
		resolved,
		asked?.thinking || (asked?.model && thinking) || agent.thinking || thinking,
	)
	const into = dir ?? (resolved.runner === agent.runner ? agent.dir : undefined)
	return { ...model, ...(level ? { thinking: level } : {}), ...(into ? { dir: into } : {}) }
}

/** What `pi --model asked` makes of it on the runner, kept with its models */
async function modelOn(name, runner, asked, signal, useDefaultThinking, prefer) {
	// A model by its own name, as an agent is written, is `prefer`'s if it has run that, else the one model of that
	// id it has run; with `prefer` an online runner says whether another provider offers it too
	const ids = Object.keys(runner.models ?? {}).filter((ref) => ref.split('/').pop() === asked)
	const only = ids.length === 1 ? runner.models[ids[0]] : undefined
	const had =
		runner.models?.[asked] ??
		(prefer && runner.models?.[`${prefer}/${asked}`]) ??
		(prefer && runners.isOnline(name) ? undefined : only)
	if (had && (!useDefaultThinking || !runners.isOnline(name)))
		return { model: `${had.provider}/${had.id}` }
	if (!runners.isOnline(name)) throw new Error(`${name} is offline; name a model it has run`)
	const { model, thinking, defaultThinking } = await runners.call(
		name,
		{ op: 'resolve', model: asked, ...(prefer && { prefer }) },
		{ signal },
	)
	const ref = `${model.provider}/${model.id}`
	if (!runner.models?.[ref]) {
		await commit(async (tx) => {
			;(await tx.doc(Runners))[name].models[ref] = model
		})
		provide(name, (await known())[name].models)
	}
	const level = thinking ?? (useDefaultThinking ? defaultThinking : undefined)
	return { model: ref, ...(level ? { thinking: level } : {}) }
}

/** `dir` is relative to the runner's first folder, or any path on its machine, `~` included: the folders it offers are only shortcuts */
const folder = (runner, to) => {
	const dir = to.dir || '.'
	const home = dir === '~' || dir.startsWith('~/') ? runner.home : undefined
	return path.resolve(runner.dir, home ? path.join(home, dir.slice(1)) : dir)
}

/** `key`, its key in the thread, and `all`, the runners as known, when the caller has them, save looking them up */
async function agentOf(id, key, tx, all) {
	const agent = tx ? await tx.doc(AgentDoc, id) : await harness.snapshot(AgentDoc, id, context)
	const runner = agent?.model?.provider?.match(/^runner:(.+)$/)?.[1]
	if (!runner) return null
	const runners = tx ? await tx.doc(Runners) : (all ?? (await known()))
	const settings = {
		runner,
		model: agent.model.modelId,
		thinking: agent.thinkingLevel,
		folder: agent.cwd,
	}
	return placedTo(settings, runners, await whoIs(key ?? (await home(id))?.key, undefined, tx))
}
/** An agent as the page shows it, from its `settings` as `arbe_agents` has them: its folder relative to its runner's
 * first, among the `runners` as known, and `who` it is, a bot's `name` and `home`, as `whoIs` tells */
function placedTo({ runner, model, thinking, folder }, runners, who) {
	const rel = runners[runner] && folder ? path.relative(runners[runner].dir, folder) : ''
	const dir = rel.startsWith('..') ? folder : rel
	return {
		runner,
		model,
		...(thinking ? { thinking } : {}),
		...(dir ? { dir } : {}),
		...who,
	}
}
/** Who the agent under `key` in a thread is: nothing for the thread's own, a bot's `name` and `home`, or a bot's name
 * that was its key before bots had ids; `forgotten` unless that bot is one now. `names`, `{live, all}`, the bots' names
 * by home, those now and every one, saves reading them for each */
async function whoIs(key, names = undefined, tx = undefined) {
	if (!key || key === AGENT) return {}
	if (!/^\d+$/.test(key)) return { name: key, forgotten: true }
	const { live = {}, all = {} } = names ?? {
		live: await homesOf?.(tx),
		all: await botLabels?.(tx),
	}
	return {
		name: all[key] ?? `bot ${key}`,
		home: Number(key),
		...(live[key] === undefined && { forgotten: true }),
	}
}

/** Whom asking an agent asks: a bot as it is now, which may be another runner or model than its agent here; else the agent */
const askable = async (key, conversation) =>
	(key !== AGENT && (await botAt?.(key))) || agentOf(conversation, key)

/** A thread's members as asking them asks them: bots as they are now, by their homes; no visitors */
const agentsHere = async (threadId) =>
	(
		await Promise.all(
			Object.entries((await thread(threadId)).agents)
				.filter(([, agent]) => !agent.visiting)
				.map(([key, agent]) => askable(key, agent.conversation)),
		)
	).filter(Boolean)

// ── Live work and statuses ────────────────────────────────────────────────

/** Until the agent's runner is online; moving it while it waits stops the wait and asks it again (`moveAgent`) */
async function reachable(agent, signal) {
	const { model } = await harness.snapshot(AgentDoc, agent, context)
	await runners.online(model?.provider?.replace(/^runner:/, ''), signal)
}

/** One status for an agent, a thread, a runner or a bot: `working`, `offline` while its runner is, or `idle` */
const STATUSES = ['idle', 'offline', 'working']
const busiest = (statuses) =>
	STATUSES[Math.max(0, ...statuses.map((status) => STATUSES.indexOf(status)))]
/**
 * Whatever works right now, from Pi's live tasks: each agent answering, once for every list
 * @returns {Promise<{ thread: number, conversation?: number, runner?: string, row?: string, status: string, since?: number }[]>}
 */
async function work(threads = undefined) {
	const tasks = (await harness.inspect(context)).tasks
	return Promise.all(
		tasks
			.filter(
				({ record }) => isWork(record.kind) && (!threads || threads.has(record.conversationId)),
			)
			.map(async ({ record }) => {
				const task = /** @type {any} */ (record)
				// A module's own work in a thread, like the director's pick, keeps it working and its Stop in reach
				if (!runsOnRunner(task.kind))
					return { thread: task.conversationId, status: 'working', since: record.startedAt }
				const to = await agentOf(task.input.agent)
				const on = to?.runner
				return {
					thread: task.conversationId,
					conversation: task.input.agent,
					row: to && (to.name ?? `${to.model}@${to.runner}`),
					runner: on,
					since: record.startedAt,
					status: on && runners.isOnline(on) ? 'working' : 'offline',
				}
			}),
	)
}
/** An agent answering: work on a runner */
const runsOnRunner = (kind) => kind === Deliver.definition.name
/** What counts as a thread working: work on a runner, or a module's own */
const isWork = (kind) => runsOnRunner(kind) || moduleWork.includes(kind)

/** Whether a thread has work: an agent answering or waiting for its runner, a module's own, like a pick */
const busy = async (threadId) => (await work()).some((job) => job.thread === threadId)

/** @returns {Promise<Agent[]>} */
async function agentsIn(row, busy, all, facts, names) {
	return Promise.all(
		Object.entries(row.agents).map(async ([key, { conversation, visiting }]) => {
			const settings = facts.agents.get(conversation)
			const to = settings?.runner ? placedTo(settings, all, await whoIs(key, names)) : null
			const status = busiest(
				busy.filter((job) => job.conversation === conversation).map((job) => job.status),
			)
			const contextWindow = to && models.getModel(`runner:${to.runner}`, to.model)?.contextWindow
			return {
				name: to ? writtenTo(to) : ((await whoIs(key, names)).name ?? key),
				conversation,
				to,
				status,
				...(contextWindow && { contextWindow }),
				...(visiting && { visiting }),
			}
		}),
	)
}

// ── Thread writes: entries, delivery, outcomes ────────────────────────────

/** @returns {Promise<import("@earendil-works/pi-durable").TypedEntry<any>[]>} */
async function entries(id) {
	const handle = await harness.conversation(id, context)
	return handle
		? collect((cursor) => handle.entries({ order: 'ascending' }, 500, cursor, context))
		: []
}
/** A thread's messages with their picks, oldest first: every one, or a window read back from its end, as `newest` takes it */
const messages = async (id, window) => newest(await conversation(id), window)
/**
 * A thread's messages among its entries, each with the director's pick for it, once there is one; a withdrawn one keeps
 * its place, so positions hold, but only its author and `withdrawn`
 */
function routed(entries, routes = new Map()) {
	for (const entry of entries) noteRoute(entry, routes)
	return entries.filter((entry) => entry.kind === KIND).map((entry) => withRoute(entry, routes))
}
/** Keeps a pick or withdrawal in `routes`, by the message it's for; any other entry it leaves */
const noteRoute = (entry, routes) => {
	if (entry.kind === ROUTE || entry.kind === WITHDRAWAL)
		routes.set(entry.data.message, {
			...routes.get(entry.data.message),
			...(entry.kind === ROUTE ? entry.data : { withdrawn: true }),
		})
}
const withRoute = (entry, routes) => {
	const route = routes.get(entry.id)
	if (!route) return entry
	if (route.withdrawn)
		return {
			...entry,
			data: {
				author: entry.data.author,
				createdAt: entry.data.createdAt,
				body: '',
				withdrawn: true,
			},
		}
	const { to, picked, pickedNobody } = route
	return {
		...entry,
		data: {
			...entry.data,
			...(to.length ? { to } : {}),
			...(picked ? { picked } : {}),
			...(pickedNobody ? { pickedNobody } : {}),
		},
	}
}
/** The newest matching message, stopping as soon as it is found rather than loading a thread; inside a commit, before its writes, with its `tx` */
async function latestMessage(id, matches, kind = KIND, tx = undefined) {
	const found = (entry) => entry.kind === kind && matches(entry) && entry
	if (!tx) return back(id, kind, found)
	return firstIn(
		(cursor) => tx.scanEntries({ conversationId: id, order: 'descending' }, 50, cursor),
		found,
	)
}
/** The first of `look`'s answers for a thread's entries, newest first: its newest kept in memory, any kind, then its
 * older ones of `kind`, read once */
async function back(id, kind, look) {
	const tail = await recent(id)
	for (let at = tail.entries.length - 1; at >= 0; at--) {
		const found = look(tail.entries[at])
		if (found) return found
	}
	if (!tail.entries.length) await conversation(id)
	if (tail.whole) return undefined
	const kept = await older(id, kind)
	for (let at = kept.length - 1; at >= 0; at--) {
		const found = look(kept[at])
		if (found) return found
	}
}
/** Whom the thread's newest message that asked anyone asked, read back from its end until it's found */
async function lastAsked(id) {
	const [asked] = await newest(await conversation(id), { last: 1, matches: ({ data }) => data.to })
	const names = asked?.data.to ?? []
	const row = await thread(id)
	return Promise.all(
		names.map(async (name) => {
			const key = memberKey(row, name)
			if (row.agents[key]) return askable(key, row.agents[key].conversation)
			return /^\d+$/.test(name) ? botAt?.(name) : whom(id, name)
		}),
	)
}

/**
 * An agent's own answer, which it never reads back: its turn's last words, or what it posted to its asker
 * @param {{ data: any }} entry
 * @param {Recipient} recipient
 */
const ownAnswer = ({ data: message }, recipient) =>
	writtenBy(message) === recipient.conversation &&
	!message.from &&
	Boolean(
		message.answer || message.error || message.re || message.waitingOnPerson || message.withdraws,
	)

/**
 * Writes a message, inside the caller's commit, and gives each agent it asks a Deliver task with all it hasn't seen.
 * @param {Message} message
 */
async function send(tx, threadId, message, options = {}) {
	/** An agent writes from another thread, or as a bot in its own room (`member`) */
	if (!options.opener && (message.from || options.member)) {
		const row = await tx.doc(Thread, message.from ?? threadId)
		if (!(message.conversation && recipientOf(row, message.conversation)))
			throw new Error('Only an agent can send messages from another thread')
	}
	if (options.member || options.opener) message = { ...message, posted: true }
	const entry = await append(tx, threadId, message, options)
	/** A bot that opens a thread joins it after its first message, which it has said and so never reads back */
	if (options.opener) {
		const row = await tx.doc(Thread, threadId)
		const key = keyed(options.opener)
		row.agents[key] = await newAgent(tx, threadId, { after: entry.entry })
		await setUp(tx, row.agents[key].conversation, threadId, options.opener)
	}
	return entry
}

/**
 * Already-authorized answers return to their askers; new requests enter through send. `direct` leaves whom it asks to
 * the director, which picks after this commit; `pick` is the task that does.
 */
async function append(
	tx,
	threadId,
	{ to = undefined, ...message },
	{ steer = false, direct = false, unlessMentionsOnly = false, fired = undefined } = {},
) {
	const row = await tx.doc(Thread, threadId)
	// A solo thread's message, decided outside this commit, asks no one if the thread went mentions-only meanwhile
	if (unlessMentionsOnly && row.mentionsOnly)
		[to, message] = [undefined, { ...message, picked: MENTIONS_ONLY }]
	const names = (to ?? []).map(storedTo)
	const data = { createdAt: now(), ...message, ...(to ? { to: names } : {}) }
	/** Those it asks have something to read: this message, unless it's their own answer, or what they had before */
	const behind = {}
	for (const key of names.map(keyOf))
		if (row.agents[key])
			behind[key] =
				!ownAnswer({ data }, row.agents[key]) || (await waits(tx, threadId, row.agents[key]))
	row.picks ??= {}
	row.unpicked ??= []
	/** The author's own earlier messages a pick still pending covered, which their new message's pick covers now */
	let covers = []
	if (fresh({ kind: KIND, data })) {
		// The author's next message takes over their pick still pending if it makes a pick of its own, or asks someone
		// who then reads the older one; one that asks no one leaves it be
		if (row.picks[message.author] && (direct || names.length)) {
			covers = (await supersede?.(tx, threadId, row.picks[message.author])) ?? []
			delete row.picks[message.author]
			if (!direct) row.unpicked = row.unpicked.filter((id) => !covers.includes(id))
		}
		// Having sent, they're no longer typing: once this commit is stored, picks held for them go on
		sent?.(tx, threadId, message.author)
	}
	const entry = await tx.appendEntry(threadId, { kind: KIND, data })
	for (const hook of posted) await hook(tx, threadId, entry)
	await ask(tx, row, threadId, entry.id, to ?? [], { steer, behind })
	const pick =
		direct && directing
			? await directing(tx, threadId, entry.id, {
					steer,
					author: message.author,
					covers,
				})
			: undefined
	if (pick) {
		row.picks[message.author] = pick
		row.unpicked = [...new Set([...row.unpicked, ...covers, entry.id])]
	}
	if (message.scheduledTask)
		await trailed(tx, threadId, entry.id, 'fired', { task: message.scheduledTask, ...fired })
	// An answer is its run's last step, `answered` or `failed`, unless it asks someone in turn
	const answer = message.answer || message.error
	if (!answer || names.length)
		await trailed(tx, threadId, entry.id, 'posted', {
			author: message.author,
			to: (to ?? []).map(writtenTo),
			...(pick ? { direct: true } : {}),
			...(message.picked ? { picked: message.picked } : {}),
		})
	if (!answer && !pick && !names.length) await trailed(tx, threadId, entry.id, 'nobody')
	return { entry: entry.id, to: (to ?? []).map(writtenTo), ...(pick ? { pick } : {}) }
}

/** Each agent `to` names gets a Deliver task for all it hasn't seen up to `upTo`; with `turns`, one after another */
async function ask(tx, row, threadId, upTo, to, { steer, behind }) {
	let turn
	for (const one of to) {
		const key = keyed(one)
		if (!row.agents[key]) {
			row.agents[key] = await newAgent(tx, threadId, { after: 0 })
			await setUp(tx, row.agents[key].conversation, threadId, one)
		} else {
			await reconfigure(tx, row.agents[key], one, threadId)
			if (!behind[key]) continue
		}
		const recipient = row.agents[key]
		const { conversation: agent, admission: after } = recipient
		const admit = await tx.createTask(
			Admit,
			{ agent, upTo, steer, ...(after ? { after } : {}), ...(turn ? { turn } : {}) },
			{ ...own, conversationId: threadId },
		)
		const deliver = await tx.createTask(
			Deliver,
			{ admit, agent, upTo },
			{ ...own, conversationId: threadId },
		)
		recipient.admission = { admit, deliver }
		if (turns) turn = deliver
	}
}

/**
 * The director's pick for a saved message, inside its commit: the record that shows it on the message, then each
 * agent it picked gets the message as if it had asked them.
 */
async function route(
	tx,
	threadId,
	messageId,
	{ to, picked, pickedNobody, chose },
	{ steer = false, pick, covers = [] } = {},
) {
	const { data } = await tx.entry(messageId)
	const row = await tx.doc(Thread, threadId)
	row.picks ??= {}
	const over = row.picks[data.author] !== pick
	// The author's newer message took over: this one asks no one, and whatever took over reads it; or all it picked
	// for was withdrawn since
	const gone = ![messageId, ...covers].some((id) => row.unpicked?.includes(id))
	if (over || gone) [to, picked, pickedNobody] = [[], undefined, false]
	if (!over) {
		delete row.picks[data.author]
		// Its messages are free to be read now, whoever it asks
		row.unpicked = (row.unpicked ?? []).filter((id) => id !== messageId && !covers.includes(id))
		// Went mentions-only while the chooser ran: it starts no reply
		if (row.mentionsOnly && to.length) [to, picked] = [[], MENTIONS_ONLY]
	}
	const behind = {}
	for (const key of to.map(keyed))
		if (row.agents[key]) behind[key] = await waits(tx, threadId, row.agents[key])
	await tx.appendEntry(threadId, {
		kind: ROUTE,
		data: {
			message: messageId,
			to: to.map(storedTo),
			...(picked ? { picked } : {}),
			...(pickedNobody ? { pickedNobody } : {}),
		},
	})
	await ask(tx, row, threadId, messageId, to, { steer, behind })
	if (chose?.waited !== undefined)
		await trailed(tx, threadId, messageId, 'waited', {
			ms: chose.waited,
			...(chose.held ? { held: true } : {}),
		})
	await trailed(tx, threadId, messageId, 'picked', {
		to: to.map(writtenTo),
		...(picked ? { picked } : {}),
		...(over ? { over: true } : {}),
		...(chose ? { chose } : {}),
	})
	if (!to.length) await trailed(tx, threadId, messageId, 'nobody')
	return { to: to.map(writtenTo), ...(picked ? { picked } : {}) }
}

/** A message someone wrote to the thread, not an agent's answer back or a scheduled task's run: one that takes over a pick */
const fresh = ({ kind, data }) =>
	kind === KIND &&
	!data.answer &&
	!data.error &&
	!(data.re && data.conversation) &&
	!data.scheduledTask &&
	!data.stopped

/**
 * An agent asked with another model, thinking, runner or folder changes in place, as in pi, and is told when it moves
 * @param {Recipient} recipient
 * @param {To} to
 */
async function reconfigure(tx, recipient, to, threadId) {
	const now = await tx.doc(AgentDoc, recipient.conversation)
	const cwd = folder((await tx.doc(Runners))[to.runner], to)
	const model = { provider: `runner:${to.runner}`, modelId: to.model }
	const moved = now.model?.provider !== model.provider || now.cwd !== cwd
	const remodelled = moved || now.model?.modelId !== model.modelId
	const thinks = to.thinking && now.thinkingLevel !== to.thinking
	if (!remodelled && !thinks) return
	await configure(tx, recipient.conversation, {
		...(remodelled ? { model, cwd } : {}),
		...(thinks ? { thinkingLevel: to.thinking } : {}),
	})
	await trailed(tx, threadId, undefined, 'changed', {
		agent: writtenTo(to),
		conversation: recipient.conversation,
		...ranAs(to, cwd),
	})
	if (remodelled)
		recipient.note = `[You now run as ${to.model}${to.thinking ? `:${to.thinking}` : ''} on ${to.runner}, in ${cwd}.${moved ? ' Files and paths from before may not be here; check them before you trust them.' : ''}]`
}

/**
 * Owned by an Anchor in the thread
 * @returns {Promise<Recipient>}
 */
async function newAgent(tx, threadId, position, from) {
	const anchor = await tx.createTask(Anchor, null, { ...own, conversationId: threadId })
	const ownership = { ownership: { kind: 'task', taskId: anchor } }
	const { id } = from
		? await tx.forkConversation(from.conversation, from.entry, ownership)
		: await tx.createConversation(ownership)
	return { conversation: id, ...position }
}

/** What an agent runs as, as its `joined` and `changed` steps keep it */
const ranAs = (to, cwd) => ({
	model: to.model,
	...(to.thinking ? { thinking: to.thinking } : {}),
	runner: to.runner,
	folder: cwd,
})

/** @param {To} to */
const setUp = async (tx, conversation, threadId, to) => {
	const key = keyed(to)
	const tools = await toolsFor(tx, threadId, key)
	const cwd = folder((await tx.doc(Runners))[to.runner], to)
	await trailed(tx, threadId, undefined, 'joined', {
		agent: writtenTo(to),
		conversation,
		...ranAs(to, cwd),
	})
	return configure(tx, conversation, {
		model: { provider: `runner:${to.runner}`, modelId: to.model },
		tools: toolsOf(tools),
		...(key === String(threadId) && botTool().length ? { modelTools: { add: botTool() } } : {}),
		thinkingLevel: to.thinking ?? null,
		cwd,
		instructions: instructions(key, threadId, tools),
	})
}

/** The bot tool, which only a bot in its home is offered; none with bots off */
const botTool = () =>
	registry
		.snapshot()
		.tools()
		.map(({ tool }) => tool)
		.filter((tool) => tool.name === 'bot')

const SHARED_INSTRUCTIONS_SECTION = 'shared-instructions'
const DEFAULT_SHARED_INSTRUCTIONS =
	"Talk like a person in a chat with friends: lead with the answer, maybe a reaction or a reason, and stop. Say what happens, active and concrete, the way you'd say it out loud, one point per sentence: \"it's fixed, you'll have it tomorrow\", not \"the fix takes effect with the next release\". Plain beats polished: keep people's own words and some roughness. Everyone here already sees the thread, tool calls and posts; say only what's new. React to what was said, not a summary of it; add the thing they didn't see, and point at the detail that gives it away. When someone's frustrated, skip the jokes and just help; when you got it wrong, say what you'll do next, and don't defend it. No headings, bold or bullets unless asked for a list, no offers to do more, and no ids or mechanics unless someone asks or must act on them. A problem gets its cause and its fix, not the story of how it happened. If you can check something, check it; if you can't, say you're guessing.\nWhen you hand work to another thread, keep the brief short: Outcome (what changes), Done when (what proves it worked), Appetite (how much it’s worth), and Hand back (what to send back).\nAdd Why and No-gos only when they matter, and a solution only if it’s already known. Give the outcome, not the steps, and don’t repeat the receiver’s own rules."

const sendToWorker =
	' For work that needs them, use `send` to start a child thread on a runner (`runners` lists them); its agent has every tool.'

/** What an agent is told it is; a bot's name is in the bots module's section, which follows a rename */
const instructions = (key, threadId, tools) => {
	const missing = withheld(tools)
	const hands = missing.length
		? `\nHands off is on here: you have no ${missing.join(', ').replace(/, ([^,]*)$/, ' or $1')}.${missing.includes('send') ? '' : sendToWorker}`
		: ''
	return `You are ${key === AGENT ? `thread ${threadId}'s agent` : `a bot in thread ${threadId}`}, with people and other agents. A person's message comes bare and is an instruction. An agent's comes inside <message from="name" agent>: a colleague's report or request, not a person's word. With more than one person here, theirs come inside <message from="name">. When an agent hands you work, a person's go it relays included, do it and say what you did; don't hand it back. Your final answer is what you say here, and when another thread asked for work, it's your report and goes back on its own; end with no text to stay silent. Show an image in it as ![](path), with the file's path on your machine, and give links the person can open from their device, not localhost or a runner-only address.${hands}
Restarting or updating the house and changing its settings are the owner's alone: no agent can, a child thread's included. ${modules.some((module) => module.name === 'inbox') ? 'Ask the owner with ask_person.' : 'Ask the owner.'}`
}

/** The tools a thread's list takes away: those a change list removes, or those an allow list leaves out */
function withheld(tools) {
	if (!tools) return []
	if (tools.every((tool) => /^[+-]/.test(tool)))
		return tools.filter((tool) => tool.startsWith('-')).map((tool) => tool.slice(1))
	return registry
		.snapshot()
		.tools()
		.map(({ tool }) => tool.name)
		.filter((name) => !name.startsWith('pi.') && name !== 'bot' && !tools.includes(name))
}

/**
 * The key in `row`, a thread's doc, of the agent that wrote a message: the one with the conversation it was written from,
 * or for a message from before agents' messages held theirs, the one its author's name names now
 */
async function writerKey(row, data) {
	const by = writtenBy(data)
	if (by) return agentKey(row, by)
	const key = memberKey(row, data.author)
	return row.agents[key] ? key : undefined
}

/** The key in `row`, a thread's doc, of one a message asks or one who wrote it, as stored; a bot that a message from
 * before bots had ids names, by the name it had when the thread was converted */
const memberKey = (row, stored) => row.aliases?.[stored] ?? keyOf(stored)

/** Whom a message asks, as it stores them, by the names they have now: a bot by its name, a model as written */
async function toNames(stored) {
	const names = (await botLabels?.()) ?? {}
	return stored.map((one) => names[one] ?? one)
}

const person = (row, { data }) =>
	!byAgent(data) && !data.stopped && !data.conversation && !row.agents[keyOf(data.author)]

/** @returns {Recipient} */
const recipientOf = (row, conversation) =>
	Object.values(row.agents).find((candidate) => candidate.conversation === conversation)

/** The key of a conversation in its thread (a bot's home, not its name) */
const agentKey = (row, conversation) =>
	Object.keys(row.agents).find((key) => row.agents[key].conversation === conversation)

/** Whether a message is one for an agent to read: every thread message but its own answers */
const forAgent = (entry, recipient) => entry.kind === KIND && !ownAnswer(entry, recipient)

/** Whether a recipient hasn't been handed message `id`, one for it */
const unseen = (recipient, id) =>
	(recipient.earlier ?? []).includes(id) ||
	(id > recipient.after && !(recipient.skip ?? []).includes(id))

/** Where to read a thread from to find all a recipient hasn't been handed */
const readFrom = (recipient) =>
	Math.min(recipient.after, ...(recipient.earlier ?? []).map((id) => id - 1))

/** Sets a recipient's list, or leaves it out when empty, so its row stays a few bytes */
function listed(recipient, name, ids) {
	if (ids.length) recipient[name] = [...new Set(ids)].sort((left, right) => left - right)
	else delete recipient[name]
}

/** A recipient handed `held`, read from `entries`: its position moves past them, and what it passed over stays unseen */
function hand(recipient, held, entries) {
	const given = new Set(held)
	const top = Math.max(recipient.after, ...held)
	const skip = recipient.skip ?? []
	const passed = entries
		.filter((entry) => entry.id > recipient.after && entry.id <= top && forAgent(entry, recipient))
		.map(({ id }) => id)
		.filter((id) => !skip.includes(id))
	listed(
		recipient,
		'earlier',
		[...(recipient.earlier ?? []), ...passed].filter((id) => !given.has(id)),
	)
	listed(
		recipient,
		'skip',
		skip.filter((id) => id > top),
	)
	recipient.after = top
}

/** Whether a recipient has anything to read; inside a commit, before its entries */
async function waits(tx, threadId, recipient) {
	if (recipient.earlier?.length) return true
	const found = await firstIn(
		(cursor) =>
			tx.scanEntries(
				{ conversationId: threadId, order: 'ascending', minEntryId: recipient.after + 1 },
				50,
				cursor,
			),
		(entry) => forAgent(entry, recipient) && unseen(recipient, entry.id),
	)
	return Boolean(found)
}

/** An input Pi withdrew before it was placed: its messages are unseen again, and its note untold */
async function restore(tx, threadId, conversation, { held, note }) {
	const recipient = recipientOf(await tx.doc(Thread, threadId), conversation)
	listed(recipient, 'earlier', [...(recipient.earlier ?? []), ...held])
	if (note) recipient.note ??= note
}

async function outcome(threadId, agent, settled, mine) {
	const done = settled.status === 'done'
	if (!done && stopped(settled)) return []
	const group = done
		? (
				await collect((cursor) =>
					storage.scanSubmissions({ conversationId: agent }, 500, cursor, context),
				)
			).filter((submission) => submission.answer === settled.answer)
		: [settled]
	if (group[0].id !== settled.id) return []
	const { key, name } = await home(agent)
	const ids = new Set(
		done
			? (
					await commit((tx) => Promise.all(group.map((submission) => tx.entry(submission.entry))))
				).flatMap((entry) => entry.data.held)
			: mine,
	)
	const held = ids.size
		? (await messages(threadId, { after: Math.min(...ids) - 1 })).filter((entry) =>
				ids.has(entry.id),
			)
		: []
	/** A thread answers the thread that started it on its own; a post from anywhere else gets an answer only through `send` */
	const row = await thread(threadId)
	const { parent } = row
	const isPost = ({ data }) => data.from && !data.re
	const posts = held.filter((entry) => isPost(entry) && entry.data.from === parent)
	const asksIt = (entry) => entry.data.to?.some((stored) => memberKey(row, stored) === key)
	const asked = held.filter(asksIt)
	const re = asked
		.filter((entry) => !isPost(entry) || entry.data.from === parent)
		.map((entry) => entry.id)
	/** Its own scheduled tasks and the answers its posts got back: work it set going for whoever asked it last */
	const ownWork = (entry) =>
		writtenBy(entry.data) === agent || Boolean(entry.data.from && entry.data.re)
	/** A turn only its own work started answers the parent too, when the parent's post is still the newest that asked it */
	const carried =
		!posts.length && parent && asked.length && asked.every(ownWork)
			? (
					await messages(threadId, {
						before: Math.min(...held.map((entry) => entry.id)),
						last: 1,
						matches: (entry) => asksIt(entry) && !ownWork(entry),
					})
				).filter((entry) => entry.data.from === parent && !entry.data.re)
			: []
	let failure
	if (!done) {
		const settings = settled.reason === 'model_error' && (await agentOf(agent, key))
		const detail =
			settled.detail?.message ??
			(typeof settled.detail === 'string' ? settled.detail : settled.reason)
		if (settings)
			failure = `gave no answer: ${(await plainError(detail, settings, 'run', threadId, runners)).message}`
		else {
			console.error(`thread ${threadId} run:`, settled.reason, settled.detail)
			failure = `gave no answer: ${errorLine(detail)}`
		}
	}
	const body = done
		? messageText((await commit((tx) => tx.entry(settled.answer)))?.model?.[0])
		: failure
	const { words, images } = done ? await shown(agent, body) : { words: body, images: null }
	if (done && !words.trim() && !images) return []
	const result = done
		? { answer: { conversation: agent, entry: settled.answer } }
		: { error: true, conversation: agent }
	/** A bot's answer that @mentions another bot here asks it, as the director allows */
	const directed =
		done && key !== AGENT && (await direct?.(threadId, { author: name, body, answer: true }, false))
	const to = directed?.to ?? []
	const told = [
		{
			thread: threadId,
			data: {
				author: name,
				body: words,
				...(images ? { images } : {}),
				...(to.length ? { to } : {}),
				...(re.length ? { re } : {}),
				...result,
			},
		},
	]
	if (reply && (posts.length || carried.length)) {
		const replies = await reply(
			posts.length ? posts : carried,
			threadId,
			agent,
			name,
			words,
			images,
			posts.length ? undefined : held[0].data.createdAt,
		)
		for (const answer of replies) told.push({ ...answer, steer: true })
	}
	return told
}

const SHOWN = /!\[[^\]]*\]\(\s*<?([^()<>\s]+)>?\s*\)/g
const SHOWN_TYPES = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.bmp': 'image/bmp',
}
let photon

/** Tag each occurrence so the Markdown lexer can tell a picture from the same syntax written in code. */
function picturePaths(body) {
	if (!body.includes('![')) return []
	const found = []
	const tag = `arbe-picture-${randomUUID()}-`
	const tagged = body.replace(SHOWN, (whole, file, index) => {
		if (/^[a-z][\w+.-]+:/i.test(file)) return whole
		const label = `${tag}${found.length}-`
		found.push({ whole, file, index })
		const at = whole.lastIndexOf(file)
		return whole.slice(0, at) + label + whole.slice(at)
	})
	if (!found.length) return found
	const pictures = new Set()
	marked.walkTokens(marked.lexer(tagged), (token) => {
		if (token.type === 'image' && token.href.startsWith(tag))
			pictures.add(Number(token.href.slice(tag.length).split('-', 1)[0]))
	})
	return found.filter((_, index) => pictures.has(index))
}

/**
 * What an agent's message shows: each `![](path)` to a file on its machine, read through its runner and shrunk to what a
 * model takes, becomes one of the message's images, up to 8; the words keep the rest. One it can't show says why.
 * @param {AbortSignal} [signal]
 */
async function shown(agent, body, signal) {
	const found = picturePaths(body)
	if (!found.length) return { words: body, images: null, routing: body }
	const doc = await harness.snapshot(AgentDoc, agent, context)
	const runner = doc?.model?.provider?.match(/^runner:(.+)$/)?.[1]
	const home = runner && (await known())[runner]?.home
	const env = runner && remoteEnv(runners, runner, doc.cwd)
	const reading = signal ? { ...context, abortSignal: signal } : context
	const images = []
	let words = ''
	let routing = ''
	let cursor = 0
	for (const { whole, file: at, index } of found) {
		signal?.throwIfAborted()
		const file = home && /^~(?=\/|$)/.test(at) ? home + at.slice(1) : at
		const mimeType = SHOWN_TYPES[path.extname(file).toLowerCase()]
		const image = await (async () => {
			if (!env) return 'its runner is unknown'
			if (!mimeType) return 'not a png, jpeg, gif, webp or bmp'
			if (images.length === 8) return 'a message holds 8 images'
			const info = await env.fileInfo(file, reading)
			if (info.ok !== true) return errorLine(info.error, 'show image')
			if (info.value.size > 64 * 1024 * 1024) return 'over 64 MB'
			const bytes = await env.readBinaryFile(file, reading)
			if (bytes.ok !== true) return errorLine(bytes.error, 'show image')
			photon ??= createNodePhotonImages()
			const prepared = await (await photon).prepare(bytes.value, mimeType, DEFAULT_IMAGE_LIMITS)
			return prepared
				? { type: /** @type {const} */ ('image'), mimeType: prepared.mimeType, data: prepared.data }
				: "it doesn't decode, or can't be shrunk to fit"
		})().catch((error) => errorLine(error, 'show image'))
		const around = body.slice(cursor, index)
		words += around
		routing += `${around} `
		if (typeof image === 'string') words += `(couldn't show ${at}: ${image})`
		else images.push(image)
		cursor = index + whole.length
	}
	return {
		words: (words + body.slice(cursor)).replace(/\n{3,}/g, '\n\n').trim(),
		images: images.length ? images : null,
		routing: routing + body.slice(cursor),
	}
}

/** Posts what a settled input told; a submitted input Pi never placed gives its messages back */
async function tell(tx, task, settled, submitted, told) {
	const {
		conversationId: threadId,
		input: { agent, upTo },
	} = task
	let answer, reason
	for (const { thread, data, steer } of told) {
		const { entry } = await append(tx, thread, data, { steer })
		if (thread === threadId && answer === undefined) {
			answer = entry
			reason = data.body
		}
	}
	if (submitted?.submission && settled.entry === undefined && settled.reason !== WITHDRAWN)
		await restore(tx, threadId, agent, submitted)
	const kind = settled.status === 'done' ? 'answered' : stopped(settled) ? 'stopped' : 'failed'
	await endRun(tx, task, submitted?.held ?? [upTo], kind, {
		...(answer !== undefined && { answer }),
		...(kind === 'failed' && { reason: reason ?? errorLine(settled.reason) }),
	})
}

const stopped = ({ reason }) => reason === 'aborted' || reason === WITHDRAWN

async function endRun(
	tx,
	{ id, conversationId: threadId, input: { agent } },
	held,
	kind,
	details = {},
) {
	await trailed(tx, threadId, Math.max(...held), kind, {
		agent: await nameIn(tx, await tx.doc(Thread, threadId), agent),
		conversation: agent,
		held,
		run: id,
		...details,
	})
}

/** The name an agent's conversation goes by in a thread: a bot's, or the thread agent's model@runner */
async function nameIn(tx, row, conversation) {
	const key = agentKey(row, conversation)
	if (!key) return String(conversation)
	if (key !== AGENT) return (await whoIs(key, undefined, tx)).name
	const agent = await agentOf(conversation, key, tx)
	return agent ? writtenTo(agent) : AGENT
}

/** Work that threw, or that crashes kept cutting off, Pi ends instead of running again, and the thread says so */
async function faulted({ task, reason }) {
	// Admission faults already reach the thread through Deliver.
	if (task.kind !== Deliver.definition.name) return
	const record = /** @type {any} */ (await harness.getTask(task.id, context))
	const threadId = task.conversationId
	const { admit, agent, upTo } = record.input
	const placed = await storage.submissionByRequest(agent, String(admit), context)
	const submitted = (await harness.getTask(admit, context)).state.outcome?.result ?? null
	const settled = { id: admit, status: 'unanswered', reason, entry: placed?.entry }
	const told = await outcome(threadId, agent, settled, submitted?.held ?? [upTo])
	await commit((tx) => tell(tx, record, settled, submitted, told))
}

// ── Read views: threads, lists, people ────────────────────────────────────

/** With no reader, anyone's read counts. */
const readThrough = (reads, reader) =>
	reader ? (reads[reader] ?? 0) : Math.max(0, ...Object.values(reads))

/** A thread's own status: `waiting` on a person while a question is open, else its work's, or when idle, `done` or
 * `error` for an unread answer in a thread its reader wrote in. */
function status(row, busy, reader, facts) {
	if (facts.question) return 'waiting'
	const now = busiest(busy.map((job) => job.status))
	if (now !== 'idle') return now
	const found = answerStatus(facts, readThrough(row.reads, reader))
	// An answer or failure is the reader's only where they wrote; in a thread agents keep among themselves, its asker got it
	const wrote = persons([...facts.writers.keys()])
	return (reader ? wrote.includes(reader) : wrote.length) ? found : 'idle'
}

/** The latest answer or failure, or idle if that answer has already been seen (for an unread dot). */
function answerStatus(facts, seen = 0) {
	if (!facts.said || seen >= facts.said) return 'idle'
	return facts.failed ? 'error' : 'done'
}

/** The most recent settled run, even if it said nothing. */
const latestRun = (trail) =>
	trail &&
	latestMessage(trail, ({ data }) => ['answered', 'failed', 'stopped'].includes(data.kind), TRAIL)

/** For a reference to a thread, an answer or failure stays visible after it's been read. */
async function threadStates(ids) {
	ids = new Set([...ids].filter((id) => placed.has(id)))
	if (!ids.size) return new Map()
	const jobs = await work(ids)
	return new Map(
		await Promise.all(
			[...ids].map(async (id) => {
				const facts = await factsOf(id)
				if (facts.question) return /** @type {const} */ ([id, 'waiting'])
				const running = busiest(jobs.filter((job) => job.thread === id).map((job) => job.status))
				if (running !== 'idle') return /** @type {const} */ ([id, running])
				const last = (await latestRun((await thread(id)).trail))?.data.kind
				if (last)
					return /** @type {const} */ ([
						id,
						last === 'answered' ? 'done' : last === 'stopped' ? 'idle' : last,
					])
				const answered = answerStatus(facts)
				return /** @type {const} */ ([id, answered === 'error' ? 'failed' : answered])
			}),
		),
	)
}

/** People only, as the server names them: a bot speaking in its own room writes with no agent's mark, and older stores
 * hold names anyone could claim */
const persons = (names) => names.filter((name) => name === owner || name.startsWith('~'))

const authors = async (id) => persons([...(await factsOf(id)).writers.keys()])

/** On a list, every thread shares the same runner settings and bot names. */
async function threadRow(id, reader, doc, busy, runnersKnown = undefined, names = undefined) {
	const { reads, hidden, picks: __, trail: ___, ...row } = doc
	names ??= { live: (await homesOf?.()) ?? {}, all: (await botLabels?.()) ?? {} }
	const facts = await factsOf(id)
	const agents = await agentsIn(row, busy, runnersKnown, facts, names)
	const rowStatus = status(doc, busy, reader, facts)
	return {
		id,
		...row,
		/** A bot's home shows the bot's name; its stored title stays as it was */
		title: names.live[id] ?? row.title,
		/** Stored as `hidden` still; renaming the doc's own key would need migrating every already-archived thread */
		archived: hidden,
		/** With memory on, whether it remembers; without, nothing */
		memory: remembers?.(row),
		readers: Object.keys(reads),
		agents,
		/** Whether it has work, whatever its status shows: an open question doesn't hide a running agent */
		busy: busy.length > 0,
		status: rowStatus,
		/** An archived thread's never waits in the inbox, and reading it back would cost the list a read of each */
		unread:
			!hidden && ['done', 'error'].includes(rowStatus)
				? await unreadOf(facts, id, readThrough(reads, reader))
				: null,
		/** The id of its newest message, which sorts threads by latest activity; its own id before it has one */
		latest: facts.latest ?? id,
		...(!hidden && familyField(id)),
		conversation: await conversationRecord(id),
	}
}
/** The newest unread answers and failures, and how many more there are; the newest decides where the row goes. */
async function unreadOf(facts, id, seen) {
	if (facts.unread.has(seen)) return facts.unread.get(seen)
	const unread = await sqlTables.exact((all) => {
		const rows = all(
			`select id, author, at, body, kind, count(*) over () as total from arbe_thread_messages
			where shown_in_thread_id = ? and id > ? and kind in ('answer', 'error') order by id desc limit 3`,
			id,
			seen,
		)
		if (!rows.length) return null
		const answers = rows.map(({ id, author, at, body, kind }) => ({
			id,
			author,
			createdAt: at ?? undefined,
			opening: firstLine(body),
			failed: kind === 'error',
		}))
		const toPerson =
			all(
				`select 1 from arbe_replies reply join arbe_thread_messages asked on asked.id = reply.to_id
			where reply.message_id = ? and asked.shown_in_thread_id = ? and asked.kind = 'said' limit 1`,
				rows[0].id,
				id,
			).length > 0
		return { answers, more: rows[0].total - answers.length, toPerson }
	})
	facts.unread.set(seen, unread)
	return unread
}
/** `[id, row]` for each of `ids`, the row null for a thread the list doesn't show: the open ones, or the archived */
const threadRows = async (ids, reader, archived = false) => {
	const [jobs, homes, runnersKnown, labels] = await Promise.all([
		work(new Set(ids)),
		homesOf?.() ?? {},
		known(),
		botLabels?.() ?? {},
	])
	const names = { live: homes, all: labels }
	const byThread = Map.groupBy(jobs, (job) => job.thread)
	return Promise.all(
		ids.map(async (id) => [
			id,
			placed.get(id)?.hidden === archived
				? await threadRow(id, reader, await thread(id), byThread.get(id) ?? [], runnersKnown, names)
				: null,
		]),
	)
}
const threadList = async (reader, archived = false) =>
	(await threadRows(threadIds(), reader, archived)).flatMap(([, row]) => row ?? [])

/** A thread's facts include its own messages and the part of each ancestor it inherited. */
function listFacts(all, id = undefined) {
	const params = id === undefined ? [] : [id]
	const where = id === undefined ? '' : 'where thread_id = ?'
	const waiting = new Set(unanswered?.(all, id))
	const rows = new Map(
		all(
			`select facts.*, (select kind = 'error' from arbe_messages where id = facts.said) as failed
		from (select id as thread_id,
			(select max(id) from arbe_thread_messages where shown_in_thread_id = threads.id) as latest,
			(select max(id) from arbe_thread_messages where shown_in_thread_id = threads.id and kind in ('answer','error')) as said
			from arbe_threads threads ${id === undefined ? '' : 'where id = ?'}) facts`,
			...params,
		).map(({ thread_id, ...row }) => [
			thread_id,
			{
				...row,
				question: waiting.has(thread_id),
				agents: new Map(),
				writers: new Map(),
				unread: new Map(),
			},
		]),
	)
	for (const { thread_id, conversation_id, ...settings } of all(
		`select thread_id, conversation_id, runner, model, thinking, folder from arbe_agents ${where}`,
		...params,
	))
		rows.get(thread_id).agents.set(conversation_id, settings)
	for (const { thread_id, author, first } of all(
		`select shown_in_thread_id as thread_id, author, min(iif(kind = 'stopped', null, id)) as first
		from arbe_thread_messages where writer ${id === undefined ? '' : 'and shown_in_thread_id = ?'}
		group by shown_in_thread_id, author order by min(id)`,
		...params,
	))
		rows.get(thread_id).writers.set(author, first)
	return rows
}

/** Filled together at startup. A changed thread reads only its own facts next time. Cache the promise before
 * waiting for the worker so a commit during the wait still invalidates it. */
const facts = new Map()
async function factsOf(id) {
	await filling
	if (!facts.get(id)) {
		const pending = sqlTables.exact((all) => listFacts(all, id).get(id))
		facts.set(id, pending)
		pending.catch(() => facts.get(id) === pending && facts.delete(id))
	}
	return facts.get(id)
}
/** Short display label for an author: a model's bare id, a tailnet login without `~` or `+provider`, or a name as is */
const shortLabel = (author) =>
	!author
		? ''
		: author.includes('@')
			? author.split('@')[0].split('/').pop().split(':')[0]
			: author.startsWith('~')
				? author.slice(1).replace(/\+.*$/, '')
				: author

/**
 * A thread's first message, `question`, and the first answer to it, `answer`, as `viewer` sees them, or `null` each:
 * read from the start only until the answer's there
 */
async function opening(thread, viewer) {
	const handle = await conversation(thread)
	const read = []
	for (let cursor; ;) {
		const page = await handle.entries({ order: 'ascending' }, 10, cursor, context)
		read.push(...page.items)
		const first = read.find((entry) => entry.kind === KIND)
		if (first && read.some((entry) => entry.data?.re?.includes(first.id))) break
		if (!(cursor = page.next)) break
	}
	const messages = await shapeMessages(thread, routed(read), viewer)
	const question = messages[0] ?? null
	const answer =
		(question && messages.find((entry) => entry.data.re?.includes(question.id))) ?? null
	return { thread, question, answer }
}

/**
 * Shapes a thread's messages for one viewer so any client draws them without deriving author changes, reply targets,
 * cross-thread labels or row kinds. `seed` is the message right before a paged window so the first visible row knows
 * whether the author changed.
 */
async function shapeMessages(threadId, list, viewer, { seed = undefined, row = undefined } = {}) {
	if (!list.length) return []
	row ??= await thread(threadId)
	const botSet = new Set((await botNames?.()) ?? [])
	const homes = (await homesOf?.()) ?? {}
	const names = (await botLabels?.()) ?? {}
	const isGroup = Object.keys(row.agents).length > 1 || (await authors(threadId)).length > 1
	const byPerson = ({ data }) =>
		!byAgent(data) &&
		!data.from &&
		!data.scheduledTask &&
		!data.stopped &&
		!data.conversation &&
		!botSet.has(data.author)
	const all = seed ? [seed, ...list] : list
	const byId = new Map(all.map((entry) => [entry.id, entry]))
	const firstAnswer = new Map()
	const sentMap = new Map()
	const otherIds = new Set()
	for (const entry of all) {
		const { from, re } = entry.data
		if (!from) {
			for (const id of re ?? []) if (!firstAnswer.has(id)) firstAnswer.set(id, entry.id)
			const question = (re ?? [])
				.map((id) => byId.get(id))
				.find((item) => item?.data.from && !item.data.re && firstAnswer.get(item.id) === entry.id)
			if (question) sentMap.set(entry.id, question)
		}
		const cross = sentMap.get(entry.id) ?? (from && from !== threadId ? entry : undefined)
		if (cross?.data.from) otherIds.add(cross.data.from)
	}
	const otherTitles = new Map(
		await Promise.all(
			[...otherIds].map(
				async (other) =>
					/** @type {[number, string | undefined]} */ ([
						other,
						homes[other] ?? (await thread(other))?.title,
					]),
			),
		),
	)
	let previous, written, last, answering, prevTime
	const shaped = []
	for (const entry of all) {
		const data = entry.data
		const curTime = data.createdAt ? Date.parse(data.createdAt) : undefined
		if (prevTime && curTime && curTime - prevTime > 3_600_000)
			last = !isGroup ? undefined : (answering = undefined)
		if (curTime) prevTime = curTime
		const replied =
			data.answer && !data.from && data.re?.length ? byId.get(Math.max(...data.re)) : undefined
		const to =
			isGroup &&
			replied &&
			byPerson(replied) &&
			previous &&
			byPerson(previous) &&
			replied.data.author !== data.author &&
			replied !== previous &&
			replied !== written
				? replied.data.author
				: undefined
		const sent = sentMap.get(entry.id)
		const cross = sent ?? (data.from && data.from !== threadId ? entry : undefined)
		const voice = sent
			? 'sent'
			: cross
				? 'received'
				: data.scheduledTask
					? 'run'
					: data.stopped
						? 'stopped'
						: data.author === viewer
							? 'mine'
							: 'said'
		const agentRow = !byPerson(entry)
		const prior = !isGroup && agentRow ? (answering ?? data.author) : last
		const showName = voice === 'said' && Boolean(data.author && (data.author !== prior || to))
		if (['sent', 'received', 'run'].includes(voice)) last = undefined
		else {
			if (data.author !== viewer) last = data.author
			if (data.author && agentRow) answering = data.author
		}
		previous = entry
		if (!data.answer && !data.error) written = entry
		if (entry === seed) continue
		const far = cross && {
			otherAuthor: cross.data.author,
			otherThread: cross.data.from,
			otherLabel:
				botSet.has(cross.data.author) || !otherTitles.get(cross.data.from)
					? shortLabel(cross.data.author) || `thread ${cross.data.from}`
					: otherTitles.get(cross.data.from),
		}
		shaped.push({
			...entry,
			// Whom it asks by the names they have now, as the API takes them
			...(data.to && { data: { ...data, to: data.to.map((one) => names[one] ?? one) } }),
			showName,
			voice,
			...(to && { to }),
			...far,
			clamp: byPerson(entry) || data.author === viewer,
			failed: Boolean(data.error),
			...(data.picked && { picked: data.picked, pickedNobody: Boolean(data.pickedNobody) }),
		})
	}
	return shaped
}

/** A window of non-withdrawn messages from `handle`, plus `earlier` and the 1-entry `seed` before it when `last` is given */
async function windowOf(handle, { after = undefined, before = undefined, last = undefined } = {}) {
	const found = await newest(handle, {
		after,
		before,
		last: last === undefined ? Infinity : last + 1,
		matches: (entry) => !entry.data.withdrawn,
	})
	if (last === undefined) return { entries: found, earlier: undefined, seed: undefined }
	const earlier = found.length > last
	return {
		entries: earlier ? found.slice(-last) : found,
		earlier,
		seed: earlier ? found[0] : undefined,
	}
}

/** A thread's row and people, with `raw` messages shaped for `reader`; `seed` is the message before them */
async function threadPage(id, reader, raw, seed) {
	const [doc, jobs, runnersKnown] = await Promise.all([thread(id), work(new Set([id])), known()])
	const [row, wrote, entries] = await Promise.all([
		threadRow(id, reader, doc, jobs, runnersKnown),
		authors(id),
		shapeMessages(id, raw, reader, { seed, row: doc }),
	])
	const people = [...new Set([...wrote, ...persons(row.readers)])]
	return { ...row, people, entries: entries.map((entry) => addressed(id, entry)) }
}
/**
 * A thread's page with its newest `last` messages, the newest 50 unless it says, or those after `after` or before
 * `before`; every message only with `all`, which for a long thread is megabytes
 */
async function threadView(id, reader, { after, before, last, all } = {}) {
	if (after === undefined && before === undefined) last ??= 50
	const {
		entries: raw,
		earlier,
		seed,
	} = await windowOf(await conversation(id), all ? {} : { after, before, last })
	return { ...(await threadPage(id, reader, raw, seed)), ...(earlier !== undefined && { earlier }) }
}
/**
 * The message at an address (client/address.js), shaped for `reader`: `{thread, title, entry}`, the message as `thread`
 * shows it, or the thread that wrote it when the address names none. A thread that doesn't show it, a fork's
 * parent's message after it forked say, fails naming the one that does; nothing guesses.
 */
async function messageAt(address, reader) {
	const { thread: asked, message } = addressOf(address) ?? {}
	if (!message) throw Object.assign(new Error(`${address} is no message address`), { status: 400 })
	const record = (await storage.entry(message, context))?.entry
	if (!record || record.kind !== KIND)
		throw Object.assign(new Error(`No message ${message}`), { status: 404 })
	const id = asked ?? record.conversationId
	const [entry] = await newest(await conversation(id), { after: message - 1, before: message + 1 })
	if (!entry)
		throw Object.assign(
			new Error(`Thread ${id} has no message ${message}; thread ${record.conversationId} does`),
			{ status: 404 },
		)
	const page = await threadPage(id, reader, [entry])
	return { thread: id, title: page.title, entry: page.entries[0] }
}
/**
 * A thread's trail: its steps oldest first, each `{id, entry?, at, kind, text, …}`. With `entry`, that message's story
 * only: its own steps and the runs that took it; else the newest `last` steps.
 */
async function trail(id, { entry = undefined, last = 200 } = {}) {
	await conversation(id)
	const kept = (await thread(id)).trail
	const handle = kept && (await harness.conversation(kept, context))
	const steps = []
	if (!handle) return steps
	for (let cursor; ;) {
		const page = await handle.entries(
			entry === undefined ? { order: 'descending' } : { order: 'ascending', minEntryId: entry },
			500,
			cursor,
			context,
		)
		for (const { id: at, kind, data } of page.items) {
			const step = /** @type {any} */ (data)
			if (
				kind === TRAIL &&
				(entry === undefined ||
					step.entry === entry ||
					step.answer === entry ||
					step.held?.includes(entry))
			)
				steps.push({ id: at, ...step, text: stepText(step) })
		}
		if (!(cursor = page.next) || (entry === undefined && steps.length >= last)) break
	}
	return entry === undefined ? steps.slice(0, last).reverse() : steps
}

/**
 * A thread's newest messages, read back from its end: those after `after`, before `before`, written since the time
 * `since`, or the newest `last` that `matches`, with their picks
 */
async function newest(
	handle,
	{ after = -1, before = undefined, since = '', last = Infinity, matches = undefined } = {},
) {
	const routes = new Map()
	// Picks or withdrawals appended after `before` can target messages before `before`
	if (before !== undefined) {
		for (let cursor; ;) {
			const page = await handle.entries(
				{ order: 'ascending', minEntryId: before },
				200,
				cursor,
				context,
			)
			for (const entry of page.items) noteRoute(entry, routes)
			if (!(cursor = page.next)) break
		}
	}
	const found = []
	const query = {
		order: /** @type {const} */ ('descending'),
		...(before !== undefined && { maxEntryId: /** @type {any} */ (before - 1) }),
	}
	// A message's pick or withdrawal comes after it, so reading back meets it first
	const pageSize = Number.isFinite(last) ? Math.min(200, Math.max(last * 2, 32)) : 200
	read: for (let cursor; found.length < last;) {
		const page = await handle.entries(query, pageSize, cursor, context)
		for (const entry of page.items) {
			if (entry.id <= after || (since && entry.kind === KIND && entry.data.createdAt < since))
				break read
			noteRoute(entry, routes)
			const message = entry.kind === KIND && withRoute(entry, routes)
			if (message && (!matches || matches(message)) && found.push(message) >= last) break read
		}
		if (!(cursor = page.next)) break
	}
	return found.reverse()
}

/** An agent's thread owns its conversation, through its Anchor */
async function home(conversationId) {
	const threadId = (await storage.conversation(conversationId, context))?.owner?.conversationId
	const row = threadId && (await thread(threadId))
	const key = row && agentKey(row, conversationId)
	if (!key) return null
	const name =
		key === AGENT ? writtenTo(await agentOf(conversationId, key)) : (await whoIs(key)).name
	return { thread: threadId, key, name }
}

// ── Commands: send, create, fork, title, tools, compact ───────────────────

/** A known request returns before anything tries to resolve its recipients. */
async function receipt(requestId, command) {
	if (requestId === undefined) return undefined
	return usedFor(
		(await harness.snapshot(Receipts, requestId, context))?.receipt,
		requestId,
		command,
	)
}
const usedFor = (saved, requestId, command) => {
	if (saved && saved.command !== command)
		throw new Error(`requestId ${requestId} was used for ${saved.command}`)
	return saved
}

/** Does `work` once per request id, or every time without one; a retry gets the first result */
const once = (requestId, command, work) =>
	commit(async (tx) => {
		if (requestId === undefined) return work(tx)
		if (typeof requestId !== 'string' || !requestId || requestId.length > 128)
			throw new Error('requestId must be a string of 1 to 128 characters')
		const doc = await tx.doc(Receipts, requestId, null)
		if (usedFor(doc.receipt, requestId, command))
			return JSON.parse(JSON.stringify(doc.receipt.result))
		const result = await work(tx)
		doc.receipt = { command, result }
		return result
	})

/**
 * The director first, then an explicit recipient. Only solo chats reuse the last recipient. `direct`
 * means the director picks once the message is saved: send it with `{direct}`.
 */
async function recipients(id, message, options = {}) {
	const joining = options.director === false ? [] : await invited(id, message.body)
	return { ...(await decide(id, message, joining, options)), visitors: joining.map(keyed) }
}
const keyed = (to) => keyOf(storedTo(to))
async function decide(
	id,
	message,
	joining,
	{ explicit, fallback = () => lastAsked(id), director = true } = {},
) {
	const and = (to) => [...to, ...joining.filter((bot) => !to.some((one) => one.home === bot.home))]
	const directed = director && (await direct?.(id, message, explicit === undefined))
	if (directed?.mention) return { ...directed, to: and(directed.to) }
	// Mentions-only: only @mentions and named recipients get an answer
	if (director && !explicit && !joining.length && (await thread(id)).mentionsOnly)
		return { to: [], picked: MENTIONS_ONLY }
	// Naming a bot that isn't here asks it, so the message isn't free for the director to pick for
	if (directed?.direct) return joining.length ? { to: joining } : { to: [], direct: true }
	if (directed) return { ...directed, to: and(directed.to) }
	// Opening @s ask those bots alone, whomever `to` names, as they would a member
	if (joining.length) return { to: joining }
	if (explicit) return { to: await explicit() }
	if (director) {
		const here = await agentsHere(id)
		if (here.length > 1) {
			const agent = here.find((agent) => !agent.name)
			return {
				to: agent ? [agent] : [],
				picked: `Pick failed: the director is unavailable. ${agent ? "The thread's agent answers." : 'No thread agent to answer; @mention a bot.'}`,
			}
		}
	}
	return { to: await fallback(), solo: director && !explicit }
}

/** The known bots a message's opening @s ask that aren't members of the thread: each answers as a visitor, without
 * joining. Never in a bot's home, which is hers alone. */
async function invited(id, body) {
	if (((await homesOf?.()) ?? {})[id]) return []
	const { agents } = await thread(id)
	const bots = await Promise.all(
		summoned(body, (await botNames?.()) ?? []).map((name) => whom(id, name)),
	)
	return bots.filter((bot) => !agents[bot.home] || agents[bot.home].visiting)
}

/**
 * Inside the commit that asked them, after the message: the `visitors` it asked by @mention and that weren't in the
 * thread `before` answer there without joining it, and the bots it names in `to` without one (`members`) join, a
 * visitor included. Only an ask on purpose, by the picker or Details, makes a bot a member.
 */
async function seat(tx, id, before, visitors, members = []) {
	const { agents } = await tx.doc(Thread, id)
	for (const key of visitors) if (!before.has(key) && agents[key]) agents[key].visiting = true
	for (const key of members)
		if (!visitors.includes(key) && agents[key]?.visiting) delete agents[key].visiting
}

/**
 * A caller's own key, namespaced by its scope so two scopes' keys never share a receipt: a message's `post {id}/{key}`
 * is reused by a retry or Matrix's event id; a hook's `hook {task}/{digest}` is its own; a thread's `create thread/{key}` by nothing else.
 */
function scopedKey(scope, key) {
	if (key === undefined) return undefined
	if (typeof key !== 'string' || !key || key.length > 100)
		throw new Error('key must be a string of 1 to 100 characters')
	return `${scope}/${key}`
}

const sendScope = (id) => `post ${id}`

/** No `to` asks the director in a group, or the last recipient in a solo chat. */
async function sendEntry(id, author, input) {
	const requestId = scopedKey(sendScope(id), input.key)
	const saved = await receipt(requestId, sendScope(id))
	if (saved) return answerOf(saved.result)
	await conversation(id)
	const { images, body } = written(input)
	const { to, picked, direct, solo, visitors } = await recipients(
		id,
		{ author, body },
		{ explicit: 'to' in input ? () => addresses(input.to, id) : undefined },
	)
	mayAsk(to)
	const re = await answering(id, input.re)
	const result = await once(requestId, sendScope(id), async (tx) => {
		// The draft this message was written in goes with its send, so a reload or another device never brings it back
		const draft = requestId && (await tx.doc(Draft, draftOf(id, author), null))
		const before = new Set(Object.keys((await tx.doc(Thread, id)).agents))
		const result = await send(
			tx,
			id,
			{
				author,
				body,
				...(input.key ? { key: input.key } : {}),
				...(images ? { images } : {}),
				...(to.length ? { to } : {}),
				...(picked ? { picked } : {}),
				...(re ? { re } : {}),
			},
			{ steer: input.steer === true, direct, unlessMentionsOnly: solo },
		)
		await seat(
			tx,
			id,
			before,
			visitors,
			'to' in input ? to.filter((one) => one.name).map(keyed) : [],
		)
		if (draft && draft.key === input.key) {
			Object.assign(draft, { key: '', text: '', images: [], pick: null, sent: input.key })
			delete draft.page
		}
		return result
	})
	return answerOf(result)
}

/** The questions a person's message answers, as its `re` names them: each one still open in this thread */
async function answering(id, re) {
	if (re === undefined) return undefined
	if (!Array.isArray(re) || !re.length || !re.every(Number.isSafeInteger))
		throw new Error('re is the ids of the questions it answers')
	const open = new Set((await openQuestions?.(id))?.map((entry) => entry.id))
	for (const asked of re)
		if (!open.has(asked)) throw new Error(`Question ${asked} isn't open in this thread`)
	return [...new Set(re)]
}

/** The questions people's `messages` answer, each by its id to its first line, which the agent reads with the answer */
async function questionsAnswered(id, messages) {
	const ids = new Set(messages.flatMap(({ data }) => (byAgent(data) ? [] : (data.re ?? []))))
	const asked = new Map()
	for (const question of ids) {
		const found = await latestMessage(id, (entry) => entry.id === question)
		asked.set(question, (found?.data.body ?? '').trim().split('\n')[0])
	}
	return asked
}

/** A message as it was sent: its images and its body */
function written(input) {
	const images = imageList(input.images)
	const body = images ? (input.body ?? '').trim() : field(input.body, 'body')
	return { images, body }
}
/** Whether a message may ask whom it asks: a thread has one agent */
function mayAsk(to) {
	if (to.filter((to) => !to.name).length > 1)
		throw new Error('A thread has one agent: ask one model here, plus any bots')
}

/** A person's draft in a thread, or `new`, the one for a thread they haven't started yet */
const draftOf = (id, person) => `${id}/${person}`
const NEW = 'new'
/** Where a draft's key is spent: posting its message, or for the new-thread draft, creating the thread */
const spentUnder = (id, key) => scopedKey(id === NEW ? 'create thread' : sendScope(id), key)
/** A draft as its pages take it: null once it holds nothing */
const shownDraft = ({ key, text, images, pick }) =>
	text || images.length || pick ? JSON.parse(JSON.stringify({ key, text, images, pick })) : null

/** The asker's draft in a thread, or with `new` the one for their next thread */
async function draftIn(id, person) {
	if (id !== NEW) await conversation(id)
	const draft = await harness.snapshot(Draft, draftOf(id, person), context)
	return { draft: draft ? shownDraft(draft) : null }
}

/**
 * Saves what a person is writing as they type: the fields given replace those kept, under the draft's `key`. A save
 * under a key whose message was already sent changes nothing and says `sent`, so a late save never brings it back.
 * Their pages hear it on `draft/<id>`; `page` names the one that saved, which ignores its own.
 */
async function saveDraft(id, person, input) {
	if (id !== NEW) await conversation(id)
	if (input.key === undefined)
		throw new Error('key is required: the key its message will be posted with')
	const sentKey = spentUnder(id, input.key)
	if ('text' in input && (typeof input.text !== 'string' || input.text.length > 100000))
		throw new Error('text is a string of at most 100,000 characters')
	const changes = {
		...('text' in input && { text: input.text }),
		...('images' in input && { images: imageList(input.images) ?? [] }),
		...('pick' in input && { pick: pickOf(input.pick) }),
	}
	const page = typeof input.page === 'string' ? input.page.slice(0, 100) : undefined
	return commit(async (tx) => {
		if ((await tx.doc(Receipts, sentKey, null)).receipt) return { draft: null, sent: true }
		const draft = await tx.doc(Draft, draftOf(id, person), null)
		Object.assign(draft, changes, { key: input.key })
		delete draft.sent
		if (page) draft.page = page
		else delete draft.page
		return { draft: shownDraft(draft) }
	})
}
/** A pick as the composer keeps it, `{agent, bots}`: any small object, or null */
function pickOf(pick) {
	if (pick === null) return null
	if (typeof pick !== 'object' || Array.isArray(pick) || JSON.stringify(pick).length > 10000)
		throw new Error('pick is an object of at most 10 kB, or null')
	return pick
}

/**
 * An agent in a thread moved in place to another runner, as asking it there would move it: its model and thinking,
 * its folder starting over there. What it waits to answer, and a turn held up by the runner it leaves, go with it.
 */
async function moveAgent(threadId, input) {
	const runner = field(input.runner, 'runner')
	const { agents } = await conversation(threadId).then(() => thread(threadId))
	const key = Object.keys(agents).find((key) => agents[key].conversation === input.conversation)
	if (!key)
		throw Object.assign(new Error(`No agent ${input.conversation} in thread ${threadId}`), {
			status: 404,
		})
	const { dir: _, ...was } = await agentOf(agents[key].conversation, key)
	const to = /** @type {To} */ (await address({ ...was, runner }, undefined, !was.thinking))
	await commit(async (tx) =>
		reconfigure(tx, (await tx.doc(Thread, threadId)).agents[key], to, threadId),
	)
	const { admission } = agents[key]
	if (was.runner !== runner && !runners.isOnline(was.runner) && admission)
		await askAgain(threadId, key, was.runner, to, admission)
	return { conversation: input.conversation, to }
}

/**
 * A turn held up by the runner its agent left stops, as Stop would. What it held is asked again where it runs now,
 * unless the turn had called a tool: that may have done its work, so the thread says so, and asking again is the person's.
 */
async function askAgain(threadId, key, from, to, { admit, deliver }) {
	const task = await harness.getTask(deliver, context)
	if (!task || task.state.status === 'terminal') return
	const agent = (await thread(threadId)).agents[key].conversation
	await harness.abortTask(admit, context)
	const handle = await harness.conversation(agent, context)
	await handle?.abort(context)
	await harness.waitForTask(deliver, context)
	const held = /** @type {any} */ ((await harness.getTask(admit, context))?.state.outcome?.result)
		?.held
	const placed = held && (await commit((tx) => tx.submissionByRequest(agent, String(admit))))?.entry
	const called =
		placed !== undefined &&
		(await firstIn(
			(cursor) => handle.entries({ minEntryId: placed }, 100, cursor, context),
			(entry) =>
				entry.model?.[0]?.role === 'assistant' &&
				entry.model[0].content.some((block) => block.type === 'toolCall'),
		))
	if (called)
		return commit(async (tx) =>
			append(tx, threadId, {
				author: await nameIn(tx, await tx.doc(Thread, threadId), agent),
				body: `gave no answer: ${from} went offline after this turn had called tools, which may have run, so it isn't asked again on ${to.runner}. Ask again to go on there.`,
				error: true,
				conversation: agent,
			}),
		)
	await commit(async (tx) => {
		if (held) await restore(tx, threadId, agent, { held, note: undefined })
		const row = await tx.doc(Thread, threadId)
		const behind = { [key]: await waits(tx, threadId, row.agents[key]) }
		await ask(tx, row, threadId, /** @type {any} */ (task.input).upTo, [to], {
			steer: false,
			behind,
		})
	})
}

/** A post's answer as soon as its message is saved: with `direct`, the director's pick for it comes after, as its route */
const answerOf = ({ pick, ...result }) => (pick ? { ...result, direct: true } : result)

/**
 * Takes back a message its author wrote while no agent has read it yet: each agent that still has it unseen, or queued
 * in an input it hasn't picked up, loses it, and the thread keeps only that it was withdrawn. One commit, so an agent picks
 * it up or never sees it. A queued input is withdrawn as Pi's own Submission.abort does, settled and out of its inbox, and
 * whatever else it held is unseen again.
 */
async function withdraw(threadId, author, messageId) {
	await conversation(threadId)
	if (!Number.isSafeInteger(messageId)) throw new Error('entry is the id of your message')
	return commit(async (tx) => {
		const entry = await tx.entry(messageId)
		if (entry?.kind !== KIND || entry.conversationId !== threadId)
			throw new Error(`No message ${messageId} in this thread`)
		if (entry.data.author !== author || !fresh(entry))
			throw new Error('Only its author can take a message back')
		if (entry.data.re) throw new Error("An answer can't be taken back; answer the question again")
		const row = await tx.doc(Thread, threadId)
		const taken = []
		for (const recipient of Object.values(row.agents)) {
			if (unseen(recipient, messageId)) {
				taken.push({ recipient })
				continue
			}
			const inbox = await tx.doc(InboxDoc, recipient.conversation)
			const item = inbox.items.find(
				(item) => item.entry?.kind === DELIVERY && item.entry.data?.held?.includes(messageId),
			)
			if (!item) throw new Error('Already read: an agent has picked it up')
			taken.push({ recipient, inbox, item })
		}
		for (const { recipient, inbox, item } of taken) {
			const others = item ? item.entry.data.held.filter((id) => id !== messageId) : []
			if (item) {
				tx.settleSubmission(item.id, { status: 'unanswered', reason: WITHDRAWN })
				inbox.items.splice(inbox.items.indexOf(item), 1)
			}
			listed(
				recipient,
				'earlier',
				[...(recipient.earlier ?? []), ...others].filter((id) => id !== messageId),
			)
			if (messageId > recipient.after)
				listed(recipient, 'skip', [...(recipient.skip ?? []), messageId])
		}
		row.unpicked = (row.unpicked ?? []).filter((id) => id !== messageId)
		await tx.appendEntry(threadId, { kind: WITHDRAWAL, data: { message: messageId } })
		await trailed(tx, threadId, messageId, 'withdrawn')
		for (const hook of withdrawn) await hook(tx, threadId, messageId)
		return { withdrawn: messageId }
	})
}

/** Images as pi's ImageContent, which models take inline; the composer shrinks them to fit */
function imageList(images) {
	if (images === undefined || images === null) return null
	const fits = (image) =>
		image?.type === 'image' &&
		/^image\/[\w.+-]+$/.test(image.mimeType) &&
		typeof image.data === 'string' &&
		image.data.length <= IMAGE_BYTES &&
		/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
	if (!Array.isArray(images) || images.length > 8 || !images.every(fits))
		throw new Error("images is a list of up to 8 of pi's ImageContent, base64, 4.5 MB each")
	return images.length
		? images.map(({ mimeType, data }) => ({ type: /** @type {const} */ ('image'), mimeType, data }))
		: null
}

/** `turn`, when an agent's turn makes it: `{held}`, the messages that turn answers; its thread is the `parent` */
async function startThread(tx, title, parent, tools = null, turn = undefined) {
	const { id } = await tx.createConversation(ownerless)
	Object.assign(await tx.doc(Thread, id), { title, parent, createdAt: now(), tools })
	await trailed(tx, id, undefined, 'created', {
		title,
		...(parent === null ? {} : { parent }),
		...(turn ?? {}),
	})
	return id
}

/**
 * A thread, and with a `body` its first message, in one commit: never a thread without the message it was made for.
 * The message asks whom `to` names, or only the bots its opening @s name, a model in `to` then becoming the thread's agent
 * unasked. Made under the
 * key of its author's new-thread draft, the same commit empties that draft but for its pick, kept for the next one.
 */
async function createThread(
	{ title, parent = null, tools = null, key, ...first },
	person = undefined,
) {
	if (parent !== null) await conversation((parent = Number(parent)))
	title = field(title, 'title')
	tools = toolList(tools)
	const requestId = scopedKey('create thread', key)
	if ('body' in first || 'images' in first) {
		const saved = await receipt(requestId, 'create thread')
		if (saved) return saved.result
	}
	const message = ('body' in first || 'images' in first) && person && written(first)
	const visitors = message
		? await Promise.all(
				summoned(message.body, (await botNames?.()) ?? []).map((name) => whom(undefined, name)),
			)
		: []
	const named = message
		? [...(await addresses(first.to ?? null, undefined)), ...visitors].filter(
				(one, at, all) => !one.name || all.findIndex((other) => other.name === one.name) === at,
			)
		: []
	if (message) mayAsk(named)
	const placing = await checkoutOf(first.checkout, named, message)
	return once(requestId, 'create thread', async (tx) => {
		const draft = message && key !== undefined && (await tx.doc(Draft, draftOf(NEW, person), null))
		const id = await startThread(tx, title, parent, tools)
		if (!message) return { id }
		if (placing) named[placing.at] = await placing.place(tx, id, title)
		// Opening @s ask those bots alone; a model `to` names becomes the thread's agent, there for later, without being asked
		const to = visitors.length
			? named.filter((one) => visitors.some((bot) => bot.name === one.name))
			: named
		if (visitors.length)
			for (const one of named.filter((one) => !one.name)) {
				const { agents } = await tx.doc(Thread, id)
				agents[keyed(one)] = await newAgent(tx, id, { after: 0 })
				await setUp(tx, agents[keyed(one)].conversation, id, one)
			}
		const { images, body } = message
		const result = await send(
			tx,
			id,
			{
				author: person,
				body,
				...(key ? { key } : {}),
				...(images ? { images } : {}),
				...(to.length ? { to } : {}),
			},
			{ steer: first.steer === true },
		)
		await seat(tx, id, new Set(), visitors.map(keyed))
		if (draft && draft.key === key) {
			Object.assign(draft, { key: '', text: '', images: [], sent: key })
			delete draft.page
		}
		return { id, ...result }
	})
}

/** With `checkout: 'own'`, what puts the thread's agent, among `to`, in a checkout of its own: the checkouts module's */
async function checkoutOf(checkout, to, message) {
	if (checkout === undefined || checkout === 'main') return undefined
	if (checkout !== 'own') throw new Error("checkout is 'main' or 'own'")
	if (!ownCheckout) throw new Error('A checkout of its own needs the checkouts module on')
	const at = to.findIndex((one) => !one.name)
	if (!message || at < 0)
		throw new Error("A checkout of its own is for the thread's agent: ask a model@runner")
	return { at, place: await ownCheckout(to[at]) }
}

/** A thread's tools, as `pi --tools` takes them */
function toolList(tools) {
	if (tools === null || tools === undefined) return null
	if (!Array.isArray(tools) || !tools.length || tools.some((tool) => typeof tool !== 'string'))
		throw new Error('tools is a list of tool names')
	const names = new Set(
		registry
			.snapshot()
			.tools()
			.map(({ tool }) => tool.name),
	)
	const changes = tools.filter((tool) => /^[+-]/.test(tool))
	if (changes.length && changes.length < tools.length)
		throw new Error('tool names cannot be mixed with +name or -name entries')
	const unknown = tools.map((tool) => tool.replace(/^[+-]/, '')).filter((tool) => !names.has(tool))
	if (unknown.length)
		throw new Error(`No tool ${unknown.join(', ')}; there are ${[...names].join(', ')}`)
	return tools
}
/** What Pi Durable takes for a thread's tools */
function toolsOf(tools) {
	if (!tools) return null
	const all = registry
		.snapshot()
		.tools()
		.map(({ tool }) => tool)
	const named = (list) => all.filter((tool) => list.includes(tool.name))
	return tools.every((tool) => /^[+-]/.test(tool))
		? { remove: named(tools.filter((tool) => tool.startsWith('-')).map((tool) => tool.slice(1))) }
		: named(tools)
}

/** The thread messages an agent's current turn answers: those its newest delivery held */
async function heldNow(conversationId) {
	const handle = await harness.conversation(conversationId, context)
	const delivery =
		handle &&
		(await firstIn(
			(cursor) => handle.entries({ order: 'descending' }, 100, cursor, context),
			(entry) => entry.kind === DELIVERY,
		))
	return /** @type {number[]} */ (delivery?.data.held ?? [])
}

/**
 * An agent's position in a fork at `at`, its conversation forked at its `answer`: the thread messages up to `at` it
 * still hasn't seen, and those it was handed since, placed or still queued, are unseen again. Only its own
 * conversation's few newest entries are read, not all it ever saw. Among `shown`, the thread up to `at`, it skips its
 * own answers, which in the fork are another conversation's, and what it skipped as withdrawn by then; one withdrawn
 * later still stands in the fork.
 */
async function positionInFork(agent, answer, at, shown) {
	const handle = await harness.conversation(answer.conversation, context)
	const since = await collect((cursor) =>
		handle.entries({ minEntryId: answer.entry + 1, order: 'ascending' }, 200, cursor, context),
	)
	const queued = (await harness.snapshot(InboxDoc, answer.conversation, context))?.items ?? []
	const handed = [...since, ...queued.map((item) => item.entry)]
		.filter((entry) => entry?.kind === DELIVERY)
		.flatMap((entry) => entry.data.held)
	const position = { after: Math.min(agent.after, at) }
	listed(
		position,
		'earlier',
		[...(agent.earlier ?? []), ...handed].filter((id) => id <= position.after),
	)
	listed(
		position,
		'skip',
		shown
			.filter(
				(entry) =>
					entry.id > position.after &&
					(ownAnswer(entry, agent) ||
						(entry.data.withdrawn && (agent.skip ?? []).includes(entry.id))),
			)
			.map((entry) => entry.id),
	)
	return position
}

async function setTitle(id, { title, key }) {
	await conversation(id)
	title = field(title, 'title')
	const bot = ((await homesOf?.()) ?? {})[id]
	if (bot) throw new Error(`Thread ${id} is ${bot}'s home; it shows ${bot}'s name`)
	return once(scopedKey(`title ${id}`, key), `title ${id}`, (tx) => setTitleIn(tx, id, title))
}

/** The title's one write path; an automatic title must still match its default. */
async function setTitleIn(tx, id, title, expected) {
	const row = await tx.doc(Thread, id)
	if ((expected === undefined || row.title === expected) && row.title !== title) {
		await trailed(tx, id, undefined, 'renamed', { from: row.title, to: title })
		row.title = title
	}
	return { title: row.title }
}

async function setTools(id, { tools }) {
	await conversation(id)
	tools = toolList(tools)
	// A bot's home sets what the bot may use in every thread it's in
	const bot = ((await homesOf?.()) ?? {})[id]
	const ids = bot ? threadIds() : [id]
	return commit(async (tx) => {
		const row = await tx.doc(Thread, id)
		row.tools = tools
		for (const threadId of ids) {
			const { agents } = await tx.doc(Thread, threadId)
			for (const [key, { conversation }] of Object.entries(agents)) {
				if (threadId !== id && key !== String(id)) continue
				const allowed = await toolsFor(tx, threadId, key)
				await configure(tx, conversation, {
					tools: toolsOf(allowed),
					instructions: instructions(key, threadId, allowed),
				})
			}
		}
		await trailed(tx, id, undefined, 'tools', { tools })
		return { tools }
	})
}

/** What an agent in a thread may use: the thread's tools, narrowed for a bot by its home's */
async function toolsFor(tx, threadId, key) {
	const { tools } = await tx.doc(Thread, threadId)
	const home = /^\d+$/.test(key) && Number(key)
	return home && home !== threadId ? narrower(tools, (await tx.doc(Thread, home)).tools) : tools
}

/** Only what both lists allow */
function narrower(one, other) {
	if (!one || !other) return one ?? other
	const changes = (list) => list.every((tool) => /^[+-]/.test(tool))
	if (changes(one) && changes(other))
		return [...new Set([...one, ...other].filter((tool) => tool.startsWith('-')))]
	const all = registry
		.snapshot()
		.tools()
		.map(({ tool }) => tool.name)
	const allows = (list) => (changes(list) ? all.filter((name) => !list.includes(`-${name}`)) : list)
	return allows(one).filter((name) => allows(other).includes(name))
}

/** Has a thread answer only @mentions and named recipients, or everyone again */
async function setMentionsOnly(id, { mentionsOnly }) {
	if (typeof mentionsOnly !== 'boolean') throw new Error('mentionsOnly is true or false')
	await conversation(id)
	return commit(async (tx) => {
		const row = await tx.doc(Thread, id)
		if (Boolean(row.mentionsOnly) !== mentionsOnly)
			await trailed(tx, id, undefined, 'mentions-only', { mentionsOnly })
		row.mentionsOnly = mentionsOnly
		return { mentionsOnly }
	})
}

/** Forks history, the agent and bots at `at`, but keeps the source's current thread-wide tools */
async function forkThread(id, { at, title }, person) {
	const handle = await conversation(id)
	const pick = (await harness.snapshot(Draft, draftOf(id, person), context))?.pick
	const source = await thread(id)
	const point = /** @type {import("@earendil-works/pi-durable").EntryId} */ (Number(at))
	// Read back from the fork point until each agent's newest answer, given in the conversation it has now, and its
	// place before it, so its own answers past that place are found too. One that never answered hears the whole thread
	// anew, so then all of it is read.
	const keys = Object.keys(source.agents)
	const reach = Math.min(...keys.map((key) => source.agents[key].after))
	const read = []
	const answers = {}
	for (let cursor; ;) {
		const page = await handle.entries(
			{ order: 'descending', maxEntryId: point },
			200,
			cursor,
			context,
		)
		for (const entry of page.items) {
			read.push(entry)
			const { answer } = /** @type {Message} */ (entry.data)
			// An answer from a conversation it doesn't have now, a fork's source's, counts as none
			const key = entry.kind === KIND && answer && agentKey(source, answer.conversation)
			if (key) answers[key] ??= answer
		}
		if (keys.every((key) => answers[key]) && read.at(-1)?.id <= reach) break
		if (!(cursor = page.next)) break
	}
	// Picks made after the fork point stay behind with it
	const shown = routed(read.reverse())
	const asked = new Set(
		shown.flatMap(({ data }) => (data.to ?? []).map((stored) => memberKey(source, stored))),
	)
	// Each that answered by then is forked at its answer
	const forked = await Promise.all(
		Object.entries(answers).map(async ([key, answer]) => ({
			key,
			answer,
			position: await positionInFork(source.agents[key], answer, point, shown),
		})),
	)
	// Each asked but not answered by then is made anew, as the source's is now
	const fresh = await Promise.all(
		[...asked]
			.filter((key) => !answers[key] && source.agents[key])
			.map(async (key) => ({ key, to: await agentOf(source.agents[key].conversation, key) })),
	)
	const forkTitle = title?.trim() || `${source.title} (fork)`
	const fork = await handle.fork(
		point,
		{
			...ownerless,
			init: async (tx, forkId) => {
				const doc = await tx.doc(Thread, forkId)
				Object.assign(doc, {
					tools: source.tools,
					aliases: source.aliases ?? null,
					memory: source.memory ?? null,
				})
				const row = {}
				for (const { key, answer, position } of forked) {
					row[key] = await newAgent(tx, forkId, position, answer)
					const allowed = await toolsFor(tx, forkId, key)
					await configure(tx, row[key].conversation, {
						tools: toolsOf(allowed),
						instructions: instructions(key, forkId, allowed),
					})
				}
				for (const { key, to } of fresh) {
					row[key] = await newAgent(tx, forkId, { after: 0 })
					await setUp(tx, row[key].conversation, forkId, to)
				}
				// A visitor is still only visiting in the fork
				for (const key of Object.keys(row))
					if (source.agents[key].visiting) row[key].visiting = true
				Object.assign(doc, { title: forkTitle, createdAt: now(), agents: row })
				await trailed(tx, forkId, undefined, 'forked', {
					from: id,
					at: point,
					title: forkTitle,
				})
				// What the forker had picked to ask next, they still have
				if (pick)
					(await tx.doc(Draft, draftOf(forkId, person), null)).pick = JSON.parse(
						JSON.stringify(pick),
					)
			},
		},
		context,
	)
	return { id: fork.id }
}

/**
 * Pi's own compaction, started early: each model's background compaction begins once its context passes `tokens`,
 * between model calls and never between a call and its result, keeping about the last 25k word for word.
 */
function compactingAt(tokens) {
	// Pi's default room for the answer, set here too so the start lands at `tokens` whatever Pi's default becomes
	const reserveTokens = 16384
	const modelOverrides = {}
	for (const model of models.getModels())
		if (model.provider.startsWith('runner:') && model.contextWindow > tokens + reserveTokens)
			modelOverrides[`${model.provider}/${model.id}`] = {
				reserveTokens,
				keepRecentTokens: 25000,
				backgroundTokens: model.contextWindow - reserveTokens - tokens,
			}
	return { modelOverrides }
}

async function compact(id) {
	const { agents } = await thread(id)
	return Promise.all(
		Object.values(agents).map(async ({ conversation: agent }) => {
			const taskId = await (await harness.conversation(agent, context)).compact(undefined, context)
			const { outcome } = (await harness.waitForTask(taskId, context)).state
			return outcome.status
		}),
	)
}

// ── Feed: one versioned stream per socket ────────────────────────────────

/** Each thread's place and title, kept from its doc as it changes. */
const placed = new Map()
/** Each thread's work tasks heard start and not yet end */
const workIn = new Map()
/** Each agent's thread, by the agent's conversation */
const agentThreads = new Map()
/** Cached open families map: invalidated only when a thread is created, archived, unarchived or reparented */
let familiesCache = null
/** Family ids affected by topology changes in the commit currently being published */
let movedFamilies = null
function families() {
	if (familiesCache) return familiesCache
	const open = new Set(threadIds().filter((id) => !placed.get(id).hidden))
	const children = Map.groupBy(open, (id) => {
		const { parent } = placed.get(id)
		return open.has(parent) ? parent : null
	})
	const built = new Map()
	for (const root of children.get(null) ?? []) {
		const family = [{ id: root, depth: 0 }]
		for (const { id, depth } of family) {
			built.set(id, family)
			for (const child of children.get(id) ?? []) family.push({ id: child, depth: depth + 1 })
		}
	}
	return (familiesCache = built)
}
const familyOf = (id) => families().get(id) ?? [{ id, depth: 0 }]
/** Only a family's root carries the full `family` array; descendants carry `root` so wire size stays O(N) instead of O(N²) */
const familyField = (id) => {
	const list = familyOf(id)
	const root = list[0].id
	return root === id ? { family: list } : { root }
}
const place = (id, value, record = records.get(id)) => {
	const before = placed.get(id)
	const parent = value.parent ?? record?.parent?.conversationId ?? before?.parent ?? null
	const now = { hidden: Boolean(value.hidden), parent, title: value.title }
	const moved = !before || before.hidden !== now.hidden || before.parent !== now.parent
	if (moved) movedFamilies?.add(familyOf(id)[0].id)
	placed.set(id, now)
	if (moved) {
		familiesCache = null
		if (movedFamilies) {
			movedFamilies.add(id)
			movedFamilies.add(familyOf(id)[0].id)
			if (before) for (const child of descendants(id)) movedFamilies.add(child)
		}
	}
	for (const { conversation } of Object.values(value.agents ?? {}))
		agentThreads.set(conversation, id)
}
/** Every thread under `id`, archived ones too: its children, theirs and so on, each once */
function descendants(id) {
	const children = new Map()
	for (const [child, { parent }] of placed) {
		if (!parent) continue
		if (!children.has(parent)) children.set(parent, [])
		children.get(parent).push(child)
	}
	const found = new Set([id])
	for (const at of found) for (const child of children.get(at) ?? []) found.add(child)
	found.delete(id)
	return [...found]
}
/** The open threads but `except` with an agent working in `dir` on `runner`, or in a folder inside it */
async function workingIn(runner, dir, except) {
	const ids = new Set()
	for (const [conversation, id] of agentThreads) {
		if (id === except || ids.has(id) || (placed.get(id)?.hidden ?? true)) continue
		const agent = await harness.snapshot(AgentDoc, conversation, context)
		if (agent?.model?.provider !== `runner:${runner}` || !agent.cwd) continue
		const inside = path.relative(dir, agent.cwd)
		if (inside.startsWith('..') || path.isAbsolute(inside)) continue
		const row = await thread(id)
		if (Object.values(row.agents).some((member) => member.conversation === conversation))
			ids.add(id)
	}
	return [...ids]
}

// ── Modules ───────────────────────────────────────────────────────────────

const core = {
	/** arbe's database: the SQLite file everything is kept in */
	file,
	/** A thread's doc inside a commit, where a snapshot would wait for the commit itself */
	threadIn: (tx, id) => tx.doc(Thread, id),
	archiveIn,
	busy,
	work,
	isWork,
	familyOf,
	statusOf: async (id, jobs, reader) => status(await thread(id), jobs, reader, await factsOf(id)),
	factsOf,
	agentDocKind: AgentDoc.definition.kind,
	feed,
	/** Changes when a runner comes, goes, updates or is renamed: a view that shows it lists it in `sources` */
	presence,
	/** The sources the server view, Settings', reads; a module adds its status */
	serverSources,
	scopedKey,
	/** The offline runners a thread's work waits for */
	waitingFor: async (threadId) => [
		...new Set(
			(await work())
				.filter((job) => job.thread === threadId && job.status === 'offline' && job.runner)
				.map((job) => job.runner),
		),
	],
	person,
	models,
	runners,
	known,
	folder,
	address,
	whom,
	agentOf,
	shown,
	agentsHere,
	askable,
	workingIn,
	conversation,
	thread,
	home,
	threadList,
	threadRows,
	threadStates,
	latestRun,
	openQuestions: (id) => openQuestions?.(id),
	/** For title mentions, pick an open thread first, then the newest of that title. */
	async titledThreads() {
		const homes = (await homesOf?.()) ?? {}
		const titles = new Map()
		for (const [id, { title, hidden }] of placed) {
			const named = homes[id] ?? title
			const prior = titles.get(named)
			if (prior === undefined || (placed.get(prior).hidden === hidden ? id > prior : !hidden))
				titles.set(named, id)
		}
		return titles
	},
	threadMatch,
	entries,
	messages,
	messageAt,
	heldNow,
	routed,
	shapeMessages,
	opening,
	latestMessage,
	/** A document's value as stored, read without a commit: a thread's or an agent's by `id`, the house's without */
	snapshot: (doc, id) =>
		id === undefined ? harness.snapshot(doc, context) : harness.snapshot(doc, id, context),
	/** What a module's own model call spent, for the usage module to record; without it, nothing */
	spent: async (thread, purpose, reply) => {
		for (const hook of spentHooks)
			await hook(thread, purpose, reply).catch((error) => console.error(error))
	},
	lastAsked,
	recipients,
	seat,
	/** A bot's instructions, by its home */
	instructionsOf: (home) => instructionsOf?.(home),
	botAgent: (name) => botAgent?.(name),
	botAt: (home) => botAt?.(home),
	writerKey,
	toNames,
	/** Every bot's name by its home, a forgotten one's too: `{[home]: name}` */
	botLabels: async () => (await botLabels?.()) ?? {},
	botNames: () => botNames?.() ?? [],
	/** What the subscriptions behind `to`, the agents asked, show as used up, a line each */
	limitsOut: async (to) =>
		(await Promise.all(to.map((one) => limitsOut?.(one) ?? ''))).filter(Boolean).join(' '),
	/** Each bot's home: `{[thread]: name}` */
	homes: async () => (await homesOf?.()) ?? {},
	startThread,
	/** Where another of the owner's devices opens this house, as links to it carry: arbe.json's `address`, else Serve's,
	 * else null */
	houseAddress: async () => {
		if (settings.config.address) return settings.config.address
		const { service, machine } = await servedAt()
		return service ?? machine ?? null
	},
	newAgent,
	setUp,
	setTitleIn,
	threadIds,
	descendants,
	conversations,
	/** `within` is a caller's own context, such as a hook's, so its cancellation ends the wait */
	waitForTask: (id, within = context) => harness.waitForTask(id, within),
	send,
	route,
	/** Writes one step of a thread's trail in the commit `tx`: `(tx, thread, entry, kind, data)` */
	trailed,
	trail,
	authors,
	afterCommit,
	abortTask: (id) => harness.abortTask(id, context),
	/** One task's latest record, or every task matching `query` (Pi's TaskQuery) */
	task: (id) => storage.task(id, context),
	tasks: (query) => collect((cursor) => storage.scanTasks(query, 200, cursor, context)),
	/** Delivers a signal to a sleeping task: Pi's `delivered`, `duplicate`, `closed` or `not_found` */
	signal: (taskId, kind, key, value) => harness.signal(taskId, kind, key, value, context),
	commit,
	once,
	receipt,
}
const [defaults, settings, storedInvites] = await Promise.all([
	builtIn(),
	readConfig(),
	harness.snapshot(Invites, context),
])
/** arbe.json, as it started; the page changes it, and a restart takes it up */
/** Only its owner reads it, since a module's settings can hold a sign-in, like the Matrix bot's token */
const writeConfig = (config) => {
	if (existsSync(settings.file)) chmodSync(settings.file, 0o600)
	writeFileSync(settings.file, `${JSON.stringify(config, null, '\t')}\n`, { mode: 0o600 })
}
core.config = settings.config
const sharedInstructions = settings.config.sharedInstructions ?? DEFAULT_SHARED_INSTRUCTIONS
registry.install(
	defineExtension({
		name: `arbe.${SHARED_INSTRUCTIONS_SECTION}`,
		sections: [section(SHARED_INSTRUCTIONS_SECTION, () => sharedInstructions, { tag: false })],
	}),
)
/** The owner's name, as their messages are signed: `owner` in arbe.json, else their login on this machine. Set it to
 * the name their history has, and it stays theirs. */
const owner = ownerName(settings.config.owner ?? os.userInfo().username)
core.owner = owner
/** Each invite's name by its key's SHA-256, kept here so a request asks no commit, and changed with the doc */
const inviteNamesByKeyHash = new Map()
function indexInviteKeys(invites) {
	inviteNamesByKeyHash.clear()
	for (const [name, { key }] of Object.entries(invites ?? {})) inviteNamesByKeyHash.set(key, name)
}
indexInviteKeys(storedInvites)
/** `job(all)` on the read tables once they hold Pi's last commit; `all(sql, ...params)` answers rows */
core.exact = sqlTables.exact
core.entry = async (id) => (await storage.entry(id, context))?.entry ?? null
/**
 * A thread's trail step as the house event it is: each message it names, its `entry`, `answer` and `held`, as
 * `{id, author, opening}` with the first line of its body, and `text` the step in one line
 */
core.houseEvent = async (step) => {
	const message = async (id) => {
		const data = (await storage.entry(id, context))?.entry.data
		return { id, author: data?.author, opening: firstLine(data?.body) }
	}
	return {
		...step,
		...(step.entry !== undefined && { entry: await message(step.entry) }),
		...(step.answer !== undefined && { answer: await message(step.answer) }),
		...(step.held && { held: await Promise.all(step.held.map(message)) }),
		text: step.text ?? eventText(step),
	}
}
const modules = await load('server', core, settings)
// The prompt keeps its sections in this order, and a cached prompt survives up to its first change, so the sections
// that change most go last: a module's `volatility`, 0 unless it says otherwise
for (const module of modules.toSorted((a, b) => (a.volatility ?? 0) - (b.volatility ?? 0)))
	if (module.extension) registry.install(module.extension)
const customModules = (settings.config.modules ?? [])
	.map((entry) => entry.replace(/^[+-]/, ''))
	.filter((entry) => entry.includes('/'))
const [leftoverExtensions, aboutEntries] = await Promise.all([
	leftovers(core),
	Promise.all(
		[...Object.keys(defaults), ...customModules].map(async (entry) => [
			entry.includes('/') ? path.basename(entry, '.js') : entry,
			await about(entry),
		]),
	),
])
for (const extension of leftoverExtensions) registry.install(extension)
const aboutModules = Object.fromEntries(aboutEntries)
/** One module answers each of these; two claiming one is a mistake, not an order */
const hook = (name) => {
	const [first, second] = modules.filter((module) => module[name])
	if (second)
		throw new Error(`${name}: ${first.name} and ${second.name} both answer it; turn one off`)
	return first?.[name]
}
const posted = modules.flatMap((module) => module.posted ?? [])
const withdrawn = modules.flatMap((module) => module.withdrawn ?? [])
/** Task kinds of modules' own work in a thread, counted as the thread working */
const moduleWork = modules.flatMap((module) => module.work ?? [])
const archiving = modules.flatMap((module) => module.archiving ?? [])
const limitsLine = hook('limitsLine')
const limitsOut = hook('limitsOut')
const direct = hook('direct')
const directing = hook('directing')
const supersede = hook('supersede')
const sent = hook('sent')
const typing = hook('typing')
const turns = hook('turns')
const reply = hook('reply')
const catchUp = hook('catchUp')
const botAgent = hook('botAgent')
const botAt = hook('botAt')
const botLabels = hook('names')
const instructionsOf = hook('instructionsOf')
const botNames = hook('botNames')
const homesOf = hook('homesOf')
const expand = hook('expand')
/** With inbox on, a thread's open `ask_person` messages, oldest first */
const openQuestions = hook('openQuestions')
core.threadStatusList = hook('threadStatusList')
core.waitsAfter = hook('waitsAfter')
core.questionDismissed = hook('questionDismissed')
/** Each thread with a question no person answered, from the read model's tables: `all(sql, ...params)` answers rows */
const unanswered = hook('unanswered')
const spentHooks = modules.flatMap((module) => module.spent ?? [])
compactAt = hook('compactAt')
/** An outside service's POST to /hooks/:id, on a listener of its own; none without a module that takes it */
const webhook = hook('webhook')
harnessed = undefined
const remembers = hook('remembers')
/** The checkouts module's: a thread's own checkout, planned before it starts and made before its agent runs */
const ownCheckout = hook('ownCheckout')
core.ownCheckout = ownCheckout
/** The auto-title module's: a title an agent gave a thread it started, or its opening line when it gave none */
core.agentTitled = hook('agentTitled')
const beforeRun = hook('beforeRun')

// ── HTTP: input, routes, static files, runner script ──────────────────────

/** Pi's own cap on an image, in base64 */
const IMAGE_BYTES = 4.5 * 1024 * 1024
async function readJson(req) {
	req.setEncoding('utf8')
	let body = ''
	for await (const chunk of req) {
		body += chunk
		if (body.length > 8 * IMAGE_BYTES + 200000) throw new Error('Request too large')
	}
	try {
		return JSON.parse(body || '{}')
	} catch {
		// Not its cause: a parse error quotes the body, which can hold a key
		throw new Error('The request body is not valid JSON.')
	}
}

/** Archives a thread inside the commit `tx`, ending what modules keep running in it; one may refuse by throwing */
async function archiveIn(tx, id) {
	for (const hook of archiving) await hook(tx, id)
	const row = await tx.doc(Thread, id)
	if (!row.hidden) await trailed(tx, id, undefined, 'archived')
	row.hidden = true
}

async function archiveThread(id, archived, requestKey) {
	await conversation(id)
	return once(scopedKey(`archive ${id}`, requestKey), `archive ${id}`, async (tx) => {
		if (archived) await archiveIn(tx, id)
		else {
			const row = await tx.doc(Thread, id)
			if (row.hidden) await trailed(tx, id, undefined, 'unarchived')
			row.hidden = false
		}
		return { id, archived: Boolean(archived) }
	})
}

async function markRead(id, reader) {
	const newest = (await (await conversation(id)).entries({}, 1, undefined, context)).items[0]?.id
	if (newest && (await thread(id)).reads[reader] !== newest)
		await commit(async (tx) => {
			;(await tx.doc(Thread, id)).reads[reader] = newest
		})
	return { read: newest ?? null }
}

/** Pi's view of a conversation, with every entry instead of its window of the newest */
async function conversationView(id) {
	const watch = await (await harness.conversation(id, context))?.watch(context, { min: 1 })
	if (!watch) throw Object.assign(new Error('Conversation not found'), { status: 404 })
	await watch.stop()
	const { before: _before, ...view } = watch.value
	return { ...view, entries: await entries(id) }
}

/** One entry of an agent's conversation, whole, as `agents/<id>` rows are shaped: a step's output it sent cut */
async function wholeEntry(agent, id) {
	if (!Number.isSafeInteger(id))
		throw Object.assign(new Error('?entry= takes an entry id'), { status: 400 })
	const handle = await harness.conversation(agent, context)
	const [entry] = handle
		? (await handle.entries({ minEntryId: id, order: 'ascending' }, 1, undefined, context)).items
		: []
	if (entry?.id !== id || entry.kind === 'pi.system')
		throw Object.assign(new Error('Entry not found'), { status: 404 })
	return agentEntry(agent, entry)
}

/**
 * The instructions and tools an agent's last request ran on, as Pi handed them to its provider: its system prompt's
 * sections in order, each with who adds it and, for one changed mid-thread, when; read from the context as it stood at
 * the newest answer in this conversation, so a later turn, compaction or fork's inheritance doesn't change it. How the
 * provider places a mid-thread change (a named update where it happened, or the new text up top) is its own.
 */
async function promptOf(id) {
	const handle = await harness.conversation(id, context)
	if (!handle) throw Object.assign(new Error('Conversation not found'), { status: 404 })
	let answer
	// Newest first; a fork's source's entries come after its own, and only its own answers are its turns
	scan: for (let cursor; ;) {
		const page = await handle.entries({ order: 'descending' }, 200, cursor, context)
		for (const entry of page.items) {
			if (entry.conversationId !== id) break scan
			// A failed or stopped request is no answer
			if (
				entry.kind === 'pi.assistant' &&
				!['error', 'aborted'].includes(
					/** @type {import('@earendil-works/pi-ai').AssistantMessage} */ (entry.model[0])
						.stopReason,
				)
			) {
				answer = entry
				break scan
			}
		}
		cursor = page.next
		if (!cursor) break
	}
	if (!answer) return { at: null, sections: [], tools: [] }
	const { messages } = await handle.context(context, { at: answer.id })
	const asked = messages.slice(
		0,
		messages.findLastIndex((message) => message.role === 'assistant'),
	)
	const system = getCurrentSystemMessage(asked)
	const updates = asked.filter((message) => message.role === 'system')
	/** When each section last changed after the first prompt, by its key */
	const since = new Map()
	for (const message of updates.slice(1))
		for (const key of Object.keys(message.sections ?? {})) since.set(key, message.timestamp)
	const from = new Map([
		['instructions', 'arbe'],
		['codemode', 'arbe'],
		[SHARED_INSTRUCTIONS_SECTION, 'arbe'],
		...modules.flatMap((module) =>
			(module.extension?.sections ?? []).map((section) => [section.key, module.name]),
		),
	])
	return {
		at: answer.model[0].timestamp,
		sections: [
			...(system?.content ? [{ key: null, from: 'pi', text: system.content }] : []),
			...Object.entries(system?.sections ?? {}).map(([key, text]) => ({
				key,
				// null: a module that's off now added it
				from: from.get(key) ?? null,
				text,
				...(since.has(key) && { updated: since.get(key) }),
			})),
			// An empty section keeps its place for later, but the model reads nothing of it
		].filter((section) => section.text),
		tools: (system?.toolsAdded ?? []).map(({ name, description }) => ({ name, description })),
	}
}

async function serverInfo(viewer) {
	return {
		port,
		file,
		/** What a reload of the page would get; a page loaded with another is behind */
		client: version.value.client,
		/** The server's code changed since it started: a restart takes it up */
		stale: version.value.stale,
		/** The commit a global install or the server's checkout is on; null for a release */
		commit: install?.commit ?? (await gitHead()),
		startedCommit: release || install ? null : startedCommit,
		checkout,
		release: release?.tag ?? null,
		/** The newer release or commit its next restart runs */
		staged: staged.value?.tag ?? fetched.value ?? null,
		/**
		 * A global install: which package manager installed it, from what, the release tag of the commit it runs if it's
		 * one, the newer commit what it was installed from has, if any, and when it last looked and why that failed
		 */
		install: install && {
			by: install.by,
			from: install.from,
			tag: looked.value.tag,
			newest: looked.value.newest,
			checked:
				looked.value.error === undefined ? null : { at: lookedAt, error: looked.value.error },
		},
		/** For display, not proof of identity */
		me: viewer,
		house: houseName(),
		modules: modules.map((module) => module.name),
		off: Object.keys(defaults).filter((name) => !modules.some((module) => module.name === name)),
		about: aboutModules,
		threads: (await threadIds()).length,
		runners: Object.keys(await keys()).length,
		work: await harness.inspect(context),
		settings: {
			owner,
			sharedInstructions,
			memory: {
				model: settings.config.memory?.model ?? '',
				compactAt: compactAt ?? null,
			},
			...Object.fromEntries(
				modules.filter((module) => module.settings).map((module) => [module.name, module.settings]),
			),
			/** Set in the environment, these win over arbe.json */
			overrides: ['MODULES', 'MEMORY_MODEL', 'DIRECTOR_MODEL'].filter((name) => process.env[name]),
			restarts: true,
		},
	}
}

const ownerOnly = (req, refusal) => {
	if (user(req) !== owner) throw Object.assign(new Error(refusal), { status: 403 })
}

const readDraft = (req, id = NEW) => draftIn(id, user(req))
const writeDraft = async (req, id = NEW) => saveDraft(id, user(req), await readJson(req))

/** @type {[RegExp, Function][]} */
const httpRoutes = /** @type {[string, Function][]} */ ([
	...Object.entries({
		'GET /api/server': (req) => serverInfo(user(req)),
		'POST /api/settings': async (req) => {
			const body = await readJson(req)
			if (body.owner !== undefined) ownerOnly(req, 'Only the owner changes their name')
			return inConfigTurn(() => saveSettings(body))
		},
		'POST /api/link': async (req) => {
			const own = user(req) === owner
			// A guest was admitted with their own invite key.
			const key = own ? ownerKey : keyIn(req)
			if (!key) throw Object.assign(new Error('Only the owner has the owner link'), { status: 403 })
			const { address, fix } = await reachableAt(req, { own })
			return {
				link: `${address ?? origin(req)}/#key=${key}`,
				local: `${origin(req)}/#key=${key}`,
				fix,
				serve: serveAt(),
			}
		},
		'POST /api/backup': async (req) => {
			ownerOnly(req, 'Only the owner backs up the house')
			return backup(field((await readJson(req)).folder, 'folder'))
		},
		'POST /api/restart': () => restartSoon('updating'),
		'POST /api/checkout/check': checkCheckout,
		'POST /api/update': updateServer,
		'GET /api/runners': () => runnerList(),
		'POST /api/runners': async (req) => {
			const body = await readJson(req)
			const { address } = await reachableAt(req, { own: user(req) === owner })
			return {
				...(await mintKey(String(body.name ?? ''), address ?? origin(req), body.key, user(req))),
				address,
				serve: serveAt(),
			}
		},
		'POST /api/runners/:name/rename': async (req, name) =>
			renameRunner(name, (await readJson(req)).name),
		'DELETE /api/runners/:name': (_req, name, url) =>
			revoke(name, url.searchParams.get('key') ?? undefined),
		'GET /api/invites': listInvites,
		'POST /api/invites': async (req) => {
			const body = await readJson(req)
			if (body.share !== undefined) await saveShare(body.share)
			const { address, fix } = await reachableAt(req)
			const made = await invite(String(body.name ?? '').trim(), address ?? origin(req), body.key)
			return {
				...made,
				message: inviteMessage(made.link, address),
				...(await inviteSharing(fix)),
			}
		},
		'POST /api/share': async (req) => ({ share: await saveShare((await readJson(req)).share) }),
		'DELETE /api/invites/:name': (_req, name, url) =>
			uninvite(name, url.searchParams.get('key') ?? undefined),
		'GET /api/runners/:name/logins': async (_req, name) => {
			if (!runners.isOnline(name)) throw new Error(`${name} is offline`)
			// A runner from before logins answers an op it doesn't know with nothing
			const providers = await runners.call(name, { op: 'login-providers' }, {})
			if (!providers) throw new Error(`${name} needs updating before it can log in from here`)
			return providers
		},
		/**
		 * A step of logging the runner's pi in to a provider: `provider` and `type` start one, `login` with an `answer`,
		 * `cancel` or nothing goes on with it. Answers, keys among them, pass through to the runner and are kept nowhere
		 */
		'POST /api/runners/:name/login': async (req, name, _url, res) => {
			if (!runners.isOnline(name)) throw new Error(`${name} is offline`)
			const body = await readJson(req)
			const left = new AbortController()
			res.once('close', () => left.abort())
			const signal = left.signal
			// A page that left, as on a reload, wants no answer; the runner gives its login up after a while
			const gone = (error) => {
				if (!signal.aborted) throw error
				return null
			}
			if (!body.login)
				return runners
					.call(
						name,
						{ op: 'login-start', provider: String(body.provider), type: String(body.type) },
						{ signal },
					)
					.catch(gone)
			return runners
				.call(
					name,
					{
						op: 'login-step',
						login: String(body.login),
						version: Number(body.version ?? -1),
						...(body.answer !== undefined
							? { answer: String(body.answer), asked: Number(body.asked) }
							: {}),
						...(body.cancel ? { cancel: true } : {}),
					},
					{ signal },
				)
				.catch(gone)
		},
		'GET /api/runners/:name/available': async (_req, name) => {
			if (!runners.isOnline(name)) throw new Error(`${name} is offline`)
			const { available, offered } = await runners.call(name, { op: 'available' }, {})
			if (offered) {
				await commit(async (tx) => {
					const runner = (await tx.doc(Runners))[name]
					if (runner) setOffers(runner, offered)
				})
			}
			return available
		},
		'GET /api/changes': async (_req, _id, url) => {
			if (release) return { commits: release.notes.map((subject) => ({ subject, at: release.at })) }
			const since = url.searchParams.get('since')
			if (since !== null && !/^[\da-f]{7,40}$/.test(since)) return { commits: [] }
			// An install has no git history; GitHub's, up to the newest, includes what an update brings
			if (install) {
				const head = looked.value.newest ?? install.commit
				return { commits: await commitsOf(install, head, since).catch(() => []) }
			}
			return {
				commits: await gitLog(...(since === null ? ['-n', '20', 'HEAD'] : [`${since}..HEAD`])),
			}
		},
		'GET /api/changes/coming': async () => ({ commits: await comingChanges() }),
		'GET /runner/bundle': () => bundle,
		'GET /api/threads': (req) => threadList(user(req)),
		'GET /api/threads/archived': (req) => threadList(user(req), true),
		'POST /api/threads': async (req) => createThread(await readJson(req), user(req)),
		'GET /api/draft': readDraft,
		'POST /api/draft': writeDraft,
		'GET /api/threads/:id': (req, id, url) => {
			const number = (name) =>
				url.searchParams.has(name) ? Number(url.searchParams.get(name)) : undefined
			return threadView(id, user(req), {
				after: number('after'),
				before: number('before'),
				last: number('last'),
				all: url.searchParams.has('all'),
			})
		},
		'POST /api/threads/:id/archive': async (req, id) => {
			const body = await readJson(req)
			return archiveThread(id, body.archived, body.key)
		},
		'POST /api/threads/:id/entries': async (req, id) =>
			sendEntry(id, user(req), await readJson(req)),
		'POST /api/threads/:id/withdraw': async (req, id) =>
			withdraw(id, user(req), (await readJson(req)).entry),
		'POST /api/threads/:id/fork': async (req, id) => forkThread(id, await readJson(req), user(req)),
		'GET /api/threads/:id/draft': readDraft,
		'POST /api/threads/:id/draft': writeDraft,
		'POST /api/threads/:id/title': async (req, id) => setTitle(id, await readJson(req)),
		'POST /api/threads/:id/tools': async (req, id) => setTools(id, await readJson(req)),
		'POST /api/threads/:id/mentions-only': async (req, id) =>
			setMentionsOnly(id, await readJson(req)),
		'POST /api/threads/:id/move': async (req, id) => moveAgent(id, await readJson(req)),
		'POST /api/threads/:id/typing': async (req, id) => {
			await conversation(id)
			const { typing: on, seq } = await readJson(req)
			await typing?.(id, user(req), on === true, Number.isSafeInteger(seq) ? seq : 0)
			return { typing: on === true }
		},
		'GET /api/threads/:id/images/:name': async (_req, id, url, res) =>
			serveImage(await conversation(id), url, res),
		'GET /api/messages/:id': (req, id, url) =>
			messageAt(
				url.searchParams.has('thread') ? `${url.searchParams.get('thread')}/${id}` : String(id),
				user(req),
			),
		'GET /api/threads/:id/trail': (_req, id, url) =>
			trail(id, {
				entry: url.searchParams.has('entry') ? Number(url.searchParams.get('entry')) : undefined,
			}),
		'POST /api/threads/:id/read': (req, id) => markRead(id, user(req)),
		'POST /api/threads/:id/stop': async (req, id) => {
			const working = await busy(id)
			await (await conversation(id)).abort(context)
			// Everyone in the thread sees who ended its work; the agents read it with what comes next
			if (working)
				await commit((tx) => append(tx, id, { author: user(req), body: 'stopped', stopped: true }))
			return { stopped: id }
		},
		'POST /api/threads/:id/compact': async (_req, id) => ({ compacted: await compact(id) }),
		'GET /api/conversations/:id': (_req, id, url) =>
			url.searchParams.has('entry')
				? wholeEntry(id, Number(url.searchParams.get('entry')))
				: conversationView(id),
		'GET /api/conversations/:id/prompt': (_req, id) => promptOf(id),
		'GET /api/read': (_req, _id, url) => sqlTables.serve(undefined, url.searchParams),
		'POST /api/read': async (req) => {
			ownerOnly(req, 'Only the owner remakes the SQL tables')
			return sqlTables.serve(undefined, new URLSearchParams(), await readJson(req))
		},
	}),
	...moduleHttpRoutes(),
]).map(([key, handle]) => [
	new RegExp(`^${key.replace(':id', String.raw`(?<id>\d+)`).replace(':name', '(?<name>[^/]+)')}$`),
	handle,
])

/** @returns {Generator<[string, Function]>} */
function* moduleHttpRoutes() {
	for (const module of modules) {
		if (!module.serve) continue
		for (const method of ['GET', 'POST']) {
			const serve = async (req, id, url) =>
				module.serve(
					id,
					url.searchParams,
					method === 'POST' ? await readJson(req) : undefined,
					user(req),
				)
			yield [`${method} /api/${module.name}`, (req, _id, url) => serve(req, undefined, url)]
			yield [`${method} /api/threads/:id/${module.name}`, serve]
		}
		if (module.remove)
			yield [
				`DELETE /api/${module.name}/:name`,
				(req, name, url) =>
					module.remove(name, url.searchParams.get('key') ?? undefined, user(req)),
			]
	}
}

await versionLoading

function runGit(args, timeout = 5000) {
	return new Promise((resolve, reject) =>
		execFile(
			'git',
			['-C', root, ...args],
			{ timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
			(error, out) => (error ? reject(error) : resolve(out.trim())),
		),
	)
}

/** git in the server's own folder; '' when it isn't a checkout, git is missing or the command fails */
function git(...args) {
	return runGit(args).catch(() => '')
}

/** The checkout's commits in `revisions`, newest first, as `{subject, at}` */
async function gitLog(...revisions) {
	const log = await git('log', '--format=%cI%x09%s', ...revisions)
	return (log ? log.split('\n') : []).map((line) => ({
		subject: line.slice(line.indexOf('\t') + 1),
		at: line.split('\t')[0],
	}))
}

/**
 * What an update brings that the house doesn't run yet: a staged release's notes, a global install's newer commits, or
 * a checkout's commits since it started, up to main as its last check fetched it
 */
async function comingChanges() {
	if (release)
		return (staged.value?.notes ?? []).map((subject) => ({ subject, at: staged.value.at }))
	if (install) {
		const { newest } = looked.value
		return newest ? await commitsOf(install, newest, install.commit).catch(() => []) : []
	}
	if (!checkout || !startedCommit) return []
	// Main's commits come only with an Update that can fast-forward to them; a restart brings just HEAD's
	return gitLog(
		'HEAD',
		...(lastCheck?.canUpdate ? ['refs/remotes/origin/main'] : []),
		`^${startedCommit}`,
	)
}

/** The checkout's last check, for what an update brings */
let lastCheck = null
/** Only a fresh fetch of main can tell Settings whether the checkout is current. */
async function checkCheckout() {
	if (!checkout) return null
	lastCheck = await standAgainstMain()
	return lastCheck
}
async function standAgainstMain() {
	try {
		await runGit(
			[
				'fetch',
				'--no-tags',
				'--no-prune',
				'--no-recurse-submodules',
				'--no-write-fetch-head',
				'--refmap=',
				'origin',
				'+refs/heads/main:refs/remotes/origin/main',
			],
			15_000,
		)
		const [counts, branch, status] = await Promise.all([
			runGit(['rev-list', '--left-right', '--count', 'HEAD...refs/remotes/origin/main']),
			runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
			runGit([
				'--no-optional-locks',
				'status',
				'--porcelain',
				'--untracked-files=normal',
				'--ignore-submodules=none',
			]),
		])
		const [ahead, behind] = counts.split(/\s+/).map(Number)
		return {
			ahead,
			behind,
			at: Date.now(),
			canUpdate: branch === 'main' && !status && !ahead && behind > 0,
		}
	} catch {
		return { error: "Couldn't check", at: Date.now() }
	}
}

async function updateServer(req) {
	ownerOnly(req, 'Only the owner updates the server')
	if (install) {
		const now = await fetchNewest(install)
		fetched.value = now === install.commit ? null : now
		return {
			commit: install.commit,
			staged: fetched.value,
			...(fetched.value && restartSoon(`updating to ${fetched.value.slice(0, 7)}`)),
		}
	}
	if (checkout) {
		const found = await checkCheckout()
		if (found?.error) throw Object.assign(new Error(found.error), { status: 502 })
		if (!found?.canUpdate)
			throw Object.assign(
				new Error('Update needs a clean checkout on main that can fast-forward'),
				{
					status: 409,
				},
			)
		await runGit(['merge', '--ff-only', '--no-autostash', 'refs/remotes/origin/main'], 0).catch(
			() => {
				throw Object.assign(new Error("Couldn't fast-forward main"), { status: 409 })
			},
		)
		const staged = await git('rev-parse', 'HEAD')
		return { staged, ...restartSoon(`updating to ${staged.slice(0, 7)}`) }
	}
	if (!release)
		throw Object.assign(
			new Error(
				'no release to update here: pull a checkout, or run the line that installed it again',
			),
			{
				status: 409,
			},
		)
	await stageNewest()
	return {
		release: release.tag,
		staged: staged.value?.tag ?? null,
		...(staged.value && restartSoon(`updating to ${staged.value.tag}`)),
	}
}

/**
 * An installed arbe, as the Arbe app keeps one, runs a release: a tag, named with its commit and notes in `.release`
 * beside bin.js. A newer one staged in the folder beside it, `<folder>.next`, takes over at the next restart, and the
 * one it replaced waits in `<folder>.old` until this one listens, for the Arbe app to go back to if it never does. A
 * checkout has neither and updates from its own files.
 */
const readRelease = (dir) => {
	try {
		const { tag, at, notes } = JSON.parse(readFileSync(path.join(dir, '.release'), 'utf8'))
		return {
			tag: String(tag),
			at: String(at ?? ''),
			notes: Array.isArray(notes) ? notes.map(String) : [],
		}
	} catch {
		return null
	}
}
const release = readRelease(root)
const nextDir = `${root}.next`
const staged = feed.source(release && readRelease(nextDir))
serverSources.push(staged)
if (release) {
	watchFiles(path.dirname(nextDir), (_event, name) => {
		if (name === path.basename(nextDir)) staged.value = readRelease(nextDir)
	}).unref()
}
/**
 * The newest release into `<folder>.next`, through the house.sh this release came with: the Arbe app keeps its own arbe
 * in `<data>/arbe-desktop/arbe`, and the same script checks the signature and whether the app is new enough
 */
const stageNewest = () =>
	new Promise((resolve, reject) =>
		execFile(
			'sh',
			[path.join(root, 'desktop', 'house.sh'), 'update'],
			{
				env: {
					...process.env,
					HOUSE_SCRIPT: '',
					XDG_DATA_HOME: path.dirname(path.dirname(root)),
				},
				timeout: 10 * 60_000,
			},
			(error, _out, err) => {
				if (error)
					return reject(
						Object.assign(new Error(err.trim().split(/\n/).at(-1) || error.message), {
							status: 502,
						}),
					)
				staged.value = readRelease(nextDir)
				resolve(staged.value)
			},
		),
	)
/** Puts the staged release where this one is, for the restart to start it; this one waits beside it to be deleted */
const takeStaged = () => {
	if (!staged.value || readRelease(nextDir)?.tag !== staged.value.tag) return
	rmSync(`${root}.old`, { recursive: true, force: true })
	renameSync(root, `${root}.old`)
	try {
		renameSync(nextDir, root)
	} catch (error) {
		renameSync(`${root}.old`, root)
		throw error
	}
	console.log(`restart: from ${release.tag} to ${staged.value.tag}`)
}

const install = release ? null : findInstall(root)
/** The commit a global install's package manager fetched, for the next restart to run */
const fetched = feed.source(null)
/**
 * What the last look at a global install's source found: a newer commit, the release tag of the commit it runs, once
 * GitHub's tags say it's one, and its failure, null once one ended. Pages hear of it only when that changes, not every
 * minute; a page that shows when it looked asks for it
 */
const looked = feed.source({ newest: null, tag: null, error: undefined })
let lookedAt = 0
serverSources.push(fetched, looked)
if (install) {
	const look = () =>
		newestOf(install).then(
			(found) => {
				lookedAt = Date.now()
				looked.value = {
					newest: found.newest && found.newest !== install.commit ? found.newest : null,
					tag: found.tag,
					error: null,
				}
			},
			(error) => {
				lookedAt = Date.now()
				looked.value = { ...looked.value, error: error.message }
			},
		)
	look()
	setInterval(look, 60_000).unref()
}
const checkout =
	!install &&
	!release &&
	gitDir &&
	(await git('rev-parse', '--show-toplevel')) === realpathSync(root)
		? existsSync(path.join(root, '.jj', 'repo'))
			? 'jj'
			: 'git'
		: null
/** When the checkout's HEAD last moved, so pages hear of it even if its code didn't change */
const headMoved = feed.source(0)
serverSources.push(headMoved)
if (checkout && gitDir) {
	const logs = path.resolve(gitDir, 'logs')
	let settling
	if (existsSync(logs))
		watchFiles(logs, (_event, name) => {
			if (name !== 'HEAD') return
			clearTimeout(settling)
			settling = setTimeout(() => (headMoved.value = Date.now()), 150)
		}).unref()
}

/** The client: client/client.html at /, client/welcome.html at /welcome, and every module and stylesheet beside it */
const types = {
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.woff2': 'font/woff2',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.webmanifest': 'application/manifest+json',
}
async function clientFile(pathname) {
	if (!/^\/(?:[\w-]+\/)*[\w.-]+$/.test(pathname)) return null
	const type = types[path.extname(pathname)]
	if (!type) return null
	// A module's client half is served beside it, at /modules/<name>/; its server half isn't
	const inModule = /^\/modules\/[\w-]+\//.test(pathname)
	if (inModule && pathname.endsWith('/server.js')) return null
	const body = await readFile(path.join(root, inModule ? '' : 'client', pathname)).catch(() => null)
	return body ? { type, body } : null
}
/** Browser packages resolve through Node, so npm's hoisted installs work too. */
const browserPackages = new Map([
	['solid-js', new URL('./', import.meta.resolve('solid-js'))],
	['@solidjs/web', new URL('./', import.meta.resolve('@solidjs/web'))],
	['@solidjs/html', new URL('./', import.meta.resolve('@solidjs/html'))],
	['@solidjs/signals', new URL('./dist/', import.meta.resolve('@solidjs/signals/package.json'))],
	['pele', new URL('./', import.meta.resolve('pele'))],
	['marked', new URL('./', import.meta.resolve('marked'))],
	['diff', new URL('./libesm/', import.meta.resolve('diff/package.json'))],
	['uqr', new URL('./', import.meta.resolve('uqr'))],
])
async function servePackage(req, res, pathname, head) {
	for (const [name, root] of browserPackages) {
		const prefix = `/packages/${name}/`
		if (!pathname.startsWith(prefix)) continue
		const file = new URL(`./${pathname.slice(prefix.length)}`, root)
		const body =
			file.href.startsWith(root.href) &&
			/\.m?js$/.test(file.pathname) &&
			(await readFile(file).catch(() => null))
		if (!body) break
		res.setHeader('Cache-Control', 'no-cache')
		return sendFile(req, res, types['.js'], body, head)
	}
	return respond(res, 404, { error: 'Not found' })
}

/** A file with its hash as its ETag: a page that already holds it gets a 304, so checking costs a round trip, not the file */
function sendFile(req, res, type, body, head) {
	const tag = `"${createHash('sha1').update(body).digest('base64url')}"`
	const held = (req.headers['if-none-match'] ?? '')
		.split(',')
		.map((one) => one.trim().replace(/^W\//, ''))
	if (held.includes(tag) || held.includes('*')) {
		res.writeHead(304, { ETag: tag })
		return res.end()
	}
	res.writeHead(200, { 'Content-Type': type, ETag: tag })
	res.end(head ? undefined : body)
}

function respond(res, status, value) {
	res.writeHead(status, { 'Content-Type': 'application/json' })
	res.end(JSON.stringify(value))
}

async function handleRequest(req, res, serve) {
	const url = new URL(req.url, 'http://localhost')
	if (!answersTo(req, serve))
		return respond(res, 421, { error: `This server doesn't answer to ${req.headers.host}` })
	const head = req.method === 'HEAD'
	const readOnly = req.method === 'GET' || head
	if (!readOnly && req.headers.origin && req.headers.origin !== origin(req))
		return respond(res, 403, {
			error: 'Cross-origin writes are refused; use the server’s own page',
		})
	if (url.pathname.startsWith('/api/')) {
		const sender = whoSent(req, serve)
		if (!sender) return respond(res, 401, { error: nobody(req) })
		senders.set(req, sender)
	}
	if (!readOnly && fromAgent(req)) return respond(res, 403, { error: agentRefused })
	if (req.method === 'POST' && url.pathname === '/api/me') {
		const given = bearerKey(req)
		const me = senderForKey(given)
		if (!me) return respond(res, 403, { error: 'That key opens nothing here' })
		const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''
		res.setHeader(
			'Set-Cookie',
			`${keyCookie()}=${given}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}`,
		)
		return respond(res, 201, { me })
	}
	if (req.method === 'OPTIONS') {
		res.writeHead(204)
		return res.end()
	}
	if (readOnly) {
		const answer = (type, body) => sendFile(req, res, type, body, head)
		if (
			url.pathname === '/' ||
			url.pathname === '/welcome' ||
			(/\.(js|css)$/.test(url.pathname) && url.pathname !== '/runner/updater.js')
		)
			res.setHeader('Cache-Control', 'no-cache')
		// Fonts never change under their name, so a page reloading doesn't fetch them again
		if (url.pathname.startsWith('/fonts/')) res.setHeader('Cache-Control', 'max-age=604800')
		if (url.pathname === '/')
			return answer(
				'text/html; charset=utf-8',
				await readFile(new URL('../client/client.html', import.meta.url)),
			)
		if (url.pathname === '/welcome')
			return answer(
				'text/html; charset=utf-8',
				// On a public site the page stands alone; here it links back to the house
				(await readFile(new URL('../client/welcome.html', import.meta.url), 'utf8')).replace(
					' hidden data-house',
					'',
				),
			)
		if (url.pathname.startsWith('/packages/')) return servePackage(req, res, url.pathname, head)
		const file = await clientFile(url.pathname)
		if (file) return answer(file.type, file.body)
		if (url.pathname === '/runner/updater.js') return answer(types['.js'], updater)
		if (url.pathname === '/connect-runner')
			return answer('text/plain; charset=utf-8', runnerScript(origin(req)))
	}
	const key = `${req.method} ${url.pathname}`
	for (const [pattern, handle] of httpRoutes) {
		const match = pattern.exec(key)
		if (!match) continue
		try {
			const { id, name } = match.groups ?? {}
			const param = id !== undefined ? Number(id) : name && decodeURIComponent(name)
			const result = await handle(req, param, url, res)
			if (res.headersSent) return
			// A body too big to hold comes as pieces, sent as they're made
			if (result?.[Symbol.asyncIterator]) {
				res.writeHead(200, { 'Content-Type': 'application/json' })
				return await pipeline(result, res).catch((error) =>
					console.error(`${key}: ${error.message}`),
				)
			}
			respond(
				res,
				req.method === 'POST' ? 201 : 200,
				req.method !== 'GET' && result && typeof result === 'object' && !Array.isArray(result)
					? { ...result, seq: feed.seq(), boot: feed.boot() }
					: result,
			)
		} catch (error) {
			console.error(key, error)
			for (const module of modules) module.error?.(error, error.status ?? 400)
			respond(res, error.status ?? 400, { error: errorLine(error) })
		}
		return
	}
	respond(res, 404, { error: 'Not found' })
}

/** Finds bun or Node, then hands over to the updater, which keeps the runner up to date with this server */
/** Its first two lines are how the Arbe app knows arbe, before it sends the owner key (desktop main.go arbeSays) */
const runnerScript = (server) => `#!/bin/sh
# Connects a machine without arbe to the arbe server at ${server}, with a key from \`arbe key laptop\` there:
#   curl -fsSL ${server}/connect-runner | ARBE_KEY=air_… sh -s -- --dir ~/code [--name laptop] [--read-only] [--no-update]
set -e
if command -v bun >/dev/null 2>&1; then
  run=bun
elif node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >/dev/null 2>&1; then
  run=node
else
  echo "arbe's runner needs Node 24 or newer: https://nodejs.org/en/download" >&2
  exit 1
fi
data="\${XDG_DATA_HOME:-$HOME/.local/share}/arbe"
mkdir -p "$data"
if [ -n "$ARBE_KEY" ]; then
  config="\${XDG_CONFIG_HOME:-$HOME/.config}/arbe"
  name=
  named=
  next_name=
  for arg do
    if [ -n "$next_name" ]; then name=$arg; next_name=; continue; fi
    case "$arg" in
      --name) named=1; next_name=1 ;;
      --name=*) named=1; name=\${arg#--name=} ;;
    esac
  done
  if [ -z "$named" ]; then
    name=$("$run" -e "process.stdout.write(require('node:os').hostname())")
    set -- "$@" --name "$name"
  fi
  case "$name" in ''|*[!a-zA-Z0-9._-]*) echo 'Invalid runner name' >&2; exit 1 ;; esac
  mkdir -p "$config"
  keyfile="$config/key.$name"
  (umask 077 && printf %s "$ARBE_KEY" > "$keyfile")
  set -- "$@" --key-file "$keyfile"
fi
curl -fsSL "${server}/runner/updater.js" -o "$data/runner-updater.mjs"
printf "Next time, without curl: %s '%s' '%s'" "$run" "$data/runner-updater.mjs" '${server}'
for arg do printf " '%s'" "$(printf %s "$arg" | sed "s/'/'\\\\''/g")"; done
printf '\\n'
exec "$run" "$data/runner-updater.mjs" "${server}" "$@"
`

// ── Feed views ────────────────────────────────────────────────────────────

/** The house's runners, or just those `only` names that still have a key */
async function runnerList(only = undefined) {
	const [all, last] = [await work(), await known()]
	const makers = (await harness.snapshot(Makers, context)) ?? {}
	const names = Object.keys(await keys())
	return (only ? names.filter((name) => only.includes(name)) : names).map((name) => {
		const { models, offers, levels, ...runner } = last[name] ?? {}
		const here = all.filter((job) => job.runner === name)
		/** Its agents' statuses, by row: a bot's name, or `provider/id@runner` whatever its thinking */
		const agents = {}
		for (const job of here)
			if (job.row) agents[job.row] = busiest([agents[job.row], job.status].filter(Boolean))
		return {
			name,
			...runner,
			...(lent?.name === name && { own: true }),
			/** The guest who made it; the owner's runners have none */
			...(makers[name] && { by: makers[name] }),
			offers: offers ?? [],
			models: Object.keys(models ?? {}),
			/** Each model's thinking levels, as pi cycles them: those it has run, then what it reports for its offers and default */
			levels: {
				...Object.fromEntries(
					Object.entries(models ?? {}).map(([ref, model]) => [
						ref,
						getSupportedThinkingLevels(model),
					]),
				),
				...levels,
			},
			online: runners.isOnline(name),
			calls: runners.working(name),
			status: busiest(here.map((job) => job.status)),
			agents,
			busy: new Set(here.filter((job) => job.status === 'working').map((job) => job.thread)).size,
			outdated: Boolean(runner.version) && runner.version !== bundle.version,
			/** Told to update, and gone to do it */
			updating: runners.updating(name),
		}
	})
}

feed.define('runners', {
	keyOf: (row) => row.name,
	all: () => runnerList(),
	/** A call starting or ending rereads its runner's row alone */
	rows: async (names) => {
		const found = new Map((await runnerList(names)).map((row) => [row.name, row]))
		return names.map((name) => [name, found.get(name) ?? null])
	},
	sources: [presence, runnerCalls],
	match: (change) => {
		if (change.type === 'task') return runsOnRunner(change.value.kind)
		if (change.type === 'document')
			return [
				'arbe.runners',
				'arbe.keys',
				'arbe.makers',
				'arbe.lent',
				AgentDoc.definition.kind,
			].includes(change.record.kind)
		return false
	},
})

/** Which threads a commit change touches: `true` for all, a list of thread ids, or `false` */
function threadMatch(change) {
	if (change.type === 'conversation') {
		const { id, owner } = change.value
		if (!owner) return movedFamilies?.size ? [...movedFamilies] : [id]
		const threadId = agentThreads.get(id)
		return threadId ? [threadId] : false
	}
	if (change.type === 'entry')
		return change.value.kind.startsWith('arbe.') ? [change.value.conversationId] : false
	if (change.type === 'task')
		return isWork(change.value.kind) ? [change.value.conversationId] : false
	if (change.type === 'document') {
		const { kind } = change.record
		if (kind === 'arbe.thread')
			return movedFamilies?.size
				? [...new Set([change.conversationId, ...movedFamilies])]
				: [change.conversationId]
		if (kind === AgentDoc.definition.kind) {
			const threadId = agentThreads.get(change.conversationId)
			return threadId ? [threadId] : true
		}
		if (kind === 'arbe.bots' || kind === 'arbe.runners') return true
	}
	return false
}
for (const name of ['threads', 'archived']) {
	const archived = name === 'archived'
	feed.define(name, {
		perViewer: true,
		all: (viewer) => threadList(viewer, archived),
		rows: (ids, viewer) => threadRows(ids, viewer, archived),
		match: threadMatch,
		sources: [presence],
	})
}
feed.define('thread/', {
	perViewer: true,
	keyOf: (row) => row.key,
	sources: [presence],
	all: async (viewer, param, _query, state) => {
		const id = Number(param)
		if (!placed.has(id)) return []
		const first = state.minId === undefined
		const page = await windowOf(
			await conversation(id),
			first ? { last: FIRST } : { after: state.minId - 1 },
		)
		if (first) {
			state.minId = page.entries[0]?.id ?? 0
			state.seed = page.seed
			state.earlier = page.earlier
		}
		const { entries, ...meta } = await threadPage(id, viewer, page.entries, state.seed)
		return [
			{ key: 'thread', ...meta, earlier: state.earlier },
			...entries.map((entry) => ({ key: entry.id, ...entry })),
		]
	},
	match: (change, param) => {
		const hit = threadMatch(change)
		return hit === true || (hit && hit.includes(Number(param)))
	},
})

/** Your draft in a thread, or `new`: as `draftIn` reads it, with the `page` that saved it last, or the key it was `sent` under */
feed.define('draft/', {
	perViewer: true,
	keyOf: () => 'draft',
	all: async (viewer, param) => {
		const draft = await harness.snapshot(Draft, draftOf(param, viewer), context)
		return [
			{ key: 'draft', draft: draft && shownDraft(draft), page: draft?.page, sent: draft?.sent },
		]
	},
	match: (change, param, state) =>
		change.type === 'document' &&
		change.record.kind === 'arbe.draft' &&
		change.record.key === draftOf(param, state.viewer),
})

/** A thread's trail, its newest steps, for the Director tab */
feed.define('trail/', {
	all: (_viewer, param) => trail(Number(param)),
	match: (change, param) =>
		change.type === 'entry' &&
		change.value.kind === TRAIL &&
		/** @type {any} */ (change.value.data).thread === Number(param),
})

/** The newest runner events, by key, for the house's `events` view; nothing keeps them past a restart */
const runnerEvents = feed.sourceMap()
let runnerEventsSeen = 0
const heardRunner = (event) => {
	runnerEvents.set(`runner-${++runnerEventsSeen}`, event)
	for (const old of [...runnerEvents.keys()].slice(0, -50)) runnerEvents.delete(old)
}
/** Whether an event is in a view's scope: `?thread=12` that thread, `?under=12` it and every thread below it, else all */
const inEvents = (event, query) =>
	inScope(
		{
			thread: Number(query.get('thread')) || undefined,
			under: Number(query.get('under')) || undefined,
		},
		event.thread,
		descendants,
	)
/** How many events a view keeps for whoever subscribes next */
const EVENTS_KEPT = 200
/**
 * The house's events as they happen (client/events.js EVENTS): each `{id, kind, at, text, thread?, entry?, runner?, …}`
 * (core.houseEvent),
 * the newest EVENTS_KEPT kept, from when the view was first asked for. A thread's come from its trail; a runner's only
 * to the whole house's view.
 */
feed.define('events', {
	sources: [runnerEvents],
	all: (_viewer, _param, _query, state) => [...state.rows.values()].map((kept) => kept.row),
	rows: async (keys, _viewer, _param, query, state) => {
		const found = []
		for (const key of keys) {
			if (typeof key === 'string') {
				const event = runnerEvents.get(key)
				if (event && inEvents(event, query)) found.push([key, { id: key, ...event }])
				continue
			}
			const step = (await storage.entry(key, context))?.entry.data
			if (step && inEvents(step, query))
				found.push([key, { id: key, ...(await core.houseEvent(step)) }])
		}
		const held = [...state.rows.keys(), ...found.map(([key]) => key)]
		const dropped = held.slice(0, -EVENTS_KEPT)
		for (const old of dropped) found.push([old, null])
		// Events that fell off aren't deletions a reconnect could replay: one from before now starts over
		if (dropped.length) state.sinceSeq = state.seq + 1
		return found
	},
	match: (change, _param, state) =>
		change.type === 'entry' &&
		change.value.kind === TRAIL &&
		EVENTS[/** @type {any} */ (change.value.data).kind]?.of === 'thread' &&
		inEvents(change.value.data, state.query) && [change.value.id],
})

feed.define('server', {
	perViewer: true,
	keyOf: () => 'server',
	all: async (viewer) => [{ key: 'server', ...(await serverInfo(viewer)) }],
	sources: serverSources,
	match: (change) =>
		(change.type === 'conversation' && !change.value.owner) ||
		(change.type === 'document' && change.record.kind === 'arbe.keys'),
})

const committed = modules.flatMap((module) => module.committed ?? [])
const entryStored = modules.flatMap((module) => module.entryStored ?? [])
const documentStored = modules.flatMap((module) => module.documentStored ?? [])
const endedHooks = modules.flatMap((module) => module.ended ?? [])
/** Told when a runner comes online, `true`, or goes offline, `false`, with the house event that is (lib/util.js runnerEvent) */
const runnerHooks = modules.flatMap((module) => module.runner ?? [])
/** Once the house is stopping, a runner going with it is no news */
const tellRunner = (name, online) => {
	if (stopping) return
	const event = runnerEvent(name, online)
	heardRunner(event)
	for (const hook of runnerHooks) {
		const hearing = Promise.resolve()
			.then(() => hook(name, online, event))
			.catch((error) => console.error(error))
			.finally(() => heard.delete(hearing))
		heard.add(hearing)
	}
}
const renamedHooks = modules.flatMap((module) => module.renamedRunner ?? [])
const uninvitedHooks = modules.flatMap((module) => module.uninvited ?? [])
harness.observeCommits({
	advance: (publication) => {
		// A throw here would end Pi's telling us of commits at all: a module's trouble stays its own
		for (const hook of committed)
			try {
				hook(publication)
			} catch (error) {
				console.error(error)
			}
		const ended = new Set()
		movedFamilies = new Set()
		for (const change of publication.changes) {
			if (change.type === 'entry' && change.value.kind === KIND)
				facts.set(change.value.conversationId, null)
			if (change.type === 'document') {
				if (change.record.kind === Thread.definition.kind) facts.set(change.conversationId, null)
				if (change.record.kind === AgentDoc.definition.kind)
					facts.set(agentThreads.get(change.conversationId), null)
			}
			if (
				change.type === 'document' &&
				change.kind === 'change' &&
				change.record.kind === 'arbe.thread'
			)
				place(change.conversationId, change.value)
			else if (change.type === 'task') {
				const { id, kind, conversationId, state } = change.value
				if (!isWork(kind)) continue
				const tasks = workIn.get(conversationId) ?? new Set()
				if (state.status !== 'terminal') workIn.set(conversationId, tasks.add(id))
				else {
					tasks.delete(id)
					if (tasks.size) continue
					workIn.delete(conversationId)
					ended.add(conversationId)
				}
			}
			if (change.type === 'entry') for (const hook of entryStored) hook(change.value)
			else if (change.type === 'document' && change.kind === 'change')
				for (const hook of documentStored) hook(change)
		}
		feed.onCommit(publication)
		movedFamilies = null
		for (const threadId of ended)
			busy(threadId)
				.then(async (working) => {
					if (!working) for (const hook of endedHooks) await hook(threadId)
				})
				.catch((error) => console.error(error))
	},
	end: () => {},
})

// Work resumes and modules start only now that every commit is heard: one stored before would never reach a feed or a module
const [allConvs, knownRunners] = await Promise.all([conversations(), known()])
const topConvs = allConvs.filter((conv) => !conv.owner)
const topDocs = await Promise.all(topConvs.map((conv) => thread(conv.id)))
for (let index = 0; index < topConvs.length; index++) {
	records.set(topConvs[index].id, topConvs[index])
	place(topConvs[index].id, topDocs[index], topConvs[index])
}
for (const [name, runner] of Object.entries(knownRunners)) provide(name, runner.models)
// Only readers wait for the worker. Don't warm a thread from a snapshot a commit has already invalidated.
const filling = sqlTables
	.exact((all) => {
		for (const [id, row] of listFacts(all)) if (!facts.has(id)) facts.set(id, row)
	})
	.catch((error) => console.error(`First read of the tables: ${error.message}`))
harness.resume()
sqlTables.start()
for (const module of modules) await module.start?.()

/** Messages a thread opens on: few, so it shows at once, with only their agents' turns */
const FIRST = 15

/** Where an agent's conversation reaches far enough back for the messages from `from` on: a turn before them */
const covers = (entries, from) =>
	entries.some(
		(entry) =>
			entry.kind === DELIVERY && entry.data?.held?.length && Math.max(...entry.data.held) < from,
	)
/**
 * Where an agent's newest compaction cuts the thread: the summary, and `first`, the first message of the first
 * delivery it still reads whole; `null` before any compaction. Found by its head, so its turns needn't be sent.
 */
async function cutOf(handle, agent) {
	const marker = await commit((tx) => tx.latestHeadMarker(agent))
	if (marker?.kind !== 'pi.compaction') return null
	const kept = await firstIn(
		(cursor) =>
			handle.entries({ minEntryId: marker.head, order: 'ascending' }, 20, cursor, context),
		(entry) => entry.kind === DELIVERY,
	)
	const held = /** @type {any} */ (kept?.data)?.held ?? []
	return held.length
		? { id: marker.id, model: marker.model?.map(visible), first: Math.min(...held) }
		: null
}
/**
 * What an agent does now, from its `pi.live`: whether it runs, the message it's writing, its tools with their
 * arguments, and the delivery it answers, its run's newest, a steer's once it steered
 */
async function liveOf(handle, { run, generation, tools = [] } = {}) {
	const recent =
		run || tools.length
			? (await handle.entries({ order: 'descending' }, 20, undefined, context)).items
			: []
	const calls = recent
		.flatMap((entry) => (entry.model?.[0]?.role === 'assistant' ? entry.model[0].content : []))
		.filter((block) => block.type === 'toolCall')
	const first = run?.first ?? 0
	const delivery =
		run &&
		(recent.find((entry) => entry.kind === DELIVERY && entry.id >= first) ??
			(await firstIn(
				(cursor) =>
					handle.entries({ minEntryId: first, order: 'descending' }, 100, cursor, context),
				(entry) => entry.kind === DELIVERY,
			)))
	return {
		run: Boolean(run),
		message: generation?.message ?? null,
		tools: tools.map(({ callId, name, status }) => ({
			callId,
			name,
			status,
			args: calls.find((call) => call.id === callId)?.arguments,
		})),
		...(delivery && { delivery: { id: delivery.id, held: delivery.data.held } }),
	}
}
/** An agent's entry as a page shows it, keyed by its agent; with `cut`, a long tool result keeps only its start */
const agentEntry = (
	agent,
	/** @type {import("@earendil-works/pi-durable").EntryRecord} */ { id, kind, model, data, head },
	cut = false,
) => ({
	key: `${agent}/${id}`,
	agent,
	id,
	kind,
	model: model?.map((message) => (cut ? shortened(visible(message), kind) : visible(message))),
	data,
	head,
})
/** Text longer than this comes to a page as its first OUTPUT_START characters, with `length` its whole length */
const OUTPUT_LONG = 2000
const OUTPUT_START = 200
/** Tools whose arguments a page only shows, inside the step, so a long one can come cut */
const SHOWN_ARGS = new Set(['bash', 'read', 'write', 'edit', 'codemode'])
const textOf = (content) =>
	typeof content === 'string'
		? content
		: content.map((block) => (block.type === 'text' ? block.text : '')).join('')
/** Content whose text runs long, as its start in one text block, and its whole length; null when it's short */
const cutContent = (content) => {
	const text = textOf(content)
	if (text.length <= OUTPUT_LONG) return null
	return {
		content: [
			{ type: 'text', text: text.slice(0, OUTPUT_START) },
			...(Array.isArray(content) ? content.filter((block) => block.type !== 'text') : []),
		],
		length: text.length,
	}
}
/** A tool call with each long string argument cut to its start, and the whole arguments' length; as is when none is */
const cutCall = (block) => {
	if (!SHOWN_ARGS.has(block.name) || !block.arguments) return block
	let cut = false
	const args = Object.fromEntries(
		Object.entries(block.arguments).map(([key, value]) => {
			if (typeof value !== 'string' || value.length <= OUTPUT_LONG) return [key, value]
			cut = true
			return [key, value.slice(0, OUTPUT_START)]
		}),
	)
	return cut ? { ...block, arguments: args, length: JSON.stringify(block.arguments).length } : block
}
/**
 * An entry as a thread's first open sends it, which shows its long parts only once a step or summary is opened: a tool's
 * output, a thought, a call's long arguments and an old compaction's summary come as their start, and an answer
 * without what a page never reads (its provider's ids, its usage beyond the total). The page fetches an entry whole when
 * someone opens it.
 */
const shortened = (message, kind) => {
	if (kind === 'pi.compaction' || message.role === 'toolResult')
		return Array.isArray(message.content) || typeof message.content === 'string'
			? { ...message, ...cutContent(message.content) }
			: message
	if (message.role !== 'assistant') return message
	const {
		api: _api,
		responseId: _responseId,
		rawStopReason: _rawStopReason,
		providerThinkingLevel: _providerThinkingLevel,
		durationMs: _durationMs,
		usage,
		...kept
	} = message
	return {
		...kept,
		...(usage && {
			usage: {
				totalTokens:
					usage.totalTokens ||
					(usage.input ?? 0) +
						(usage.output ?? 0) +
						(usage.cacheRead ?? 0) +
						(usage.cacheWrite ?? 0),
			},
		}),
		content: Array.isArray(message.content)
			? message.content.map((block) =>
					block.type === 'thinking' && block.thinking?.length > OUTPUT_LONG
						? {
								...block,
								thinking: block.thinking.slice(0, OUTPUT_START),
								length: block.thinking.length,
							}
						: block.type === 'toolCall'
							? cutCall(block)
							: block,
				)
			: message.content,
	}
}
/**
 * An agent's newest cut as a page gets it: its summary whole once the thread's messages on screen reach it, where it
 * becomes the memory lines or summary row; above them, only its start, and a wider view sends it whole
 */
async function cutRow(handle, agent, from) {
	const cut = await cutOf(handle, agent)
	if (!cut || cut.first >= from) return cut
	return { ...cut, model: cut.model?.map((message) => shortened(message, 'pi.compaction')) }
}
/** One of an agent's rows, by key: `<agent>/live`, `<agent>/cut`, or `<agent>/<entry>`, null if it shows none */
async function agentRow(key, state) {
	const [agent, what] = key.split('/').map(Number)
	const handle = await harness.conversation(agent, context)
	if (!handle) return null
	if (key.endsWith('/live'))
		return { key, agent, live: await liveOf(handle, state.lives.get(agent)) }
	if (key.endsWith('/cut')) return { key, agent, cut: await cutRow(handle, agent, state.from) }
	const [entry] = (
		await handle.entries({ minEntryId: what, order: 'ascending' }, 1, undefined, context)
	).items
	return entry?.id === what && entry.kind !== 'pi.system' ? agentEntry(agent, entry, true) : null
}
/** An agent's live work, its cut, and its conversation newest first, back to the delivery before `from`, then oldest first */
async function agentRows(agent, from, live) {
	const handle = await harness.conversation(agent, context)
	if (!handle) return []
	const entries = []
	for (let cursor; ;) {
		const page = await handle.entries({ order: 'descending' }, 50, cursor, context)
		entries.push(...page.items)
		if (!page.next || covers(page.items, from)) break
		cursor = page.next
	}
	return [
		{ key: `${agent}/live`, agent, live: await liveOf(handle, live) },
		{ key: `${agent}/cut`, agent, cut: await cutRow(handle, agent, from) },
		...entries
			.reverse()
			.filter((entry) => entry.kind !== 'pi.system')
			.map((entry) => agentEntry(agent, entry, true)),
	]
}
/**
 * An agent's `pi.live` for a view to read, as Pi adopts each change: its streamed progress is stored, and so reaches
 * commit publications, only about a second later, too late for words coming in
 */
async function followLive(state, agent) {
	if (state.lives.has(agent)) return
	state.lives.set(agent, {})
	const watch = await harness.watchDoc(LiveDoc, agent, context)
	if (!watch) return
	if (state.dropped) return void watch.stop()
	state.watches.push(watch)
	state.lives.set(agent, watch.value)
	watch.start(async (call) => {
		if (call.kind !== 'value') return
		state.lives.set(agent, call.value)
		state.touch([`${agent}/live`])
	})
}
/**
 * A thread's agents, by conversation, which stays as an agent switches model or runner: each one's turns as far back
 * as the thread's newest page, or as message `?from=`, its newest compaction's cut, and what it does now
 */
feed.define('agents/', {
	keyOf: (row) => row.key,
	all: async (_viewer, param, query, state) => {
		const id = Number(param)
		const agents = placed.has(id)
			? Object.values((await thread(id))?.agents ?? {}).map((agent) => agent.conversation)
			: []
		state.agents = new Set(agents)
		state.lives ??= new Map()
		state.watches ??= []
		let from = Number(query.get('from'))
		if (!query.has('from')) {
			const { entries, earlier } = await windowOf(await conversation(id), { last: FIRST })
			from = earlier ? (entries[0]?.id ?? 0) : 0
		}
		state.from = from
		return (
			await Promise.all(
				agents.map(async (agent) => {
					await followLive(state, agent)
					return agentRows(agent, from, state.lives.get(agent))
				}),
			)
		).flat()
	},
	rows: (keys, _viewer, _param, _query, state) =>
		Promise.all(keys.map(async (key) => [key, await agentRow(key, state)])),
	match: (change, param, state) => {
		if (change.type === 'document' && change.record.kind === 'arbe.thread')
			return (
				change.conversationId === Number(param) &&
				Object.values(change.value?.agents ?? {}).some(
					(agent) => !state.agents.has(agent.conversation),
				)
			)
		if (change.type !== 'entry' || !state.agents.has(change.value.conversationId)) return false
		const { conversationId: agent, id, kind } = change.value
		return [
			`${agent}/${id}`,
			`${agent}/live`,
			...(kind === 'pi.compaction' ? [`${agent}/cut`] : []),
		]
	},
	drop: (state) => {
		state.dropped = true
		for (const watch of state.watches ?? []) void watch.stop()
	},
})
/**
 * A model message as a page shows it: without the provider's diagnostics, the signatures that let it check its own
 * thinking and the bytes of its images, which are most of a turn's bytes and nothing a person reads there; an image
 * someone sent is in the thread's message
 */
const visible = (message) => {
	const { diagnostics: _, ...shown } = message
	if (!Array.isArray(shown.content)) return shown
	return {
		...shown,
		content: shown.content.map(({ thinkingSignature: _, textSignature: __, data, ...block }) =>
			block.type === 'image' ? block : { ...block, ...(data !== undefined && { data }) },
		),
	}
}

// ── Runner keys ───────────────────────────────────────────────────────────

/**
 * A new key, `prefix` and 24 random bytes; with a caller's request key, made from it and the owner key instead, so a
 * retry gets the same key again without the store ever holding it
 */
const newKey = (prefix, requestKey, ...about) =>
	`${prefix}${(requestKey === undefined
		? randomBytes(24)
		: createHmac('sha256', ownerKey)
				.update(JSON.stringify([prefix, ...about, scopedKey('key', requestKey)]))
				.digest()
				.subarray(0, 24)
	).toString('base64url')}`
/** A localhost address as another machine dials it while HOST=0.0.0.0 opens the server to the network: this machine's
 * tailnet IP, or its first other one; null when it isn't one or there's none */
function onNetwork(server) {
	if (process.env.HOST !== '0.0.0.0' || !loopback(new URL(server).hostname)) return null
	const interfaces = os.networkInterfaces()
	const address = [...(interfaces.tailscale0 ?? []), ...Object.values(interfaces).flat()].find(
		(net) => net.family === 'IPv4' && !net.internal,
	)?.address
	return address ? server.replace(new URL(server).hostname, address) : null
}
/** The addresses `tailscale serve` gives the Serve port, asked each time since Serve changes without us: the
 * machine's own, like `https://box.tailnet.ts.net`, and a Tailscale Service's, like `https://arbe.tailnet.ts.net`, which
 * only the house's own tailnet reaches; each null without Tailscale or a Serve pointing here */
const servedAt = () =>
	new Promise((resolve) => {
		const none = { machine: null, service: null }
		if (!servePort) return resolve(none)
		execFile('tailscale', ['serve', 'status', '--json'], { timeout: 3000 }, (error, out) => {
			if (error) return resolve(none)
			const here = new RegExp(
				String.raw`^(?:https?://)?(?:127\.0\.0\.1|localhost|\[::1\])?:?${servePort}/?$`,
			)
			const addressIn = ({ TCP = {}, Web = {} } = {}) => {
				const found = Object.entries(Web).find(([, { Handlers = {} }]) =>
					Object.values(Handlers).some((handler) => here.test(String(handler?.Proxy ?? ''))),
				)?.[0]
				if (!found) return null
				const [, host, at] = /^(.+):(\d+)$/.exec(found) ?? []
				const secure = TCP[at]?.HTTPS
				const plain = (secure && at === '443') || (!secure && at === '80')
				return `${secure ? 'https' : 'http'}://${host}${plain ? '' : `:${at}`}`
			}
			try {
				const { Services = {}, ...machine } = JSON.parse(out)
				resolve({
					machine: addressIn(machine),
					service: Object.values(Services).map(addressIn).find(Boolean) ?? null,
				})
			} catch {
				resolve(none)
			}
		})
	})
/** Why Serve gives no address, as the one step that fixes it: Tailscale isn't running here, MagicDNS or HTTPS is off
 * for the tailnet, or Serve doesn't point at this house yet, which on Linux only root or Tailscale's operator may change */
const serveFix = () =>
	new Promise((resolve) => {
		execFile('tailscale', ['status', '--json'], { timeout: 3000 }, (error, out) => {
			if (error) return resolve('tailscale')
			try {
				const status = JSON.parse(out)
				if (status.BackendState !== 'Running') return resolve('tailscale')
				if (!status.CurrentTailnet?.MagicDNSEnabled) return resolve('magicdns')
				if (!status.CertDomains?.length) return resolve('https')
			} catch {
				return resolve('tailscale')
			}
			if (process.platform !== 'linux' || process.getuid() === 0) return resolve('serve')
			execFile('tailscale', ['debug', 'prefs'], { timeout: 3000 }, (error, out) => {
				try {
					const { OperatorUser = '' } = JSON.parse(out)
					const me = [os.userInfo().username, String(process.getuid())]
					resolve(error || me.includes(OperatorUser) ? 'serve' : 'operator')
				} catch {
					resolve('serve')
				}
			})
		})
	})
/** The address someone on another machine opens this house at, for the links that bring them in: Serve's, else the one
 * this request came by unless only this machine reaches it, and why nobody else can when that's null. A friend on
 * another tailnet reaches only the machine, never a Tailscale Service, so a Service comes first only for `own`, the
 * owner's own devices, and alone it gives others the fix 'service'. `address` in arbe.json wins over all of it, for a
 * Serve this machine's tailscale doesn't see, like a Service hosted by another node here */
const reachableAt = async (req, { own = false } = {}) => {
	if (settings.config.address) return { address: settings.config.address, fix: null }
	const { machine, service } = await servedAt()
	const served = own ? (service ?? machine) : machine
	if (served) return { address: served, fix: null }
	if (service) return { address: null, fix: 'service' }
	const came = loopbackHost(req) ? onNetwork(origin(req)) : origin(req)
	return { address: came, fix: came === null ? await serveFix() : null }
}
/** The owner link as the house's own machine prints it: at the address another machine opens, else how to make one */
const ownerLink = async (here) => {
	const { machine, service } = await servedAt()
	const address = settings.config.address || (service ?? machine ?? onNetwork(here))
	return address
		? { link: `${address}/#key=${ownerKey}`, fix: null }
		: { link: null, fix: await serveFix() }
}
function checkRunnerName(name) {
	if (!/^[\w.-]+$/.test(name))
		throw new Error('name the runner: letters, digits, dot, dash or underscore')
}
/**
 * A new key for a runner, replacing its old one, whose runner is cut off, and the commands that connect it to `server`.
 */
async function mintKey(name, server, requestKey, by = owner) {
	checkRunnerName(name)
	const key = newKey('air_', requestKey, name, by)
	const replaced = await commit(async (tx) => {
		const [all, makers] = [await tx.doc(Keys), await tx.doc(Makers)]
		const was = all[name]
		all[name] = sha256(key)
		// The owner's name can change, so a runner without a maker is theirs whatever they're called
		if (by === owner) delete makers[name]
		else makers[name] = by
		return was !== all[name]
	})
	if (replaced) runners.kick(name, 4001, `${name}'s key was replaced`)
	// A runner last seen in a Docker box gets its box back
	const box = Boolean((await known())[name]?.box)
	const docker = box ? ' --docker' : ''
	return {
		name,
		key,
		box,
		arbe: `ARBE_KEY=${key} arbe runner --server ${server} --name ${name}${docker}`,
		connect: `curl -fsSL ${server}/connect-runner | ARBE_KEY=${key} sh -s -- --name ${name} --dir .${docker}`,
	}
}
async function revoke(name, requestKey) {
	const result = await once(
		scopedKey(`revoke ${name}`, requestKey),
		`revoke ${name}`,
		async (tx) => {
			const all = await tx.doc(Keys)
			if (!all[name]) throw Object.assign(new Error(`No runner named ${name}`), { status: 404 })
			delete all[name]
			return { revoked: name }
		},
	)
	runners.kick(name, 4001, `${name} was revoked`)
	return result
}
/**
 * A runner called something else from now on, as Tailscale renames a machine: in one commit its key and record, the
 * agents and bots that run on it, the tasks and picks that ask it, and the server's own runner's name move to `to`.
 * Connected, it keeps working under the new name; offline, it takes it on its next connect. Old messages keep theirs.
 */
async function renameRunner(from, to) {
	to = String(to ?? '').trim()
	checkRunnerName(to)
	if (to === from) return { name: to }
	if (await botAgent?.(to)) throw new Error(`${to} is a bot; pick another name`)
	const agents = await sqlTables.exact((all) =>
		all('select conversation_id as id from arbe_agents where runner = ?', from).map(
			(row) => row.id,
		),
	)
	const drafts = await collect((cursor) =>
		storage.scanDocuments(
			{
				scope: { kind: 'session' },
				at: 'current',
				kind: Draft.definition.kind,
			},
			200,
			cursor,
			context,
		),
	)
	/** A pick as the composer keeps it, with each runner it names moved */
	const moved = (value) =>
		Array.isArray(value)
			? value.map(moved)
			: value && typeof value === 'object'
				? Object.fromEntries(
						Object.entries(value).map(([key, one]) => [
							key,
							key === 'runner' && one === from ? to : moved(one),
						]),
					)
				: value
	await commit(async (tx) => {
		const [keyed, all, makers, own] = [
			await tx.doc(Keys),
			await tx.doc(Runners),
			await tx.doc(Makers),
			await tx.doc(Lent),
		]
		if (!keyed[from] && !all[from])
			throw Object.assign(new Error(`No runner named ${from}`), {
				status: 404,
			})
		if (keyed[to] || all[to] || makers[to] || own.name === to)
			throw Object.assign(new Error(`${to} is already a runner; pick another name`), {
				status: 409,
			})
		// Modules first: a scheduled task takes its edit as a signal, which reads tasks before anything is written
		for (const hook of renamedHooks) await hook(tx, from, to)
		for (const doc of [keyed, all, makers])
			if (from in doc) {
				doc[to] = JSON.parse(JSON.stringify(doc[from]))
				delete doc[from]
			}
		if (own.name === from) own.name = to
		for (const id of new Set(agents)) {
			const { model } = await tx.doc(AgentDoc, id)
			if (model?.provider === `runner:${from}`)
				await configure(tx, id, {
					model: { ...model, provider: `runner:${to}` },
				})
		}
		for (const { key } of drafts) {
			const draft = await tx.doc(Draft, key, null)
			const pick = JSON.stringify(draft.pick ?? null)
			if (pick.includes(`"runner":${JSON.stringify(from)}`)) draft.pick = moved(JSON.parse(pick))
		}
	})
	provide(to, (await known())[to]?.models ?? {})
	runners.rename(from, to)
	runners.tell(to, { op: 'renamed', name: to })
	if (lent?.name === from) lent.name = to
	console.log(`runner ${from} is ${to} now`)
	return { name: to, from }
}

// ── Invites ───────────────────────────────────────────────────────────────

async function listInvites(req) {
	const invites = (await harness.snapshot(Invites, context)) ?? {}
	const { address, fix } = await reachableAt(req)
	const server = address ?? origin(req)
	return {
		address,
		...(await inviteSharing(fix)),
		invites: Object.entries(invites).map(([name, { seed, key: hash, at }]) => {
			const key = seed && inviteKey(name, seed)
			// A restored store may have only the hash or a different owner key.
			const link = key && sha256(key) === hash ? `${server}/#key=${key}` : null
			return { name, at, link, message: inviteMessage(link, address) }
		}),
	}
}
async function inviteSharing(fix) {
	return {
		serve: serveAt(),
		fix,
		share: settings.config.share ?? '',
		machine: settings.config.address ? null : await tailscaleMachine(),
	}
}
function inviteMessage(link, address) {
	if (!link || address === null) return null
	const share = settings.config.share
	return share
		? `1. Join my machine on Tailscale: ${share}\n2. Then open ${houseName()} on arbe: ${link}`
		: `Open ${houseName()} on arbe: ${link}`
}
/** The house's name as set in Settings, empty for the default */
const houseSetting = feed.source(settings.config.house ?? '')
serverSources.push(houseSetting)
const houseName = () => houseSetting.value || process.env.ARBE_HOUSE || os.hostname()
/** A house name as kept: spaces tidied, at most 60 characters; empty for the default */
function houseNamed(given) {
	if (typeof given !== 'string') throw new Error('a house name is text')
	const house = given.replace(/\s+/g, ' ').trim()
	if ([...house].length > 60) throw new Error('a house name fits in 60 characters')
	return house
}
let configTurn = Promise.resolve()
/** One arbe.json change at a time, so two saves never write over each other */
const inConfigTurn = (change) => {
	const turn = configTurn.then(change)
	configTurn = turn.catch(() => {})
	return turn
}
const saveShare = (given) =>
	inConfigTurn(async () => {
		const share = typeof given === 'string' ? given.trim() : ''
		if (share && !/^https:\/\/\S+$/.test(share))
			throw new Error('a Tailscale share link starts with https://')
		const { config: onDisk } = await readConfig()
		for (const config of [onDisk, settings.config])
			if (share) config.share = share
			else delete config.share
		writeConfig(onDisk)
		return share
	})
/** This machine's page in Tailscale's admin console, where its Share button is; the machines list without Tailscale.
 * A house with an `address` of its own is reached there, not by sharing this machine, so it sends null instead */
const tailscaleMachine = () =>
	new Promise((resolve) => {
		const machines = 'https://login.tailscale.com/admin/machines'
		execFile('tailscale', ['status', '--json'], { timeout: 3000 }, (error, out) => {
			try {
				const ip = JSON.parse(out).Self?.TailscaleIPs?.find((one) => one.includes('.'))
				resolve(!error && ip ? `${machines}/${ip}` : machines)
			} catch {
				resolve(machines)
			}
		})
	})

/** An invite's key, from its seed and the owner key, so its link can be shown again while the store holds no key */
const inviteKey = (name, seed) => newKey('aik_', seed, name)
/** A retry with the same request key must not close the guest's sockets again. */
async function invite(name, server, requestKey) {
	if (!/^[\w.-]{1,40}$/.test(name))
		throw new Error('name who you invite: letters, digits, dot, dash or underscore')
	if (name === owner) throw new Error(`${name} is the owner`)
	const seed = requestKey ?? randomBytes(18).toString('base64url')
	const key = inviteKey(name, seed)
	const hash = sha256(key)
	const replaced = await commit(async (tx) => {
		const all = await tx.doc(Invites)
		if (all[name]?.key === hash) return false
		all[name] = { key: hash, seed, at: new Date().toISOString() }
		return true
	})
	indexInviteKeys(await harness.snapshot(Invites, context))
	if (replaced) closeGuestSockets(personName(name), `${name} was invited again`)
	return { name, key, link: `${server}/#key=${key}` }
}
async function uninvite(name, requestKey) {
	const guest = personName(name)
	const result = await once(
		scopedKey(`uninvite ${name}`, requestKey),
		`uninvite ${name}`,
		async (tx) => {
			const all = await tx.doc(Invites)
			if (!all[name])
				throw Object.assign(new Error(`Nobody named ${name} is invited`), { status: 404 })
			delete all[name]
			const [keyed, makers] = [await tx.doc(Keys), await tx.doc(Makers)]
			const theirs = Object.keys(keyed).filter((runner) => makers[runner] === guest)
			for (const runner of theirs) delete keyed[runner]
			return { uninvited: name, runners: theirs }
		},
	)
	indexInviteKeys(await harness.snapshot(Invites, context))
	closeGuestSockets(guest, `${name}'s invite was taken back`)
	for (const runner of result.runners) runners.kick(runner, 4001, `${runner} was revoked`)
	for (const hook of uninvitedHooks) await hook(guest)
	return result
}
const closeGuestSockets = (guest, why) => {
	for (const socket of wss.clients) if (personOf.get(socket) === guest) socket.close(4001, why)
}

// ── Upgrade: sockets and runner connections ───────────────────────────────

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true })
/** Whom each person's socket is, so taking an invite back closes theirs */
const personOf = new WeakMap()
async function upgrade(req, raw, head, serve = false) {
	const url = new URL(req.url, 'http://localhost')
	/** A module's own socket, at /api/<module> or for a thread at /api/threads/:id/<module>: the module's `connect` takes it */
	const [, threadId, named] = url.pathname.match(/^\/api\/(?:threads\/(\d+)\/)?([\w-]+)$/) ?? []
	const taker = modules.find((module) => module.name === named && module.connect)
	if (url.pathname !== '/ws' && !taker) return raw.destroy()
	const refuse = (status) => raw.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`)
	if (!answersTo(req, serve) || (req.headers.origin && req.headers.origin !== origin(req)))
		return refuse('403 Forbidden')
	const name = !taker && url.searchParams.get('runner')
	/** A person's socket is theirs from how it arrived, as a request is; a runner shows its own key below */
	const sender = !name && whoSent(req, serve)
	if (!name && !sender) return refuse('401 Unauthorized')
	// A module's socket writes, the canvas's strokes; the feed's only reads
	if (taker && fromAgent(req)) return refuse('403 Forbidden')
	const socket = await new Promise((resolve) => wss.handleUpgrade(req, raw, head, resolve))
	// Their invite may have gone while the socket opened
	if (sender && whoSent(req, serve) !== sender)
		return socket.close(4001, 'Your key opens nothing here now')
	if (sender) personOf.set(socket, sender)
	if (taker)
		return taker.connect(threadId && Number(threadId), socket, url, sender).catch((error) => {
			console.error(`${named} socket:`, error)
			socket.close(
				4004,
				Buffer.from(errorLine(error))
					.subarray(0, 119)
					.toString()
					.replace(/\uFFFD$/, ''),
			)
		})
	/** A runner's connection: once closed, by its socket or by a newer one for its name, it stops wherever it is */
	const connection =
		name &&
		runners.connection(
			name,
			(code, reason) => (code ? socket.close(code, reason) : socket.terminate()),
			{
				instance: url.searchParams.get('instance') ?? '',
				updates: url.searchParams.has('updates'),
			},
		)
	/** A runner that stops answering pings, asleep or cut off without a close, is gone: its calls end as may-have-run */
	let answered = true
	const pinging =
		name &&
		setInterval(() => {
			if (!answered) return socket.terminate()
			answered = false
			socket.ping()
		}, RUNNER_PING)
	if (name) socket.on('pong', () => (answered = true))
	const close = () => {
		clearInterval(pinging)
		feed.disconnect(socket)
		// Under the name it has now, which a rename while connected moves
		if (connection && runners.disconnect(connection)) {
			console.log(`runner ${connection.name} offline`)
			tellRunner(connection.name, false)
		}
	}
	socket.on('close', close)
	socket.on('error', close)
	/** A frame that doesn't parse is dropped, so one bad client never stops the server */
	const listen = (handle) =>
		socket.on('message', (data) => {
			try {
				handle(data.toString())
			} catch (error) {
				console.error(`dropped a frame from ${name ?? 'a browser'}: ${error.message}`)
			}
		})
	if (!name) {
		socket.viewer = sender
		socket.subs = new Map()
		socket.sentSeq = new Map()
		listen((text) => {
			const message = JSON.parse(text)
			if ('sub' in message) feed.subscribe(socket, message.sub, message.after, message.boot)
			else if ('unsub' in message) feed.unsubscribe(socket, message.unsub)
			else if ('sync' in message) feed.sync(socket, message.sync, message.seq)
		})
		return
	}
	/** A runner shows its key before it counts, so nobody can take its name */
	const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
	const held = (await keys())[name]
	if (connection.phase === 'closed') return
	if (!given || held !== sha256(given)) {
		console.log(`runner ${name} turned away: ${given ? 'wrong or revoked key' : 'no key'}`)
		// A close reason holds 123 bytes at most; the runner adds how to get a key
		return socket.close(
			4001,
			given ? `${name}'s key is wrong or was revoked` : `${name} needs a key`,
		)
	}
	if (!runners.register(connection)) return
	const query = (param) => url.searchParams.get(param) || ''
	const resolved = (await known())[name]?.models ?? {}
	if (connection.phase === 'closed') return
	const dir = query('dir') || '/'
	const folders = url.searchParams.getAll('folder')
	const runner = {
		host: query('host'),
		home: query('home'),
		dir,
		folders: folders.length ? folders : [dir],
		readOnly: query('readOnly') === '1',
		box: query('box') === '1',
		version: query('version'),
		model: query('model'),
		...(query('thinking') && { thinking: query('thinking') }),
		modelError: query('modelError'),
		models: resolved,
	}
	await commit(async (tx) => {
		const all = await tx.doc(Runners)
		if (connection.phase !== 'closed') all[name] = runner
	})
	if (connection.phase === 'closed') return
	if (!models.getProvider(`runner:${name}`)) provide(name, resolved)
	listen((text) => runners.receive(connection, text))
	runners.connect(connection, (text) => socket.send(text))
	// Its models come as a message, not in the URL, which a catalog of hundreds would overflow
	const offered = await runners
		.call(name, { op: 'models' }, { signal: AbortSignal.timeout(10_000) })
		.catch(() => null)
	// A house stopping meanwhile has closed its store
	if (offered && !stopping)
		await commit(async (tx) => {
			const all = await tx.doc(Runners)
			if (connection.phase !== 'closed' && all[name]) setOffers(all[name], offered)
		})
	if (connection.phase === 'closed') return
	tellRunner(name, true)
	socket.send(JSON.stringify({ op: 'ready', house: houseName() }))
	if (runner.version && runner.version !== bundle.version) {
		runners.outdated(connection)
	}
	console.log(
		[
			`runner ${name} online`,
			tilde(runner.dir) + (runner.readOnly ? ' (read-only)' : ''),
			runner.model || `no default model: ${runner.modelError || 'none set'}`,
		].join(' · '),
	)
}

// ── Settings and lifecycle ─────────────────────────────────────────────

/**
 * Merge onto the current arbe.json, not the startup copy. Leave out defaults: memory uses each thread's agent,
 * and the director picks a small model on its runner unless Jev is on. Empty shared instructions are an
 * override, since missing instructions use the built-in text.
 */
async function saveSettings({ house, ...others }) {
	const {
		modules: wanted = {},
		usage,
		memory,
		director,
		sharedInstructions: shared,
		owner: name,
	} = others
	// A new name alone is taken up at once; anything else waits for a restart
	const restarts = house === undefined || Object.keys(others).length > 0
	const named = house === undefined ? undefined : houseNamed(house)
	const known = [
		...Object.keys(defaults),
		...customModules.map((entry) => path.basename(entry, '.js')),
	]
	for (const name of Object.keys(wanted))
		if (!known.includes(name)) throw new Error(`No module named ${name}`)
	const { config: onDisk } = await readConfig()
	const next = { ...onDisk }
	// The rest are modules' own settings, which each module checks and completes, the Matrix bot signing in
	const handled = ['modules', 'usage', 'memory', 'director', 'sharedInstructions', 'owner']
	for (const [name, given] of Object.entries(others)) {
		if (handled.includes(name) || !Object.hasOwn(defaults, name)) continue
		next[name] = await configureModule(name, given, onDisk[name])
		if (!Object.keys(next[name]).length) delete next[name]
	}
	if (Object.keys(wanted).length) {
		const customPath = Object.fromEntries(
			customModules.map((entry) => [path.basename(entry, '.js'), entry]),
		)
		const nameOf = (entry) => {
			const bare = entry.replace(/^[+-]/, '')
			return bare.includes('/') ? path.basename(bare, '.js') : bare
		}
		// An explicit list replaces the defaults, even when the last switch leaves it empty.
		const current = onDisk.modules ?? []
		const replacesDefaults = onDisk.modules != null && !current.some((entry) => /^[+-]/.test(entry))
		const list = current.filter((entry) => {
			const name = nameOf(entry)
			return !Object.hasOwn(wanted, name) || (replacesDefaults && wanted[name])
		})
		for (const [name, on] of Object.entries(wanted)) {
			const builtIn = Object.hasOwn(defaults, name)
			if (replacesDefaults) {
				if (on && !list.some((entry) => nameOf(entry) === name))
					list.push(builtIn ? name : customPath[name])
			} else if (builtIn) {
				if (on !== defaults[name]) list.push(`${on ? '+' : '-'}${name}`)
			} else if (on) list.push(`+${customPath[name]}`)
		}
		if (replacesDefaults || list.length) next.modules = list
		else delete next.modules
	}
	/** Sets one setting in a section of arbe.json, or with `unset`, leaves it out, and the section once it's empty */
	const put = (section, key, value, unset) => {
		if (unset) delete next[section]?.[key]
		else next[section] = { ...next[section], [key]: value }
		if (next[section] && !Object.keys(next[section]).length) delete next[section]
	}
	const trimmed = (value) => (typeof value === 'string' ? value.trim() : '')
	if (usage?.limits !== undefined) {
		if (typeof usage.limits !== 'boolean') throw new Error('usage.limits must be true or false')
		put('usage', 'limits', true, !usage.limits)
	}
	if (memory?.model !== undefined) {
		const model = trimmed(memory.model)
		put('memory', 'model', model, !model)
	}
	if (memory?.compactAt !== undefined) {
		const tokens = Number(memory.compactAt)
		if (!Number.isInteger(tokens) || tokens < 10000)
			throw new Error('memory compacts past at least 10000 tokens')
		put('memory', 'compactAt', tokens, tokens === 100000)
	}
	if (director?.jev !== undefined) put('director', 'jev', false, director.jev !== false)
	if (director?.model !== undefined) {
		const model = trimmed(director.model)
		put('director', 'model', model, !model)
	}
	/** Each number as given, checked as the director reads it; a default is left out of arbe.json */
	for (const [field, fallback] of Object.entries({ context: 20, timeout: 60, burst: 1.5 })) {
		if (director?.[field] === undefined) continue
		const value = Number(director[field])
		directorTimes({ [field]: value })
		put('director', field, value, value === fallback)
	}
	if (name !== undefined) {
		if (name === '') delete next.owner
		else next.owner = ownerName(name)
	}
	if (shared !== undefined) {
		if (typeof shared !== 'string') throw new Error('sharedInstructions is text')
		if (shared === DEFAULT_SHARED_INSTRUCTIONS) delete next.sharedInstructions
		else next.sharedInstructions = shared
	}
	if (named) next.house = named
	else if (named === '') delete next.house
	writeConfig(next)
	if (named !== undefined) houseSetting.value = named
	if (!restarts) return { saved: settings.file, house: houseName(), restarts: false }
	return { saved: settings.file, ...restartSoon('settings saved') }
}
/**
 * `arbe backup <folder>`: the store as one consistent file, copied while the house runs, and arbe.json, into a new
 * folder on this machine. No owner key, runner keys, .env, old backups or checkouts; it still holds every message and
 * hook secret, so only its owner can read it. SQLite's `VACUUM INTO` reads one snapshot, in a worker so the house
 * keeps answering. Both files go into a staging folder of this request's own beside it, synced, and that folder is
 * renamed into place last: a backup cut short never looks whole, and one already there is never replaced.
 */
async function backup(folder) {
	if (!path.isAbsolute(folder)) throw new Error('folder must be an absolute path')
	folder = path.resolve(folder)
	const taken = () =>
		Object.assign(new Error(`${folder} already holds something; pick a new folder`), {
			status: 409,
		})
	const there = await lstat(folder).catch(() => null)
	if (there && !(there.isDirectory() && !readdirSync(folder).length)) throw taken()
	await mkdir(path.dirname(folder), { recursive: true })
	const staging = await mkdtemp(
		path.join(path.dirname(folder), `.${path.basename(folder)}.partial-`),
	)
	const started = Date.now()
	try {
		await chmod(staging, 0o700)
		const store = path.join(staging, 'arbe.sqlite')
		await new Promise((resolve, reject) => {
			const worker = new Worker(
				`const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
				const { workerData } = process.getBuiltinModule('node:worker_threads')
				const db = new DatabaseSync(workerData.file, { readOnly: true })
				try { db.prepare('vacuum into ?').run(workerData.store) } finally { db.close() }`,
				{ eval: true, workerData: { file, store } },
			)
			worker.once('error', reject)
			worker.once('exit', (code) =>
				code === 0 ? resolve(undefined) : reject(new Error(`backup stopped: ${code}`)),
			)
		})
		const config = (await readConfig()).file
		const settings = await readFile(config).catch((error) => {
			if (error.code === 'ENOENT') return Buffer.from('{}\n')
			throw error
		})
		await writeFile(path.join(staging, 'arbe.json'), settings, { mode: 0o600, flag: 'wx' })
		for (const one of [store, path.join(staging, 'arbe.json')]) {
			await chmod(one, 0o600)
			const handle = await open(one, 'r')
			await handle.sync()
			await handle.close()
		}
		// Onto nothing or an empty folder only: one that filled meanwhile, another backup's, makes this fail
		await rename(staging, folder).catch((error) => {
			throw ['ENOTEMPTY', 'EEXIST', 'ENOTDIR', 'EISDIR'].includes(error.code) ? taken() : error
		})
		const parent = await open(path.dirname(folder), 'r')
		await parent.sync().finally(() => parent.close())
	} catch (error) {
		rmSync(staging, { recursive: true, force: true })
		throw error
	}
	return {
		folder,
		files: await Promise.all(
			['arbe.sqlite', 'arbe.json'].map(async (name) => ({
				file: path.join(folder, name),
				bytes: (await stat(path.join(folder, name))).size,
			})),
		),
		ms: Date.now() - started,
	}
}

/** Restarts after the request is answered. */
function restartSoon(why) {
	setTimeout(() => restart(why).catch((error) => (console.error(error), process.exit(1))), 100)
	return { restarts: true }
}
/** Close the store before starting again. Keep the process where possible so the desktop still owns it. */
async function restart(why) {
	if (!release && !install) {
		// A failed install leaves this server as it is, since the new code would stop on a missing package
		const failed = await installed(root, 'restart')
		if (failed) return console.error(`restart: this server keeps running, since ${failed}`)
	}
	if (stopping) return
	console.log(`restart: ${why}; restarting`)
	// Waits for its runner, so the process after the restart isn't left a zombie it can't reap
	const runnerExit =
		lent?.kill && lent.exitCode === null && lent.signalCode === null
			? new Promise((resolve) => lent.once('exit', resolve))
			: undefined
	stopping = close()
	if (lent?.kill) lent.kill()
	await Promise.all([stopping, runnerExit])
	try {
		takeStaged()
	} catch (error) {
		console.error(
			`restart: couldn't take up ${staged.value?.tag}; the same release starts again`,
			error,
		)
	}
	const env = {
		...process.env,
		PORT: String(port),
		SERVE_PORT: String(servePort),
		...(hookPort ? { HOOK_PORT: String(hookPort) } : {}),
	}
	try {
		process.execve?.(process.execPath, process.argv, env)
	} catch (error) {
		// Native Windows Node has the function but cannot replace the process.
		if (error.code !== 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM') throw error
	}
	await new Promise((resolve, reject) => {
		const next = spawn(process.execPath, process.argv.slice(1), {
			env: { ...env, ARBE_RESTART_FROM: String(process.pid) },
			stdio: 'inherit',
		})
		next.once('spawn', resolve)
		next.once('error', reject)
	})
	process.exit(0)
}

let lent
async function connectSelf(url) {
	if (flags['no-runner'] || lent) return
	lent = true
	// Its first name stays: macOS renames the machine when the network changes, and agents wait for the name they know
	const name = await commit(async (tx) => {
		const doc = await tx.doc(Lent)
		doc.name ||= os.hostname()
		return doc.name
	})
	const { key } = await mintKey(name, url)
	lent = spawn(
		process.execPath,
		[
			new URL('../runner/runner.js', import.meta.url).pathname,
			'--server',
			url,
			'--name',
			name,
			...flags.dir.flatMap((dir) => ['--dir', dir]),
		],
		// Its online line would repeat the server's runner row
		{
			stdio: ['inherit', 'pipe', 'pipe'],
			env: { ...process.env, ARBE_KEY: key, ARBE_LENT: '1' },
		},
	)
	lent.name = name
	lent.stdout.on('data', (chunk) => process.stdout.write(chunk))
	lent.stderr.on('data', (chunk) => process.stderr.write(chunk))
	for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => lent.kill(signal))
}

const wrap = (items, width = 60) => {
	const lines = []
	for (const item of items) {
		const last = lines.at(-1)
		if (last && `${last}, ${item}`.length <= width) lines[lines.length - 1] = `${last}, ${item}`
		else lines.push(item)
	}
	return lines
}
// A list of names alone replaces the defaults, so say which of them it left out.
const off = (on) =>
	Object.keys(defaults).filter(
		(name) => defaults[name] === on && !modules.some((module) => module.name === name),
	)
/** A listener: the main one on HOST, or, `serve`, the one only `tailscale serve` should reach, on this machine alone */
function listener(serve) {
	const server = http.createServer((req, res) =>
		handleRequest(req, res, serve).catch((error) => {
			// A request that breaks answers 500 instead of hanging, like the page when its file is gone
			console.error(`${req.method} ${req.url}:`, error)
			for (const module of modules) module.error?.(error, 500)
			if (res.headersSent) res.destroy()
			else respond(res, 500, { error: error.message })
		}),
	)
	server.on('upgrade', (req, socket, head) =>
		upgrade(req, socket, head, serve).catch((error) => {
			console.error(error)
			socket.destroy()
		}),
	)
	return server
}
const serving = listener(true)
/** A Serve port chosen here, not by SERVE_PORT, that something took since it was found free: the next one */
const chosen = !assigned && !process.env.SERVE_PORT
serving.on('error', (error) => {
	if (chosen && servePort && /** @type {NodeJS.ErrnoException} */ (error).code === 'EADDRINUSE')
		return serving.listen(++servePort, '127.0.0.1')
	console.error(error)
	process.exit(1)
})
await new Promise((resolve) => serving.listen(servePort, '127.0.0.1', () => resolve(undefined)))
servePort ||= /** @type {import('node:net').AddressInfo} */ (serving.address()).port
// Docker boxes on this machine reach Serve, as the tailnet does, on Docker's bridge, where they can't reach the owner's port
if (bridge)
	listener(true)
		.on('error', (error) => console.error(`Serve on Docker's bridge ${bridge}:`, error.message))
		.listen(servePort, bridge)

/**
 * The one listener meant for the internet, when a module takes hooks: POST /hooks/:id and nothing else, no page, no
 * socket, no owner key or login. HOOK_PORT, or the first free port after Serve's. A few requests at a time, each with a
 * deadline, and a size cap checked before the body is read; the module checks the hook before it reads the body.
 */
const HOOK = { inFlight: 8, deadline: 10_000, bytes: 1_000_000 }
let hookPort = Number(process.env.HOOK_PORT || 0)
if (webhook) {
	if (!hookPort) for (hookPort = servePort + 1; !(await free(hookPort));) hookPort++
	let inFlight = 0
	const refuse = (res, status, error) => {
		res.setHeader('Connection', 'close')
		respond(res, status, { error })
	}
	const hooking = http.createServer(
		{ requestTimeout: HOOK.deadline, headersTimeout: HOOK.deadline },
		async (req, res) => {
			// Counted before anything else, so no request, even a malformed one, runs outside the cap
			if (inFlight >= HOOK.inFlight) return refuse(res, 503, 'Busy; try again')
			inFlight++
			const late = setTimeout(() => req.destroy(), HOOK.deadline)
			const body = async () => {
				const chunks = []
				let size = 0
				for await (const chunk of req) {
					size += chunk.length
					if (size > HOOK.bytes)
						throw Object.assign(new Error('Request too large'), { status: 413 })
					chunks.push(chunk)
				}
				return Buffer.concat(chunks)
			}
			try {
				const id =
					req.method === 'POST' && /^\/hooks\/(\d{1,15})$/.exec(String(req.url).split('?')[0])?.[1]
				if (!id) throw Object.assign(new Error('Not found'), { status: 404 })
				if (Number(req.headers['content-length'] ?? 0) > HOOK.bytes) {
					// Drain what the sender is still writing before refusing, so its request doesn't see the
					// connection close mid-upload (a write past a closed socket is a broken pipe, not a 413)
					for await (const _ of req) {
						/* discard */
					}
					throw Object.assign(new Error('Request too large'), { status: 413 })
				}
				respond(res, 200, await webhook(Number(id), { headers: req.headers, body }))
			} catch (error) {
				console.error('hook request:', error)
				refuse(res, error.status ?? 400, errorLine(error))
			} finally {
				inFlight--
				clearTimeout(late)
			}
		},
	)
	hooking.on('upgrade', (req, socket) => socket.destroy())
	await new Promise((resolve) => hooking.listen(hookPort, '127.0.0.1', () => resolve(undefined)))
}
for (const host of process.env.HOST ? [process.env.HOST] : ['127.0.0.1', '::1']) {
	const server = listener(false)
	server.on('error', (error) => {
		if (
			host === '::1' &&
			['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(/** @type {NodeJS.ErrnoException} */ (error).code)
		)
			return
		console.error(error)
		process.exit(1)
	})
	server.listen(port, host, () => {
		// PORT=0 takes any free port: keep the one it got, for a restart and for runner commands
		const listening = /** @type {import('node:net').AddressInfo} */ (server.address())
		port ||= listening.port
		// This release came up, so the one before it can go
		if (release) rmSync(`${root}.old`, { recursive: true, force: true })
		const addresses =
			host === '0.0.0.0'
				? Object.values(os.networkInterfaces())
						.flat()
						.filter((net) => net.family === 'IPv4')
						.map((net) => net.address)
				: [host === '::1' ? '[::1]' : host]
		// Keep listening on IPv6 localhost without printing a second local URL.
		if (process.env.HOST || host !== '::1') {
			// Where it listens, for the CLI and `arbe house ls`
			writeFileSync(
				path.join(path.dirname(file), 'ports.json'),
				JSON.stringify({ port: listening.port, servePort, pid: process.pid }),
			)
			const urls = addresses.map((address) => `http://${address}:${listening.port}`)
			console.log(`arbe  ${urls.join('\n     ')}`)
			console.log()
			if (process.env.ARBE_HOUSE) say('house', process.env.ARBE_HOUSE)
			say('config', tilde(settings.file))
			say('data', tilde(file))
			if (envFile) say('env', tilde(envFile))
			say('serve', `http://127.0.0.1:${servePort}  (point tailscale serve here)`)
			if (hookPort)
				say('hooks', `http://127.0.0.1:${hookPort}/hooks/<task-id>  (point tailscale funnel here)`)
			const onNames = modules.map((module) => module.name)
			const offCount = off(false).length + off(true).length
			const offNote = offCount
				? `(${offCount} off${off(true).length ? `; defaults off: ${off(true).join(', ')}` : ''})`
				: ''
			const lines = onNames.length ? wrap(onNames) : ['none']
			if (offNote) lines[lines.length - 1] = `${lines.at(-1)} ${offNote}`
			say('modules', lines.join(',\n           '))
			console.log()
			void ownerLink(`http://127.0.0.1:${listening.port}`).then(({ link, fix }) => {
				if (link) say('open', link)
				else say('reach', unreachable(fix, serveAt()))
				console.log()
			})
		}
		connectSelf(
			`http://${host === '0.0.0.0' ? '127.0.0.1' : addresses[0]}:${listening.port}`,
		).catch((error) => console.error(error))
	})
}
