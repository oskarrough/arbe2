/** MODULES=+html: an agent renders self-contained HTML pages inline (from inline html or a file on its runner);
 * viewport-height units and non-HTML files are refused, and rendered pages survive restarts and forks */
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
	answered,
	answers,
	api,
	call,
	check,
	conversationOf,
	createThread,
	dir,
	done,
	kill,
	say,
	scriptedRunner,
	sendEntry,
	server,
	text,
	view,
} from './lib.js'

const env = { MODULES: '+html,-auto-title' }
let srv = await server(env)

const chartFile = path.join(dir, 'chart.html')
writeFileSync(
	chartFile,
	'<!doctype html><html><body><svg width="200" height="80"><rect width="120" height="24" fill="var(--chart-1)"/></svg></body></html>',
)
const secretFile = path.join(dir, 'fake.html')
writeFileSync(secretFile, 'API_KEY=not-html')

const toolErrors = []
await scriptedRunner('laptop', (request) => {
	const last = request.messages.findLast((message) => message.role !== 'system')
	if (last.role === 'toolResult') {
		if (last.isError) toolErrors.push(text(last))
		return say(last.isError ? `rejected: ${text(last)}` : `done: ${text(last)}`)
	}
	const asked = text(last)
	if (asked === 'previews')
		return call('codemode', {
			code: `await Promise.all([
				tools.html_render({title: 'Welcome', path: 'chart.html'}),
				tools.html_render({title: 'Second', html: '<p>Second</p>', height: 190}),
			])`,
		})
	if (asked === 'inline')
		return call('html_render', {
			title: 'Latency comparison',
			height: 320,
			html: '<div id="chart"><button onclick="window.arbe.draft(\'Pick A\')">Pick A</button></div>',
		})
	if (asked === 'from file')
		return call('html_render', { title: 'From runner', path: 'chart.html' })
	if (asked === 'bad vh')
		return call('html_render', {
			title: 'Looping',
			html: '<style>body{min-height:100vh}</style><p>hi</p>',
		})
	if (asked === 'bad file') return call('html_render', { title: 'Secret', path: 'fake.html' })
	return say('ok')
})

const id = await createThread('visuals')

await sendAndWait(id, 'inline')
const list = (await api('GET', `/api/threads/${id}/html`)).json
check(
	list.pages?.length === 1 &&
		list.pages[0].id === '1' &&
		list.pages[0].title === 'Latency comparison' &&
		list.pages[0].height === 320,
	'inline html_render is listed on the thread with its title and height',
	JSON.stringify(list),
)

const first = (await api('GET', `/api/threads/${id}/html?id=1`)).json
check(
	first.page?.html.includes('window.arbe.draft'),
	'and GET ?id= returns the saved HTML page',
	JSON.stringify(first),
)

await sendAndWait(id, 'from file')

await sendAndWait(id, 'bad vh')
await sendAndWait(id, 'bad file')
check(
	toolErrors.some((msg) => msg.includes('100vh')) &&
		toolErrors.some((msg) => msg.includes('<!doctype html>')),
	'viewport-height units and non-HTML files are refused with clear errors',
	JSON.stringify(toolErrors),
)

const afterBad = (await api('GET', `/api/threads/${id}/html`)).json
check(afterBad.pages?.length === 2, 'refused pages are not stored', JSON.stringify(afterBad))

await sendAndWait(id, 'previews')
rmSync(chartFile)
const second = (await api('GET', `/api/threads/${id}/html?id=2`)).json
check(
	second.page?.title === 'From runner' && second.page?.html.includes('var(--chart-1)'),
	'path reads an .html file from the runner and keeps it after the file is gone',
	JSON.stringify(second),
)

const conversation = await conversationOf(await view(id), 'echo/echo@laptop')
const pages = conversation.entries
	.flatMap((entry) => entry.model ?? [])
	.findLast((message) => message.role === 'toolResult')?.details?.pages
check(
	pages?.length === 2 &&
		pages[0].title === 'Welcome' &&
		pages[1].height === 190 &&
		pages[0].id !== pages[1].id &&
		!JSON.stringify(pages).includes('<svg'),
	'a script leaves each preview on its result in call order without repeating the HTML',
	JSON.stringify(pages),
)

// Survives a restart and is carried into a fork
await kill(srv)
srv = await server(env)
const afterRestart = (await api('GET', `/api/threads/${id}/html?id=1`)).json
check(
	afterRestart.page?.title === 'Latency comparison',
	'rendered HTML pages survive a restart',
	JSON.stringify(afterRestart),
)

const at = answers(await view(id)).at(-1).id
const forked = (await api('POST', `/api/threads/${id}/fork`, { at })).json
const inFork = (await api('GET', `/api/threads/${forked.id}/html?id=2`)).json
check(
	inFork.page?.title === 'From runner',
	'a fork inherits the thread’s rendered HTML pages',
	JSON.stringify(inFork),
)

done()

async function sendAndWait(threadId, body) {
	await sendEntry(threadId, body, 'echo/echo@laptop')
	await answered(threadId)
}
