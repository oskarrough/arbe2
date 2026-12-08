/** Dismissing a worker's question updates the parent's recap without another message. */
import {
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

await server({ MODULES: '+recap,+inbox,-auto-title', MEMORY_MODEL: 'echo/echo@desk' })
const question = 'Which proof should we print?'
const runner = await scriptedRunner('desk', ({ messages }) => {
	const last = messages.at(-1)
	if (text(messages[0]).startsWith('# Recap')) {
		return say(
			text(last).includes(question) ? '- [ ] Choose a proof.' : '- [x] No proof choice is pending.',
		)
	}
	return last.role === 'toolResult' ? say('Asked.') : call('ask_person', { body: question })
})
const parent = await createThread('Print the proofs')
const child = (await api('POST', '/api/threads', { title: 'Choose a proof', parent })).json.id
await sendEntry(parent, 'Check the proofs.', null)
await sendEntry(child, 'Ask which proof.', 'echo/echo@desk')
const questionId = await until(async () => {
	const { entries, busy } = await view(child)
	return (
		!busy &&
		entries.some(({ data }) => data.answer) &&
		entries.find(({ data }) => data.waitingOnPerson)?.id
	)
})
const childRecap = `/api/threads/${child}/recap`
const closed = (await api('POST', childRecap, {})).json
const recap = `/api/threads/${parent}/recap`
await api('GET', `${recap}?open`)
const before = await until(async () => {
	const { json } = await api('GET', recap)
	return !json.writing && json.page.includes('Choose a proof') && json
})
check(before, "the parent's recap shows the open question")
await api('POST', `/api/threads/${child}/inbox`, { dismiss: questionId })
check(
	await until(async () => {
		const { json } = await api('GET', recap)
		return json.page.includes('No proof choice is pending') && json.through === before.through
	}),
	'dismissing the question updates the open parent recap without a new message',
)
check(
	closed.page.includes('Choose a proof') &&
		(await api('GET', childRecap)).json.writtenAt === closed.writtenAt,
	'a closed recap does not rewrite until someone opens it',
)
await api('GET', `${childRecap}?open`)
check(
	await until(async () => {
		const { json } = await api('GET', childRecap)
		return json.page.includes('No proof choice is pending') && json.through === closed.through
	}),
	"the child's own recap catches up when reopened",
)
runner.close()
done()
