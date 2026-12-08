import { randomBytes } from 'node:crypto'

/**
 * One versioned feed per socket: each subscribed view holds its last sent rows and `seq` (Pi Durable's commit seq,
 * bumped when a source changes too). Commits and sources recompute only affected views and send minimal `put`/`del`
 * envelopes; reconnecting with `after` gets a delta while the view stays cached, else `reset: true`.
 */
export function createFeed() {
	const boot = randomBytes(8).toString('hex')
	let seq = 0
	/** @type {Map<string, any>} */
	const specs = new Map()
	/** @type {Map<string, any>} */
	const states = new Map()
	const IDLE_MS = 60_000
	const MAX_DELETED = 500
	const MAX_IDLE = 64
	/** Once the store is closing, no view reads it again */
	let stopped = false

	const parse = (view) => {
		const [base, search] = view.split('?', 2)
		const query = new URLSearchParams(search ?? '')
		if (specs.has(base)) return { spec: specs.get(base), param: undefined, query }
		const slash = base.indexOf('/')
		const spec = slash >= 0 && specs.get(base.slice(0, slash + 1))
		return spec ? { spec, param: base.slice(slash + 1), query } : null
	}

	const sendFrame = (socket, view, payload, at) => {
		if (socket.readyState !== 1) return
		socket.send(payload)
		socket.sentSeq.set(view, at)
	}

	const scheduleFlush = (state) => {
		if (stopped || !state.subs.size || !state.dirty || state.scheduled || state.flushing) return
		state.scheduled = true
		queueMicrotask(() => {
			state.scheduled = false
			if (state.subs.size && state.dirty) void flushState(state)
		})
	}

	const markDirty = (state, keys) => {
		if (keys === true || !state.spec.rows) state.dirty = true
		else if (state.dirty !== true) {
			state.dirty ||= new Set()
			for (const key of keys) state.dirty.add(key)
		}
		state.dirtySeq = seq
		scheduleFlush(state)
	}

	/**
	 * A source's change marks the views that list it: `keys` are row keys, for a view with `rows`. One still on its first
	 * read keeps them, and rereads them before its first frame
	 */
	const publish = (source, keys) => {
		seq++
		for (const state of states.values())
			if (state.spec.sources?.includes(source)) markDirty(state, keys ?? true)
	}

	const applyDiff = (state, nextRows, partial, targetSeq) => {
		const put = []
		const del = []
		const keyOf = state.spec.keyOf ?? ((row) => row.id)
		const putRow = (key, row) => {
			const json = JSON.stringify(row)
			if (state.rows.get(key)?.json === json) return
			state.rows.set(key, { seq: targetSeq, json, row })
			state.deleted.delete(key)
			put.push({ key, seq: targetSeq, row })
		}
		const delRow = (key) => {
			if (!state.rows.delete(key)) return
			state.deleted.set(key, targetSeq)
			del.push(key)
		}
		if (partial) {
			for (const [key, row] of nextRows)
				if (row == null) delRow(key)
				else putRow(key, row)
		} else {
			const seen = new Set()
			for (const row of nextRows) {
				const key = keyOf(row)
				seen.add(key)
				putRow(key, row)
			}
			for (const key of state.rows.keys()) if (!seen.has(key)) delRow(key)
		}
		if (state.deleted.size > MAX_DELETED) {
			let drop = state.deleted.size - MAX_DELETED
			for (const [key, delSeq] of state.deleted) {
				state.deleted.delete(key)
				if (delSeq > state.sinceSeq) state.sinceSeq = delSeq
				if (--drop <= 0) break
			}
		}
		if (targetSeq > state.seq) state.seq = targetSeq
		return { put, del }
	}

	const flushState = (state) => {
		if (state.flushing) return state.flushing
		state.flushing = (async () => {
			while (state.dirty && !stopped) {
				const work = state.dirty
				const targetSeq = Math.max(state.dirtySeq ?? seq, seq)
				state.dirty = false
				const partial = work !== true && Boolean(state.spec.rows)
				const next = partial
					? await state.spec.rows([...work], state.viewer, state.param, state.query, state)
					: await state.spec.all(state.viewer, state.param, state.query, state)
				const diff = applyDiff(state, next, partial, targetSeq)
				if ((diff.put.length || diff.del.length) && state.subs.size) {
					const payload = JSON.stringify({ view: state.view, boot, seq: state.seq, ...diff })
					for (const socket of state.subs) sendFrame(socket, state.view, payload, state.seq)
				}
			}
		})()
			.catch((error) => console.error(`feed ${state.view}: ${error.message}`))
			.finally(() => {
				state.flushing = null
				scheduleFlush(state)
			})
		return state.flushing
	}

	/** No socket holds it, and none is still being given it: views on one socket answer side by side now */
	const idle = (state) => !state.subs.size && !state.joining
	const evict = (state) => {
		states.delete(state.cacheKey)
		state.spec.drop?.(state)
	}
	const armEviction = (state) => {
		clearTimeout(state.evict)
		state.evict = setTimeout(() => {
			if (idle(state)) evict(state)
		}, IDLE_MS)
		state.evict.unref()
		let idling = 0
		for (const each of states.values()) if (idle(each)) idling++
		for (const each of states.values()) {
			if (idling <= MAX_IDLE) break
			if (idle(each) && each !== state) {
				clearTimeout(each.evict)
				evict(each)
				idling--
			}
		}
	}

	/** Brings `state` up to date and gives it to `socket`, from `after` when that's a delta the view still holds */
	const join = async (socket, state, after, afterBoot) => {
		const { view, spec, viewer, param, query } = state
		if (!state.ready) {
			state.flushing ??= (async () => {
				const at = seq
				applyDiff(state, await spec.all(viewer, param, query, state), false, at)
				state.sinceSeq = at
				state.ready = true
			})().finally(() => {
				state.flushing = null
				scheduleFlush(state)
			})
			await state.flushing
		}
		if (state.dirty || state.flushing) await flushState(state)
		if (socket.readyState !== 1) return
		const delta =
			afterBoot === boot &&
			typeof after === 'number' &&
			after >= state.sinceSeq &&
			after <= state.seq
		const frame = {
			view,
			boot,
			seq: state.seq,
			...(!delta && { reset: true }),
			put: [...state.rows.entries()]
				.filter(([, entry]) => !delta || entry.seq > after)
				.map(([key, entry]) => ({ key, seq: entry.seq, row: entry.row })),
			del: delta
				? [...state.deleted.entries()].filter(([, at]) => at > after).map(([key]) => key)
				: [],
		}
		sendFrame(socket, view, JSON.stringify(frame), state.seq)
		state.subs.add(socket)
		socket.subs.set(view, state)
	}

	const onView = (socket, view, run) => {
		const queues = (socket.viewQueues ??= new Map())
		const next = (queues.get(view) ?? Promise.resolve()).then(run).catch(() => {})
		queues.set(view, next)
		void next.finally(() => queues.get(view) === next && queues.delete(view))
		return next
	}

	return {
		boot: () => boot,
		seq: () => seq,
		define: (name, spec) => specs.set(name, spec),
		hasSubscribers: (view) =>
			[...states.values()].some(
				(state) => state.subs.size && (state.view === view || state.view.startsWith(`${view}?`)),
			),
		onCommit: (publication) => {
			seq = Math.max(seq + 1, publication.seq)
			for (const state of states.values()) {
				if (!state.ready) continue
				let dirty = /** @type {false | true | Set<any>} */ (false)
				for (const change of publication.changes) {
					const hit = state.spec.match?.(change, state.param, state)
					if (!hit) continue
					if (hit === true) {
						dirty = true
						break
					}
					if (dirty !== true) {
						dirty ||= new Set()
						for (const key of hit) dirty.add(key)
					}
				}
				if (dirty) markDirty(state, dirty)
			}
		},
		/**
		 * State no commit carries, like who's online, kept where views read it: setting `value` to something new rereads
		 * every view whose spec lists it in `sources`
		 */
		source: (initial) => {
			let value = initial
			const source = {
				get value() {
					return value
				},
				set value(next) {
					if (JSON.stringify(next) === JSON.stringify(value)) return
					value = next
					publish(source)
				},
			}
			return source
		},
		/**
		 * A Map whose `set` and `delete` reread the views that list it in `sources`: in a view with `rows`, only the row
		 * `rowOf(key, value)` names, the entry's own key unless given. With `settle`, the rows it changed are reread
		 * that many ms after the first change, together, so an entry that comes and goes sooner never shows
		 */
		sourceMap: (rowOf = (key, _value) => key, settle = 0) => {
			/** @type {Set<any>} */
			const rows = new Set()
			/** @type {NodeJS.Timeout | undefined} */
			let settling
			const changed = (row) => {
				if (!settle) return publish(source, [row])
				rows.add(row)
				settling ??= setTimeout(() => {
					settling = undefined
					const keys = [...rows]
					rows.clear()
					publish(source, keys)
				}, settle).unref()
			}
			const source = new (class extends Map {
				set(key, value) {
					super.set(key, value)
					changed(rowOf(key, value))
					return this
				}
				delete(key) {
					if (!this.has(key)) return false
					const row = rowOf(key, this.get(key))
					super.delete(key)
					changed(row)
					return true
				}
			})()
			return source
		},
		subscribe: (socket, view, after, afterBoot) =>
			onView(socket, view, async () => {
				if (stopped || typeof view !== 'string' || socket.readyState !== 1) return
				const parsed = parse(view)
				if (!parsed) return
				const { spec, param, query } = parsed
				const viewer = spec.perViewer ? socket.viewer : ''
				const cacheKey = spec.perViewer ? `${view}\0${viewer}` : view
				let state = states.get(cacheKey)
				if (!state) {
					state = {
						view,
						cacheKey,
						spec,
						param,
						query,
						viewer,
						seq: 0,
						sinceSeq: 0,
						ready: false,
						rows: new Map(),
						deleted: new Map(),
						subs: new Set(),
						dirty: false,
						dirtySeq: 0,
						scheduled: false,
						flushing: null,
						evict: null,
						/** For a spec that hears more than commits: these rows changed */
						touch: (keys) => {
							seq++
							markDirty(state, keys)
						},
					}
					states.set(cacheKey, state)
				}
				clearTimeout(state.evict)
				state.evict = null
				state.joining = (state.joining ?? 0) + 1
				try {
					await join(socket, state, after, afterBoot)
				} finally {
					state.joining--
					if (idle(state)) armEviction(state)
				}
			}),
		unsubscribe: (socket, view) =>
			onView(socket, view, () => {
				const state = socket.subs?.get(view)
				if (!state) return
				state.subs.delete(socket)
				socket.subs.delete(view)
				if (!state.subs.size) armEviction(state)
			}),
		sync: (socket, view, targetSeq) =>
			onView(socket, view, async () => {
				const state = socket.subs?.get(view)
				if (!state || socket.readyState !== 1) return
				if ((socket.sentSeq.get(view) ?? -1) >= targetSeq) return
				if (state.dirty || state.flushing) await flushState(state)
				if (socket.readyState !== 1 || (socket.sentSeq.get(view) ?? -1) >= targetSeq) return
				const at = Math.max(state.seq, seq)
				sendFrame(socket, view, JSON.stringify({ view, boot, seq: at, put: [], del: [] }), at)
			}),
		/** Reads no more, and settles once the reads under way are done, so the store can close under none */
		stop: () => {
			stopped = true
			return Promise.allSettled([...states.values()].map((state) => state.flushing))
		},
		disconnect: (socket) => {
			for (const state of socket.subs?.values() ?? []) {
				state.subs.delete(socket)
				if (!state.subs.size) armEviction(state)
			}
			socket.subs?.clear()
		},
	}
}
