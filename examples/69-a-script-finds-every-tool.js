/** A script finds and calls every tool its agent has, though the prompt describes each tool once; a plain thread has no
 * bot tool */
import {
	createThread,
	sendEntry,
	answered,
	answers,
	check,
	done,
	say,
	scriptedRunner,
	server,
	text,
} from './lib.js'
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux'

await server()
let request
const script = String.raw`
const names = ALL_TOOLS.map((tool) => tool.name)
const ran = await tools.bash({ command: 'echo from-bash' })
const runners = await tools.runners({})
const catalogs = await tools.runners({catalog: true})
const matches = await tools.runners({model: 'ech', name: 'here'})
const missing = await tools.runners({model: 'not-a-model'})
const threads = await tools.threads({})
const thread = threads.find(row => row.title === 'scripts').id
const page = await tools.threads({thread,query:'LONG',last:1})
const message = page.entries[0].id
const full = await tools.threads({message})
const steps = await tools.threads({thread,steps:true,message})
const work = await tools.threads({thread,agent:'agent',query:'run a script'})
const branch = await tools.threads({under:thread})
const before = await tools.threads({thread,before:message})
const after = await tools.threads({thread,after:message})
const all = await tools.threads({thread,all:true})
return JSON.stringify({
 names, bash: ran.output, runners, catalogs, matches, missing, title: page.title, kind: page.entries[0].kind,
 full: full.entry.data.body === page.entries[0].data.body && full.entry.data.body.endsWith('end'),
 step: steps[0].kind, handed: work.entries.some(one=>one.role==='user'), branch: branch.length,
 before: before.entries.length, after: after.entries.length, all: all.entries.length
})`
await scriptedRunner('here', (asked) => {
	request = asked
	const last = asked.messages.at(-1)
	if (last.role === 'toolResult') return say(text(last))
	return fauxAssistantMessage([fauxToolCall('codemode', { code: script })], {
		stopReason: 'toolUse',
	})
})

const id = await createThread('scripts')
await sendEntry(id, 'long' + 'x'.repeat(17000) + 'end', null)
await sendEntry(id, 'run a script', 'echo/echo@here')
const answer = answers(await answered(id))[0]?.data.body ?? ''
const found = /\{.*\}/s.exec(answer)?.[0]
const result = found ? JSON.parse(found) : {}
/** Pi offers tools in system messages, as they're added */
const tools = request.messages.flatMap((message) => message.toolsAdded ?? [])
const offered = tools.map((tool) => tool.name)
const scriptable = offered.filter((name) => name !== 'codemode')
check(
	scriptable.length > 5 &&
		scriptable.every((name) => result.names?.includes(name)) &&
		result.bash?.trim() === 'from-bash' &&
		result.runners?.[0]?.name === 'here' &&
		result.runners[0].online &&
		!('available' in result.runners[0]) &&
		!('offers' in result.runners[0]) &&
		result.catalogs[0].cached === true &&
		result.catalogs[0].available.includes('echo/echo') &&
		result.title === 'scripts',
	'a script finds every tool its agent is offered, and calls them',
	JSON.stringify([offered, answer]),
)

check(
	result.matches?.length === 1 &&
		result.matches[0] === 'echo/echo@here' &&
		Array.isArray(result.missing) &&
		result.missing.length === 0,
	'Code Mode gets only send-ready addresses for model matches, even from a cached catalog',
	JSON.stringify(result.matches),
)
check(
	result.kind === 'arbe.message' &&
		result.full &&
		result.step === 'posted' &&
		result.handed &&
		result.branch === 0 &&
		result.before === 0 &&
		result.after === 1 &&
		result.all === 2,
	'a script reads whole entries, one message, an agent’s work, steps and descendants without parsing text',
	JSON.stringify(result),
)
const system = JSON.stringify(request.messages.map((message) => message.sections ?? {}))
const twice = tools.filter(
	(tool) =>
		tool.name !== 'codemode' && system.includes(JSON.stringify(tool.description).slice(1, -1)),
)
check(
	twice.length === 0 && scriptable.every((name) => system.includes(`\`${name}\``)),
	"the prompt names each tool for scripts, but describes it only in the tool's own declaration",
	JSON.stringify(twice.map((tool) => tool.name)),
)
check(!offered.includes('bot'), 'a plain thread has no bot tool', JSON.stringify(offered))

done()
