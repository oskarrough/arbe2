import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	existsSync,
	lstatSync,
	openSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { EVENTS } from '../client/events.js'
import { firstLine, MENTIONS_ONLY } from '../lib/messages.js'

/** A string replaced the default, even when empty. Keep it as the house's own text, with the default off. */
export function convertSharedInstructions(settings) {
	const { file, config } = settings
	const own = config.sharedInstructions
	if (typeof own !== 'string' && own !== null) return
	const next = { ...config }
	if (own === null) delete next.sharedInstructions
	else next.sharedInstructions = { useDefault: false, own }
	const original = realpathSync(file)
	const base = `${file}.before-shared-instructions`
	const backup = existsSync(base) ? `${base}-${Date.now()}` : base
	copyFileSync(original, backup, constants.COPYFILE_EXCL)
	chmodSync(backup, 0o600)
	const writing = `${original}.converting-${process.pid}`
	try {
		writeFileSync(writing, `${JSON.stringify(next, null, '\t')}\n`, { mode: 0o600, flush: true })
		renameSync(writing, original)
	} finally {
		rmSync(writing, { force: true })
	}
	settings.config = next
	console.log(`Converted shared instructions; the settings as they were are in ${backup}`)
}

/**
 * A store Pi last opened before its schema 3 can still be in shapes this server no longer converts; the last release
 * that converts them starts it once first.
 */
const PI_SCHEMA_CONVERTED = 3
const LAST_CONVERTING_RELEASE = 'v0.5.13'

function readIfTableExists(read, otherwise) {
	try {
		return read()
	} catch (error) {
		if (!/no such table/.test(error.message)) throw error
		return otherwise
	}
}

// Even a fresh store records schema conversions. An explicit, row-scoped repair can run at any schema version.
function applyStoreConversion(file, version, name, plan) {
	const db = new DatabaseSync(file)
	try {
		if (
			version !== null &&
			Number(db.prepare('pragma user_version').get()?.user_version) >= version
		)
			return
		const markConverted = () => {
			if (version !== null) db.exec(`pragma user_version = ${version}`)
		}
		const change = plan(db)
		if (!change) {
			markConverted()
			return
		}
		const base = `${file}.before-${name}`
		const backup = existsSync(base) ? `${base}-${Date.now()}` : base
		closeSync(openSync(backup, 'wx', 0o600)) // VACUUM INTO accepts an empty file; never expose the backup's contents.
		try {
			db.prepare('vacuum into ?').run(backup)
		} catch (error) {
			rmSync(backup, { force: true })
			throw error
		}
		db.exec('begin immediate')
		try {
			change.write()
			markConverted()
			db.exec('commit')
		} catch (error) {
			db.exec('rollback')
			throw error
		}
		console.log(`${change.summary}; the store as it was is in ${backup}`)
	} finally {
		db.close()
	}
}

// Rewrite message-id reads in active and queued scripts, not just their saved events.
function convertEventScripts(db) {
	const tasks = readIfTableExists(
		() =>
			db
				.prepare(
					`select id, record from tasks where status != 'terminal' and kind in ('arbe.scheduled-task', 'arbe.script-run')`,
				)
				.all(),
		[],
	)
	if (!tasks.length) return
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
	// Destructuring and other forms the rewrite missed need a manual check.
	const needsScriptReview = (code) =>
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
			if (needsScriptReview(task.input.script)) check.push(id)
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
	if (!changed.length) return
	return {
		summary: `converted scheduled tasks ${changed.map(([id]) => id).join(', ')} to house events naming each message as {id, author, opening}${check.length ? `; check the scripts of ${check.join(', ')} by hand` : ''}`,
		write() {
			const update = db.prepare('update tasks set record = ? where id = ?')
			for (const [id, after] of changed) update.run(after, id)
		},
	}
}

// The old name appears in thread revisions, trail steps, and the saved reason for a pick.
function convertMentionsOnly(db) {
	const count = (sql, ...params) =>
		readIfTableExists(() => Number(db.prepare(`select count(*) as n ${sql}`).get(...params)?.n), 0)
	const docs = `from document_revisions where json_type(content, '$.paused') is not null
		and document_id in (select id from documents where kind = 'arbe.thread')`
	const steps = `from entries where record ->> '$.kind' = 'arbe.trail' and record ->> '$.data.kind' in ('paused', 'resumed')`
	const picks = `from entries where record ->> '$.kind' in ('arbe.message', 'arbe.route', 'arbe.trail') and record ->> '$.data.picked' = ?`
	const old = 'Paused: only @mentions and named recipients get an answer.'
	const threadCount = count(docs)
	const stepCount = count(steps)
	const pickCount = count(picks, old)
	const enabled = count(`${docs} and content ->> '$.paused'`)
	if (!(threadCount || stepCount || pickCount || enabled)) return
	return {
		summary: `renamed paused to mentionsOnly in ${threadCount} threads, ${enabled} of them on, ${stepCount} paused or resumed trail steps and ${pickCount} messages' picks`,
		write() {
			db.exec(`update document_revisions
				set content = json_set(json_remove(content, '$.paused'), '$.mentionsOnly', json(content -> '$.paused'))
				where rowid in (select rowid ${docs})`)
			db.exec(`update entries
				set record = json_set(record, '$.data.kind', 'mentions-only', '$.data.mentionsOnly', json(iif(record ->> '$.data.kind' = 'paused', 'true', 'false')))
				where id in (select id ${steps})`)
			db.prepare(
				`update entries set record = json_set(record, '$.data.picked', ?) where id in (select id ${picks})`,
			).run(MENTIONS_ONLY, old)
		},
	}
}

// Convert every revision so a delta cannot restore the old name; Pi’s own agent documents keep it.
function convertThinking(db) {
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
	const all = (sql) => readIfTableExists(() => db.prepare(sql).all(), [])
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
	if (!revisions.length && !tasks.length) return
	return {
		summary: `renamed thinkingLevel to thinking in ${revisions.length} saved bots, runners and drafts and ${tasks.length} scheduled tasks`,
		write() {
			const update = db.prepare(
				'update document_revisions set content = ? where document_id = ? and seq = ?',
			)
			for (const row of revisions) update.run(...row)
			const task = db.prepare('update tasks set record = ? where id = ?')
			for (const row of tasks) task.run(...row)
		},
	}
}

/** Old checkouts did not follow a runner rename. Only the owner can attest which checkouts belonged to it. */
function convertCheckoutRunners(file, manifest) {
	const refuse = (why) =>
		new Error(`${manifest}: ${why}; move the repair file aside to start without it`)
	const info = lstatSync(manifest)
	if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
		throw refuse('the repair file must be a regular file readable only by the house owner')
	let repair
	try {
		repair = JSON.parse(readFileSync(manifest, 'utf8'))
	} catch {
		throw refuse('could not read the repair file as JSON')
	}
	const { from, to, runnerKeyHash, checkouts } = repair ?? {}
	const runnerName = (name) => typeof name === 'string' && /^[\w.-]+$/.test(name)
	if (
		!runnerName(from) ||
		!runnerName(to) ||
		from === to ||
		typeof runnerKeyHash !== 'string' ||
		!/^[a-f0-9]{64}$/.test(runnerKeyHash) ||
		!Array.isArray(checkouts) ||
		!checkouts.length
	)
		throw refuse('expected distinct runner names, a destination key hash and a list of checkouts')

	applyStoreConversion(file, null, 'checkout-runners', (db) => {
		const currentDocument = db.prepare(`select document_revisions.seq, document_revisions.kind,
			document_revisions.version, document_revisions.content
			from documents join document_revisions on document_revisions.document_id = documents.id
			where documents.kind = ? and documents.scope_kind = ? and documents.owner_id = ?
				and documents.retired_at is null and documents.family = 0
				and (? is null or documents.id = ?)
			order by document_revisions.seq desc limit 1`)
		const session = (kind) => {
			const row = currentDocument.get(kind, 'session', 0, null, null)
			if (row?.kind !== 'base' || row.version !== 1) throw refuse(`could not read ${kind}`)
			return JSON.parse(String(row.content))
		}
		const keys = session('arbe.keys')
		const runners = session('arbe.runners')
		if (
			Object.hasOwn(keys, from) ||
			Object.hasOwn(runners, from) ||
			!Object.hasOwn(runners, to) ||
			!Object.hasOwn(keys, to) ||
			keys[to] !== runnerKeyHash
		)
			throw refuse('the old runner still exists or the new runner no longer matches the proof')

		const seen = new Set()
		const changes = []
		for (const proof of checkouts) {
			const { thread, document, kind, name, branch, main, cwd } = proof ?? {}
			const location = proof?.path
			if (
				!Number.isSafeInteger(thread) ||
				thread <= 0 ||
				seen.has(thread) ||
				!Number.isSafeInteger(document) ||
				document <= 0 ||
				!['jj', 'git'].includes(kind) ||
				typeof name !== 'string' ||
				!name ||
				typeof branch !== 'string' ||
				![main, location, cwd].every((value) => typeof value === 'string' && path.isAbsolute(value))
			)
				throw refuse(
					'each checkout needs a unique thread and its exact document, repo and workspace',
				)
			seen.add(thread)
			const row = currentDocument.get('arbe.checkout', 'conversation', thread, document, document)
			if (row?.kind !== 'base' || row.version !== 1)
				throw refuse(`thread ${thread} has no matching checkout`)
			const doc = JSON.parse(String(row.content))
			if (
				!['made', 'kept', 'removing'].includes(doc.state) ||
				![from, to].includes(doc.runner) ||
				doc.kind !== kind ||
				doc.name !== name ||
				doc.branch !== branch ||
				doc.main !== main ||
				doc.path !== location ||
				doc.cwd !== cwd
			)
				throw refuse(`thread ${thread}'s checkout no longer matches the proof`)
			if (doc.runner === from) changes.push({ document, row })
		}
		if (!changes.length) return // A stop after commit but before the manifest was moved can retry safely.
		return {
			summary: `Repaired ${changes.length} checkout runners from ${from} to ${to}`,
			write() {
				const update =
					db.prepare(`update document_revisions set content = json_set(content, '$.runner', ?)
					where document_id = ? and seq = ? and content = ?`)
				for (const { document, row } of changes)
					if (update.run(to, document, row.seq, row.content).changes !== 1)
						throw refuse(`checkout document ${document} changed during repair`)
			},
		}
	})
	renameSync(manifest, `${manifest}.${Date.now()}.applied`)
}

// Called under the house’s store lock, before Pi opens it.
export function convertStore(file) {
	const manifest = `${file}.checkout-runners.json`
	const repair = existsSync(manifest)
	if (repair && !existsSync(file))
		throw new Error(
			`${manifest}: no store to repair; move the repair file aside to start without it`,
		)
	if (existsSync(file)) {
		const db = new DatabaseSync(file, { readOnly: true })
		let stored
		try {
			stored = readIfTableExists(
				() => db.prepare('select version from durable_schema').get()?.version,
				undefined,
			)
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
	applyStoreConversion(file, 1, 'event-messages', convertEventScripts)
	applyStoreConversion(file, 2, 'mentions-only', convertMentionsOnly)
	applyStoreConversion(file, 3, 'thinking', convertThinking)
	if (repair) convertCheckoutRunners(file, manifest)
}
