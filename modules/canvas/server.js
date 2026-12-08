/**
 * A tldraw canvas for each thread, drawn on by people in the browser and by agents with `canvas_look` and `canvas_act`.
 *
 * The tab needs the internet the first time it opens, to load tldraw from esm.sh. On localhost or plain http tldraw runs
 * without a licence key and shows its watermark; served over https at a domain it would need a key.
 */
import { errorLine } from '../../lib/util.js'
import { readFileSync } from 'node:fs'
import { arr, num, obj, opt } from '@earendil-works/pi-schema'
import { defineDoc, defineExtension, defineTool } from '@earendil-works/pi-durable'

let tldraw
async function loadTldraw() {
	if (!tldraw) {
		const [
			{ InMemorySyncStorage, TLSocketRoom },
			{ createTLSchema, toRichText },
			{ getIndicesAbove },
		] = await Promise.all([
			import('@tldraw/sync-core'),
			import('@tldraw/tlschema'),
			import('@tldraw/utils'),
		])
		tldraw = {
			InMemorySyncStorage,
			TLSocketRoom,
			schema: createTLSchema(),
			toRichText,
			getIndicesAbove,
		}
	}
	return tldraw
}

export const on = false

/** The client loads this same version from esm.sh: the room and the editor must speak one protocol */
const version = JSON.parse(
	readFileSync(new URL('../package.json', import.meta.resolve('@tldraw/sync-core')), 'utf8'),
).version
/** A person's edits are saved this long after they stop; an agent's are saved before its tool returns */
const SAVE = 500

/**
 * The actions agents get, as the starter kit's schemas (scripts/vendor-canvas-agent.js writes them), cut to what arbe
 * does: no freehand, lines or unknown shapes, no `intent` or `note`, the kit's memos to its own agent, and of each shape
 * only the fields `created` and `updated` read, so nothing an agent sends is silently ignored
 */
const HONOURED = {
	create: {
		arrow: ['_type', 'shapeId', 'fromId', 'toId', 'text', 'color'],
		text: ['_type', 'shapeId', 'x', 'y', 'text', 'color', 'maxWidth'],
		note: ['_type', 'shapeId', 'x', 'y', 'text', 'color'],
		geo: ['_type', 'shapeId', 'x', 'y', 'w', 'h', 'text', 'color', 'fill'],
	},
	update: {
		arrow: ['_type', 'shapeId', 'text', 'color'],
		text: ['_type', 'shapeId', 'x', 'y', 'text', 'color'],
		note: ['_type', 'shapeId', 'x', 'y', 'text', 'color'],
		geo: ['_type', 'shapeId', 'x', 'y', 'w', 'h', 'text', 'color'],
	},
}
const ACTIONS = (() => {
	const schema = JSON.parse(
		readFileSync(new URL('./agent/actions.schema.json', import.meta.url), 'utf8'),
	)
	for (const action of schema.anyOf) {
		const { properties } = action
		delete properties.intent
		action.required = action.required.filter((name) => name !== 'intent')
		const kind = properties._type.const
		const key = { create: 'shape', update: 'update' }[kind]
		if (!key) continue
		properties[key].anyOf = properties[key].anyOf.flatMap((shape) => {
			const type = shape.properties._type.const ?? 'geo'
			const keep = HONOURED[kind][type]
			if (!keep) return []
			const required =
				kind === 'update'
					? ['_type', 'shapeId']
					: shape.required.filter((name) => keep.includes(name))
			const { description: _description, ...rest } = shape
			return [
				{
					...rest,
					properties: Object.fromEntries(
						Object.entries(shape.properties).filter(([name]) => keep.includes(name)),
					),
					required,
				},
			]
		})
	}
	return schema
})()
const ALONE = ['create', 'update', 'delete', 'move', 'label']

/** The starter kit's shape types and tldraw's geo kinds, both ways (its convertFocusedShapeToTldrawShape) */
const GEO = {
	...Object.fromEntries(
		'rectangle ellipse triangle diamond hexagon cloud x-box check-box heart pentagon octagon star trapezoid'
			.split(' ')
			.map((same) => [same, same]),
	),
	pill: 'oval',
	'parallelogram-right': 'rhombus',
	'parallelogram-left': 'rhombus-2',
	'fat-arrow-right': 'arrow-right',
	'fat-arrow-left': 'arrow-left',
	'fat-arrow-up': 'arrow-up',
	'fat-arrow-down': 'arrow-down',
}
const FOCUSED = Object.fromEntries(Object.entries(GEO).map(([focused, geo]) => [geo, focused]))
/** The starter kit's fills and tldraw's (its FocusedFill) */
const FILLS = {
	none: 'none',
	solid: 'lined-fill',
	background: 'semi',
	tint: 'solid',
	pattern: 'pattern',
}
const NOTE = 200

export function server(core) {
	const Canvas = defineDoc({
		kind: 'arbe.canvas',
		version: 1,
		scope: 'conversation',
		history: 'latest',
		fork: 'current',
		checkpointWhen: () => true,
		initial: () => ({ snapshot: null }),
	})

	const rooms = new Map()

	function open(threadId) {
		if (!rooms.has(threadId)) rooms.set(threadId, start(threadId))
		return rooms.get(threadId)
	}

	async function start(threadId) {
		const { InMemorySyncStorage, TLSocketRoom, schema } = await loadTldraw()
		await core.conversation(threadId)
		// A doc's value is a live view of the store: copied before it leaves the commit
		const stored = await core.commit(async (tx) =>
			JSON.parse(JSON.stringify((await tx.doc(Canvas, threadId)).snapshot)),
		)
		let timer
		const save = async () => {
			clearTimeout(timer)
			const snapshot = storage.getSnapshot()
			await core.commit(async (tx) => {
				;(await tx.doc(Canvas, threadId)).snapshot = snapshot
			})
		}
		/** @type {import('@tldraw/sync-core').InMemorySyncStorage<import('@tldraw/tlschema').TLRecord>} */
		const storage = new InMemorySyncStorage({
			...(stored && { snapshot: stored }),
			onChange: () => {
				clearTimeout(timer)
				timer = setTimeout(
					() => save().catch((error) => console.error(`canvas ${threadId}: ${error.message}`)),
					SAVE,
				)
			},
		})
		/** Shapes a person changed whose `by` names someone else, until the room says so */
		const touched = new Map()
		const room = new TLSocketRoom({
			schema,
			storage,
			// A person's new shape is theirs as it lands; a change to someone else's is stamped right after, unless it only grew
			// to fit its label
			authorizeRecord: {
				shape: ({ session, type, prev, next }) => {
					const { by } = /** @type {any} */ (session).meta
					if (type === 'create') return { ...next, meta: { ...next.meta, by } }
					if (type === 'update' && next.meta?.by !== by && !grew(prev, next))
						touched.set(next.id, by)
					return next ?? prev
				},
			},
			onCommittedChanges: () => {
				if (!touched.size) return
				const stamps = [...touched]
				touched.clear()
				queueMicrotask(() =>
					storage.transaction((txn) => {
						for (const [id, by] of stamps) {
							const shape = txn.get(id)
							if (shape?.typeName === 'shape' && shape.meta?.by !== by)
								txn.set(id, stamped(shape, by))
						}
					}),
				)
			},
			log: { warn: () => {}, error: (...args) => console.error(`canvas ${threadId}:`, ...args) },
			onSessionRemoved: (_, { numSessionsRemaining }) => {
				if (!numSessionsRemaining) close(threadId)
			},
		})
		return { room, storage, save }
	}

	async function close(threadId) {
		const open = rooms.get(threadId)
		if (!open) return
		const { room, save } = await open
		if (room.getNumActiveSessions()) return
		rooms.delete(threadId)
		seen.delete(threadId)
		await save()
		room.close()
	}

	const recordsOf = (storage) =>
		storage.transaction((txn) => Object.fromEntries(txn.entries())).result

	async function alone(threadId, actions, by) {
		const { storage, save } = await open(threadId)
		try {
			const records = recordsOf(storage)
			const all = { ...records }
			const renamed = {}
			const touched = new Set()
			const applied = actions.map((action) => {
				const type = action?._type
				if (!ALONE.includes(type)) return { _type: type, skipped: 'not one arbe does' }
				try {
					for (const record of apply(action, all, by, renamed))
						if (record.gone) delete all[record.id]
						else touched.add((all[record.id] = record).id)
					return { _type: type, ok: true }
				} catch (error) {
					return { _type: type, skipped: errorLine(error, `canvas ${threadId}`) }
				}
			})
			const gone = Object.keys(records).filter((id) => !all[id])
			const changed = Object.keys(all).filter((id) => all[id] !== records[id])
			storage.transaction((txn) => {
				for (const id of gone) txn.delete(id)
				for (const id of changed) txn.set(id, all[id])
			})
			await save()
			const now = recordsOf(storage)
			return {
				applied,
				shapes: [...touched]
					.filter((id) => now[id]?.typeName === 'shape')
					.map((id) => blurry(simple(now[id], now))),
				deleted: gone.filter((id) => id.startsWith('shape:')).map(short),
				renamed,
			}
		} finally {
			close(threadId)
		}
	}

	const seen = new Map()

	const present = (threadId, room, records) => {
		const here = new Set(
			room
				.getSessions()
				.filter((session) => session.isConnected)
				.map((session) => session.meta.by),
		)
		return [...(seen.get(threadId) ?? [])]
			.filter(([name]) => here.has(name))
			.map(([name, { selected, view }]) => ({
				name,
				selected: selected.filter((id) => records[`shape:${id}`]),
				view,
			}))
	}

	function report(threadId, name, tab) {
		if (!seen.has(threadId)) seen.set(threadId, new Map())
		if (!tab) return void seen.get(threadId).delete(name)
		const { selected = [], view } = tab
		seen.get(threadId).set(name, {
			selected: selected.map(String).map(short),
			view:
				view && Object.fromEntries(['x', 'y', 'w', 'h'].map((key) => [key, Math.round(view[key])])),
		})
	}

	async function read(threadId, bounds) {
		const { room, storage } = await open(threadId)
		const records = recordsOf(storage)
		const people = present(threadId, room, records)
		close(threadId)
		const shapes = Object.values(records)
			.filter((record) => record.typeName === 'shape')
			.map((shape) => simple(shape, records))
			.filter((shape) => !bounds || overlaps(shape, bounds))
			.sort(
				(one, other) =>
					('y' in one ? one.y : one.y1) - ('y' in other ? other.y : other.y1) ||
					('x' in one ? one.x : one.x1) - ('x' in other ? other.x : other.x1),
			)
		return { shapes, people }
	}

	const look = async (threadId, bounds) => {
		const { shapes, people } = await read(threadId, bounds)
		return {
			bounds: bounds ?? null,
			shapes: shapes.map(blurry),
			...(people.length && { people }),
		}
	}

	const caller = async (api) => {
		const found = await core.home(api.conversationId)
		return { threadId: found?.thread, by: found?.name ?? 'an agent' }
	}

	const canvasLook = defineTool({
		name: 'canvas_look',
		description:
			"Look at your thread's canvas, where people draw with you: all of it, or what's in `bounds`. Answers its shapes as {shapeId, type, x, y, w, h, text, by}, `by` who changed it last, a text's size a guess; and while people have it open, `people` as {name, selected, view}: \"this box\" is a shape they've selected. Look before you change what's there.",
		parameters: obj({
			bounds: opt(obj({ x: num(), y: num(), w: num(), h: num() })),
		}),
		replay: 'safe',
		execute: async ({ bounds }, api) => ({
			output: [
				{
					type: 'text',
					text: JSON.stringify(await look((await caller(api)).threadId, bounds)),
				},
			],
		}),
	})

	const canvasAct = defineTool({
		name: 'canvas_act',
		description:
			"Change your thread's canvas, in order: create, update, delete, move and label. Refer to shapes by the shapeId canvas_look gives; an arrow joins two shapes by fromId and toId and stays joined to them. Give labels room: a shape too small grows when someone opens the canvas. Answers what each action did and the shapes as they landed.",
		parameters: obj({ actions: arr(ACTIONS) }),
		replay: 'unsafe',
		execute: async ({ actions }, api) => {
			const { threadId, by } = await caller(api)
			const done = await alone(threadId, actions, by)
			return {
				output: [{ type: 'text', text: `${summary(done.applied)}\n${JSON.stringify(done)}` }],
			}
		},
	})

	return {
		extension: defineExtension({ name: 'arbe.canvas', tools: [canvasLook, canvasAct] }),
		async serve(threadId, query, body, user) {
			if (threadId === undefined) throw new Error('A canvas is at /api/threads/:id/canvas')
			if (body === undefined) return { shapes: (await read(threadId)).shapes, tldraw: version }
			if (Array.isArray(body.actions)) return alone(threadId, body.actions, user)
			if (body.look) return look(threadId, body.look.bounds)
			if ('seen' in body) {
				report(threadId, user, body.seen)
				return {}
			}
			throw new Error('POST {actions}, {look} or {seen}')
		},
		async connect(threadId, socket, url, by) {
			if (threadId === undefined)
				return socket.close(4000, 'a canvas is at /api/threads/:id/canvas')
			const sessionId = url.searchParams.get('sessionId')
			if (!sessionId) return socket.close(4000, 'no sessionId')
			const { room } = await open(threadId)
			room.handleSocketConnect({
				sessionId,
				socket,
				meta: { by },
			})
		},
	}
}

const DID = {
	create: 'drew',
	update: 'changed',
	delete: 'deleted',
	move: 'moved',
	label: 'labelled',
}

function summary(applied) {
	const counts = new Map()
	const why = new Map()
	for (const { _type, ok, skipped } of applied)
		if (ok) counts.set(DID[_type] ?? _type, (counts.get(DID[_type] ?? _type) ?? 0) + 1)
		else why.set(skipped, [...(why.get(skipped) ?? []), _type])
	const done = [...counts].map(([verb, n]) => `${verb} ${n}`).join(', ')
	const not = [...why].map(([reason, types]) => `${[...new Set(types)].join(', ')} (${reason})`)
	return `${done || 'did nothing'}${not.length ? `; not done: ${not.join('; ')}` : ''}`
}

const boundsOf = (shape) =>
	shape.type === 'arrow'
		? {
				x: Math.min(shape.x1, shape.x2),
				y: Math.min(shape.y1, shape.y2),
				w: Math.abs(shape.x2 - shape.x1),
				h: Math.abs(shape.y2 - shape.y1),
			}
		: { x: shape.x, y: shape.y, w: shape.w ?? 0, h: shape.h ?? 0 }

function blurry(shape) {
	return {
		shapeId: shape.id,
		type: FOCUSED[shape.type] ?? shape.type,
		...boundsOf(shape),
		...(shape.text && { text: shape.text }),
		...(shape.by && { by: shape.by }),
	}
}

/** An id no shape has, as the starter kit's ensureShapeIdIsUnique makes one: box, box-1, box-2 */
function unique(id, records) {
	let next = id
	while (records[`shape:${next}`])
		next = /\d+$/.test(next) ? next.replace(/\d+$/, (n) => String(+n + 1)) : `${next}-1`
	return next
}

/** Where an anchor sits on a box, as the starter kit's move has it */
function anchored(anchor = 'top-left', { w = 0, h = 0 }) {
	const [vertical, horizontal] = anchor === 'center' ? ['center', 'center'] : anchor.split('-')
	return {
		x: { left: 0, center: w / 2, right: w }[horizontal] ?? 0,
		y: { top: 0, center: h / 2, bottom: h }[vertical] ?? 0,
	}
}

const shapeOf = (id, records) => {
	if (records[`shape:${id}`]?.typeName !== 'shape') throw new Error(`no shape ${id}`)
	return records[`shape:${id}`]
}

function apply(action, records, by, renamed) {
	switch (action._type) {
		case 'create':
			return created(action.shape ?? {}, records, by, renamed)
		case 'update': {
			const { shapeId, x, y, w, h, text, color, _type } = action.update ?? {}
			const change = _type === 'arrow' ? { text, color } : { x, y, w, h, text, color }
			return [updated(shapeId, change, records, by)]
		}
		case 'label':
			return [updated(action.shapeId, { text: action.text }, records, by)]
		case 'move': {
			const offset = anchored(action.anchor, sizeOf(shapeOf(action.shapeId, records)))
			const change = { x: action.x - offset.x, y: action.y - offset.y }
			return [updated(action.shapeId, change, records, by)]
		}
		case 'delete': {
			shapeOf(action.shapeId, records)
			const gone = new Set([`shape:${action.shapeId}`])
			for (let more = true; more;) {
				more = false
				for (const record of Object.values(records))
					if (record.typeName === 'shape' && gone.has(record.parentId) && !gone.has(record.id)) {
						gone.add(record.id)
						more = true
					}
			}
			const bindings = Object.values(records).filter(
				(record) =>
					record.typeName === 'binding' && (gone.has(record.fromId) || gone.has(record.toId)),
			)
			// A loose arrow keeps the ends it was drawn to and says who loosened it
			const loosened = [
				...new Set(
					bindings.filter((binding) => !gone.has(binding.fromId)).map((binding) => binding.fromId),
				),
			].map((id) => stamped(records[id], by))
			return [
				...loosened,
				...[...gone, ...bindings.map((binding) => binding.id)].map((id) => ({ id, gone: true })),
			]
		}
	}
}

const byIndex = (one, other) => (one.index < other.index ? -1 : one.index > other.index ? 1 : 0)

const stamped = (record, by) => ({ ...record, meta: { ...record.meta, by } })

function onPage(shape, records) {
	let { x, y } = shape
	for (let parent = records[shape.parentId]; parent?.typeName === 'shape';) {
		x += parent.x
		y += parent.y
		parent = records[parent.parentId]
	}
	return { x, y }
}

function sizeOf(shape) {
	const { props } = shape
	const scale = props.scale ?? 1
	if (shape.type === 'geo') return { w: props.w, h: props.h + (props.growY ?? 0) }
	if (shape.type === 'note') return { w: NOTE * scale, h: (NOTE + (props.growY ?? 0)) * scale }
	if (shape.type === 'text') return textSize(shape)
	if (props.w !== undefined && props.h !== undefined) return { w: props.w, h: props.h }
	return {}
}

/** tldraw's font sizes, for guessing a text's size with no editor to lay it out */
const FONT = { s: 18, m: 24, l: 36, xl: 44 }
/** A text's size as a guess: its lines at tldraw's line height, as wide as its longest line or its set width */
function textSize({ props }) {
	const lines = plain(props.richText ?? { type: 'doc' }).split('\n')
	const size = (FONT[props.size] ?? FONT.m) * (props.scale ?? 1)
	const longest = Math.max(...lines.map((line) => line.length))
	return {
		w: Math.round(props.autoSize ? Math.max(longest * size * 0.55, size) + 16 : props.w),
		h: Math.round(lines.length * size * 1.35 + 8),
	}
}

function middle(shape, records) {
	const { x, y } = onPage(shape, records)
	const { w = 0, h = 0 } = sizeOf(shape)
	return { x: x + w / 2, y: y + h / 2 }
}

const endsOf = (arrow, records) =>
	Object.fromEntries(
		Object.values(records)
			.filter((record) => record.typeName === 'binding' && record.fromId === arrow.id)
			.map((binding) => [binding.props.terminal, records[binding.toId]])
			.filter(([, shape]) => shape),
	)

const short = (id) => id.replace(/^shape:/, '')

/** Whether a change only grew a shape to fit its label, as an editor does when it lays the label out */
function grew(prev, next) {
	const layout = ({ meta: _, props: { growY: _y, fontSizeAdjustment: _f, ...props }, ...shape }) =>
		JSON.stringify({ ...shape, props })
	return Boolean(prev) && layout(prev) === layout(next)
}

function simple(shape, records) {
	const { props } = shape
	const text = props.richText ? plain(props.richText) : props.text
	const said = {
		...(text && { text }),
		...(props.color && { color: props.color }),
		...(shape.meta?.by && { by: shape.meta.by }),
	}
	const { x, y } = onPage(shape, records)
	if (shape.type === 'arrow') {
		const ends = endsOf(shape, records)
		const [start, end] = ['start', 'end'].map((terminal) =>
			ends[terminal]
				? middle(ends[terminal], records)
				: { x: x + props[terminal].x, y: y + props[terminal].y },
		)
		return {
			id: short(shape.id),
			type: 'arrow',
			...(ends.start && { from: short(ends.start.id) }),
			...(ends.end && { to: short(ends.end.id) }),
			x1: Math.round(start.x),
			y1: Math.round(start.y),
			x2: Math.round(end.x),
			y2: Math.round(end.y),
			...said,
		}
	}
	return {
		id: short(shape.id),
		type: shape.type === 'geo' ? props.geo : shape.type,
		x: Math.round(x),
		y: Math.round(y),
		...sizeOf(shape),
		...said,
	}
}

const plain = (node) =>
	node.type === 'text'
		? node.text
		: (node.content ?? []).map(plain).join(node.type === 'doc' ? '\n' : '')

const overlaps = (shape, area) => {
	const { x, y, w, h } = boundsOf(shape)
	return x <= area.x + area.w && x + w >= area.x && y <= area.y + area.h && y + h >= area.y
}

function created(shape, records, by, renamed) {
	const page = Object.values(records)
		.filter((record) => record.typeName === 'page')
		.sort(byIndex)[0]
	const top = Object.values(records)
		.filter((record) => record.typeName === 'shape' && record.parentId === page.id)
		.sort(byIndex)
		.at(-1)?.index
	const id = shape.shapeId && unique(shape.shapeId, records)
	if (id !== shape.shapeId) renamed[shape.shapeId] = id
	const made = (type, x, y, props) => {
		const made = {
			id: `shape:${id ?? crypto.randomUUID().slice(0, 8)}`,
			typeName: 'shape',
			type,
			x,
			y,
			rotation: 0,
			index: tldraw.getIndicesAbove(top, 1)[0],
			parentId: page.id,
			isLocked: false,
			opacity: 1,
			meta: { by },
			props: {
				color: shape.color ?? (type === 'note' ? 'yellow' : 'black'),
				size: 's',
				font: 'draw',
				scale: 1,
				richText,
				...props,
			},
		}
		tldraw.schema.types.shape.validate(made)
		return made
	}
	const { x, y, h, text = '' } = shape
	const w = shape.w ?? shape.maxWidth ?? undefined
	const richText = tldraw.toRichText(text)
	if (shape._type === 'arrow') {
		if (!shape.fromId || !shape.toId)
			throw new Error('an arrow joins two shapes: give fromId and toId')
		const [start, end] = [shape.fromId, shape.toId].map((end) => {
			if (records[`shape:${end}`]?.typeName !== 'shape')
				throw new Error(`No shape ${end} to point an arrow at`)
			return records[`shape:${end}`]
		})
		const head = middle(start, records),
			tail = middle(end, records)
		const arrow = made('arrow', head.x, head.y, {
			kind: 'arc',
			labelColor: 'black',
			fill: 'none',
			dash: 'draw',
			size: 'm',
			arrowheadStart: 'none',
			arrowheadEnd: 'arrow',
			start: { x: 0, y: 0 },
			end: { x: tail.x - head.x, y: tail.y - head.y },
			bend: 0,
			labelPosition: 0.5,
			elbowMidPoint: 0.5,
		})
		const bindings = [
			['start', start],
			['end', end],
		].map(([terminal, target]) => {
			const binding = {
				id: `binding:${crypto.randomUUID().slice(0, 8)}`,
				typeName: 'binding',
				type: 'arrow',
				fromId: arrow.id,
				toId: target.id,
				props: {
					terminal,
					normalizedAnchor: { x: 0.5, y: 0.5 },
					isExact: false,
					isPrecise: false,
					snap: 'none',
				},
				meta: {},
			}
			tldraw.schema.types.binding.validate(binding)
			return binding
		})
		return [arrow, ...bindings]
	}
	const type = GEO[shape._type] ?? shape._type
	if (!['note', 'text', ...Object.values(GEO)].includes(type))
		throw new Error(`arbe doesn't draw a ${shape._type}`)
	if (typeof x !== 'number' || typeof y !== 'number') throw new Error(`A ${type} needs x and y`)
	if (type === 'text')
		return [
			made('text', x, y, {
				textAlign: 'start',
				w: w ?? 200,
				autoSize: w === undefined,
			}),
		]
	if (type === 'note')
		return [
			made('note', x, y, {
				labelColor: 'black',
				fontSizeAdjustment: 1,
				align: 'middle',
				verticalAlign: 'middle',
				growY: 0,
				url: '',
				scale: w ? w / NOTE : 1,
				textLastEditedBy: null,
			}),
		]
	return [
		made('geo', x, y, {
			geo: type,
			dash: 'draw',
			url: '',
			w: w ?? 100,
			h: h ?? 100,
			growY: 0,
			flipX: false,
			flipY: false,
			labelColor: 'black',
			fill: FILLS[shape.fill] ?? 'none',
			align: 'middle',
			verticalAlign: 'middle',
		}),
	]
}

/**
 * A shape with what an agent changed: its place on the page, size, label or colour
 * @param {{x?: number, y?: number, w?: number, h?: number, text?: string, color?: string}} change
 */
function updated(id, change, records, by) {
	const { x, y, w, h, text, color } = change
	const shape = shapeOf(id, records)
	const at = onPage(shape, records)
	const props = { ...shape.props }
	if (w !== undefined || h !== undefined) {
		if (shape.type === 'geo') Object.assign(props, { w: w ?? props.w, h: h ?? props.h, growY: 0 })
		else if (shape.type === 'note' && w !== undefined) props.scale = w / NOTE
		else if (shape.type === 'text' && w !== undefined) Object.assign(props, { w, autoSize: false })
		else if ('w' in props && 'h' in props)
			Object.assign(props, { w: w ?? props.w, h: h ?? props.h })
		else throw new Error(`A ${shape.type} can't be resized here`)
	}
	if (text !== undefined) {
		if (!('richText' in props)) throw new Error(`A ${shape.type} has no label`)
		props.richText = tldraw.toRichText(text)
	}
	if (color !== undefined) {
		if (!('color' in props)) throw new Error(`A ${shape.type} has no colour`)
		props.color = color
	}
	const next = stamped(
		{
			...shape,
			// x and y are on the page; the record keeps them from its parent
			x: shape.x + (x ?? at.x) - at.x,
			y: shape.y + (y ?? at.y) - at.y,
			props,
		},
		by,
	)
	tldraw.schema.types.shape.validate(next)
	return next
}
