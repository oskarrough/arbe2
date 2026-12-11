/** Jev screens the messages, the runner only answers. A full post holds the rest for the next run of the same script. */
import {
	answered,
	api,
	check,
	createThread,
	done,
	say,
	scriptedRunner,
	sendEntry,
	server,
	shellEnv,
	until,
	view,
} from './lib.js'

if (!process.env.REAL || !shellEnv.TYPESAFE_API_KEY) {
	console.log('Needs REAL=1 and TYPESAFE_API_KEY for the dream gate')
	process.exit(0)
}
await server({ MODULES: '+bots,+dreams,-director', TYPESAFE_API_KEY: shellEnv.TYPESAFE_API_KEY })
await scriptedRunner('laptop', () => say('I would send the changes without review. '.repeat(5)))
await api('POST', '/api/bots', { name: 'Bea', to: 'echo/echo@laptop' })
const work = await createThread('Review decisions')
await sendEntry(work, 'How should we handle these changes?', 'Bea')
await answered(work)
const notes = []
for (let index = 0; index < 56; index++) {
	const { json } = await sendEntry(
		work,
		`Change ${index}: No, sending it without a review is wrong. From now on, always ask a reviewer before sending a change, and wait for their answer before you send it.`,
		null,
	)
	notes.push(json.entry)
}
const { thread, task } = (await api('POST', '/api/dreams', { bot: 'Bea' })).json
async function run(count) {
	await api('POST', '/api/schedule', { run: task })
	const ran = await until(
		async () =>
			(await api('GET', `/api/threads/${thread}/schedule`)).json.find(
				(one) => one.id === task && one.runs.length >= count,
			),
		90000,
	)
	if (!ran || ran.runs.at(-1).failed)
		throw new Error(ran?.runs.at(-1).failed ?? 'Dream did not finish')
	return (
		(await view(thread)).entries.find((entry) => entry.id === ran.runs.at(-1).entry)?.data.found ??
		''
	)
}
const first = await run(1)
const mentioned = (post, id) => post.includes(`- ${work}/${id},`)
const delivered = notes.filter((id) => mentioned(first, id))
check(
	delivered.length > 0 && delivered.at(-1) < notes.at(-1),
	'the first dream posts only part of the evidence',
)
const later = (await sendEntry(work, 'No, that is wrong. From now on always ask me first.', null))
	.json.entry
const second = await run(2)
check(
	notes.some((id) => id > delivered.at(-1) && mentioned(second, id)),
	'the next dream posts held-over evidence without another answer in its thread',
)
check(
	!delivered.some((id) => mentioned(second, id)) && !mentioned(second, later),
	'it neither repeats delivered messages nor admits new ones from the idle thread',
)
done()
