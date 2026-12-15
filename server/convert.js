import { execFileSync } from 'node:child_process'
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
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { EVENTS } from '../client/events.js'
import { AGENT } from '../client/to.js'
import { firstLine, MENTIONS_ONLY } from '../lib/messages.js'
import { convertImageStorage } from './image-store.js'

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

/** A missing path is no proof. */
function physicalPath(location) {
	try {
		return realpathSync(location)
	} catch {
		return undefined
	}
}

/** A JJ workspace stores a pointer to the main checkout's repo instead of keeping a repo of its own. */
function jjRepo(workspace) {
	const pointer = path.join(workspace, '.jj', 'repo')
	try {
		const info = lstatSync(pointer)
		if (info.isDirectory()) return physicalPath(pointer)
		if (info.isFile())
			return physicalPath(
				path.resolve(path.dirname(pointer), readFileSync(pointer, 'utf8').trimEnd()),
			)
	} catch {
		return undefined
	}
}

/** A missing workspace is retired only under a proved checkout folder, never through an ambiguous path. */
function absentCheckout(location, checkoutFolders, registeredRoots) {
	const folder = path.dirname(location)
	if (
		path.join(folder, path.basename(location)) !== location ||
		!checkoutFolders.has(folder) ||
		registeredRoots.some((root) => root === location || root.startsWith(`${location}${path.sep}`))
	)
		return false
	try {
		lstatSync(location)
		return false
	} catch (error) {
		return error.code === 'ENOENT'
	}
}

/** Checkouts from before rename moved their runner, but only where local ownership is still provable. */
function convertCheckoutRunners(file) {
	const repo = jjRepo(path.dirname(import.meta.dirname))
	if (!repo) return
	const main = path.dirname(path.dirname(repo))
	if (repo !== path.join(main, '.jj', 'repo')) return

	applyStoreConversion(file, null, 'checkout-runners', (db) => {
		const currentDocument = readIfTableExists(
			() =>
				db.prepare(`select r.kind, r.version, r.content
				from documents d join document_revisions r on r.document_id = d.id
				where d.kind = ? and d.scope_kind = ? and d.owner_id = ? and d.retired_at is null and d.family = 0
				order by r.seq desc limit 1`),
			undefined,
		)
		if (!currentDocument) return
		const current = (kind, owner = 0) => {
			const row = currentDocument.get(kind, owner ? 'conversation' : 'session', owner)
			return row?.kind === 'base' && row.version === 1 ? JSON.parse(String(row.content)) : undefined
		}
		const runner = current('arbe.lent')?.name
		const runners = current('arbe.runners')
		const keys = current('arbe.keys')
		const local = runners?.[runner]
		if (
			!runner ||
			!keys?.[runner] ||
			local?.host !== os.hostname() ||
			physicalPath(local.dir) !== main
		)
			return

		const checkouts = db
			.prepare(`select d.owner_id as thread, d.id as document, r.seq, r.content
			from documents d join document_revisions r on r.document_id = d.id
			where d.kind = 'arbe.checkout' and d.scope_kind = 'conversation' and d.retired_at is null
				and d.family = 0 and r.kind = 'base' and r.version = 1
				and r.seq = (select max(seq) from document_revisions where document_id = d.id)`)
			.all()
		const ownerOf = db.prepare(
			'select owner_conversation_id as thread from conversations where id = ?',
		)
		const candidates = []
		for (const row of checkouts) {
			const doc = JSON.parse(String(row.content))
			if (
				doc.kind !== 'jj' ||
				doc.main !== main ||
				!['made', 'kept', 'removing'].includes(doc.state) ||
				!doc.runner ||
				Object.hasOwn(keys, doc.runner) ||
				Object.hasOwn(runners, doc.runner) ||
				typeof doc.path !== 'string' ||
				typeof doc.cwd !== 'string' ||
				typeof doc.name !== 'string' ||
				!(doc.name === String(row.thread) || doc.name.startsWith(`${row.thread}-`)) ||
				path.basename(doc.path) !== doc.name ||
				doc.path === main
			)
				continue
			const agent = current('arbe.thread', row.thread)?.agents?.[AGENT]?.conversation
			if (!Number.isSafeInteger(agent) || ownerOf.get(agent)?.thread !== row.thread) continue
			const to = current('pi.agent', agent)
			if (to?.model?.provider === `runner:${runner}` && to.cwd === doc.cwd)
				candidates.push({ row, doc })
		}
		if (!candidates.length) return

		// Check the registrations in one read-only JJ call; names and paths can contain newlines.
		let fields
		try {
			fields = execFileSync(
				'jj',
				[
					'-R',
					main,
					'--ignore-working-copy',
					'workspace',
					'list',
					'-T',
					String.raw`name ++ "\0" ++ root ++ "\0"`,
				],
				{ encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024 },
			).split('\0')
		} catch {
			return
		}
		if (fields.pop() !== '' || fields.length % 2 !== 0) return
		const registered = new Map()
		for (let index = 0; index < fields.length; index += 2)
			registered.set(fields[index], fields[index + 1])
		const registeredRoots = []
		const checkoutFolders = new Set()
		const checkoutSuffix = path.join(path.sep, 'arbe', 'checkouts', path.basename(main))
		for (const [name, root] of registered) {
			if (!path.isAbsolute(root)) continue
			registeredRoots.push(root)
			const folder = path.dirname(root)
			const parent = physicalPath(folder)
			if (parent && parent !== folder) registeredRoots.push(path.join(parent, path.basename(root)))
			// An empty mount point is not evidence that the workspace folders are gone.
			if (
				!checkoutFolders.has(folder) &&
				parent === folder &&
				folder.endsWith(checkoutSuffix) &&
				path.basename(root) === name &&
				physicalPath(root) === root &&
				jjRepo(root) === repo
			)
				checkoutFolders.add(folder)
		}
		let retired = 0
		const changes = candidates.flatMap(({ row, doc }) => {
			const relative = path.relative(doc.path, doc.cwd)
			if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
				return []
			if (
				registered.get(doc.name) === doc.path &&
				physicalPath(doc.path) === doc.path &&
				physicalPath(doc.cwd) === doc.cwd &&
				jjRepo(doc.path) === repo
			)
				return [{ row, state: doc.state }]
			if (
				doc.state === 'removing' ||
				registered.has(doc.name) ||
				!absentCheckout(doc.path, checkoutFolders, registeredRoots)
			)
				return []
			retired++
			return [{ row, state: 'removed' }]
		})
		if (!changes.length) return
		const repaired = changes.length - retired
		return {
			summary: [
				repaired && `Repaired ${repaired} checkout runners to ${runner}`,
				retired && `Retired ${retired} missing checkouts`,
			]
				.filter(Boolean)
				.join('; '),
			write() {
				const update =
					db.prepare(`update document_revisions set content = json_set(content, '$.runner', ?, '$.state', ?)
					where document_id = ? and seq = ? and content = ?
					and seq = (select max(seq) from document_revisions where document_id = ?)`)
				for (const { row, state } of changes)
					if (
						update.run(runner, state, row.document, row.seq, row.content, row.document).changes !==
						1
					)
						throw new Error(`Checkout document ${row.document} changed during runner repair`)
			},
		}
	})
}

// A checkout removal stopped while it finished a save under archived/<thread>, which pruning no longer makes, checks
// the checkout again instead; the save, its bookmark and the checkout's tip stay.
function convertCheckoutSaves(db) {
	const finishing = `from tasks where kind = 'arbe.checkout-remove' and status != 'terminal'
		and record ->> '$.state.checkpoint.phase' = 'finish'`
	const count = readIfTableExists(
		() => Number(db.prepare(`select count(*) as n ${finishing}`).get()?.n),
		0,
	)
	if (!count) return
	return {
		summary: `sent ${count} checkout ${count === 1 ? 'removal' : 'removals'} saving under archived/<thread> back to check their checkout again`,
		write() {
			db.exec(`update tasks set record = json_set(record, '$.state.checkpoint', json('{"phase":"remove"}'))
				where id in (select id ${finishing})`)
		},
	}
}

// Called under the house’s store lock, before Pi opens it.
export function convertStore(file) {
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
	applyStoreConversion(file, 4, 'checkout-saves', convertCheckoutSaves)
	applyStoreConversion(file, 5, 'image-bytes', convertImageStorage)
	convertCheckoutRunners(file)
}
