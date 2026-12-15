/** The page and the Inbox bot read the same groups, newest first. */
export function unreadGroups(open) {
	const groups = { replies: [], failures: [], finished: [] }
	const unread = open
		.filter((row) => row.unread)
		.sort((left, right) => right.unread.answers[0].id - left.unread.answers[0].id)
	for (const row of unread) {
		const { answers, toPerson } = row.unread
		groups[answers[0].failed ? 'failures' : toPerson ? 'replies' : 'finished'].push(row)
	}
	return groups
}

/** One message per open thread, including read answers and children that have no sidebar row. */
export const recent = `select thread.id as thread_id, message.id, message.at, substr(message.body, 1, 320) as body, message.author
	from arbe_threads thread join arbe_messages message on message.id = (
		select max(id) from arbe_messages where thread_id = thread.id and not withdrawn
		and kind in ('said', 'question', 'answer', 'error') and body != '')
	where not thread.archived and julianday(message.at) >= julianday('now','-1 day')
	order by message.id desc limit 200`

/** A parent belongs with its active children, not also in Recent. */
export function activityGroups(open, messages, withinHours) {
	const available = new Map(open.map((row) => [row.id, row.parent]))
	const running = new Set(
		open
			.filter((row) => row.agents.some((agent) => agent.status === 'working'))
			.map((row) => row.id),
	)
	const shown = new Set(running)
	for (const id of running) {
		const parent = available.get(id)
		if (available.has(parent)) shown.add(parent)
	}
	const parents = new Map()
	const hour = []
	const older = []
	for (const row of messages) {
		if (!available.has(row.id) || running.has(row.id) || !withinHours(row.at, 24)) continue
		if (shown.has(row.id)) {
			parents.set(row.id, row)
			continue
		}
		const group = withinHours(row.at, 1) ? hour : older
		group.push({ ...row, parent: available.get(row.id) })
	}
	const threads = open.filter((row) => shown.has(row.id))
	const children = Map.groupBy(threads, (row) => row.parent)
	const branch = (thread, depth) => {
		const below = children.get(thread.id) ?? []
		return [
			{
				...parents.get(thread.id),
				id: thread.id,
				thread,
				depth,
				running: running.has(thread.id),
				workers: below.length,
			},
			...below.flatMap((child) => branch(child, depth + 1)),
		]
	}
	const working = threads.filter((row) => !shown.has(row.parent)).flatMap((row) => branch(row, 0))
	return { working, hour, older }
}

/** Without a page's folds, include every row in the same order. */
export function recentRows(shown, folds = undefined) {
	// A recent answer lifts its whole branch. Keep short branches open.
	const ids = new Set(shown.map((row) => row.id))
	const children = Map.groupBy(shown, (row) => row.parent)
	const branch = (row, depth) => {
		const below = branches(children.get(row.id) ?? [], depth + 1)
		const count = below.reduce((sum, child) => sum + child.count + 1, 0)
		const expanded = folds?.get(row.id) ?? (!folds || count <= 3)
		return {
			count,
			latest: Math.max(row.message, below[0]?.latest ?? 0),
			rows: [
				{ ...row, depth, count, expanded },
				...(expanded ? below.flatMap((child) => child.rows) : []),
			],
		}
	}
	const branches = (list, depth) =>
		list.map((row) => branch(row, depth)).sort((left, right) => right.latest - left.latest)
	return branches(
		shown.filter((row) => !ids.has(row.parent)),
		0,
	).flatMap((group) => group.rows)
}
