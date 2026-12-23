/**
 * A model id two providers offer resolves only to a provider already in use: an agent's own, or the thread's agent's.
 * With none in use, arbe doesn't guess; it refuses and lists the choices as you'd write them.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	call,
	check,
	createThread,
	dir,
	done,
	sendEntry,
	runner,
	say,
	scriptedRunner,
	server,
	text,
	until,
	view,
} from './lib.js'

await server()
const agentDir = path.join(dir, 'pi')
mkdirSync(path.join(agentDir, 'extensions'), { recursive: true })
writeFileSync(
	path.join(agentDir, 'extensions', 'two.js'),
	`import { fauxProvider, fauxAssistantMessage, fauxText, fauxToolCall } from ${JSON.stringify(import.meta.resolve('@earendil-works/pi-ai/providers/faux'))}
export default function(pi) {
	for (const name of ['alpha', 'beta']) {
		const faux = fauxProvider({provider: name, models: [{id: 'same'}, {id: name + '-own'}]})
		const reply = (context) => {
			const last = context.messages.at(-1)
			const said = typeof last.content === 'string' ? last.content : last.content.map((part) => part.text ?? '').join('')
			if (last.role === 'user' && said.includes('ask same'))
				return fauxAssistantMessage([fauxToolCall('send', {to: 'same@desk', body: 'from ' + name})], {stopReason: 'toolUse'})
			return fauxAssistantMessage([fauxText(last.role === 'toolResult' ? 'posted' : name)])
		}
		faux.setResponses(Array.from({length: 50}, () => reply))
		pi.registerProvider(faux.provider)
	}
}`,
)
await runner('desk', { env: { PI_CODING_AGENT_DIR: agentDir } })
const modelOf = async (id) => (await view(id)).agents.find((agent) => !agent.to?.name)?.to?.model

// Both providers have run `same` here, so neither is the one model of that id the runner knows
for (const provider of ['alpha', 'beta']) {
	const id = await createThread(`${provider} by name`)
	await sendEntry(id, 'hi', `${provider}/same@desk`)
	await answered(id)
}

const nobody = await createThread('nothing in use')
const refused = await sendEntry(nobody, 'hi', 'same@desk')
const said = refused.json.error ?? ''
check(
	refused.status >= 400 &&
		said.includes('alpha/same@desk') &&
		said.includes('beta/same@desk') &&
		!/Error:/.test(said) &&
		!said.startsWith('desk:'),
	'with no provider in use, a shared name is refused with the choices written out',
	JSON.stringify(refused),
)

const switched = await createThread('a person switches by name')
await sendEntry(switched, 'hi', 'alpha/alpha-own@desk')
await answered(switched)
await sendEntry(switched, 'again', 'same@desk')
const thread = await answered(switched, 2)
check(
	(await modelOf(switched)) === 'alpha/same' &&
		thread &&
		answers(thread).at(-1)?.data.body === 'alpha',
	"a person naming a shared model gets it from the thread's agent's provider",
	JSON.stringify({ model: await modelOf(switched), last: thread?.entries.at(-1)?.data }),
)

const asker = await createThread('an agent asks by name')
await sendEntry(asker, 'ask same', 'beta/beta-own@desk')
await answered(asker)
const child = await until(async () =>
	(await api('GET', '/api/threads')).json.find((row) => row.parent === asker),
)
const childThread = child && (await answered(child.id))
check(
	child &&
		(await modelOf(child.id)) === 'beta/same' &&
		answers(childThread).at(-1)?.data.body === 'beta',
	'an agent naming a shared model gets it from its own provider',
	JSON.stringify({ child, model: child && (await modelOf(child.id)) }),
)

let filters
let catalogs = 0
await scriptedRunner(
	'laptop',
	({ messages }) => {
		const last = messages.at(-1)
		return last.role === 'toolResult' ? say(text(last)) : call('runners', filters)
	},
	{
		ops: {
			available: async () => {
				catalogs++
				return { available: ['echo/echo', 'relay/beta/same'] }
			},
		},
	},
)
await api('GET', '/api/runners')
check(catalogs === 0, 'listing runners does not fetch catalogs')
const rows = (await api('GET', '/api/runners?name=laptop')).json
check(
	rows.length === 1 &&
		rows[0].name === 'laptop' &&
		rows[0].cached === false &&
		rows[0].available.join() === 'echo/echo,relay/beta/same',
	'a runner lookup without a model returns the live catalog on its runner row',
	JSON.stringify(rows),
)
const addresses = (await api('GET', '/api/runners?name=laptop&model=relay/sam')).json
check(
	addresses.length === 1 && addresses[0] === 'relay/beta/same@laptop',
	'a model lookup gives only send-ready addresses',
	JSON.stringify(addresses),
)
const lookup = async (args) => {
	filters = args
	const id = await createThread('Find a model')
	await sendEntry(id, 'look up', 'echo/echo@laptop')
	return answers(await answered(id))[0].data.body
}
const before = catalogs
const machines = await lookup({})
const laptop = await lookup({ name: 'laptop' })
check(
	machines.includes('desk') &&
		machines.includes('laptop') &&
		!/alpha-own|beta\/same/.test(machines) &&
		laptop.includes('laptop') &&
		laptop.includes('echo/echo') &&
		!/desk|beta\/same/.test(laptop) &&
		catalogs === before,
	'listing machines, together or by name, skips model catalogs',
	JSON.stringify({ machines, laptop, catalogs }),
)
const all = await lookup({ model: 'SAM' })
check(
	['alpha/same@desk', 'beta/same@desk', 'relay/beta/same@laptop'].every((to) => all.includes(to)) &&
		!/own|echo/.test(all),
	'a partial model name finds every matching address across runners and providers',
	all,
)
const one = await lookup({ name: 'desk', model: 'beta/sam' })
check(one.trim() === 'beta/same@desk', 'a runner and provider narrow the same lookup', one)
const desk = await lookup({ name: 'desk', catalog: true })
check(
	desk.includes('alpha-own') && !desk.includes('laptop'),
	'a catalog can be requested for just one runner',
	desk,
)
const missing = await lookup({ model: 'missing' })
check(
	missing && !/same|echo|own/.test(missing),
	'a miss never falls back to the full catalog',
	missing,
)
done()
