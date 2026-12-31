/** Scripted echo responses for the scratch server; the runner and its tools are real. */
import {
	fauxAssistantMessage,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux'
import { setTimeout as wait } from 'node:timers/promises'
import { messageText as text } from '../client/message-text.js'

const say = (body) => fauxAssistantMessage([fauxText(body)])
const call = (name, args) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: 'toolUse' })

export const personas = {
	bot1: 'a careful reviewer',
	bot2: 'a blunt engineer',
	bot3: 'a curious designer',
}

function botReply(request, body) {
	const system = JSON.stringify(request.messages.filter((m) => m.role === 'system'))
	const name = /You are the bot (\w+)/.exec(system)?.[1]
	if (!name) return undefined
	const handed = body.split(/\n\n(?=<message from=")|(?<=\n<\/message>)\n\n/).filter(Boolean)
	const newest = (handed.at(-1) ?? '').replace(/\n/g, ' ').slice(0, 120)
	return say(`${name} (${personas[name]}) got ${handed.length}, newest "${newest}"`)
}

function directorReply(ask) {
	const message = (
		ask.split(/New messages?:\n/)[1]?.split('\n\nCandidates:')[0] ?? ''
	).toLowerCase()
	if (/\b(you all|everyone|all of you)\b/.test(message))
		return say(JSON.stringify({ choice: 'all', confidence: 0.9, reason: 'they asked everyone' }))
	const name = Object.keys(personas).find((bot) =>
		message.includes(personas[bot].split(' ').pop().slice(0, 6)),
	)
	return say(
		JSON.stringify(
			name
				? {
						choice: name,
						confidence: 0.8,
						reason: `it's about ${personas[name].split(' ').pop()}s`,
					}
				: { choice: 'nobody', confidence: 0.7, reason: 'nothing for them' },
		),
	)
}

const demoHtml = (title) => `<!doctype html><html><head><style>
body{font-family:var(--font-text);color:var(--ink)}.card{background:var(--tint);border:1px solid var(--line);border-radius:var(--radius);padding:16px;display:flex;flex-direction:column;gap:12px}
.bars{display:grid;gap:8px}.row{display:grid;grid-template-columns:72px 1fr 40px;align-items:center;gap:10px;font-family:var(--font-mono);font-size:12px}.bar{height:14px;border-radius:4px}
.actions{display:flex;flex-wrap:wrap;gap:8px}button{border:1px solid var(--line);background:transparent;color:var(--ink);border-radius:var(--radius-small);padding:6px 12px;font:inherit;font-size:13px;cursor:pointer}button:hover{background:var(--tint)}
</style></head><body><div class="card"><strong>${title.replace(/[<>&]/g, '')}</strong>
<div class="bars"><div class="row"><span>Option A</span><div class="bar" style="width:82%;background:var(--chart-1)"></div><span>82%</span></div><div class="row"><span>Option B</span><div class="bar" style="width:64%;background:var(--chart-2)"></div><span>64%</span></div></div>
<div class="actions"><button type="button" id="pick-a">Use Option A</button><button type="button" id="pick-b">Use Option B</button><button type="button" id="grow">More details</button></div>
<div id="extra" hidden style="color:var(--mute);font-size:12px">Extra interactive detail that grows the inline frame smoothly.</div></div>
<script>document.getElementById('pick-a').addEventListener('click',()=>window.arbe.draft('Let us go with Option A.'));document.getElementById('pick-b').addEventListener('click',()=>window.arbe.draft('Let us go with Option B.',{replace:true}));document.getElementById('grow').addEventListener('click',()=>{const el=document.getElementById('extra');el.hidden=!el.hidden;});</script></body></html>`

const TOOL_REPLIES = {
	ask_person: () => 'Asked; waiting for your answer.',
	notes: (body) => body,
	search: (body) => body,
	bot: () => 'Instructions changed.',
	place: (body, isError) => (isError ? body : 'Offered.'),
	html_render: (body, isError) => (isError ? `failed: ${body}` : 'Rendered.'),
	schedule: (body, isError) =>
		body.includes('/hooks/') ? body : isError ? `failed: ${body}` : 'Scheduled.',
}

/** A message whose first line is "sleep <seconds>" holds the answer back that long; stopping ends the wait. */
export async function tryEcho(request, options) {
	const latest = request.messages.at(-1)
	const seconds =
		latest.role === 'user' &&
		/^sleep (\d+(?:\.\d+)?)[^\S\n]*(?:\n|$)/.exec(text(latest).trim())?.[1]
	if (seconds)
		await wait(Number(seconds) * 1000, undefined, { signal: options?.signal }).catch(() => {})
	return reply(request)
}

function reply(request) {
	const first = text(request.messages[0] ?? { content: '' })
	const latest = request.messages.at(-1)
	const body = text(latest)
	const trimmed = body.trim()

	if (first.startsWith('You choose who answers')) return directorReply(body)
	if (first.startsWith('You are a title generator')) return say('Echo title')

	if (latest.role === 'user') {
		if (body.startsWith('bot append ')) return call('bot', { append: body.slice(11) })
		if (body.startsWith('bot ')) return call('bot', { instructions: body.slice(4) })
		if (/(?:^|\n)think /.test(body))
			return fauxAssistantMessage([
				fauxThinking(
					body
						.split(/(?:^|\n)think /)
						.pop()
						.replace(/\n<\/message>$/, ''),
				),
				fauxText('Thought about it.'),
			])
		if (/^fail(?:\s|$)/.test(trimmed))
			return fauxAssistantMessage([], {
				stopReason: 'error',
				errorMessage: trimmed.slice(5) || 'the model failed, on purpose',
			})
		if (body.startsWith('ask ')) return call('ask_person', { body: body.slice(4) })
		const noted = /^(note|tick) (.+)$/s.exec(body)
		if (noted)
			return call(
				'notes',
				noted[1] === 'note' ? { add: [`- [ ] ${noted[2]}`] } : { tick: [noted[2]] },
			)
		const inboxPlace = /^place (above-inbox|inbox) (.+)$/.exec(trimmed)
		if (inboxPlace) return call('place', { at: inboxPlace[1], name: inboxPlace[2] })
		const place = /^place (bell|clock|pin|note) (.+)$/.exec(trimmed)
		if (place) return call('place', { icon: place[1], name: place[2] })
		const widget = /^widget (.+?)\n([\s\S]+)$/.exec(trimmed)
		if (widget) return call('html_render', { name: widget[1], html: widget[2] })
		const htmlPath = /^html path (.+?)(?:\naudio (.+))?$/s.exec(trimmed)
		if (htmlPath)
			return call('html_render', {
				title: 'From file',
				path: htmlPath[1].trim(),
				audio: htmlPath[2]?.trim(),
			})
		const htmlTitle = /^html (.+)$/s.exec(trimmed)
		if (htmlTitle)
			return call('html_render', {
				title: htmlTitle[1].trim(),
				html: demoHtml(htmlTitle[1].trim()),
			})
		if (body.startsWith('search ')) return call('search', { query: body.slice(7) })

		const unwrapped = body.replace(/^<message from="[^"]*">\n|\n<\/message>$/g, '')
		const hooked = /^schedule on (\S+) (.+)$/s.exec(unwrapped)
		if (hooked) return call('schedule', { on: hooked[1], instructions: hooked[2] })
		const clocked = /^schedule (daily|[a-z,]+) (\d{1,2}:\d{2}(?:,\d{1,2}:\d{2})*) (.+)$/s.exec(
			unwrapped,
		)
		if (clocked)
			return call('schedule', {
				times: clocked[2].split(','),
				...(clocked[1] === 'daily' ? {} : { days: clocked[1].split(',') }),
				instructions: clocked[3],
			})
		const timed = /^schedule (every )?(\S+) (.+)$/s.exec(unwrapped)
		if (timed)
			return call('schedule', { [timed[1] ? 'every' : 'in']: timed[2], instructions: timed[3] })
	}

	if (latest.role === 'toolResult' && Object.hasOwn(TOOL_REPLIES, latest.toolName))
		return say(TOOL_REPLIES[latest.toolName](body, latest.isError))

	// "hands" runs `uname -n; pwd` on every online runner in one turn; "hands slow" sleeps first.
	const hands = request.messages.findLast(
		(m) => m.role === 'user' && /(?:^|\n)hands\b/.test(text(m)),
	)
	if (hands && latest === hands) return call('runners', {})
	if (hands && latest.role === 'toolResult' && latest.toolName === 'runners')
		return fauxAssistantMessage(
			body
				.split('\n')
				.filter((line) => line.includes(', online'))
				.map((line) =>
					fauxToolCall('bash', {
						command: `${/hands slow/.test(text(hands)) ? 'sleep 5; ' : ''}uname -n; pwd`,
						runner: line.split(',')[0],
					}),
				),
			{ stopReason: 'toolUse' },
		)
	if (hands && latest.role === 'toolResult' && latest.toolName === 'bash')
		return say(
			request.messages
				.slice(request.messages.indexOf(hands))
				.filter((m) => m.role === 'toolResult' && m.toolName === 'bash')
				.map((m) => text(m).trim())
				.join('\n---\n'),
		)

	const lastUserIndex = request.messages.findLastIndex((m) => m.role === 'user')
	const lastUser = request.messages[lastUserIndex]
	const asked = lastUser ? text(lastUser) : ''
	if (asked.startsWith('shell ')) {
		if (latest === lastUser) return call('bash', { command: asked.slice(6) })
		if (latest.role === 'toolResult') return say(body.trim())
	}

	if (latest.role === 'user') {
		const bot = botReply(request, body)
		if (bot) return bot
	}

	const show = asked.match(/\bshow (\S+)/)?.[1]
	const fromAgentThread = /<message from="[^"]*" agent thread=/.test(asked)
	if (show && latest.role === 'user' && fromAgentThread) return say(`Here it is:\n\n![](${show})`)

	const step = request.messages.slice(lastUserIndex).filter((m) => m.role === 'toolResult').length
	if (step === 0)
		return fauxAssistantMessage(
			[
				fauxThinking(
					`They said "${asked.slice(0, 80)}".\nI'll start a notes file, then look around.`,
				),
				fauxToolCall('write', {
					path: 'notes.md',
					content: `# Notes\n\nasked: ${asked.slice(0, 80)}\n`,
				}),
			],
			{ stopReason: 'toolUse' },
		)
	if (step === 1) return call('read', { path: 'notes.md' })
	if (step === 2)
		return call('edit', {
			path: 'notes.md',
			edits: [{ oldText: '# Notes', newText: '# Notes, edited' }],
		})
	if (step === 3)
		return call('bash', {
			command: `${asked.includes('slow') ? 'sleep 5; ' : ''}ls -la; cat notes.md`,
		})
	if (step === 4 && /\bsend\b/.test(asked) && !fromAgentThread) {
		const targetThread = asked.match(/send to (\d+)/)
		return call('send', {
			...(targetThread
				? { thread: Number(targetThread[1]) }
				: /\bsend untitled\b/.test(asked)
					? {}
					: { title: asked.match(/\bsend titled (.+)/)?.[1].trim() ?? 'side question' }),
			body: `${asked.includes('slow') ? 'slow: ' : ''}what did you find?${show ? ` show ${show}` : ''}`,
			to: Object.keys(personas).find((name) => asked.includes(name)) ?? 'echo/try@bot',
			...(/\bsend own\b/.test(asked) ? { checkout: 'own' } : {}),
		})
	}
	return say(
		`Done. I wrote, read and edited \`notes.md\`, then ran a command:\n\n\`\`\`\n${body.slice(0, 400)}\n\`\`\`\n\n- one\n- two`,
	)
}
