import {
	chmodSync,
	constants,
	copyFileSync,
	existsSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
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

/**
 * A store from when house events named messages by bare ids: the scheduled tasks still waiting on them, the events
 * they hold and haven't run on yet, and their scripts, which read `event.answer` as a number. Each message is
 * `{id, author, opening}` now (core.houseEvent), and a script reads `event.answer?.id`. Converted before the store
 * opens, under its lock and in one transaction, after a copy of the store goes beside it. Once only: the store's
 * `user_version` says it's done (EVENT_MESSAGES), even for a new store, so a script written for the new shape is never
 * rewritten. A script still reading them some other way, as `const { answer } = input.event`, is named to check by hand.
 */
const EVENT_MESSAGES = 1
function convertEventScripts(file) {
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

/**
 * A store from when a thread that answers only @mentions was "paused": its thread documents' `paused`, its trail's
 * `paused` and `resumed` steps, and the pick its messages said meanwhile. Each is `mentionsOnly`, a `mentions-only`
 * step `{mentionsOnly}` and MENTIONS_ONLY now. Converted like convertEventScripts, once, and the store's `user_version` says so.
 */
const MENTIONS_ONLY_STORED = 2
function convertMentionsOnly(file) {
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

/**
 * A store from when arbe called how hard an agent thinks `thinkingLevel`, and a runner's levels by model
 * `thinkingLevels`: they're `thinking` and `levels` now. Renamed in the bots, the runners, people's drafts and
 * scheduled tasks still to run, every revision of each, so a delta never writes the old name back; pi's own agent
 * documents keep pi's name. Once, before the store opens, under its lock, in one transaction, after a copy of the store
 * goes beside it; `user_version` says it's done (THINKING).
 */
const THINKING = 3
function convertThinking(file) {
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

/** Checks the store's Pi schema version and runs one-time startup conversions under its lock before Pi opens it. */
export function convertStore(file) {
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
	convertEventScripts(file)
	convertMentionsOnly(file)
	convertThinking(file)
}
