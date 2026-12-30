import { execFile, spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { configDir, ownerKeyHere, readConfig } from '../../server/modules.js'

const run = promisify(execFile)
/** Never turn a missing percentage into 0 or a missing reset date into 1970. */
export const windowOf = (label, remaining, resetsAt) =>
	typeof label === 'string' &&
	label.length > 0 &&
	label.length <= 100 &&
	!/[\r\n]/.test(label) &&
	Number.isFinite(remaining) &&
	remaining >= 0 &&
	remaining <= 100
		? [
				{
					label,
					remaining: Math.round(remaining * 10) / 10,
					resetsAt:
						Number.isSafeInteger(resetsAt) && resetsAt > 0 && resetsAt <= 8.64e15 ? resetsAt : null,
				},
			]
		: []
const left = (used) => (typeof used === 'number' ? 100 - used : Number.NaN)

async function Claude(signal) {
	const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
	const { claudeAiOauth } = JSON.parse(await readFile(path.join(dir, '.credentials.json'), 'utf8'))
	if (!claudeAiOauth?.accessToken) return []
	const response = await fetch('https://api.anthropic.com/api/oauth/usage?skip_spend=1', {
		headers: {
			authorization: `Bearer ${claudeAiOauth.accessToken}`,
			'anthropic-beta': 'oauth-2025-04-20',
		},
		redirect: 'error',
		signal,
	})
	if (!response.ok) return []
	const usage = await response.json()
	return Object.entries({
		five_hour: '5h',
		seven_day: 'Weekly',
		seven_day_opus: 'Opus weekly',
		seven_day_sonnet: 'Sonnet weekly',
		seven_day_oauth_apps: 'OAuth apps weekly',
	}).flatMap(([key, label]) =>
		windowOf(label, left(usage[key]?.utilization), Date.parse(usage[key]?.resets_at)),
	)
}

async function Codex(signal) {
	const child = spawn('codex', ['app-server', '--stdio'], {
		cwd: os.homedir(),
		stdio: ['pipe', 'pipe', 'ignore'],
		signal,
	})
	const lines = createInterface({ input: child.stdout })
	// The child can exit before it reads our next message.
	child.stdin.on('error', () => lines.close())
	child.on('error', () => lines.close())
	const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`)
	try {
		send({
			id: 1,
			method: 'initialize',
			params: { clientInfo: { name: 'arbe', version: '1' } },
		})
		for await (const line of lines) {
			const reply = JSON.parse(line)
			if (reply.error) return []
			if (reply.id === 1) {
				send({ method: 'initialized' })
				send({ id: 2, method: 'account/rateLimits/read', params: {} })
			}
			if (reply.id === 2) {
				const limits = reply.result?.rateLimits
				return [limits?.primary, limits?.secondary].flatMap((bucket) => {
					const minutes = bucket?.windowDurationMins
					const label =
						minutes === 10080
							? 'Weekly'
							: minutes % 60 === 0 && minutes > 0
								? `${minutes / 60}h`
								: minutes > 0
									? `${minutes}m`
									: 'Window'
					return windowOf(label, left(bucket?.usedPercent), bucket?.resetsAt * 1000)
				})
			}
		}
		return []
	} finally {
		lines.close()
		child.kill()
	}
}

async function Antigravity(signal) {
	const { stdout } = await run('agy', ['usage', '--json'], { signal, cwd: os.homedir() })
	const groups = JSON.parse(stdout).command.data.groups
	return groups.flatMap((group) =>
		group.buckets.flatMap((bucket) =>
			windowOf(
				`${group.name} ${bucket.window}`,
				typeof bucket.remaining_fraction === 'number'
					? 100 * bucket.remaining_fraction
					: Number.NaN,
				Date.parse(bucket.reset_time),
			),
		),
	)
}

const sources = { Claude, Codex, Antigravity }
export const providers = Object.keys(sources)

/** Only this house and a runner with its local owner key can make the same proof. A different house
 * cannot reuse one: it names both the destination and this runner process, not a hostname it claims. */
export function limitsProof(key, instance, server) {
	return createHmac('sha256', key)
		.update(JSON.stringify(['insights.limits', configDir(), instance, server]))
		.digest('base64url')
}

export function runner({ readOnly, config, lent, server, instance }) {
	const { limits, limitsFor } = config.insights ?? {}
	async function shares(proofs) {
		if (readOnly) return false
		if (lent) return limits === true
		if (Array.isArray(limitsFor) && limitsFor.includes(server)) return true
		if (!instance || !Array.isArray(proofs) || !proofs.length) return false
		const key = ownerKeyHere()
		if (!key || !proofs.includes(limitsProof(key, instance, server))) return false
		// A separate runner can outlive a change of the house's switch.
		return (await readConfig()).config.insights?.limits === true
	}
	return {
		call: async ({ proofs }, { abortSignal }) => {
			if (!(await shares(proofs))) return { shared: false }
			const signal = AbortSignal.any([abortSignal, AbortSignal.timeout(8000)])
			return Object.fromEntries(
				await Promise.all(
					Object.entries(sources).map(async ([provider, read]) => [
						provider,
						await read(signal).catch(() => []),
					]),
				),
			)
		},
	}
}
