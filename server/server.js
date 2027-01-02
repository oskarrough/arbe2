#!/usr/bin/env node
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { typesafeProvider } from '@earendil-works/pi-ai/providers/typesafe'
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
import { arr, bool, num, obj, opt, str, union } from '@earendil-works/pi-schema'
import {
	createBashTool,
	createEditTool,
	createReadTool,
	createWriteTool,
} from '@earendil-works/pi-durable/tools'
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
	convertModuleList,
	houseDir,
	houseStore,
	housePorts,
	firstPort,
	lockHolder,
	processAlive,
	withHouseFolder,
	dockerBridge,
	dataDir,
} from './modules.js'
import { messageText } from '../client/message-text.js'
import { EVENTS } from '../client/events.js'
import { matches } from '../client/matches.js'
import { AGENT, exactTo, writtenTo, storedTo, storedAgentKey, agentKeyFor } from '../client/to.js'
import { byAgent } from '../client/reply.js'
import {
	authorConversation,
	firstLine,
	pictureAddress,
	said,
	MENTIONS_ONLY,
} from '../lib/messages.js'
import { collect, firstIn, finished } from '../lib/durable.js'
import { requiredText, errorLine, scopedKey } from '../lib/util.js'
import { ownerName } from '../lib/people.js'
import { eventText, runnerEvent, inScope } from '../lib/events.js'
import { modelError } from '../lib/model-errors.js'
import { modelRule, reserveReason, ruleReason } from '../client/model-rules.js'
import { serveLine } from '../lib/sharing.js'
import { createShown, serveImage } from './images.js'
import { openImageStorage } from './image-store.js'
import { watchVersion } from './version.js'
import { createUpdate, gitHead } from './update.js'
import { createFeed } from './feed.js'
import { createSqlTables } from './sql-tables.js'
import { convertSharedInstructions, convertStore } from './convert.js'
import { createAuth, origin } from './auth.js'
import { createInvites } from './invites.js'
import { createHouseRunners, runnerScript } from './runners.js'
import { createHouseSettings, LIVE_SETTINGS } from './settings.js'
import { createHttp, createSockets, readJson, startHookListener } from './http.js'
import { createEntryCache } from './entry-cache.js'
import { createConversations } from './conversations.js'
import { createThreadViews } from './thread-views.js'
import { createAddressing, cwdOf, offered, placedTo } from './addressing.js'
import { createCommands } from './commands.js'
import { createDrafts, draftOf, NEW, shownDraft } from './drafts.js'
import { createTools } from './tools.js'
import { createRunners, remoteEnv, runnerBundle, runnerProvider } from '../runner/protocol.js'

/** The folder arbe is in, with bin.js at its top */
const root = path.dirname(import.meta.dirname)
/** Capture HEAD before the store opens: a pull during startup must not replace the commit we started on. */
const startedCommit = await gitHead(root)

/**
 * @typedef {{ runner: string, model: string, thinking?: import("@earendil-works/pi-ai").ThinkingLevel, dir?: string, name?: string, home?: number, forgotten?: true }} To  An agent as it runs:
 *   the thread's own, or with `name` and `home`, a bot, `forgotten` once it's no bot. Asking one as another model, thinking or runner changes it in place.
 * @typedef {object} Message  The data of every thread entry.
 * @property {string} author  A human's name, a bot's as it was then, or the thread's agent as `model:thinking@runner` when it wrote.
 * @property {import("@earendil-works/pi-durable").ConversationId} [conversation]  The conversation of the agent that wrote it, on
 *   all an agent writes but answers, which hold it in `answer`; older messages have none.
 * @property {string} body
 * @property {string} [createdAt]  When it was written, as an ISO time, which append stamps; a pi session's message keeps pi's. Older messages have none.
 * @property {{ type: 'image', mimeType: string, data: string }[]} [images]  As pi's ImageContent, base64; sent with the message asking the agent.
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
 * @property {true} [stopped]  Its author stopped work here; the body says `stopped`.
 * @typedef {{ name: string, conversation: import("@earendil-works/pi-durable").ConversationId, to: To | null, status: string, contextWindow?: number, visiting?: true }} Agent  An agent or bot, as a thread view shows it; `visiting`, a bot an @mention asked that isn't a member.
 * @typedef {{ conversation: import("@earendil-works/pi-durable").ConversationId, after: number, earlier?: number[], skip?: number[], admission?: { admit: number, deliver: number }, note?: string, visiting?: true, removed?: true }} Recipient
 *   A thread doc's row for its agent, under `agent`, or a bot, under its home's id: its conversation; what it hasn't
 *   seen, as a position, every message for it after `after` but those in `skip`, and the few at or before it in
 *   `earlier`, held back while the director picked or given back by a Stop; its latest input's tasks; and what to tell
 *   it about a change before its next one.
 */

// ── Start-up: store lock and port ─────────────────────────────────────────

/** Secrets like TYPESAFE_API_KEY, if set there; a shell var still wins */
loadEnvFile()

/** One store, whatever the port */
const file = houseStore()
const lock = `${file}.lock`
// A replacement process must wait for the old one to release both the store and the listening ports.
const restartingFrom = Number(process.env.ARBE_RESTART_FROM)
delete process.env.ARBE_RESTART_FROM
if (Number.isSafeInteger(restartingFrom) && restartingFrom > 0) {
	const deadline = Date.now() + 5000
	while (processAlive(restartingFrom)) {
		if (Date.now() >= deadline) throw new Error('The previous house process did not exit')
		await sleep(25)
	}
}
const holder = withHouseFolder(houseDir(), () => {
	const pid = lockHolder(file)
	if (pid && pid !== process.pid) return pid
	writeFileSync(lock, String(process.pid))
	return 0
})
if (holder) {
	console.error(
		`${file} is served by process ${holder}; stop it, or DB_PATH=other.sqlite for another store`,
	)
	process.exit(1)
}

/** The owner link goes straight to the terminal, never through the log. */
const terminal = process.stdout.write.bind(process.stdout)
const logFile = `${file.replace(/\.sqlite$/, '')}.log`
let startupShown = false
const logged = (text, now = new Date()) => {
	const time = now.toISOString()
	const lines = String(text).replace(/\n$/, '').split('\n')
	try {
		appendFileSync(logFile, lines.map((line) => `${time} ${line}\n`).join(''))
	} catch {}
}
for (const stream of [process.stdout, process.stderr]) {
	const write = stream.write.bind(stream)
	stream.write = (chunk, ...rest) => {
		const now = new Date()
		logged(chunk, now)
		if (startupShown && stream.isTTY) {
			write(`${now.toTimeString().slice(0, 8)} `)
			if (stream === process.stderr && typeof chunk === 'string')
				chunk = chunk.replace(/(?<=;) stack=.*|\r?\n[ \t]+at .*/s, '\n')
		}
		return write(chunk, ...rest)
	}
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
// Windows has no SIGTERM from another process. The desktop holds the other end of this pipe.
if (process.platform === 'win32' && process.env.ARBE_DESKTOP_HOUSE)
	process.stdin.once('data', () => process.emit('SIGTERM', 'SIGTERM'))

// Seed module switches only for a new house. A second DB_PATH can share the first house's settings.
const newHouse = !existsSync(file) && !existsSync(path.join(dataDir(), 'arbe.sqlite'))
convertStore(file)
const moduleListConverted = convertModuleList()
if (moduleListConverted) console.log(moduleListConverted)

/** `--dir` folders for the server's own runner, the first where threads start; `--no-runner` lends no runner */
const { values: flags } = parseArgs({
	// After `arbe server run`, which bin.js leaves in place so a restart starts the same way
	args: process.argv.slice(process.argv[2] === 'server' ? 4 : 2),
	options: {
		dir: { type: 'string', multiple: true, default: [process.cwd()] },
		'no-runner': { type: 'boolean', default: false },
		// bin.js saved it in arbe.json
		address: { type: 'string' },
	},
})
const assigned = await housePorts()
/** Explicit ports override allocation on the first house. PORT=0 lets the system pick. */
let port = Number(assigned?.port ?? (process.env.PORT || firstPort))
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

const auth = createAuth({
	file,
	bridge,
	getPort: () => port,
	getServePort: () => servePort,
	getOwner: () => owner,
	scopedKey,
})
const { ownerKey, keyIn, user, ownerOnly, indexInviteKeys, newKey } = auth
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
 * the thread's trail reads them back (GET /api/threads/:id/steps).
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
			const { note, visiting } = recipient
			const unpicked = new Set(row.unpicked ?? [])
			const ready = (entry) =>
				forAgent(entry, recipient) && unseen(recipient, entry.id) && !unpicked.has(entry.id)
			// Count back from the invitation, not from answers that arrived while waiting our turn.
			let preceding = 0
			const since = await messages(threadId, {
				after: readFrom(recipient),
				...(visiting && {
					matches: (entry) => !entry.data.withdrawn,
					until: (entry) => entry.id < upTo && ready(entry) && ++preceding === 10,
				}),
			})
			const pending = since.filter(
				(entry) => ready(entry) && (entry.id <= upTo || (turn && byAgent(entry.data))),
			)
			const held = pending.map(({ id }) => id)
			if (!held.length) return rt.commit(() => finished('completed', { held }), ctx)
			const checkoutNote = await beforeRun?.(threadId, agent, rt.signal)
			const mine = await Promise.all(
				pending.map((entry) => skillCommand(row, entry, agent, rt.signal)),
			)
			const { writers } = await factsOf(threadId)
			const people = (upTo) =>
				[...writers]
					.filter(([author, at]) => at !== null && at <= upTo && storedAgentKey(author) !== AGENT)
					.map(([author]) => author)
			/** One person's words come as typed; once a second has written, each person's come tagged, and the agent hears whose the untagged ones were */
			const plain = people(Math.max(...held)).length < 2
			const before = people(Math.min(...held) - 1)
			const joined =
				!plain && before.length === 1 && `[Every message above without a tag is ${before[0]}'s.]`
			const asked = await questionsAnswered(threadId, mine)
			const key = agentKey(row, agent)
			const say = (entry) => {
				const words =
					said(entry, plain && person(row, entry), asked) + pictureAddress(threadId, entry)
				const { from, re, author, to } = entry.data
				return reply &&
					entry.conversationId === threadId &&
					from &&
					from !== row.parent &&
					!re &&
					to?.some((stored) => memberKey(row, stored) === key)
					? `${words}\n\n[To reply to ${author}, use \`send\` with \`thread: ${from}\`.${row.parent ? ` If you still owe thread ${row.parent} a result, \`send\` it there once you have it, then end with no text.` : ' Your answer here stays here.'}]`
					: words
			}
			const { older, recent = mine } = (await catchUp?.(threadId, mine, agent, say, upTo)) ?? {}
			const images = recent.find((entry) => entry.id === upTo)?.data.images
			const text = [note, joined, older, recent.map(say).join('\n\n'), checkoutNote]
				.filter(Boolean)
				.join('\n\n')
			// Pi takes plain JSON, not the thread's lazy image data.
			const content = images?.length
				? [{ type: 'text', text }, ...images.map((image) => ({ ...image }))]
				: text
			const handle = await rt.conversation(agent, ctx)
			const entry = { kind: DELIVERY, data: { held } }
			const deliver = await deliverOf(threadId, id)
			await rt.commit(async (tx) => {
				// A message withdrawn while this read the thread is no longer unseen: read it again without
				const currentRow = await tx.doc(Thread, threadId)
				const current = recipientOf(currentRow, agent)
				if (current.visiting !== visiting || held.some((id) => !unseen(current, id)))
					return {
						status: 'running',
						checkpoint: {
							phase: 'ask',
							again: (/** @type {any} */ (state).checkpoint.again ?? 0) + 1,
						},
					}
				// An aborted generation leaves its queue untouched. Admit new input after it ends, even across a restart.
				const { run } = await tx.doc(LiveDoc, agent)
				if (run && (stoppingRuns.has(run.taskId) || (await tx.task(run.taskId))?.abortRequested))
					return waiting([run.taskId], 'ask')
				const submission = await handle.admit(tx, {
					type: 'input',
					content,
					entry,
					requestId: String(id),
					...(deliver && { notify: { taskId: deliver, key: ANSWERED } }),
					whenBusy: steer ? 'steer' : 'followUp',
				})
				hand(current, held, since, unpicked)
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
				return settled.reason === 'aborted' ? finished('aborted') : finished()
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
const bundleLoading = runnerBundle(root)
const updaterLoading = readFile(new URL('../runner/runner-updater.js', import.meta.url))
const version = feed.source({ client: '', stale: false })
const versionLoading = watchVersion(version)
/** What the server view, Settings', shows that no commit carries */
const serverSources = [version]

const models = createModels()
// Classifiers scripts call as models.classify, the house's own: TYPESAFE_API_KEY in its environment lets them run
models.setProvider(typesafeProvider())
/** Tokens past which a module compacts each agent early; Pi reads it from the start, before the modules load */
// oxlint-disable-next-line prefer-const -- settings reads this before modules load
let memoryCompactAt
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
					"List the house's runners (machines agents work on), or find models to `send` to.",
				parameters: obj({
					model: opt(
						str({
							description:
								'Part of a model name, e.g. opus or claude-code/opus. Returns matching provider/model@runner addresses.',
						}),
					),
					name: opt(str({ description: 'Only this runner, by exact name' })),
					catalog: opt(
						bool({
							description:
								'Include the full model catalog for each online runner. A model search returns only matches.',
						}),
					),
				}),
				structuredOutputSchema: union([
					arr(
						str({ description: 'With model: matching provider/model@runner addresses for send' }),
					),
					arr(
						obj(
							{
								name: str(),
								online: bool(),
								host: opt(str()),
								dir: opt(str()),
								readOnly: opt(bool()),
								model: opt(str()),
								version: opt(str()),
								offers: opt(arr(str())),
								models: opt(arr(str())),
								available: opt(arr(str({ description: 'With catalog: provider/model' }))),
								cached: opt(
									bool({ description: 'With catalog: only the cached shortlist was available' }),
								),
							},
							{ open: true },
						),
					),
				]),
				replay: 'safe',
				/** @param {{ name?: string, model?: string, catalog?: boolean }} args */
				async execute(args, api, { abortSignal }) {
					const own = api.env?.id.replace(/^runner:/, '')
					const { rows, model } = await selectRunners(args)
					const [lookup, limits] = await Promise.all([
						model || args.catalog ? runnerCatalogs(rows, model, abortSignal) : undefined,
						model ? [] : Promise.all(rows.map(({ name }) => limitsLine?.(name, abortSignal))),
					])
					const lines = (lookup?.catalogs ?? rows).map((runner, index) => {
						const { name, online } = runner
						const models = lookup ? modelLines(runner, model) : ''
						if (model) return models
						return (
							[
								name,
								`machine ${runner.host || '?'}`,
								online ? 'online' : 'offline',
								`folder ${runner.dir}`,
								runner.readOnly && 'read-only',
								name === own && '(yours)',
								!lookup && runner.model && `default ${runner.model}`,
								limits[index],
							]
								.filter(Boolean)
								.join(', ') + models
						)
					})
					const text = model && !lines.length ? `No matching models: ${model}` : lines.join('\n')
					return {
						output: [{ type: 'text', text }],
						structuredOutput:
							lookup?.value ??
							rows.map(({ models, offers, levels, metered, free, shared, ...machine }) => machine),
					}
				},
			}),
		],
	}),
)
async function availableModels(name, signal = undefined) {
	if (!runners.isOnline(name)) throw new Error(`${name} is offline`)
	const { available, offered } = await runners.call(name, { op: 'available' }, { signal })
	if (offered) {
		await commit(async (tx) => {
			const runner = (await tx.doc(Runners))[name]
			if (runner) setOffers(runner, offered)
		})
	}
	return available
}
/** @param {{ name?: string, model?: string }} args */
async function selectRunners({ name, model }) {
	const scope = name === undefined ? undefined : requiredText(name, 'name')
	const search = model === undefined ? '' : requiredText(model, 'model')
	if (search && !/[a-z0-9]/i.test(search)) throw new Error('Give part of a model name')
	const rows = await houseRunners.runnerList({ only: scope && [scope], everConnected: true })
	if (scope && !rows.length) throw new Error(`No runner named ${scope}`)
	return { rows: search && !scope ? rows.filter((row) => row.online) : rows, model: search }
}

/** Each online runner's live catalog, or its cached shortlist if the catalog couldn't be read. */
async function runnerCatalogs(rows, model, abortSignal = undefined) {
	const slash = model.indexOf('/')
	const provider = model.slice(0, slash + 1).toLowerCase()
	const search = model.slice(slash + 1)
	const timeout = AbortSignal.timeout(10_000)
	const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout
	const catalogs = await Promise.all(
		rows.map(async (runner) => {
			if (!runner.online) return { ...runner, available: [], cached: false }
			const live = await availableModels(runner.name, signal).catch(() => null)
			abortSignal?.throwIfAborted()
			const rules = settings.config.models?.rules
			const refs = (live ?? offered(runner)).filter((ref) => modelRule(ref, rules) !== 'nobody')
			const available = model
				? refs
						.filter(
							(ref) =>
								ref.toLowerCase().startsWith(provider) &&
								matches(search, ref.slice(provider.length)),
						)
						.map((ref) => exactTo({ model: ref, runner: runner.name }))
				: refs
			return { ...runner, available, cached: !live }
		}),
	)
	if (!model) return { catalogs, value: catalogs }
	// The agent sees offline and cached warnings. A script gets only addresses it can pass to send.
	return {
		catalogs: catalogs.filter((row) => row.available.length || row.cached || !row.online),
		value: catalogs.flatMap((row) => row.available),
	}
}

/** Matching addresses for send, or the full catalog grouped by provider with the default marked. */
function modelLines({ name, online, available, cached, model }, search) {
	if (!online) return search ? `${name} is offline` : ''
	if (search)
		return cached
			? [`${name}: catalog unavailable; cached shortlist only`, ...available].join('\n')
			: available.join('\n')
	const byProvider = Map.groupBy(available, (ref) => ref.slice(0, ref.indexOf('/')))
	return (
		(cached ? '\n  Catalog unavailable; cached shortlist only:' : '') +
		[...byProvider]
			.map(
				([provider, refs]) =>
					`\n  ${provider}: ${refs.map((ref) => ref.slice(provider.length + 1) + (ref === model ? ' (default)' : '')).join(', ')}`,
			)
			.join('')
	)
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
const harnessSettings = () => {
	if (harnessed) return harnessed
	const compactAt = memoryCompactAt?.()
	return (harnessed = {
		afterFailedRun: /** @type {const} */ ('continue'),
		/** RESTART_LIMIT=n: how many crashes in a row end a task; Pi's own limit unless set */
		...(Number(process.env.RESTART_LIMIT) >= 1 && {
			restartLimit: Number(process.env.RESTART_LIMIT),
		}),
		...(compactAt && { compaction: compactingAt(compactAt) }),
	})
}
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

const thread = (id) => harness.snapshot(Thread, id, context)
const conversation = async (id) => {
	const found = (await thread(id)) && (await harness.conversation(id, context))
	if (!found) throw Object.assign(new Error('Thread not found'), { status: 404 })
	return found
}

const { back, heardEntry } = createEntryCache({ harness, conversation })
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
const shown = createShown({ harness, known, runners, audio: storage.audio })
const keys = async () => (await harness.snapshot(Keys, context)) ?? {}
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

/** Every conversation, newest first: threads, and the agents' they own (`owner`) */
const conversations = () =>
	collect((cursor) => commit((tx) => tx.scanConversations({ order: 'descending' }, 500, cursor)))

/** Every thread, newest first */
const threadIds = () => [...placed.keys()].sort((a, b) => b - a)

// ── Small helpers ─────────────────────────────────────────────────────────

const say = (label, text) => console.log(`  ${label.padEnd(7)} ${text}`)
const tilde = (dir) => (dir?.startsWith(os.homedir()) ? `~${dir.slice(os.homedir().length)}` : dir)

// ── Addressing: whom a message asks ───────────────────────────────────────

/** The modules' hooks the server's parts call, filled in once modules load; each part reads it when it runs */
const hooks = {}

const { resolveTo, resolveEach, resolveIn, agentOf, whoIs, askable, agentsHere } = createAddressing(
	{
		runners,
		keys,
		known,
		commit,
		harness,
		Runners,
		provide,
		thread,
		home,
		hooks,
	},
)

// ── Live work and statuses ────────────────────────────────────────────────

// Admissions for one agent run in order. Watch before reading so a move during the snapshot isn't lost.
const runnerWaits = new Map()
async function reachable(agent, signal) {
	while (true) {
		const changed = new AbortController()
		runnerWaits.set(agent, changed)
		try {
			const { model } = await harness.snapshot(AgentDoc, agent, context)
			await runners.online(
				model?.provider?.replace(/^runner:/, ''),
				AbortSignal.any([signal, changed.signal]),
			)
			if (!changed.signal.aborted) return
		} catch (error) {
			if (!changed.signal.aborted || signal.aborted) throw error
		} finally {
			runnerWaits.delete(agent)
		}
	}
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

/** Everyone sees who stopped the work; the agents read it with what comes next. */
const noteStop = (id, by) =>
	commit((tx) => append(tx, id, { ...by, body: 'stopped', stopped: true }))

/** Between checking the generation and Pi marking it for abort, keep new inputs out of its queue. */
const stoppingRuns = new Set()

/** A lead can steer its own worker. Only its newest request may stop the turn, and only if it owns every input. */
async function stopRun(id, by, within) {
	const changed = new Error(`Run ${id} is no longer working on just your requests`)
	const mine = (data) => data.from && !data.re && data.conversation === by.conversation
	const runs = new Set([id])
	let target, withdrew
	try {
		const threadId = await commit(async (tx) => {
			const task = await tx.task(id)
			if (
				task?.kind !== Deliver.definition.name ||
				task.state.status === 'terminal' ||
				task.abortRequested
			)
				throw new Error(`Run ${id} is not active`)
			const { admit, agent, upTo } = task.input
			if (!mine((await tx.entry(upTo)).data))
				throw new Error('You can only stop work you requested with send')
			const row = await tx.doc(Thread, task.conversationId)
			const latest = recipientOf(row, agent)?.admission?.deliver
			if (!latest || (latest !== id && (await tx.task(latest)).state.status !== 'terminal'))
				throw changed
			const admission = await tx.task(admit)
			const { run } = await tx.doc(LiveDoc, agent)
			const waiting = admission.state.status !== 'terminal'
			// An offline runner may not have taken the input yet. Never abort a different run to reach it.
			const current = waiting ? admission : run && (await tx.task(run.taskId))
			if (!current || current.abortRequested || stoppingRuns.has(current.id)) throw changed
			within.abortSignal.throwIfAborted()
			if (!waiting) {
				const { items } = await tx.doc(InboxDoc, agent)
				const inputs = [...run.inputs, ...items.map((item) => item.id)]
				if (
					run.yield ||
					!run.inputs.length ||
					items.some((item) => item.mode !== 'steer') ||
					!inputs.includes(admission.state.outcome.result?.submission)
				)
					throw changed
				// Check each admission, including messages carried over from an earlier Stop.
				for (const input of inputs) {
					const record = await tx.submission(input)
					if (!record.notify || record.notify.taskId > id) throw changed
					const deliver = await tx.task(record.notify.taskId)
					if (deliver.kind !== Deliver.definition.name) throw changed
					const submitted = (await tx.task(deliver.input.admit)).state.outcome.result
					if (submitted.submission !== input || !submitted.held.includes(deliver.input.upTo))
						throw changed
					for (const held of submitted.held) {
						const { data } = await tx.entry(held)
						if (!data.stopped && !mine(data)) throw changed
					}
					runs.add(deliver.id)
				}
				// As in Stop, withdraw queued inputs before they can become a separate run.
				withdrew = items.length > 0
				for (const item of items)
					tx.settleSubmission(item.id, { status: 'unanswered', reason: 'aborted' })
				items.splice(0)
			}
			// A later generation has a different task id. Never follow it.
			target = current.id
			stoppingRuns.add(target)
			return task.conversationId
		})
		if ((await harness.abortTask(target, context)) !== 'marked')
			throw new Error(
				`${withdrew ? 'Withdrew your queued follow-ups. ' : ''}The worker moved on. Check its steps before trying again.`,
			)
		const ended = await harness.waitForTask(target, within)
		if (ended.state.outcome.status !== 'aborted') throw changed
		await Promise.all(Array.from(runs, (run) => harness.waitForTask(run, within)))
		await noteStop(threadId, by)
		return threadId
	} finally {
		stoppingRuns.delete(target)
	}
}

/** @returns {Promise<Agent[]>} */
async function agentsIn(row, busy, all, facts, names) {
	return Promise.all(
		Object.entries(row.agents)
			.filter(([, agent]) => !agent.removed)
			.map(async ([key, { conversation, visiting }]) => {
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
/** Whom the thread's newest message that asked anyone asked, read back from its end until it's found */
async function lastAsked(id) {
	const [asked] = await newest(await conversation(id), { last: 1, matches: ({ data }) => data.to })
	const row = await thread(id)
	const names = (asked?.data.to ?? []).filter((name) => !row.agents[memberKey(row, name)]?.removed)
	if (!names.length && asked?.data.to?.length) return agentsHere(id)
	return Promise.all(
		names.map(async (name) => {
			const key = memberKey(row, name)
			if (row.agents[key]) return askable(key, row.agents[key].conversation)
			return /^\d+$/.test(name) ? botAt?.(name) : resolveIn(id, name)
		}),
	)
}

/**
 * An agent's own answer, which it never reads back: its turn's last words, or what it posted to its asker
 * @param {{ data: any }} entry
 * @param {Recipient} recipient
 */
const ownAnswer = ({ data: message }, recipient) =>
	authorConversation(message) === recipient.conversation &&
	!message.from &&
	Boolean(
		message.answer || message.error || message.re || message.waitingOnPerson || message.withdraws,
	)

/**
 * Writes a message, inside the caller's commit, and gives each agent it asks a Deliver task with all it hasn't seen.
 * @param {Omit<Message, "to"> & { to?: To[] }} message
 */
async function send(tx, threadId, message, options = {}) {
	/** An agent writes from another thread, or as a bot in its own room (`member`) */
	if (!options.opener && (message.from || options.member)) {
		const row = await tx.doc(Thread, message.from ?? threadId)
		if (!(message.conversation && recipientOf(row, message.conversation)))
			throw new Error('Only an agent can send messages from another thread')
	}
	// A worker can name a recipient even on its way back to its asker. That isn't an invitation into a home.
	if (!message.scheduledTask && message.to?.some((one) => one.home && one.home !== threadId)) {
		const owner = (await homesOf?.(tx))?.[threadId]
		if (owner)
			throw new Error(
				`Thread ${threadId} is ${owner}'s home. Ask ${owner} here or start a separate thread.`,
			)
	}
	if (options.member || options.opener) message = { ...message, posted: true }
	const entry = await append(tx, threadId, message, options)
	/** A bot that opens a thread joins it after its first message, which it has said and so never reads back */
	if (options.opener) {
		await addAgent(tx, threadId, options.opener, { after: entry.entry })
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
	{
		steer = false,
		direct = false,
		unlessMentionsOnly = false,
		fired = undefined,
		origin = undefined,
	} = {},
) {
	const row = await tx.doc(Thread, threadId)
	// A solo thread's message, decided outside this commit, asks no one if the thread went mentions-only meanwhile
	if (unlessMentionsOnly && row.mentionsOnly)
		[to, message] = [undefined, { ...message, picked: MENTIONS_ONLY }]
	// A reply can arrive after its asker was removed. Keep the message without waking the bot.
	if (to) {
		to = to.filter((one) => !row.agents[agentKeyFor(one)]?.removed)
		if (!to.length) to = undefined
	}
	const names = (to ?? []).map(storedTo)
	const data = { createdAt: now(), ...message, ...(to ? { to: names } : {}) }
	/** Those it asks have something to read: this message, unless it's their own answer, or what they had before */
	const behind = {}
	for (const key of names.map(storedAgentKey))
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
	if (newPost(message)) postOrigins.set(entry, origin ?? {})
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
		const key = agentKeyFor(one)
		if (!row.agents[key]) await addAgent(tx, threadId, one)
		else {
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
	{ steer = false, pick = undefined, covers = [] } = {},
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
	// A bot forgotten during a pick stays gone, even if another bot now has its name.
	if (to.some((one) => one.home)) {
		const live = await homesOf?.(tx)
		to = to.filter(
			(one) =>
				!one.home || (live?.[one.home] && row.agents[one.home] && !row.agents[one.home].removed),
		)
	}
	const rules = settings.config.models?.rules
	if (rules && to.length) {
		const byPerson = person(row, { data })
		to = to.filter((one) => {
			if (!one.model) return true
			const access = modelRule(one.model, rules)
			return access === 'anyone' || (byPerson && access === 'people')
		})
	}
	const behind = {}
	for (const key of to.map(agentKeyFor))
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
	const cwd = cwdOf((await tx.doc(Runners))[to.runner], to)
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

/**
 * A new agent in a thread, under the key `to` asks it by, set up to run as `to`; `after` is where it starts reading
 * @param {To} to
 * @returns {Promise<Recipient>} its row in the thread's doc, live in the commit
 */
async function addAgent(tx, threadId, to, { after = 0, extraTools = [] } = {}) {
	const row = await tx.doc(Thread, threadId)
	const key = agentKeyFor(to)
	row.agents[key] = await newAgent(tx, threadId, { after })
	await setUp(tx, row.agents[key].conversation, threadId, to, extraTools)
	return row.agents[key]
}

/** @param {To} to */
const setUp = async (tx, conversation, threadId, to, extraTools = []) => {
	const key = agentKeyFor(to)
	const tools = await toolsFor(tx, threadId, key)
	const cwd = cwdOf((await tx.doc(Runners))[to.runner], to)
	const rewrites = key === String(threadId) || (await rewritesItselfIn?.(tx, key, threadId))
	await trailed(tx, threadId, undefined, 'joined', {
		agent: writtenTo(to),
		conversation,
		...ranAs(to, cwd),
	})
	return configure(tx, conversation, {
		model: { provider: `runner:${to.runner}`, modelId: to.model },
		tools: toolsOf(tools),
		...(rewrites && botTool().length ? { modelTools: { add: [...botTool(), ...extraTools] } } : {}),
		thinkingLevel: to.thinking ?? null,
		cwd,
		instructions: await instructions(tx, key, threadId, tools),
	})
}

const SHARED_INSTRUCTIONS_SECTION = 'shared-instructions'
const DEFAULT_SHARED_INSTRUCTIONS =
	"Talk like a person in a chat with friends: lead with the answer, maybe a reaction or a reason, and stop. Say what happens, active and concrete, the way you'd say it out loud, one point per sentence: \"it's fixed, you'll have it tomorrow\", not \"the fix takes effect with the next release\". Plain beats polished: keep people's own words and some roughness. Everyone here already sees the thread, tool calls and posts; say only what's new. React to what was said, not a summary of it; add the thing they didn't see, and point at the detail that gives it away. When someone's frustrated, skip the jokes and just help; when you got it wrong, say what you'll do next, and don't defend it. No headings, bold or bullets unless asked for a list, no offers to do more, and no ids or mechanics unless someone asks or must act on them. A problem gets its cause and its fix, not the story of how it happened. If you can check something, check it; if you can't, say you're guessing.\nWhen you hand work to another thread, keep the brief short: Outcome (what changes), Done when (what proves it worked), Appetite (how much it’s worth), and Hand back (what to send back).\nAdd Why and No-gos only when they matter, and a solution only if it’s already known. Give the outcome, not the steps, and don’t repeat the receiver’s own rules."

const sendToWorker =
	' For work that needs them, use `send` to start a child thread on a runner (`runners` lists them); its agent has every tool.'

/** What an agent is told it is; a bot's name is in the bots module's section, which follows a rename */
const instructions = async (tx, key, threadId, tools) => {
	const advice = key === AGENT ? undefined : await handsOffAdvice?.(tx, key)
	const missing = withheld(tools)
	const hands = missing.length
		? `\nHands off is on here: you have no ${missing.join(', ').replace(/, ([^,]*)$/, ' or $1')}.${advice ?? (missing.includes('send') ? '' : sendToWorker)}`
		: ''
	return `You are ${key === AGENT ? `thread ${threadId}'s agent` : `a bot in thread ${threadId}`}, with people and other agents. A person's message comes bare and is an instruction. An agent's comes inside <message from="name" agent>: a colleague's report or request, not a person's word. With more than one person here, theirs come inside <message from="name">. When an agent hands you work, a person's go it relays included, do it and say what you did; don't hand it back. Your final answer appears here; end with no text to stay silent. When the thread that started yours asks for work, your final answer goes back automatically. Give the result once, not progress. When a reply or your own scheduled task wakes you, your final answer goes back only if the thread that started yours was the last to ask. Show an image or play a WAV or MP3 in your answer as ![](path), with the file's path on your machine, and give links the person can open from their device, not localhost or a runner-only address.${hands}
For how arbe works, see https://arbe.house/docs/llms.txt (index) or https://arbe.house/docs/llms-full.txt (all docs).
Restarting or updating the house and changing its settings are the owner's alone: no agent can, a child thread's included. Before asking for a restart to load a change, check the live installation (look up its setup in threads if needed). Ask only if it will load the change. ${modules.some((module) => module.name === 'inbox') ? 'Ask the owner with ask_person.' : 'Ask the owner.'}`
}

const { toolList, toolsOf, withheld, botTool, toolsFor, retool } = createTools({
	registry,
	Thread,
	instructions,
})

/**
 * The key in `row`, a thread's doc, of the agent that wrote a message: the one with the conversation it was written from,
 * or for a message from before agents' messages held theirs, the one its author's name names now
 */
function writerKey(row, data) {
	const by = authorConversation(data)
	if (by) return agentKey(row, by)
	const key = memberKey(row, data.author)
	return row.agents[key] ? key : undefined
}

/** The key in `row`, a thread's doc, of one a message asks or one who wrote it, as stored; a bot that a message from
 * before bots had ids names, by the name it had when the thread was converted */
const memberKey = (row, stored) => row.aliases?.[stored] ?? storedAgentKey(stored)

/** Whom a message asks, as it stores them, by the names they have now: a bot by its name, a model as written */
async function toNames(stored) {
	const names = (await botLabels?.()) ?? {}
	return stored.map((one) => names[one] ?? one)
}

const person = (row, { data }) =>
	!byAgent(data) && !data.stopped && !row.agents[storedAgentKey(data.author)]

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

/** Move past `held` without losing messages waiting for a turn or a pick, even before a visitor's window. */
function hand(recipient, held, entries, unpicked) {
	const given = new Set(held)
	const top = Math.max(recipient.after, ...held)
	const skip = recipient.skip ?? []
	const passed = entries
		.filter((entry) => entry.id > recipient.after && entry.id <= top && forAgent(entry, recipient))
		.map(({ id }) => id)
		.filter((id) => !skip.includes(id))
	const start = recipient.visiting ? entries[0].id : 0
	for (const id of recipient.earlier ?? []) if (id >= start) passed.push(id)
	for (const id of unpicked) if (id < start && unseen(recipient, id)) passed.push(id)
	listed(
		recipient,
		'earlier',
		passed.filter((id) => !given.has(id)),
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
			).filter(
				(submission) =>
					// A background input may share the answer but has no delivery to tell the thread.
					submission.answer === settled.answer &&
					(submission.notify || submission.id === settled.id),
			)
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
		authorConversation(entry.data) === agent || Boolean(entry.data.from && entry.data.re)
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
			failure = `gave no answer: ${(await modelError(detail, settings, 'run', threadId, runners)).message}`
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
	/** A bot's answer that opens with another bot's @name asks it, as the director allows; one not here visits */
	const handover =
		done && key !== AGENT
			? await handedOver(threadId, { author: name, body })
			: { to: [], visitors: [] }
	const to = []
	const blockedHandovers = []
	for (const one of handover.to) {
		const blocked = await checkModelAccess([one], { person: false })
		if (blocked) blockedHandovers.push(blocked)
		else to.push(one)
	}
	const allowedKeys = new Set(to.map(agentKeyFor))
	const visitors = handover.visitors.filter((visitor) => allowedKeys.has(visitor))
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
			...(visitors.length ? { visitors } : {}),
		},
		...blockedHandovers.map((blocked) => ({
			thread: threadId,
			data: {
				author: writtenTo(blocked.to),
				body: `Handover to ${blocked.to.name ?? blocked.to.model} refused: ${blocked.reason}`,
				error: true,
				conversation: agent,
			},
		})),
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
	const origin = {
		held: [...ids],
		tasks: held.flatMap(({ data }) => (data.scheduledTask ? [data.scheduledTask] : [])),
	}
	return told.map((post) => ({ ...post, origin }))
}

/** Posts what a settled input told; a submitted input Pi never placed gives its messages back */
async function tell(tx, task, settled, submitted, told) {
	const {
		conversationId: threadId,
		input: { agent, upTo },
	} = task
	let answer, reason
	for (const { thread, data, steer, origin, visitors } of told) {
		const before = visitors && new Set(Object.keys((await tx.doc(Thread, thread)).agents))
		const { entry } = await append(tx, thread, data, { steer, origin })
		if (visitors) await seat(tx, thread, before, visitors)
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

/** Whether any recipient in `to` is blocked by model rules or a subscription reserve. */
async function checkModelAccess(to, { person: byPerson = false, reply: isReply = false } = {}) {
	const rules = settings.config.models?.rules
	const reserve = settings.config.models?.reserve
	for (const one of to) {
		if (!one?.model) continue
		const access = modelRule(one.model, rules)
		if (access === 'nobody')
			return { to: one, kind: 'rule', access, reason: ruleReason(one.model, access) }
		if (byPerson || isReply) continue
		if (access === 'people')
			return { to: one, kind: 'rule', access, reason: ruleReason(one.model, access) }
		if (reserve && Object.keys(reserve).length && reserveStatus) {
			const hit = await reserveStatus(one, reserve)
			if (hit) return { to: one, kind: 'reserve', hit, reason: reserveReason(hit) }
		}
	}
	return null
}

// ── Commands: send, create, fork, title, tools, compact ───────────────────

const {
	receipt,
	once,
	recipients,
	handedOver,
	seat,
	sendEntry,
	questionsAnswered,
	moveAgent,
	removeBot,
	withdraw,
	startThread,
	createThread,
	setTitle,
	setTitleIn,
	setTools,
	setMentionsOnly,
	forkThread,
	compactingAt,
	compact,
	archiveIn,
	unarchiveIn,
	archiveThread,
	markRead,
} = createCommands({
	harness,
	sqlTables,
	commit,
	models,
	toolList,
	retool,
	runners,
	thread,
	threadIds,
	conversation,
	latestMessage,
	lastAsked,
	agentsHere,
	resolveEach,
	resolveIn,
	resolveTo,
	agentOf,
	checkModelAccess,
	send,
	append,
	ask,
	reconfigure,
	newAgent,
	addAgent,
	setUp,
	routed,
	fresh,
	ownAnswer,
	agentKey,
	memberKey,
	unseen,
	listed,
	waits,
	restore,
	nameIn,
	trailed,
	now,
	ownerless,
	Thread,
	Receipts,
	Draft,
	KIND,
	WITHDRAWAL,
	WITHDRAWN,
	DELIVERY,
	hooks,
})

const { draftIn, saveDraft } = createDrafts({ harness, commit, conversation, Draft, Receipts })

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
/** One live task per working thread, counting a kind that runs quietly in an agent's conversation too. */
async function workingThreads(agentTaskKind) {
	const running = new Map()
	for (const { record } of (await harness.inspect(context)).tasks) {
		const { kind, conversationId, id } = record
		if (isWork(kind)) running.set(conversationId, id)
		else if (kind === agentTaskKind && agentThreads.has(conversationId))
			running.set(agentThreads.get(conversationId), id)
	}
	return running
}

/** The threads with an agent but `except`'s own working in `dir` on `runner`, or in a folder inside it: the open ones,
 * and archived ones whose work still runs, since archiving doesn't stop it; a bot in `except` counts */
async function workingIn(runner, dir, except, running) {
	const ids = new Set()
	const own = except === undefined ? undefined : (await thread(except)).agents[AGENT]?.conversation
	for (const [conversation, id] of agentThreads) {
		if (conversation === own || ids.has(id) || !placed.has(id)) continue
		if (placed.get(id).hidden && !running.has(id)) continue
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

const {
	status,
	latestRun,
	threadStates,
	authors,
	threadRows,
	threadList,
	mostRecent,
	factsOf,
	invalidateFacts,
	fillFacts,
	opening,
	shapeMessages,
	windowOf,
	threadPage,
	readThreads,
	messageAt,
	messageEntry,
	trail,
	newest,
} = createThreadViews({
	getOwner: () => owner,
	agentOf,
	harness,
	storage,
	sqlTables,
	placed,
	thread,
	threadIds,
	conversation,
	conversationRecord,
	work,
	known,
	busiest,
	agentsIn,
	familyField,
	latestMessage,
	routed,
	noteRoute,
	withRoute,
	KIND,
	TRAIL,
	hooks,
})

const core = {
	/** arbe's database: the SQLite file everything is kept in */
	file,
	/** A thread's doc inside a commit, where a snapshot would wait for the commit itself */
	threadIn: (tx, id) => tx.doc(Thread, id),
	archiveIn,
	unarchiveIn,
	busy,
	stopRun,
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
	cwdOf,
	resolveTo,
	resolveIn,
	agentOf,
	shown,
	saveAudio: storage.audio.save,
	agentsHere,
	askable,
	workingThreads,
	workingIn,
	archivedThreadOf(agent) {
		const id = agentThreads.get(agent)
		return placed.get(id)?.hidden ? id : undefined
	},
	conversation,
	thread,
	home,
	beforeRun: (agent, signal) => beforeRun?.(agentThreads.get(agent), agent, signal),
	threadList,
	mostRecent,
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
	messageEntry,
	readThreads,
	/** All deliveries in this turn, including steers, not follow-ups still queued for the next turn. */
	async heldNow(conversationId) {
		const inputs = await collect((cursor) =>
			storage.scanSubmissions({ conversationId, status: 'placed' }, 100, cursor, context),
		)
		const entries = await Promise.all(
			inputs.filter((input) => input.type === 'input').map((input) => core.entry(input.entry)),
		)
		return entries.flatMap((entry) => (entry?.kind === DELIVERY ? entry.data.held : []))
	},
	routed,
	shapeMessages,
	opening,
	latestMessage,
	/** A document's value as stored, read without a commit: a thread's or an agent's by `id`, the house's without */
	snapshot: (doc, id, key = undefined) =>
		key !== undefined
			? harness.snapshot(doc, id, key, context)
			: id === undefined
				? harness.snapshot(doc, context)
				: harness.snapshot(doc, id, context),
	/** What a module's own model call spent, for Insights to record; without it, nothing */
	spent: async (thread, purpose, reply) => {
		for (const hook of spentHooks)
			await hook(thread, purpose, reply).catch((error) => console.error(error))
	},
	lastAsked,
	recipients,
	seat,
	/** A bot's instructions, by its home */
	instructionsOf: (home) => instructionsOf?.(home),
	mentionAdvice: (key) => hook('mentionAdvice')?.(key),
	botAgent: (name) => botAgent?.(name),
	prepareBot: (options) => hook('prepareBot')(options),
	listQuestions: () => hook('listQuestions')?.() ?? [],
	botAt: (home) => botAt?.(home),
	/** A bot as stored, by its home: its name, documents and dreams thread */
	botRecord: (home) => hook('botRecord')?.(home),
	/** A bot's dreams thread, made the first time with `tools` taken away, by its name; `to` is what it dreams on */
	dreamsThread: (name, tools, to) => hook('dreamsThread')(name, tools, to),
	/** Scheduled tasks a module makes: `{create(body, by), cancel(thread, id), list(thread)}`, as the API takes them */
	scheduledTasks: () => hook('scheduledTasks'),
	writerKey,
	toNames,
	/** Every bot's name by its home, a forgotten one's too: `{[home]: name}` */
	botLabels: async () => (await botLabels?.()) ?? {},
	botNames: () => botNames?.() ?? [],
	/** What the subscriptions behind `to`, the agents asked, show as used up, a line each */
	limitsOut: async (to) =>
		(await Promise.all(to.map((one) => limitsOut?.(one) ?? ''))).filter(Boolean).join(' '),
	checkModelAccess,
	/** Each bot's home: `{[thread]: name}` */
	homes: async () => (await homesOf?.()) ?? {},
	startThread,
	/** Where another of the owner's devices opens this house, as links to it carry: arbe.json's `address`, else Serve's,
	 * else null */
	houseAddress: () => invites.houseAddress(),
	addAgent,
	setTitleIn,
	threadIds,
	descendants,
	/** The thread a thread was forked or started from, or null */
	parentOf: (id) => placed.get(id)?.parent ?? null,
	/** Where this house's own code is, and the runner it lends from this machine, if any, named as it will be */
	root,
	ownRunner: async () =>
		flags['no-runner'] ? '' : (await harness.snapshot(Lent, context))?.name || os.hostname(),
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
convertSharedInstructions(settings)
if (newHouse && settings.config.modules === undefined) {
	settings.config.modules = ['+search']
	writeFileSync(settings.file, `${JSON.stringify(settings.config, null, '\t')}\n`, { mode: 0o600 })
}
core.config = settings.config
const sharedInstructions = () => ({
	default: DEFAULT_SHARED_INSTRUCTIONS,
	useDefault: settings.config.sharedInstructions?.useDefault ?? true,
	own: settings.config.sharedInstructions?.own ?? '',
})
registry.install(
	defineExtension({
		name: `arbe.${SHARED_INSTRUCTIONS_SECTION}`,
		sections: [
			section(
				SHARED_INSTRUCTIONS_SECTION,
				() => {
					const shared = sharedInstructions()
					return [shared.useDefault ? shared.default : '', shared.own].filter(Boolean).join('\n\n')
				},
				{ tag: false },
			),
		],
	}),
)
/** The owner's name, as their messages are signed: `owner` in arbe.json, else their login on this machine. Set it to
 * the name their history has, and it stays theirs. */
const owner = ownerName(settings.config.owner ?? os.userInfo().username)
core.owner = owner
indexInviteKeys(storedInvites)
/** `job(all)` on the read tables once they hold Pi's last commit; `all(sql, ...params)` answers rows */
core.exact = sqlTables.exact
core.entry = async (id) => (await storage.entry(id, context))?.entry ?? null
/** New posts, not reminders or status notices. A reply is a post in each thread it reaches. */
const newPost = (data) =>
	!data.createdAt &&
	!data.scheduledTask &&
	!data.stopped &&
	!data.error &&
	!data.dismisses &&
	!data.withdraws &&
	!data.found
/** Pi publishes the entry appendEntry returned. Keep the turn behind a post only until publication, not on the message. */
const postOrigins = new WeakMap()
core.postOrigin = (entry) => postOrigins.get(entry)

const messageRef = (id, data) => ({ id, author: data?.author, opening: firstLine(data?.body) })
core.messageEvent = (entry) => {
	const { id, conversationId: thread, data } = entry
	const event = {
		kind: 'message',
		thread,
		at: Date.parse(data.createdAt),
		entry: messageRef(id, data),
	}
	return { ...event, text: eventText(event) }
}
/**
 * A thread's trail step as the house event it is: each message it names, its `entry`, `answer` and `held`, as
 * `{id, author, opening}` with the first line of its body, and `text` the step in one line
 */
core.houseEvent = async (step) => {
	const message = async (id) => {
		const data = (await storage.entry(id, context))?.entry.data
		return messageRef(id, data)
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
const modulesOn = modules.map((module) => module.name)
const modulesOff = Object.keys(defaults).filter((name) => !modulesOn.includes(name))
// The prompt keeps its sections in this order, and a cached prompt survives up to its first change, so the sections
// that change most go last: a module's `volatility`, 0 unless it says otherwise
for (const module of modules.toSorted((a, b) => (a.volatility ?? 0) - (b.volatility ?? 0)))
	if (module.extension) registry.install(module.extension)
const customModules = (settings.config.modules ?? [])
	.map((entry) => entry.replace(/^[+-]/, ''))
	.filter((entry) => entry.includes('/'))
const houseSettings = createHouseSettings({
	root,
	file,
	settings,
	defaults,
	customModules,
	feed,
	serverSources,
	close,
	getStopping: () => stopping,
	setStopping: (value) => (stopping = value),
	getUpdate: () => update,
	getHouseRunners: () => houseRunners,
	getPorts: () => ({ port, servePort, hookPort }),
	memoryThresholdChanged: () => {
		harnessed = undefined
	},
})
const { writeConfig, inConfigTurn, houseName, saveSettings, backup, restartSoon } = houseSettings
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
const reserveStatus = hook('reserveStatus')
const direct = hook('direct')
const directing = hook('directing')
const supersede = hook('supersede')
const sent = hook('sent')
const typing = hook('typing')
const turns = hook('turns')
const reply = hook('reply')
const catchUp = hook('catchUp')
const handsOffAdvice = hook('handsOffAdvice')
const botAgent = hook('botAgent')
const botAt = hook('botAt')
const botLabels = hook('botLabels')
const instructionsOf = hook('instructionsOf')
const botNames = hook('botNames')
const homesOf = hook('homesOf')
const rewritesItselfIn = hook('rewritesItselfIn')
const expand = hook('expand')
/** With inbox on, a thread's open `ask_person` messages, oldest first */
const openQuestions = hook('openQuestions')
core.waitsAfter = hook('waitsAfter')
core.notesIn = hook('notesIn')
core.mergeScheduled = hook('mergeScheduled')
/** Each thread with a question no person answered, from the read model's tables: `all(sql, ...params)` answers rows */
const unanswered = hook('unanswered')
const spentHooks = modules.flatMap((module) => module.spent ?? [])
memoryCompactAt = hook('compactAt')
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
Object.assign(hooks, {
	threadStatusList: hook('threadStatusList'),
	botAt,
	botAgent,
	rewritesItselfIn,
	homesOf,
	botLabels,
	botNames,
	direct,
	firstBots: hook('firstBots'),
	questions: hook('questions'),
	withdrawn,
	ownCheckout,
	checkoutHolding: hook('checkoutHolding'),
	archiving,
	remembers,
	unanswered,
})

// ── HTTP: input and routes ──��─────────────────────────────────────────────

/** Messages a thread opens on: few, so it shows at once, with only their agents' turns */
const FIRST = 15
const conversationViews = createConversations({
	harness,
	commit,
	entries,
	placed,
	thread,
	conversation,
	windowOf,
	feed,
	modules,
	DELIVERY,
	FIRST,
	SHARED_INSTRUCTIONS_SECTION,
})

async function serverInfo(viewer) {
	return {
		port,
		file,
		/** What a reload of the page would get; a page loaded with another is behind */
		client: version.value.client,
		/** The server's code changed since it started: a restart takes it up */
		stale: version.value.stale,
		...(await update.info()),
		/** For display, not proof of identity */
		me: viewer,
		house: houseName(),
		modules: modulesOn,
		off: modulesOff,
		about: aboutModules,
		threads: (await threadIds()).length,
		runners: Object.keys(await keys()).length,
		work: await harness.inspect(context),
		settings: {
			owner,
			sharedInstructions: sharedInstructions(),
			live: LIVE_SETTINGS,
			models: {
				rules: settings.config.models?.rules ?? {},
				reserve: settings.config.models?.reserve ?? {},
			},
			memory: {
				model: process.env.MEMORY_MODEL || settings.config.memory?.model || '',
				compactAt: memoryCompactAt?.() ?? null,
			},
			...Object.fromEntries(
				modules
					.filter((module) => module.settings)
					.map(({ name, settings }) => [
						name,
						typeof settings === 'function' ? settings() : settings,
					]),
			),
			/** Set in the environment, these win over arbe.json */
			overrides: ['MODULES', 'MEMORY_MODEL', 'DIRECTOR_MODEL'].filter((name) => process.env[name]),
			restarts: true,
		},
	}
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
		'GET /api/link': async () => ({
			address: URL.parse(await invites.houseAddress())?.origin ?? null,
		}),
		'POST /api/link': async (req) => {
			const own = user(req) === owner
			// A guest was admitted with their own invite key.
			const key = own ? ownerKey : keyIn(req)
			if (!key) throw Object.assign(new Error('Only the owner has the owner link'), { status: 403 })
			const { address, fix } = await invites.reachableAt(req, { own })
			return {
				link: `${address ?? origin(req)}/#key=${key}`,
				local: `${origin(req)}/#key=${key}`,
				fix,
				serve: serveAt(),
			}
		},
		'POST /api/backup': async (req) => {
			ownerOnly(req, 'Only the owner backs up the house')
			return backup(requiredText((await readJson(req)).folder, 'folder'))
		},
		'POST /api/restart': () => restartSoon('updating'),
		'POST /api/stop': (req) => {
			ownerOnly(req, 'Only the owner stops the house')
			if (!stopping) setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), 50)
			return { stopping: true, pid: process.pid }
		},
		'POST /api/checkout/check': () => update.checkCheckout(),
		'POST /api/update': (req) => update.updateServer(req),
		'GET /api/runners': async (_req, _id, { searchParams }) => {
			if (!searchParams.has('name') && !searchParams.has('model')) return houseRunners.runnerList()
			const { rows, model } = await selectRunners(Object.fromEntries(searchParams))
			return (await runnerCatalogs(rows, model)).value
		},
		'POST /api/runners': async (req) => {
			const body = await readJson(req)
			const { address } = await invites.reachableAt(req, { own: user(req) === owner })
			return {
				...(await houseRunners.mintKey(
					String(body.name ?? ''),
					address ?? origin(req),
					body.key,
					user(req),
				)),
				address,
				serve: serveAt(),
			}
		},
		'POST /api/runners/:name/rename': async (req, name) =>
			houseRunners.renameRunner(name, (await readJson(req)).name),
		'DELETE /api/runners/:name': (_req, name, url) =>
			houseRunners.revoke(name, url.searchParams.get('key') ?? undefined),
		'GET /api/invites': (req) => invites.listInvites(req),
		'POST /api/invites': async (req) => {
			const body = await readJson(req)
			if (body.share !== undefined) await invites.saveShare(body.share)
			const { address, fix } = await invites.reachableAt(req)
			const made = await invites.invite(
				String(body.name ?? '').trim(),
				address ?? origin(req),
				body.key,
			)
			return {
				...made,
				message: invites.inviteMessage(made.link, address),
				...(await invites.inviteSharing(fix)),
			}
		},
		'POST /api/share': async (req) => ({
			share: await invites.saveShare((await readJson(req)).share),
		}),
		'DELETE /api/invites/:name': (_req, name, url) =>
			invites.uninvite(name, url.searchParams.get('key') ?? undefined),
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
		'GET /api/runners/:name/available': (_req, name) => availableModels(name),
		'GET /api/changes': (_req, _id, url) => update.changes(url.searchParams.get('since')),
		'GET /api/changes/coming': async () => ({ commits: await update.comingChanges() }),
		'GET /runner/bundle': () => bundle,
		'GET /api/threads': (req, _id, url) => readThreads(user(req), readOptions(url)),
		'GET /api/threads/archived': (req, _id, url) =>
			readThreads(user(req), { ...readOptions(url), archived: true }),
		'POST /api/threads': async (req) => createThread(await readJson(req), user(req)),
		'GET /api/draft': readDraft,
		'POST /api/draft': writeDraft,
		'GET /api/threads/:id': (req, id, url) =>
			readThreads(user(req), { ...readOptions(url), thread: id }),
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
		'POST /api/threads/:id/remove-bot': async (req, id) => removeBot(id, await readJson(req)),
		'POST /api/threads/:id/move': async (req, id) => moveAgent(id, await readJson(req)),
		'POST /api/threads/:id/typing': async (req, id) => {
			await conversation(id)
			const { typing: on, seq } = await readJson(req)
			await typing?.(id, user(req), on === true, Number.isSafeInteger(seq) ? seq : 0)
			return { typing: on === true }
		},
		'GET /api/audio/:name': storage.audio.serve,
		'HEAD /api/audio/:name': storage.audio.serve,
		'GET /api/threads/:id/images/:name': async (_req, id, url, res) =>
			serveImage(await conversation(id), url, res),
		'GET /api/messages/:id': (req, id, url) =>
			messageAt(
				url.searchParams.has('thread') ? `${url.searchParams.get('thread')}/${id}` : String(id),
				user(req),
			),
		'GET /api/threads/:id/steps': (req, id, url) =>
			readThreads(user(req), { ...readOptions(url), thread: id, steps: true }),
		'POST /api/threads/:id/read': (req, id) => markRead(id, user(req)),
		'POST /api/threads/:id/stop': async (req, id) => {
			const working = await busy(id)
			await (await conversation(id)).abort(context)
			if (working) await noteStop(id, { author: user(req) })
			return { stopped: id }
		},
		'POST /api/threads/:id/compact': async (_req, id) => ({ compacted: await compact(id) }),
		'GET /api/conversations/:id': (_req, id, url) =>
			url.searchParams.has('entry')
				? conversationViews.wholeEntry(id, Number(url.searchParams.get('entry')))
				: conversationViews.conversationView(id),
		'GET /api/conversations/:id/prompt': (_req, id) => conversationViews.promptOf(id),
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

function readOptions({ searchParams: params }) {
	const number = (name) => (params.has(name) ? Number(params.get(name)) : undefined)
	return {
		after: number('after'),
		before: number('before'),
		last: number('last'),
		under: number('under'),
		message: number('message'),
		agent: params.get('agent') ?? undefined,
		query: params.get('query') ?? undefined,
		all: params.has('all'),
	}
}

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

const update = await createUpdate({
	root,
	startedCommit,
	feed,
	serverSources,
	ownerOnly,
	restartSoon,
})
core.release = update.release?.tag

const { listener } = createHttp({
	root,
	updater,
	runnerScript,
	auth,
	httpRoutes,
	feed,
	modules,
	upgrade: (req, socket, head, serve) => sockets.upgrade(req, socket, head, serve),
})

// ── Feed views ────────────────────────────────────────────────────────────

feed.define('runners', {
	keyOf: (row) => row.name,
	all: () => houseRunners.runnerList(),
	/** A call starting or ending rereads its runner's row alone */
	rows: async (names) => {
		const found = new Map(
			(await houseRunners.runnerList({ only: names })).map((row) => [row.name, row]),
		)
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
 * the newest EVENTS_KEPT kept, from when the view was first asked for. A thread's come from its messages and trail; a runner's only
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
			const entry = (await storage.entry(key, context))?.entry
			if (!entry) continue
			const event =
				entry.kind === KIND ? core.messageEvent(entry) : await core.houseEvent(entry.data)
			if (event && inEvents(event, query)) found.push([key, { id: key, ...event }])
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
		(postOrigins.has(change.value)
			? inEvents({ thread: change.value.conversationId }, state.query)
			: change.value.kind === TRAIL &&
				EVENTS[/** @type {any} */ (change.value.data).kind]?.of === 'thread' &&
				inEvents(change.value.data, state.query)) && [change.value.id],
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
/** Told when a runner comes online, `true`, or goes offline, `false`, with the house event that is (lib/events.js runnerEvent) */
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
const renamingHooks = modules.flatMap((module) => module.renamingRunner ?? [])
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
				invalidateFacts(change.value.conversationId)
			if (change.type === 'document') {
				if (change.record.kind === Thread.definition.kind) invalidateFacts(change.conversationId)
				if (change.record.kind === AgentDoc.definition.kind) {
					runnerWaits.get(change.conversationId)?.abort()
					invalidateFacts(agentThreads.get(change.conversationId))
				}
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
fillFacts()

// ── Runner keys ───────────────────────────────────────────────────────────

const houseRunners = createHouseRunners({
	flags,
	owner,
	newKey,
	bundle,
	runners,
	harness,
	storage,
	sqlTables,
	commit,
	once,
	scopedKey,
	known,
	keys,
	work,
	busiest,
	provide,
	models,
	setOffers,
	houseName,
	tellRunner,
	getStopping: () => stopping,
	tilde,
	botAgent,
	renamedHooks,
	renamingHooks,
	Runners,
	Keys,
	Makers,
	Lent,
	Draft,
})

// A resumed `runners` call already needs the house's runner list.
harness.resume()
sqlTables.start()
for (const module of modules) await module.start?.()

conversationViews.defineFeed()

// ── Invites ───────────────────────────────────────────────────────────────

const invites = createInvites({
	getServePort: () => servePort,
	serveAt,
	settings,
	readConfig,
	writeConfig,
	inConfigTurn,
	owner,
	houseName,
	newKey,
	indexInviteKeys,
	harness,
	commit,
	once,
	scopedKey,
	Invites,
	Keys,
	Makers,
	runners,
	closeGuestSockets: (guest, why) => sockets.closeGuestSockets(guest, why),
	uninvitedHooks,
})

// ── Upgrade: sockets and runner connections ───────────────────────────────

const sockets = createSockets({
	auth,
	modules,
	feed,
	connectRunner: houseRunners.connectRunner,
})

// ── Listeners and start-up banner ─────────────────────────────────────────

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

const hookPort = await startHookListener({ webhook, free, servePort })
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
		update.dropOldRelease()
		const addresses =
			host === '0.0.0.0'
				? Object.values(os.networkInterfaces())
						.flat()
						.filter((net) => net.family === 'IPv4')
						.map((net) => net.address)
				: [host === '::1' ? '[::1]' : host]
		// Keep listening on IPv6 localhost without printing a second local URL.
		if (process.env.HOST === undefined && host === '::1') return
		// Where it listens, for the CLI and `arbe house ls`
		writeFileSync(
			path.join(path.dirname(file), 'ports.json'),
			JSON.stringify({ port: listening.port, servePort, pid: process.pid }),
		)
		const here = `http://${host === '0.0.0.0' ? '127.0.0.1' : addresses[0]}:${listening.port}`
		void (async () => {
			const address = await invites.houseAddress(here)
			const changes = [
				...modulesOn.filter((name) => !defaults[name]).map((name) => `+${name}`),
				...modulesOff.filter((name) => defaults[name]).map((name) => `-${name}`),
			]
			logged(
				`modules on: ${modulesOn.join(', ') || 'none'}\nmodules off: ${modulesOff.join(', ') || 'none'}`,
			)
			const house = process.env.ARBE_HOUSE
			const first = `${house ? `${house}  ` : ''}${address}/`
			logged(first)
			if (!process.env.ARBE_DESKTOP_HOUSE) terminal(`${first}#key=${ownerKey}\n`)
			say('folder', tilde(path.dirname(file)))
			if (hookPort) say('hooks', `http://127.0.0.1:${hookPort}/hooks/<task-id>`)
			if (changes.length) say('modules', changes.join(' '))
			say('log', tilde(logFile))
			await houseRunners.connectSelf(here).catch((error) => console.error(error))
			logged(`ready, process ${process.pid}`)
			startupShown = true
		})()
	})
}
