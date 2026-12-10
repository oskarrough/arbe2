/** Detach JSON data from a live Pi document before keeping it outside its commit. */
export const copyDoc = (value) => JSON.parse(JSON.stringify(value))

/** A durable task's terminal result
 * @param {'completed' | 'aborted'} [status] */
export const finished = (status = 'completed', result = null) => ({
	status: /** @type {const} */ ('terminal'),
	outcome: { status, result },
})

export const background = (threadId) => ({
	ownership: { kind: /** @type {const} */ ('conversation') },
	conversationId: threadId,
	background: true,
})

export async function collect(scan) {
	const items = []
	let cursor
	do {
		const page = await scan(cursor)
		items.push(...page.items)
		cursor = page.next
	} while (cursor)
	return items
}

/** The first item `find` matches in a paged `scan`, reading no further than it */
export async function firstIn(scan, find) {
	for (let cursor; ;) {
		const page = await scan(cursor)
		const found = page.items.find(find)
		if (found || !(cursor = page.next)) return found
	}
}
