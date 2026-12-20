/** Check the director's limits in arbe.json and convert seconds to whole milliseconds. */
export function directorTimes({
	context = 20,
	timeout = 60,
	burst = 1.5,
	botReplyLimit = 20,
} = {}) {
	const within = (value, least, most, says) => {
		if (typeof value !== 'number' || !(value >= least && value <= most)) throw new Error(says)
		return value
	}
	if (!Number.isInteger(context))
		throw new Error('director.context is a whole number of messages, 1 to 200')
	if (!Number.isSafeInteger(botReplyLimit) || botReplyLimit < 1)
		throw new Error('Bot reply limit must be a whole number of at least 1')
	return {
		botReplyLimit,
		context: within(context, 1, 200, 'director.context is a whole number of messages, 1 to 200'),
		timeoutMs: Math.round(
			within(timeout, 0.1, 600, 'director.timeout is 0.1 to 600 seconds') * 1000,
		),
		burstMs: Math.round(within(burst, 0, 60, 'director.burst is 0 to 60 seconds') * 1000),
	}
}
