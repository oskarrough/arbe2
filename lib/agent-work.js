/** One line of an agent's work, for the terminal and the threads tool. */
export function workLine({ id, role, tool, text, arguments: args, isError }) {
	const label =
		role === 'user'
			? 'handed'
			: role === 'toolResult'
				? `${tool}${isError ? ' failed' : ''}`
				: 'said'
	return args ? `#${id} called ${tool} ${JSON.stringify(args)}` : `#${id} ${label}: ${text}`
}
