import { configure } from '@earendil-works/pi-durable'

// A thread's tools are null for every tool, a list of the only names its agents may use, or a list of changes to every
// tool, `+name` and `-name`. A bot's home narrows what the bot may use in every thread it's in.

/** Whether a thread's tools are changes rather than the only names it may use */
const isChangeList = (tools) => tools.every((tool) => /^[+-]/.test(tool))

/** A thread's tools, checked against the tools registered now; `instructions(tx, key, threadId, tools)` says which an agent lacks */
export function createTools({ registry, Thread, instructions }) {
	const registered = () =>
		registry
			.snapshot()
			.tools()
			.map(({ tool }) => tool)

	/** A thread's tools, as `pi --tools` takes them */
	function toolList(tools) {
		if (tools === null || tools === undefined) return null
		if (!Array.isArray(tools) || !tools.length || tools.some((tool) => typeof tool !== 'string'))
			throw new Error('tools is a list of tool names')
		const names = new Set(registered().map((tool) => tool.name))
		if (!isChangeList(tools) && tools.some((tool) => /^[+-]/.test(tool)))
			throw new Error('tool names cannot be mixed with +name or -name entries')
		const unknown = tools
			.map((tool) => tool.replace(/^[+-]/, ''))
			.filter((tool) => !names.has(tool))
		if (unknown.length)
			throw new Error(`No tool ${unknown.join(', ')}; there are ${[...names].join(', ')}`)
		return tools
	}

	/** What Pi Durable takes for a thread's tools */
	function toolsOf(tools) {
		if (!tools) return null
		const named = (list) => registered().filter((tool) => list.includes(tool.name))
		return isChangeList(tools)
			? { remove: named(tools.filter((tool) => tool.startsWith('-')).map((tool) => tool.slice(1))) }
			: named(tools)
	}

	/** Only what both lists allow */
	function narrower(one, other) {
		if (!one || !other) return one ?? other
		if (isChangeList(one) && isChangeList(other))
			return [...new Set([...one, ...other].filter((tool) => tool.startsWith('-')))]
		const all = registered().map((tool) => tool.name)
		const allows = (list) =>
			isChangeList(list) ? all.filter((name) => !list.includes(`-${name}`)) : list
		return allows(one).filter((name) => allows(other).includes(name))
	}

	/** The tools a thread's list takes away: those a change list removes, or those an allow list leaves out */
	function withheld(tools) {
		if (!tools) return []
		if (isChangeList(tools))
			return tools.filter((tool) => tool.startsWith('-')).map((tool) => tool.slice(1))
		return registered()
			.map((tool) => tool.name)
			.filter((name) => !name.startsWith('pi.') && name !== 'bot' && !tools.includes(name))
	}

	/** The bot tool, which only a bot in its home or its dreams is offered; none with bots off */
	const botTool = () => registered().filter((tool) => tool.name === 'bot')

	/** What an agent in a thread may use: the thread's tools, narrowed for a bot by its home's */
	async function toolsFor(tx, threadId, key) {
		const { tools } = await tx.doc(Thread, threadId)
		const homeId = /^\d+$/.test(key) && Number(key)
		return homeId && homeId !== threadId
			? narrower(tools, (await tx.doc(Thread, homeId)).tools)
			: tools
	}

	/** Gives the agent under `key` the tools it may use now, and the instructions that say which it lacks */
	async function retool(tx, threadId, key, agent) {
		const allowed = await toolsFor(tx, threadId, key)
		await configure(tx, agent, {
			tools: toolsOf(allowed),
			instructions: await instructions(tx, key, threadId, allowed),
		})
	}

	return { toolList, toolsOf, withheld, botTool, toolsFor, retool }
}
