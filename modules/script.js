/**
 * A scheduled task's script: it runs before each automatic run, with no model, and decides whether the run posts its
 * instructions. On by default, with schedule; MODULES=-script turns it off.
 *
 * A script is Code Mode, run as the agent the run would ask, on its runner and with its tools. It reads `input`,
 * `{state, runs, now, event?}`, and calls `post(text)` to have this run post, with `text` beside the task's
 * instructions; `done()` to end the task after this run; and `keep(value)` for the `state` its next run gets. Calling
 * none of them is a quiet run. It may not call `schedule`, so a script can't set tasks that set tasks.
 *
 * Each script run is a ScriptRun task of its own in that agent's conversation, background, so the agent never looks
 * busy and its transcript never shows it. Pi keeps it as it keeps any tool call: a restart replays the calls it
 * finished and hands a call it cut off back as interrupted, which fails the run rather than running anything twice.
 * The scheduled task waits on it and reads what it said (outcomeOf).
 *
 * post, done and keep are Code Mode's `globals`, which pi-durable marks internal: examples/61 pins them, so an upgrade
 * that breaks them fails `pnpm examples`.
 */
import { CodemodeSandbox } from '@earendil-works/pi-codemode'
import {
	defineDoc,
	defineExtension,
	defineTask,
	defineTool,
	hook,
	NestedCallDoc,
	ToolTask,
} from '@earendil-works/pi-durable'
import { createCodemodeTool } from '@earendil-works/pi-durable/codemode'
import { finished } from '../lib/durable.js'
import { errorLine } from '../lib/util.js'

export const on = true

/** The tool a script runs through: Code Mode's own, callable only by a script run */
const TOOL = 'scheduled_script'
/** How long a script may run */
const DEADLINE = 60_000
/** The longest script, kept state and posted text */
export const MOST = 16_384
/** How much of a script's output its run keeps */
const OUTPUT = 2000

/** What a script said: its post, whether it's done, and the state it kept; the ScriptRun's own doc */
const Said = defineDoc({
	kind: 'arbe.script-said',
	version: 1,
	scope: 'task',
	checkpointWhen: () => false,
	initial: () => ({}),
})

/** A script's call is `script-<ScriptRun id>/1`, and every call it makes is under it */
const callOf = (taskId) => `script-${taskId}`
export const scriptRunIdOf = (callId) =>
	Number(/^script-(\d+)(?:\/|$)/.exec(callId ?? '')?.[1]) || undefined

/** A script's call to one of its own globals, written to its ScriptRun's Said doc */
const scriptGlobal = (name, write) => ({
	name,
	execute: async (args, api, context) => {
		await api.commit(
			async (tx) => write(await tx.doc(Said, scriptRunIdOf(api.callId)), args),
			context,
		)
		return null
	},
})
const json = (value) => JSON.parse(JSON.stringify(value ?? null))
const sized = (value, what) => {
	if (JSON.stringify(value ?? null).length > MOST)
		throw new Error(`${what} is at most ${MOST} bytes`)
	return value
}

/**
 * The script's text with its deadline and `input` before it, and post, done and keep as plain functions: the script
 * needn't await them, as every call is awaited before it ends
 */
const source = (code, input) =>
	[
		`// @options: ${JSON.stringify({ timeout_ms: DEADLINE })}`,
		`const input = ${JSON.stringify(input)}`,
		`const fetch = async (url, options = {}) => {
			const { ok, status, body } = await arbe_fetch({ url, options })
			return { ok, status, text: async () => body, json: async () => JSON.parse(body) }
		}`,
		'const said = []',
		'const post = (text) => void said.push(arbe_post(text))',
		'const done = () => void said.push(arbe_done())',
		'const keep = (value) => void said.push(arbe_keep(value))',
		'const result = await (async () => {',
		code,
		'})()',
		'await Promise.all(said)',
		'return result',
	].join(String.fromCharCode(10))

/**
 * One script run: starts the script as a nested tool call of its own, waits on it, and ends with what it said, `{post?,
 * done?, state?, output}`, or `{failed, output}`
 */
export const ScriptRun = defineTask({
	name: 'arbe.script-run',
	version: 1,
	initial: () => ({ phase: 'start' }),
	phases: {
		start: ({ id, input }, rt, ctx) =>
			rt.commit(async (tx) => {
				const call = {
					type: /** @type {const} */ ('toolCall'),
					id: `${callOf(id)}/1`,
					name: TOOL,
					arguments: { code: source(input.code, input.input) },
				}
				const tool = await tx.createTask(
					ToolTask,
					{ kind: 'nested', parent: id, parentCallId: callOf(id), key: '1', call },
					{ ownership: { kind: 'task', taskId: id } },
				)
				const slot = await tx.doc(NestedCallDoc, id, '1', null)
				slot.kind = 'nested'
				slot.taskId = tool
				return {
					status: 'waiting',
					on: [tool],
					policy: 'allSettled',
					checkpoint: { phase: 'read' },
				}
			}, ctx),
		read: ({ id }, rt, ctx) =>
			rt.commit(async (tx) => {
				const { result } = json(await tx.doc(NestedCallDoc, id, '1', null))
				const said = json(await tx.doc(Said, id))
				// What it printed comes back as one string, or a list when there's more than one part
				const parts = result?.structuredOutput ?? []
				const text = (typeof parts === 'string' ? [{ type: 'text', text: parts }] : [parts].flat())
					.flatMap((item) => (item?.type === 'text' ? [item.text] : []))
					.join('')
					.replace(/^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n/, '')
					.replace(/<\/?console_output>\n?/g, '')
				const calls = (result?.details?.calls ?? [])
					.map((call) => `${call.name} ${call.status}${call.error ? `: ${call.error}` : ''}`)
					.join('\n')
				const output = [text.trim(), calls].filter(Boolean).join('\n').slice(0, OUTPUT)
				if (!result || result.isError) {
					console.error(`scheduled script ${id}:`, text, calls)
					const error = /Script error:\n([^\n]*)/.exec(text)?.[1] ?? 'its script failed'
					return finished('completed', {
						failed: errorLine(error),
						output: output.replace(/\n?Script error:[\s\S]*?(?=\n\w+ (ok|error)|$)/, ''),
					})
				}
				return finished('completed', { ...said, output })
			}, ctx),
	},
	abort: (_task, rt, ctx) => rt.commit(() => finished('aborted'), ctx),
})

/** What a finished ScriptRun said, or why it failed */
export const outcomeOf = (record) => {
	const outcome = /** @type {any} */ (record?.state)?.outcome
	if (outcome?.status === 'completed') return outcome.result
	if (outcome?.error) console.error('scheduled script:', outcome.error)
	return { failed: errorLine(outcome?.error ?? 'its script ended without an answer'), output: '' }
}

export function server(core) {
	// Without scheduled tasks there's nothing to run a script before
	if (!core.modulesOn.includes('schedule')) return {}
	const codemode = createCodemodeTool({
		sandbox: new CodemodeSandbox({ memoryLimitBytes: 64 * 1024 * 1024 }),
		globals: [
			{
				name: 'arbe_fetch',
				execute: async (request, api, context) => {
					const agent = await core.agentOf(api.conversationId)
					if (!agent?.runner) throw new Error("This agent's runner is unknown")
					return core.runners.call(
						agent.runner,
						{ op: 'script-fetch', request },
						{ signal: AbortSignal.any([context.abortSignal, AbortSignal.timeout(30_000)]) },
					)
				},
			},
			scriptGlobal('arbe_post', (doc, text) => {
				const said = String(text ?? '').trim()
				if (!said) throw new Error('post takes the text this run asks with')
				doc.post = sized(said, 'post')
			}),
			scriptGlobal('arbe_done', (doc) => {
				doc.done = true
			}),
			scriptGlobal('arbe_keep', (doc, value) => {
				doc.state = sized(json(value), 'keep')
			}),
		],
	})
	const { constrainedSampling: _, ...rest } = codemode
	const script = defineTool({
		...rest,
		name: TOOL,
		async execute(args, api, context) {
			await core.beforeRun(api.conversationId, context.abortSignal)
			return codemode.execute(args, api, context)
		},
		description: "A scheduled task's script; only a script run runs it",
		callers: ['tools'],
		deferred: true,
	})
	return {
		extension: defineExtension({
			name: 'arbe.script',
			tools: [script],
			tasks: [ScriptRun],
			hooks: [
				hook(ToolTask, {
					beforeTool: (call) => {
						const parent = call.parent?.callId
						if (call.name === TOOL && !(parent && scriptRunIdOf(parent) && !parent.includes('/')))
							return { block: 'Only a scheduled task runs its script' }
						if (call.name === 'schedule' && scriptRunIdOf(parent))
							return { block: "A script can't schedule tasks" }
						return {}
					},
				}),
			],
		}),
	}
}
