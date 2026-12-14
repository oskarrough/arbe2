/** MODULES=+bots,+dreams: a bot's learned loads above its line and not below, changes by exact edits, keeps
 * every save as a version that can be put back; dreams give it a thread of its own where it can rewrite itself */
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript'
import {
	answered,
	api,
	call,
	check,
	createThread,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	until,
	view,
} from './lib.js'

await server({ MODULES: '+bots,+dreams' })
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((message) => message.role !== 'system')
	return last.role === 'user' && text(last) === 'ask me'
		? call('ask_person', { body: 'Which harbour?\nPortsmouth or Plymouth?' })
		: say('ok')
})
const made = await api('POST', '/api/bots', {
	name: 'bot1',
	to: 'echo/echo@laptop',
	instructions: 'Answer like a pirate.',
})
const home = made.json.home
const candidates = Array.from(
	{ length: 10 },
	(_, at) => `- Candidate ${at} · seen ${at + 1}× · last 12-0${at}`,
).join('\n')
const first = `- Keep answers to one line · "shorter please" (oskar) · 12/34\n---\n- Maybe lead with the number\n${candidates}`
await api('POST', '/api/bots', { name: 'bot1', learned: first })

await sendEntry(home, 'hi', 'bot1')
await answered(home)
const conversation = (await api('GET', `/api/threads/${home}`)).json.agents[0].conversation
const told = (await api('GET', `/api/conversations/${conversation}/prompt`)).json
const prompt = told.sections.map((section) => section.text).join('\n')
check(
	told.sections.some(
		(section) => section.key === 'bot-learned' && section.text.includes('Keep answers to one line'),
	) &&
		prompt.includes('Candidate 9') &&
		prompt.includes('Candidate 1 ') &&
		!prompt.includes('Candidate 0') &&
		!prompt.includes('Maybe lead with the number'),
	'what it learned above the line loads into its request, then the candidates seen most, ten lines in all',
	JSON.stringify(told.sections.find((section) => section.key === 'bot-learned')),
)

const edited = await api('POST', '/api/bots', {
	name: 'bot1',
	doc: 'learned',
	edits: [{ oldText: 'Maybe lead with the number', newText: 'Lead with the number' }],
})
const missed = await api('POST', '/api/bots', {
	name: 'bot1',
	doc: 'learned',
	edits: [{ oldText: 'not there', newText: 'x' }],
})
check(
	edited.json.learned === first.replace('Maybe lead', 'Lead') &&
		edited.json.instructions === 'Answer like a pirate.' &&
		missed.status >= 400,
	'an exact edit changes only its own text, and one whose text is not there changes nothing',
	JSON.stringify([edited.json, missed.json]),
)

const versions = (await api('GET', '/api/bots?versions=bot1&doc=learned')).json
const restored = await api('POST', '/api/bots', {
	name: 'bot1',
	doc: 'learned',
	restore: versions.at(-1).n,
})
check(
	versions.length === 2 &&
		versions[0].text === edited.json.learned &&
		versions[1].text === first &&
		restored.json.learned === first,
	'each save is a version, newest first, and an old one can be put back',
	JSON.stringify([versions, restored.json]),
)

const dreams = await api('POST', '/api/dreams', { bot: 'bot1', at: '04:30' })
const thread = dreams.json.thread
const [listed] = (await api('GET', '/api/dreams')).json
const opened = (await api('GET', `/api/threads/${thread}`)).json
check(
	listed?.thread === thread &&
		listed.tasks.length === 1 &&
		listed.tasks[0].schedule.times[0] === '04:30' &&
		typeof listed.tasks[0].script === 'string' &&
		opened.parent === home &&
		opened.agents.some((agent) => agent.name === 'bot1'),
	"dreams make a thread under the bot's home with the bot in it, and one nightly task there with a script",
	JSON.stringify([dreams.json, listed, opened.agents]),
)

const port = await createThread('harbour')
await sendEntry(port, 'ask me', 'bot1')
const question = await until(async () => {
	const row = await view(port)
	return !row.busy && row.entries.find((entry) => entry.data.waitingOnPerson)
})
await api('POST', `/api/threads/${port}/inbox`, { dismiss: question.id })
await api('POST', '/api/schedule', {
	edit: dreams.json.task,
	script: `post(JSON.parse(await tools.dream_gate({ after: ${question.id} })).found || 'nothing')`,
})
await api('POST', '/api/schedule', { run: dreams.json.task })
const night = await answered(thread)
const found = night.entries.find((entry) => entry.data.scheduledTask)?.data.found
check(
	found?.includes('Which harbour?') &&
		!found.includes('Portsmouth') &&
		!found.includes('correction'),
	"a bot's dream sees its dismissed question by subject, not as a correction",
	JSON.stringify(found),
)

const there = opened.agents.find((agent) => agent.name === 'bot1').conversation
const dreaming = (await api('GET', `/api/conversations/${there}/prompt`)).json
check(
	dreaming.tools.some((tool) => tool.name === 'bot') &&
		!dreaming.tools.some((tool) => ['threads', 'send'].includes(tool.name)) &&
		dreaming.sections.some((section) => section.key === 'dreams'),
	'in its dreams thread the bot can rewrite itself, reads what a dream does, and reads no other thread',
	JSON.stringify([dreaming.tools.map((tool) => tool.name), dreaming.sections.map((s) => s.key)]),
)

await scriptedRunner('cheap', (request) => {
	const last = request.messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') return say(last.isError ? `failed: ${text(last)}` : 'set')
	if (/move dreams/.test(text(last)))
		return call('codemode', { code: "return await tools.dreams({ bot: 'bot1', at: '03:15' })" })
	if (/forget the last lesson/.test(text(last)))
		return call('bot', { doc: 'learned', edits: [{ oldText: '\n- Old lesson', newText: '' }] })
	if (/stage a lesson/.test(text(last))) {
		const shown = getCurrentSystemPrompt(request.messages).split('\n').includes('---')
		return call('bot', {
			doc: 'learned',
			edits: [{ oldText: shown ? '---' : '', newText: '---\n- New lesson' }],
		})
	}
	const grow = /add a rule/.test(text(last))
	if (grow || /cut a rule/.test(text(last)))
		return call('bot', {
			doc: 'instructions',
			edits: [
				grow
					? { oldText: 'Answer like a pirate.', newText: 'Answer like a pirate.\nAlways land.' }
					: { oldText: '\nSay arr.', newText: '' },
			],
		})
	return say('ok')
})
const again = await api('POST', '/api/dreams', {
	bot: 'bot1',
	at: '05:00',
	model: 'echo/echo@cheap',
})
const [now] = (await api('GET', '/api/dreams')).json
check(
	again.json.thread === thread &&
		again.json.task === dreams.json.task &&
		now.tasks.length === 1 &&
		now.tasks[0].schedule.times[0] === '05:00',
	'turning dreams on again keeps the thread and moves its one task',
	JSON.stringify(now),
)

await sendEntry(thread, 'hi again', 'bot1')
await answered(thread, 2)
const runsOn = (await api('GET', `/api/threads/${thread}`)).json.agents.find(
	(agent) => agent.name === 'bot1',
)
const stillHome = (await api('GET', `/api/bots`)).json.find((bot) => bot.name === 'bot1')
check(
	runsOn.to.runner === 'cheap' && stillHome.to.runner === 'laptop',
	'a bot can dream on another model, and still works on its own everywhere else',
	JSON.stringify([runsOn.to, stillHome.to]),
)

await api('POST', '/api/bots', { name: 'bot2', to: 'echo/echo@laptop' })
const both = await Promise.all([
	api('POST', '/api/dreams', { bot: 'bot2' }),
	api('POST', '/api/dreams', { bot: 'bot2' }),
])
const twice = (await api('GET', '/api/dreams')).json.find((one) => one.bot === 'bot2')
check(
	both[0].json.task === both[1].json.task && twice?.tasks.length === 1,
	'two starts at once leave one task',
	JSON.stringify([both.map((one) => one.json), twice]),
)

await api('POST', '/api/bots', { name: 'bot1', instructions: 'Answer like a pirate.\nSay arr.' })
await sendEntry(thread, 'add a rule', 'bot1')
await answered(thread, 3)
await sendEntry(thread, 'cut a rule', 'bot1')
await answered(thread, 4)
const answersThere = (await api('GET', `/api/threads/${thread}`)).json.entries
	.filter((entry) => entry.data.answer)
	.map((entry) => entry.data.body)
const cut = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'bot1')
check(
	/only cuts from your instructions/.test(answersThere.at(-2)) &&
		cut.instructions === 'Answer like a pirate.',
	'in its dreams a bot may cut its instructions but never add to them',
	JSON.stringify([answersThere.slice(-2), cut.instructions]),
)

await api('POST', '/api/bots', { name: 'bot1', learned: '---\n- Old lesson' })
await sendEntry(thread, 'forget the last lesson', 'bot1')
await answered(thread, 5)
await sendEntry(thread, 'stage a lesson', 'bot1')
await answered(thread, 6)
const staged = (await api('GET', '/api/bots')).json.find((bot) => bot.name === 'bot1')
check(
	staged.learned === '---\n- New lesson',
	'a dream can stage a lesson after forgetting the last one',
)
check(
	dreaming.sections.find((section) => section.key === 'dreams').text.includes(first),
	'a dream sees the exact text it can edit, including the divider',
)

const asking = await createThread('dreams for me')
await sendEntry(asking, 'move dreams', 'echo/echo@cheap')
await answered(asking)
const moved = (await api('GET', '/api/dreams')).json[0].tasks
check(
	moved.length === 1 && moved[0].schedule.times[0] === '03:15',
	"an agent can start or move a bot's dreams for a person",
	JSON.stringify(moved),
)

done()
