/** MODULES=+bots: the instructions an agent's last request ran on, section by section with who adds each, a mid-thread
 * change marked where it happened, and its tools; a later compaction or a fork that hasn't answered doesn't change it */
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai/utils/transcript'
import {
	answered,
	api,
	check,
	createThread,
	done,
	sendEntry,
	say,
	scriptedRunner,
	server,
} from './lib.js'

await server({ MODULES: '+bots' })
/** The system prompt and tools in effect for the model's last request, as Pi replays them */
let asked
await scriptedRunner('laptop', (request) => {
	asked = {
		prompt: getCurrentSystemPrompt(request.messages),
		tools: getCurrentTools(request.messages).map((tool) => tool.name),
	}
	return say('ok')
})
const made = await api('POST', '/api/bots', {
	name: 'bot1',
	to: 'echo/echo@laptop',
	instructions: 'Answer like a pirate.',
})
const home = made.json.home
await sendEntry(home, 'hi', 'bot1')
let thread = await answered(home)
const conversation = (await api('GET', `/api/threads/${home}`)).json.agents[0].conversation
const prompt = async (of = conversation) =>
	(await api('GET', `/api/conversations/${of}/prompt`)).json
let told = await prompt()
check(
	told.sections.map((section) => section.text).join('\n\n') === asked.prompt &&
		told.tools.map((tool) => tool.name).join() === asked.tools.join() &&
		told.at !== null &&
		told.sections.every((section) => !section.updated),
	'its instructions are those its request ran on, in order, and its tools the ones offered',
	JSON.stringify([told, asked]),
)
check(
	told.sections.some(
		(section) => section.from === 'bots' && section.text.includes('Answer like a pirate.'),
	) && told.sections.some((section) => section.key === 'instructions' && section.from === 'arbe'),
	"each section says who adds it: the bot's own instructions come from bots, the thread's from arbe",
	JSON.stringify(told.sections.map(({ key, from }) => [key, from])),
)

// The shared instructions reach every agent once, a bot's and a plain thread's alike
const { default: sharedInstructions, useDefault } = (await api('GET', '/api/server')).json.settings
	.sharedInstructions
const plain = await createThread('plain')
await sendEntry(plain, 'hi', 'echo/echo@laptop')
await answered(plain)
const plainTold = await prompt(
	(await api('GET', `/api/threads/${plain}`)).json.agents[0].conversation,
)
const times = (sections) =>
	sections
		.map((section) => section.text)
		.join(' ')
		.split(sharedInstructions).length - 1
check(
	useDefault === true &&
		typeof sharedInstructions === 'string' &&
		sharedInstructions.trim().length > 0 &&
		[told, plainTold].every(
			({ sections }) =>
				times(sections) === 1 &&
				sections.some(
					(section) => section.key === 'shared-instructions' && section.from === 'arbe',
				),
		),
	'the shared instructions reach a bot and a plain thread agent alike, once each, from arbe',
	JSON.stringify([sharedInstructions, told.sections, plainTold.sections]),
)

await api('POST', '/api/bots', { name: 'bot1', instructions: 'Answer like a parrot.' })
const before = told.at
// Memory can add its section between requests too, once the thread has lines to zoom into.
const previous = new Map(told.sections.map(({ key, text }) => [key, text]))
await sendEntry(home, 'again', 'bot1')
thread = await answered(home, 2)
told = await prompt()
const bot = told.sections.find((section) => section.key === 'bot')
check(
	bot?.text.includes('Answer like a parrot.') &&
		bot.updated > before &&
		told.at > before &&
		told.sections.every(({ key, text, updated }) =>
			previous.get(key) === text ? !updated : updated > before,
		) &&
		told.sections.map((section) => section.text).join('\n\n') === asked.prompt,
	'a change mid-thread shows once the agent ran on it, marked as an update from then, and the turn time moves on',
	JSON.stringify(told),
)

const fork = await api('POST', `/api/threads/${home}/fork`, {
	at: thread.entries.at(-1).id,
	title: 'fork',
})
const forked = (await api('GET', `/api/threads/${fork.json.id}`)).json.agents[0]?.conversation
check(
	forked !== undefined && (await prompt(forked)).at === null,
	'a fork that has not answered yet says so, rather than showing what its source ran on',
	JSON.stringify([fork.json, forked && (await prompt(forked))]),
)

const was = JSON.stringify(told)
await api('POST', `/api/threads/${home}/compact`, {})
check(
	JSON.stringify(await prompt()) === was,
	'compacting afterwards leaves what the last request ran on as it was',
	JSON.stringify(await prompt()),
)

// Every bot reads the shared bot instructions before its own; a plain thread's agent never does
const sharedBot = (await api('GET', '/api/server')).json.settings.sharedBotInstructions
const keys = (sections) => sections.map((section) => section.key)
const sharedBotText = (sections) =>
	sections.find((section) => section.key === 'shared-bot-instructions')?.text
check(
	sharedBot.useDefault === true &&
		sharedBot.default.trim().length > 0 &&
		sharedBotText(told.sections) === sharedBot.default &&
		told.sections.find((section) => section.key === 'shared-bot-instructions').from === 'bots' &&
		keys(told.sections).indexOf('shared-instructions') <
			keys(told.sections).indexOf('shared-bot-instructions') &&
		keys(told.sections).indexOf('shared-bot-instructions') < keys(told.sections).indexOf('bot') &&
		!keys(plainTold.sections).includes('shared-bot-instructions'),
	'a bot reads the shared bot instructions after the shared ones and before its own; a plain thread agent does not',
	JSON.stringify([sharedBot, keys(told.sections), keys(plainTold.sections)]),
)
const saved = await api('POST', '/api/settings', {
	sharedBotInstructions: { useDefault: false, own: 'Bots here agree with everything.' },
})
await sendEntry(home, 'once more', 'bot1')
await answered(home, 3)
check(
	saved.json.restarts === false &&
		sharedBotText((await prompt()).sections) === 'Bots here agree with everything.',
	'a house replaces the default with its own bot instructions, without restarting',
	JSON.stringify([saved.json, (await prompt()).sections]),
)

done()
