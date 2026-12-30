import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'
import { createAudio } from './audio.js'

const imageTable = `create table arbe_images (hash text primary key, data any not null check (typeof(data) in ('blob', 'text'))) strict;`
const imageTrigger = `
	create trigger if not exists arbe_pack_images after insert on entries
	when instr(new.record, '"image"') > 0
	begin
		update entries set record = packed.record
		from (select arbe_pack_images(new.record) as record limit 1) packed
		where id = new.id and packed.record is not null;
	end;
`

/** A message's images and Pi's model-facing parts, including overrides that a provider replays instead. */
function* images(entry) {
	const parts = (message) => (Array.isArray(message?.content) ? message.content : [])
	const isImage = (part) => part?.type === 'image' && typeof part.data === 'string'
	if (entry.kind === 'arbe.message' && Array.isArray(entry.data?.images))
		for (const part of entry.data.images) if (isImage(part)) yield part
	for (const message of entry.model ?? [])
		for (const part of parts(message)) if (isImage(part)) yield part
	for (const edit of entry.edits ?? [])
		for (const message of edit.messages ?? [])
			for (const part of parts(message)) if (isImage(part)) yield part
}

/** Keep a noncanonical spelling as text: Pi replays the string, not just the decoded bytes. */
function imageBytes(data) {
	const bytes = Buffer.from(data, 'base64')
	return bytes.toString('base64') === data ? bytes : data
}

function packer(db) {
	const known = db.prepare('select 1 from arbe_images where hash = ?')
	const put = db.prepare('insert into arbe_images values (?, ?)')
	return (record) => {
		const entry = JSON.parse(record)
		let packed = false
		for (const image of images(entry)) {
			const hash = createHash('sha256').update(image.data).digest('hex')
			if (!known.get(hash)) put.run(hash, imageBytes(image.data))
			image.data = hash
			packed = true
		}
		return packed ? JSON.stringify({ ...entry, arbeImageRefs: true }) : null
	}
}

const has = (db, name) =>
	Boolean(db.prepare('select 1 from sqlite_schema where name = ?').get(name))

export function convertImageStorage(db) {
	if (!has(db, 'arbe_images')) return
	return {
		summary: 'Converted saved pictures to bytes',
		write() {
			db.exec(`alter table arbe_images rename to arbe_images_base64; ${imageTable}`)
			// Release each old picture's pages before writing its bytes so both tables need not fit at once.
			const take = db.prepare(`delete from arbe_images_base64
				where hash = (select hash from arbe_images_base64 limit 1) returning hash, data`)
			const put = db.prepare('insert into arbe_images values (?, ?)')
			for (let row; (row = take.get());) put.run(row.hash, imageBytes(row.data))
			db.exec('drop table arbe_images_base64')
		},
	}
}

/** Images and their references are written by the same SQLite transaction Pi Durable uses to commit entries. */
export async function openImageStorage(file) {
	const db = new DatabaseSync(file, { timeout: 5000 })
	try {
		// The read model's worker checkpoints off the server thread; Pi only does it if the worker has fallen far behind.
		db.exec(
			'pragma journal_mode = wal; pragma synchronous = normal; pragma wal_autocheckpoint = 100000',
		)
		// Install the function before opening Pi: the trigger deliberately stops a server that cannot read references from writing.
		let pack
		db.function('arbe_pack_images', (record) => (pack ??= packer(db))(record))
		const connection = new NodeSqliteDatabase(db)
		const storage = await SqliteStorage.open(connection)
		if (!has(db, 'arbe_images')) db.exec(`begin immediate; ${imageTable} ${imageTrigger} commit`)
		else db.exec(imageTrigger)
		return Object.assign(withImages(storage, db), { audio: createAudio(connection) })
	} catch (error) {
		if (db.isOpen) db.close()
		throw error
	}
}

/** Restore the original entries at Pi's storage boundary, before either replay or a caller sees them. */
function withImages(storage, db) {
	const read = db.prepare('select data from arbe_images where hash = ?')
	const load = (hash, id, cache) => {
		if (!cache.has(hash)) {
			const found = read.get(hash)
			if (!found) throw new Error(`Missing image ${hash} in entry ${id}`)
			const { data } = found
			cache.set(
				hash,
				typeof data === 'string'
					? data
					: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
			)
		}
		return cache.get(hash)
	}
	const restore = (entry, cache = new Map()) => {
		if (!entry?.arbeImageRefs) return entry
		for (const image of images(entry)) {
			const hash = image.data
			// Reading a thread for its words or routing must not fetch its pictures.
			if (entry.kind === 'arbe.message')
				Object.defineProperty(image, 'data', { get: () => load(hash, entry.id, cache) })
			else image.data = load(hash, entry.id, cache)
		}
		delete entry.arbeImageRefs
		return entry
	}
	const entry = storage.entry.bind(storage)
	const scan = storage.scanEntries.bind(storage)
	const head = storage.findLatestHeadMarker.bind(storage)
	const close = storage.close.bind(storage)
	const reading = new Set()
	let closing = false
	const whileOpen = async (load) => {
		if (closing) throw new Error('Storage is closed')
		const work = load()
		reading.add(work)
		try {
			return await work
		} finally {
			reading.delete(work)
		}
	}
	return Object.assign(storage, {
		entry: (first, ...rest) =>
			whileOpen(async () => {
				const found =
					rest.length === 2 ? await entry(first, rest[0], rest[1]) : await entry(first, rest[0])
				if (found) restore(found.entry)
				return found
			}),
		scanEntries: (...args) =>
			whileOpen(async () => {
				const page = await scan(...args)
				const cache = new Map()
				for (const entry of page.items) restore(entry, cache)
				return page
			}),
		findLatestHeadMarker: (...args) => whileOpen(async () => restore(await head(...args))),
		close: async (...args) => {
			closing = true
			await Promise.allSettled(reading)
			return close(...args)
		},
	})
}
