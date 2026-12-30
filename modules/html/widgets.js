/** Adapted from Roam's html-widgets/store.ts (MIT, see state-bridge.generated.js). A tiny index per thread, one
 * immutable document for each version, and a live document per widget, never in the preview cache. */
import { defineDoc, defineDocFamily } from '@earendil-works/pi-durable'
import { assertValidOp, RESERVED_SEGMENTS } from '@earendil-works/chord/delta'

const conversation = /** @type {const} */ ({
	version: 1,
	scope: 'conversation',
	history: 'latest',
	fork: 'current',
	checkpointWhen: () => true,
})
const Widgets = defineDoc({ ...conversation, kind: 'arbe.html-widgets', initial: () => ({}) })
const Version = defineDocFamily({
	...conversation,
	kind: 'arbe.html-version',
	family: true,
	initial: () => ({}),
})
const State = defineDocFamily({
	...conversation,
	kind: 'arbe.html-state',
	family: true,
	checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 64,
	initial: () => ({ revision: 0, value: {} }),
})

// A prefix keeps even a name like "constructor" off the prototype chain.
export function widgetId(name) {
	if (
		typeof name !== 'string' ||
		!name.trim() ||
		name.trim() !== name ||
		name.length > 100 ||
		name.includes('\0') ||
		!name.isWellFormed()
	)
		throw new Error('Use a widget name of 1–100 characters without leading or trailing spaces')
	return `widget:${name}`
}
const notFound = () => Object.assign(new Error('HTML widget or version not found'), { status: 404 })

export function widgets(core) {
	const index = async (thread) => (await core.snapshot(Widgets, thread)) ?? {}
	const state = async (thread, id) =>
		(await core.snapshot(State, thread, id)) ?? State.definition.initial(null)
	const list = async (thread) => Object.values(await index(thread))
	// Only threads with a widget index. Read through Pi so forks and deltas work too.
	async function find(query) {
		const term = query.toLowerCase().trim()
		const words = term.split(/\s+/)
		const owners = await core.exact((all) =>
			all(
				`select threads.id as thread, threads.title as threadTitle
 from documents join arbe_threads threads on threads.id = documents.owner_id
 where documents.kind = ? and documents.retired_at is null
 order by threads.archived, threads.id desc`,
				Widgets.definition.kind,
			),
		)
		const found = []
		for (const { thread, threadTitle } of owners) {
			for (const { name, title } of await list(thread)) {
				const text = `${name} ${title} ${threadTitle}`.toLowerCase()
				if (words.every((word) => text.includes(word)))
					found.push({ thread, threadTitle, name, title })
			}
		}
		return found
			.sort(
				(left, right) =>
					Number(right.name.toLowerCase() === term) - Number(left.name.toLowerCase() === term),
			)
			.slice(0, 50)
	}
	async function read(thread, id, version) {
		const latest = (await index(thread))[id]
		if (!latest) throw notFound()
		if (version === undefined) return { ...latest, ...(await state(thread, id)) }
		if (!Number.isSafeInteger(version) || version < 1 || version > latest.version) throw notFound()
		return core.snapshot(Version, thread, `${id}:${version}`)
	}
	async function write(thread, name, page) {
		const id = widgetId(name)
		return core.commit(async (tx) => {
			const all = await tx.doc(Widgets, thread)
			const version = (all[id]?.version ?? 0) + 1
			const details = {
				id,
				name,
				version,
				title: page.title,
				...(page.height !== undefined ? { height: page.height } : {}),
			}
			all[id] = details
			Object.assign(await tx.doc(Version, thread, `${id}:${version}`, null), page, details)
			return details
		})
	}
	async function change(thread, id, ops, version) {
		if (
			!Array.isArray(ops) ||
			!ops.length ||
			ops.length > 4096 ||
			Buffer.byteLength(JSON.stringify(ops)) > 2 * 1024 * 1024
		)
			throw new Error('Pass 1–4096 state operations (at most 2 MiB)')
		for (const op of ops) {
			assertValidOp(op)
			if (op[0] === 'r') throw new Error('Change keys, not the whole widget state')
		}
		await core.conversation(thread)
		return core.commit(async (tx) => {
			const latest = (await tx.doc(Widgets, thread))[id]
			if (!latest) throw notFound()
			if (version !== undefined && version !== latest.version)
				throw new Error('The widget changed. Use the latest version.')
			const current = await tx.doc(State, thread, id, null)
			for (const op of ops) applied(current.value, op)
			if (Buffer.byteLength(JSON.stringify(current.value)) > 1024 * 1024)
				throw new Error('Widget state must fit in 1 MiB')
			return { revision: ++current.revision }
		})
	}
	core.feed.define('html-widgets/', {
		async all(_viewer, param, _query, view) {
			const seq = core.feed.seq()
			const rows = await list(Number(param))
			if (!view.ready && core.feed.seq() !== seq) view.touch(true)
			return rows
		},
		match: (change, param) =>
			change.type === 'document' &&
			change.conversationId === Number(param) &&
			change.record.kind === Widgets.definition.kind,
	})
	core.feed.define('html-widget/', {
		async all(_viewer, param, query, view) {
			const seq = core.feed.seq()
			const thread = Number(param)
			view.id = widgetId(query.get('name'))
			const latest = (await index(thread))[view.id]
			const rows = latest ? [{ thread, ...latest, ...(await state(thread, view.id)) }] : []
			if (!view.ready && core.feed.seq() !== seq) view.touch(true)
			return rows
		},
		match(change, param, view) {
			return (
				change.type === 'document' &&
				change.conversationId === Number(param) &&
				(change.record.kind === Widgets.definition.kind ||
					(change.record.kind === State.definition.kind && change.record.key === view.id))
			)
		},
	})
	return { find, list, read, write, change }
}

// A Pi draft records assignments, not Delta.apply's defineProperty. Walk only own keys and
// refuse missing parents, sparse arrays and unsafe paths before they can become a stored delta.
function at(root, path) {
	let here = root
	for (const segment of path) {
		if (
			!here ||
			typeof here !== 'object' ||
			(Array.isArray(here) && typeof segment !== 'number') ||
			!Object.hasOwn(here, segment)
		)
			throw new Error('Missing widget state path')
		here = here[segment]
	}
	if (!here || typeof here !== 'object') throw new Error('Not a widget state container')
	return here
}

function checkValue(value, depth) {
	if (depth > 64) throw new Error('Widget state is too deeply nested')
	if (typeof value === 'number' && !Number.isFinite(value))
		throw new Error('Expected a finite number')
	if (!value || typeof value !== 'object') return
	for (const key of Object.keys(value)) {
		if (RESERVED_SEGMENTS.has(key)) throw new Error('Reserved widget state key')
		checkValue(value[key], depth + 1)
	}
}

function applied(state, op) {
	const path = op[1]
	if (op[0] === 'p' || op[0] === 'm') {
		const list = at(state, path)
		if (!Array.isArray(list)) throw new Error('Expected a list')
		if (op[0] === 'p') {
			const items = op[4]
			checkValue(items, path.length)
			list.splice(op[2], op[3])
			for (let offset = 0; offset < items.length; offset += 10000)
				list.splice(op[2] + offset, 0, ...items.slice(offset, offset + 10000))
		} else {
			const before = [...list]
			if (op[2].length !== before.length) throw new Error('Wrong list length')
			op[2].forEach((from, to) => {
				list[to] = before[from]
			})
		}
		return
	}
	const parent = at(state, path.slice(0, -1))
	const key = path.at(-1)
	if (Array.isArray(parent) && (typeof key !== 'number' || key > parent.length))
		throw new Error('Missing list item')
	switch (op[0]) {
		case 's':
			checkValue(op[2], path.length)
			parent[key] = op[2]
			return
		case 'd':
			if (!Array.isArray(parent)) delete parent[key]
			else if (key < parent.length) parent.splice(key, 1)
			else throw new Error('Missing list item')
			return
		case 'a':
		case 't': {
			const text = parent[key]
			if (typeof text !== 'string') throw new Error('Expected text')
			parent[key] = op[0] === 'a' ? text + op[2] : text.slice(op[2])
			return
		}
	}
}
