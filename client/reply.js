/** When an agent answers another thread, its copy here has `conversation` but no `from`. */
export const byAgent = (data) =>
	Boolean(
		data.conversation ||
		data.answer ||
		data.error ||
		data.from ||
		data.posted ||
		data.waitingOnPerson,
	)

/** A Stop or task run in a person's name counts them as a writer, but can't answer a question. */
export const isReply = (data) => !byAgent(data) && !data.scheduledTask && !data.stopped
