/**
 * A bot is one agent in many threads: a home thread, which is its id, a name, the agent it joins as, two documents, and
 * the hue it's shown in if someone picked one. Its name is a label: renaming it changes that one field.
 *
 * Its documents: `instructions`, who it is, and `learned`, what its work taught it. Lines of `learned` above its `---`
 * line load into every thread it answers in after its instructions, and the candidates below it seen most fill the rest
 * of LEARNED.lines (loadedOf). Agents
 * change either with exact edits, as they edit files, and an agent's edit keeps what loads small: LEARNED lines and
 * characters at most. Every save of either is a version, kept in its home (Versions), the last VERSIONS of each, and any
 * of them can be put back.
 *
 * With dreams on, a bot can have a thread of its own under its home, `dreams`, where it answers as itself and rewrites
 * itself as in its home.
 */
import { createHash } from 'node:crypto'
import { arr, bool, num, obj, opt, str } from '@earendil-works/pi-schema'
import { defineDoc, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { AGENT, exactTo, writtenTo } from '../client/to.js'

export const on = true

const Bots = defineDoc({
	kind: 'arbe.bots',
	version: 1,
	scope: 'session',
	checkpointWhen: () => true,
	initial: () => ({}),
})

/** Each of a bot's documents' saves, newest last, kept in its home */
const Versions = defineDoc({
	kind: 'arbe.bot-versions',
	version: 1,
	scope: 'conversation',
	history: 'latest',
	fork: 'initial',
	checkpointWhen: () => true,
	/** @returns {Record<'instructions' | 'learned', {n: number, text: string, by: string, at: string}[]>} */
	initial: () => ({ instructions: [], learned: [] }),
})
const VERSIONS = 30
export const DOCS = ['instructions', 'learned']
/** The line in `learned` that what loads everywhere sits above */
export const LINE = '---'
/** What an agent's edit leaves to load above the line at most; the whole document, candidates too, takes MOST */
export const LEARNED = { lines: 10, characters: 1000 }
const MOST = 8000

/** `learned` as what loads, above its line, and the candidates below; without a line all of it loads */
export function learnedParts(text = '') {
	const lines = text.split('\n')
	const at = lines.findIndex((line) => line.trim() === LINE)
	if (at < 0) return { loaded: text.trim(), candidates: '', line: false }
	return {
		loaded: lines.slice(0, at).join('\n').trim(),
		candidates: lines
			.slice(at + 1)
			.join('\n')
			.trim(),
		line: true,
	}
}
/**
 * What of `learned` loads into every turn: every line above its line, then the candidates seen most, the most recent
 * first among equals, up to LEARNED.lines in all. A line says how often and when as `seen 3×` and `last 12-10`; one that
 * doesn't counts as seen once, long ago. Replayed on Arbe's real week, this loaded lessons that covered 30% of the
 * corrections that came later, against 16% for its last ten corrections word for word and 18% for the line alone.
 */
export function loadedOf(text = '') {
	const { loaded, candidates } = learnedParts(text)
	const pinned = loaded.split('\n').filter((line) => line.trim())
	const ranked = candidates
		.split('\n')
		.filter((line) => line.trim())
		.map((line, at) => ({
			line,
			at,
			seen: Number(/seen (\d+)×/.exec(line)?.[1] ?? 1),
			last: /last (\d\d-\d\d)/.exec(line)?.[1] ?? '',
		}))
		.sort((a, b) => b.seen - a.seen || b.last.localeCompare(a.last) || a.at - b.at)
		.map(({ line }) => line)
	return [...pinned, ...ranked.slice(0, Math.max(0, LEARNED.lines - pinned.length))].join('\n')
}
/** How full what loads is, as an agent reads it */
export const fill = (text) => {
	const { loaded } = learnedParts(text)
	const pinned = loaded ? loaded.split('\n').filter((line) => line.trim()).length : 0
	const loads = loadedOf(text)
		.split('\n')
		.filter((line) => line.trim()).length
	return `${pinned}/${LEARNED.lines} lines, ${loaded.length.toLocaleString('en')}/${LEARNED.characters.toLocaleString('en')} characters above the line; ${loads} lines load`
}

/** `text` with each `{oldText, newText}` made, each old text found exactly once in `text` as it was */
export function edited(text, edits, doc) {
	const short = (said) => JSON.stringify(said.length > 60 ? `${said.slice(0, 60)}…` : said)
	const spans = edits
		.map(({ oldText, newText }) => {
			if (typeof oldText !== 'string' || typeof newText !== 'string')
				throw new Error('Each edit is {oldText, newText}')
			if (!oldText) {
				if (text.trim()) throw new Error(`Your ${doc} isn't empty: say which text an edit replaces`)
				return { at: 0, end: text.length, newText }
			}
			const at = text.indexOf(oldText)
			if (at < 0)
				throw new Error(
					`Your ${doc} has no ${short(oldText)}; read it again and copy the text exactly`,
				)
			if (text.indexOf(oldText, at + 1) >= 0)
				throw new Error(`${short(oldText)} is in your ${doc} more than once; give more of it`)
			return { at, end: at + oldText.length, newText }
		})
		.sort((left, right) => left.at - right.at)
	for (let index = 1; index < spans.length; index++)
		if (spans[index].at < spans[index - 1].end) throw new Error('Two edits overlap; make them one')
	return spans.reduceRight(
		(next, { at, end, newText }) => next.slice(0, at) + newText + next.slice(end),
		text,
	)
}

/** Refuses instructions a dream changed by more than cutting: each line left is a line, or part of one, it had */
function onlyCut(before, after) {
	const had = before.split('\n')
	const added = after
		.split('\n')
		.find((line) => line.trim() && !had.some((one) => one.includes(line)))
	if (added !== undefined)
		throw new Error(
			`A dream only cuts from your instructions, never adds: "${added.slice(0, 80)}" isn't there now. Stage a lesson in your learned instead`,
		)
}
/** Refuses an agent's `learned` that would load more than LEARNED, or lost its line */
function capped(text) {
	if (text.length > MOST)
		throw new Error(`Your learned holds at most ${MOST} characters, candidates too`)
	const lines = text.split('\n').filter((line) => line.trim() === LINE).length
	if (lines !== 1)
		throw new Error(
			`Your learned keeps exactly one ${LINE} line: what's above it loads everywhere, what's below doesn't`,
		)
	const { loaded } = learnedParts(text)
	const count = loaded.split('\n').filter((line) => line.trim()).length
	if (count > LEARNED.lines || loaded.length > LEARNED.characters)
		throw new Error(
			`Above the line is full (${count}/${LEARNED.lines} lines, ${loaded.length}/${LEARNED.characters} characters): merge or replace a line there instead of adding one, or keep it below`,
		)
}

export function server(core) {
	const madeHue = (index) => Math.round(50 + index * 137.508) % 360
	// Inside a commit, a snapshot would wait for that commit and never return.
	const stored = async (tx) => (tx ? await tx.doc(Bots) : await core.snapshot(Bots)) ?? {}
	const bots = async (tx) => liveBots(await stored(tx))
	const liveBots = (all) =>
		Object.fromEntries(
			Object.entries(all)
				.filter(([, bot]) => !bot.forgotten)
				.map(([home, bot]) => [home, { ...bot, home: Number(home) }]),
		)
	const named = (all, name) => Object.values(liveBots(all)).find((bot) => bot.name === name)
	const list = async (viewer) => {
		const all = await bots()
		const allWork = await core.work()
		return Promise.all(
			Object.values(all).map(async ({ creator: _creator, ...bot }, index) => {
				const defaultColor = madeHue(index)
				const family = core.familyOf(bot.home)
				let working = 0
				let waiting = false
				let offline = false
				let errored = false
				let homeDone = false
				for (const { id } of family) {
					const busy = allWork.filter((job) => job.thread === id)
					const state = await core.statusOf(id, busy, viewer)
					if (state === 'working') working++
					else if (state === 'waiting') waiting = true
					else if (state === 'offline') offline = true
					else if (state === 'error') errored = true
					else if (state === 'done' && id === bot.home) homeDone = true
				}
				const status = working
					? 'working'
					: waiting
						? 'waiting'
						: offline
							? 'offline'
							: errored
								? 'error'
								: homeDone
									? 'done'
									: 'idle'
				return {
					...bot,
					color: bot.color ?? defaultColor,
					defaultColor,
					customColor: bot.color !== undefined,
					working,
					status,
					answeredAt: bot.answeredAt ?? null,
				}
			}),
		)
	}
	core.feed.define('bots', {
		perViewer: true,
		keyOf: (row) => row.home,
		all: list,
		sources: [core.presence],
		match: (change) => {
			if (change.type === 'document')
				return ['arbe.bots', 'arbe.thread', 'arbe.runners', core.agentDocKind].includes(
					change.record.kind,
				)
			if (change.type === 'entry') return change.value.kind === 'arbe.message'
			if (change.type === 'task') return core.isWork(change.value.kind)
			if (change.type === 'conversation') return true
			return false
		},
	})

	async function valid(name) {
		if (typeof name !== 'string' || !/^[\w.-]{1,40}$/.test(name))
			throw new Error('A name is 1 to 40 letters, digits, _ . or -')
		if ((await core.known())[name]) throw new Error(`${name} is a runner; pick another name`)
		if (name === core.owner) throw new Error(`${name} is the owner's name; pick another name`)
		if (name === AGENT)
			throw new Error(`${AGENT} is what every thread calls its own; pick another name`)
	}
	async function change({
		name,
		rename = undefined,
		to,
		instructions,
		append = undefined,
		learned = undefined,
		doc = undefined,
		edits = undefined,
		restore = undefined,
		color = undefined,
		projectContext = undefined,
	}) {
		await valid(name)
		if (rename !== undefined && rename !== name) await valid(rename)
		else rename = undefined
		if (instructions !== undefined && typeof instructions !== 'string')
			throw new Error('instructions is text')
		if (learned !== undefined && typeof learned !== 'string') throw new Error('learned is text')
		if (append !== undefined && (typeof append !== 'string' || !append.trim()))
			throw new Error('append is a line of text')
		if (doc !== undefined && !DOCS.includes(doc)) throw new Error(`doc is ${DOCS.join(' or ')}`)
		if (edits !== undefined && (!Array.isArray(edits) || !edits.length))
			throw new Error('edits is a list of {oldText, newText}')
		if (restore !== undefined && !Number.isInteger(restore))
			throw new Error("restore is a version's number")
		if ((edits ?? restore) !== undefined && doc === undefined)
			throw new Error('Say which doc: instructions or learned')
		if (edits !== undefined && restore !== undefined) throw new Error('Edit or restore, not both')
		const writes = [
			instructions !== undefined || append !== undefined ? 'instructions' : undefined,
			learned !== undefined ? 'learned' : undefined,
			(edits ?? restore) !== undefined ? doc : undefined,
		].filter(Boolean)
		if (new Set(writes).size < writes.length)
			throw new Error(
				`One change to your ${writes.find((one, at) => writes.indexOf(one) !== at)} at a time`,
			)
		if (projectContext !== undefined && typeof projectContext !== 'boolean')
			throw new Error('projectContext is true or false')
		if (
			color !== undefined &&
			color !== null &&
			!(Number.isFinite(color) && color >= 0 && color < 360)
		)
			throw new Error('color is a hue from 0 to 360, or null for the one it would have')
		if (to !== undefined) {
			const { name: _, ...agent } = await core.resolveTo(to)
			// Kept whole, so it stays the same folder when its runner starts in another
			if (agent.dir) agent.dir = core.cwdOf((await core.known())[agent.runner], agent)
			to = agent
		}
		return {
			name,
			rename,
			to,
			instructions,
			append: append?.trim(),
			learned,
			doc,
			edits,
			restore,
			color,
			projectContext,
		}
	}

	/** Each document's new text from `asked`, worked out from the bot's texts now and its versions */
	async function texts(tx, home, now, { instructions, append, learned, doc, edits, restore }) {
		const next = {}
		if (instructions !== undefined) next.instructions = instructions
		if (append)
			next.instructions = [next.instructions ?? now.instructions, append].filter(Boolean).join('\n')
		if (learned !== undefined) next.learned = learned
		if (edits) next[doc] = edited(now[doc] ?? '', edits, doc)
		if (restore !== undefined) {
			const kept =
				home && (await tx.doc(Versions, home))[doc].find((version) => version.n === restore)
			if (!kept) throw new Error(`Your ${doc} has no version ${restore}`)
			next[doc] = kept.text
		}
		return next
	}

	/** Keeps `text` as `doc`'s newest version; its first save keeps the text from before versions too */
	async function keep(tx, home, doc, before, text, by) {
		const versions = (await tx.doc(Versions, home))[doc]
		if (!versions.length && before) versions.push({ n: 1, text: before, by: '', at: '' })
		versions.push({ n: (versions.at(-1)?.n ?? 0) + 1, text, by, at: new Date().toISOString() })
		versions.splice(0, Math.max(0, versions.length - VERSIONS))
	}

	/**
	 * One change to a bot, or a new one, which belongs to `by`. `agent` names the agent that made it, whose `learned` must
	 * fit LEARNED; `where` is the thread its step goes in, its home unless it rewrote itself elsewhere.
	 */
	async function write(tx, asked, by, { agent = undefined, where = undefined } = {}) {
		let { name } = asked
		const { rename, to, color, projectContext } = asked
		const all = await tx.doc(Bots)
		let home = named(all, name)?.home
		const changed = []
		const old = name
		if (rename) {
			if (!home) throw Object.assign(new Error(`No bot ${name}`), { status: 404 })
			if (named(all, rename)) throw new Error(`${rename} is another bot; pick another name`)
			all[home].name = name = rename
			changed.push('name')
		}
		const bot = home && all[home]
		const next = await texts(tx, home, bot || {}, asked)
		if (agent && next.learned !== undefined) capped(next.learned)
		if (agent && bot?.dreams === where && next.instructions !== undefined)
			onlyCut(bot.instructions ?? '', next.instructions)
		if ((next.learned ?? '').length > MOST)
			throw new Error(`learned holds at most ${MOST} characters`)
		if (!bot) {
			if (!to) throw new Error(`${name} is new: say what it runs as, to: model@runner`)
			// Hands off: a bot leads, and hands the work itself to threads of their own
			home = await core.startThread(tx, name, null, ['-write', '-edit', '-bash'])
			all[home] = { name, to, instructions: next.instructions ?? '', creator: by }
			if (next.learned) all[home].learned = next.learned
			for (const doc of DOCS)
				if (all[home][doc]) await keep(tx, home, doc, '', all[home][doc], agent ?? by)
			await core.trailed(tx, home, undefined, 'bot-created', {
				bot: name,
				to: writtenTo({ ...to, name: undefined }),
			})
		} else {
			if (to) {
				bot.to = to
				changed.push('agent')
			}
			for (const doc of DOCS)
				if (next[doc] !== undefined && next[doc] !== (bot[doc] ?? '')) {
					await keep(tx, home, doc, bot[doc] ?? '', next[doc], agent ?? by)
					bot[doc] = next[doc]
					changed.push(doc)
				}
		}
		const now = all[home]
		if (changed.length)
			await core.trailed(tx, where ?? home, undefined, 'bot-changed', {
				bot: name,
				changed,
				...(rename ? { from: old } : {}),
				...(changed.includes('agent') ? { to: writtenTo({ ...now.to, name: undefined }) } : {}),
				...(changed.includes('instructions') ? { instructions: now.instructions } : {}),
				...(changed.includes('learned') ? { learned: now.learned } : {}),
			})
		if (projectContext === false) now.projectContext = false
		else if (projectContext) delete now.projectContext
		if (color === null) delete now.color
		else if (color !== undefined) now.color = color
		const { creator: _creator, ...shown } = now
		return JSON.parse(JSON.stringify({ ...shown, home }))
	}

	/** A retry belongs to the person who wrote it, even after a bot was forgotten. */
	const botKey = (action, name, by, key) => {
		const scope = createHash('sha256')
			.update(JSON.stringify([action, name, by]))
			.digest('base64url')
		return core.scopedKey(`bot ${scope.slice(0, 22)}`, key)
	}
	async function serve(id, query, body, by) {
		if (id !== undefined && body === undefined && query.has('asked'))
			return Promise.all(
				query
					.get('asked')
					.split(',')
					.filter(Boolean)
					.map((thread) => core.opening(Number(thread), by)),
			)
		if (id !== undefined)
			throw new Error('Bots live at /api/bots; a home reads the threads that asked with ?asked=1,2')
		if (body === undefined && query.has('versions'))
			return versionsOf(query.get('versions'), query.get('doc') ?? 'instructions')
		if (body === undefined) return list(by)
		const asked = await change(body)
		return core.once(
			botKey('change', asked.name, by, body.key ?? body.requestId),
			`bot ${asked.name}`,
			(tx) => write(tx, asked, by),
		)
	}
	const remove = async (name, requestKey, by) => {
		return core.once(botKey('forget', name, by, requestKey), `forget ${name}`, async (tx) => {
			const all = await tx.doc(Bots)
			const home = named(all, name)?.home
			if (!home) throw Object.assign(new Error(`No bot ${name}`), { status: 404 })
			const { dreams } = all[home]
			// Its other threads still need the name to show who wrote there.
			all[home] = { name, forgotten: true }
			await core.trailed(tx, home, undefined, 'bot-forgotten', { bot: name })
			await core.archiveIn(tx, home)
			if (dreams) await core.archiveIn(tx, dreams)
			return { name, home }
		})
	}

	async function archiving(tx, threadId) {
		const bot = (await tx.doc(Bots))[threadId]
		const name = !bot?.forgotten && bot?.name
		if (name) throw new Error(`Thread ${threadId} is ${name}'s home; forget ${name} first`)
	}

	/** A bot's saves of one document, newest first */
	async function versionsOf(name, doc) {
		if (!DOCS.includes(doc)) throw new Error(`doc is ${DOCS.join(' or ')}`)
		const home = named(await stored(), name)?.home
		if (!home) throw Object.assign(new Error(`No bot ${name}`), { status: 404 })
		const versions = (await core.snapshot(Versions, home))?.[doc] ?? []
		return versions.toReversed()
	}
	/** A version's lines, each with which side of the line it's on, so moving one across shows as a change */
	const sided = (text) => {
		let below = false
		return new Set(
			text.split('\n').flatMap((line) => {
				if (line.trim() === LINE) {
					below = true
					return []
				}
				return line.trim() ? [`${below ? 'below' : 'above'}\u0000${line}`] : []
			}),
		)
	}
	/** Each version as what it added and took away from the one before, a line each; in learned, on which side */
	const history = (versions) =>
		versions
			.map((version, at) => {
				const before = sided(versions[at - 1]?.text ?? '')
				const after = sided(version.text)
				const shown = (sign) => (key) => {
					const [side, line] = key.split('\u0000')
					const where = version.text.split('\n').some((one) => one.trim() === LINE)
						? `${side}: `
						: ''
					return `  ${sign} ${where}${line}`
				}
				const lines = [
					...[...after].filter((key) => !before.has(key)).map(shown('+')),
					...[...before].filter((key) => !after.has(key)).map(shown('-')),
				]
				const who = version.at
					? `${version.by}, ${version.at.slice(0, 16).replace('T', ' ')}`
					: 'from before versions'
				return `${version.n} (${who})${at ? `\n${lines.join('\n')}` : ''}`
			})
			.toReversed()
			.join('\n')

	/**
	 * A bot's dreams: a thread under its home, made the first time with `tools` taken away, and the bot seated as its
	 * agent, so a task there can ask it before anyone writes. Archived since, it's brought back. `to`, a model at a
	 * runner, is what it dreams on there, its own model when left out (dreamsTo).
	 */
	async function dreamsThread(name, tools, to = undefined) {
		const runs = to && (await change({ name, to, instructions: undefined })).to
		return core.commit(async (tx) => {
			const all = await tx.doc(Bots)
			const home = named(all, name)?.home
			if (!home) throw Object.assign(new Error(`No bot ${name}`), { status: 404 })
			const bot = all[home]
			if (runs) bot.dreamsTo = runs
			else delete bot.dreamsTo
			if (bot.dreams) {
				const row = await core.threadIn(tx, bot.dreams)
				if (row.hidden) {
					row.hidden = false
					await core.trailed(tx, bot.dreams, undefined, 'unarchived')
				}
				return bot.dreams
			}
			const id = await core.startThread(tx, `${name}'s dreams`, home, tools)
			bot.dreams = id
			const row = await core.threadIn(tx, id)
			const key = String(home)
			row.agents[key] = await core.newAgent(tx, id, { after: 0 })
			await core.setUp(tx, row.agents[key].conversation, id, {
				...bot.to,
				...bot.dreamsTo,
				name,
				home,
			})
			return id
		})
	}
	/** A bot as stored, by its home: its name, documents and dreams thread */
	const botRecord = async (home) => {
		const { creator: _creator, ...bot } = (await bots())[home] ?? {}
		return bot.name ? bot : undefined
	}

	/** The thread a bot rewrites itself in besides its home: its dreams */
	const rewritesItselfIn = async (tx, key, threadId) => {
		const bot = (await bots(tx))[key]
		return Boolean(bot && (bot.home === threadId || bot.dreams === threadId))
	}

	const asking = (bot) => bot && { ...bot.to, name: bot.name, home: bot.home }
	const botAgent = async (name) => asking(named(await stored(), name))
	/** A bot as asking it asks it; asked by its agent in its dreams thread, on the model it dreams on */
	const botAt = async (home, conversation = undefined) => {
		const bot = (await bots())[home]
		if (bot?.dreamsTo && conversation !== undefined)
			if ((await core.home(conversation))?.thread === bot.dreams)
				return { ...asking(bot), ...bot.dreamsTo }
		return asking(bot)
	}

	const instructionsOf = async (home) => (await bots())[home]?.instructions
	const botNames = async () => Object.values(await bots()).map((bot) => bot.name)
	const homesOf = async (tx) =>
		Object.fromEntries(Object.entries(await bots(tx)).map(([home, bot]) => [home, bot.name]))
	/** Every bot's name by its home, a forgotten one's too */
	const botLabels = async (tx) =>
		Object.fromEntries(Object.entries(await stored(tx)).map(([home, bot]) => [home, bot.name]))

	const bot = defineTool({
		name: 'bot',
		description:
			"Only in a bot's home or its dreams. Rewrite yourself: leave out `name` or give your own to change your instructions, which every agent of your name " +
			'reads, or the model you join new threads with; `append` a lesson rather than resending the whole text. Your learned is ' +
			`a second document: its lines above its ${LINE} line load after your instructions in every thread, at most ${LEARNED.lines} lines and ` +
			`${LEARNED.characters} characters, and the candidates below it seen most fill the rest of ${LEARNED.lines}. Change either document with \`doc\` and exact \`edits\`, ` +
			'read what each save changed with `history`, and put a version back with `restore`. A new name ' +
			'makes another bot, with its own home thread, on your model unless you give one.',
		parameters: obj({
			name: opt(str({ description: 'A new bot to make; leave out for yourself' })),
			instructions: opt(
				str({
					description:
						'The whole text: who the bot is, how it works, what it knows about the people it works with',
				}),
			),
			append: opt(str({ description: 'A line to add to the end of your instructions' })),
			doc: opt(
				str({
					description:
						'Which document `edits`, `history` and `restore` act on: instructions or learned',
				}),
			),
			edits: opt(
				arr(
					obj({
						oldText: str({
							description:
								'Text in the document now, exactly, found once; empty only for an empty document',
						}),
						newText: str({ description: 'What replaces it' }),
					}),
					{ description: 'Exact replacements, each matched against the document as it was' },
				),
			),
			history: opt(
				bool({ description: "Read `doc`'s versions, each with what it added and took away" }),
			),
			restore: opt(
				num({ description: "Put `doc` back as this version's number from `history` says" }),
			),
			model: opt(str({ description: 'model@runner, as `pi --model` takes the model' })),
		}),
		// Offered only to a bot in its home, which asks for it when it joins
		deferred: true,
		replay: 'safe',
		execute: async (input, api) => {
			const args = /** @type {any} */ (input)
			const at = await core.home(api.conversationId)
			const own = at && (await bots())[at.key]
			if (!own || (own.home !== at.thread && own.dreams !== at.thread))
				throw new Error('Only a bot can, in its home thread or its dreams')
			if (args.history) {
				const doc = args.doc ?? 'instructions'
				const versions = (await versionsOf(at.name, doc)).toReversed()
				return {
					output: [
						{
							type: 'text',
							text: versions.length
								? `Your ${doc}'s versions, newest first:\n${history(versions)}`
								: `Your ${doc} has no saved versions yet.`,
						},
					],
				}
			}
			const name = args.name ?? at.name
			if (name !== at.name && named(await stored(), name))
				throw new Error(`${name} is another bot; it changes at its own home`)
			const runs = await core.agentOf(api.conversationId)
			const asked = await change({
				name,
				instructions: args.instructions,
				append: args.append,
				doc: args.doc,
				edits: args.edits,
				restore: args.restore,
				to: args.model ?? (name === at.name ? undefined : { ...runs, name: undefined }),
			})
			const made = await core.once(`bot ${api.taskId}`, 'bot', async (tx) => {
				const roster = await tx.doc(Bots)
				const self = roster[own.home]
				if (!self || self.forgotten || self.name !== at.name)
					throw new Error('Only a bot can, in its home thread or its dreams')
				const was = named(roster, name)
				if (name !== at.name && was)
					throw new Error(`${name} is another bot; it changes at its own home`)
				const before = was && {
					instructions: was.instructions,
					learned: was.learned ?? '',
					model: exactTo({ ...was.to, name: undefined }),
				}
				// A bot can change itself; a new bot it makes belongs to the same person.
				return {
					...(await write(tx, asked, self.creator ?? core.owner, {
						agent: at.name,
						where: at.thread,
					})),
					...(before && { before }),
				}
			})
			// What an edit or a restore left, which the call's arguments don't say
			const after = asked.doc && { [asked.doc]: made[asked.doc] ?? '' }
			const shown =
				asked.doc === 'learned'
					? `\n\nYour learned now (${fill(made.learned ?? '')}):\n${made.learned || '(empty)'}`
					: asked.doc
						? `\n\nYour instructions now:\n${made.instructions || '(empty)'}`
						: ''
			return {
				...(name === at.name && { details: { before: made.before, ...(after && { after }) } }),
				output: [
					{
						type: 'text',
						text:
							name === at.name
								? `Done: it counts from your next request.${shown}`
								: `Made ${name}, at home in thread ${made.home}.`,
					},
				],
			}
		},
	})

	const botOf = async ({ conversationId, read }) => {
		const at = await core.home(conversationId)
		if (!at) return
		const all = liveBots((await read.snapshot(Bots, context)) ?? {})
		const bot = all[at.key]
		if (bot) return { at, all, bot }
	}
	const botInstructions = {
		key: 'bot',
		render: async (input) => {
			const { at, bot } = (await botOf(input)) ?? {}
			if (!bot) return undefined
			const home = at.thread === bot.home
			return [
				bot.instructions ||
					(home
						? "You're new: you have no instructions yet. Find out with the person here who you are, and write it down with your bot tool."
						: ''),
				`You are the bot ${at.name}, one person in every thread you're in.`,
			]
				.filter(Boolean)
				.join('\n\n')
				.concat(
					home
						? " This is your home; ask before you change your model. The thread shows each step you take, so don't repeat in your answer what one already shows, like a change to your instructions."
						: '',
				)
		},
	}
	/** What loads of its learned, above the line; empty rather than gone, so it keeps its place */
	const botLearned = {
		key: 'bot-learned',
		render: async (input) => {
			const { bot } = (await botOf(input)) ?? {}
			if (!bot) return undefined
			const loaded = loadedOf(bot.learned)
			return loaded
				? `What your own work has taught you, each with where it came from:\n${loaded}`
				: ''
		},
	}
	const botThreads = {
		key: 'bot-threads',
		tag: false,
		render: async (input) => {
			const { at, all, bot } = (await botOf(input)) ?? {}
			if (!bot) return undefined
			const threads = (await core.threadList(at.name)).filter(
				(thread) =>
					thread.id !== at.thread && thread.agents.some((agent) => agent.name === at.name),
			)
			const where = threads.map(
				(thread) => `${thread.id} "${thread.title}"${thread.id === bot.home ? ' (home)' : ''}`,
			)
			const others = Object.values(all)
				.map((bot) => bot.name)
				.filter((name) => name !== at.name)
			// Empty rather than gone, so it keeps its place when a thread joins
			return [
				where.length &&
					`You're also in thread${where.length > 1 ? 's' : ''} ${where.join(', ')}; ${core.modulesOn?.includes('recap') ? "read one's recap to see where it stands, " : 'read one when it matters, '}and send a message to one to speak there yourself.`,
				others.length &&
					input.agent.tools.some((tool) => tool.name === 'send') &&
					`The other bot${others.length > 1 ? 's are' : ' is'} ${others.join(', ')}; send with \`to\` set to ${others.length > 1 ? 'a name' : `"${others[0]}"`} to ask ${others.length > 1 ? 'one' : 'it'}.`,
			]
				.filter(Boolean)
				.join('\n\n')
		},
	}
	/** A bot with `projectContext: false` reads its folder's skills, but not its AGENTS.md files */
	const withoutProject = (project) => ({
		...project,
		render: async (input, context) => {
			const text = await project.render(input, context)
			if (typeof text !== 'string' || (await botOf(input))?.bot.projectContext !== false)
				return text
			const end = text.lastIndexOf('</project_context>')
			return end < 0 ? text : text.slice(end + '</project_context>'.length).replace(/^\n+/, '')
		},
	})
	return {
		serve,
		remove,
		archiving,
		botAgent,
		botAt,
		instructionsOf,
		botNames,
		homesOf,
		botLabels,
		dreamsThread,
		botRecord,
		rewritesItselfIn,
		extension: defineExtension({
			name: 'arbe.bots',
			tools: [bot],
			sections: [botInstructions, botLearned, botThreads],
			wraps: [{ kind: 'section', section: 'project', wrap: withoutProject }],
		}),
		/** Its sections change most, so they come last in the prompt */
		volatility: 2,
		async renamedRunner(tx, from, to) {
			for (const bot of Object.values(await tx.doc(Bots)))
				if (bot.to?.runner === from) bot.to.runner = to
		},
		async posted(tx, threadId, entry) {
			if (!entry.data.answer) return
			const all = await tx.doc(Bots)
			const home = named(all, entry.data.author)?.home
			if (home) all[home].answeredAt = entry.data.createdAt
		},
	}
}
