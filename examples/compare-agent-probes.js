/** Run the current probe script against both checkouts. Only the single run owns the scratch house and scoring. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { agentTo } from '../client/to.js'

const usage =
	'REAL=1 node examples/agent-probes.js --compare BEFORE PROVIDER/MODEL[:thinking] PROBE... [--repeat N]'

export async function compare(probes) {
	const [baseline, model, ...names] = process.argv.slice(3)
	const repeat = names.at(-2) === '--repeat' ? names.splice(-2)[1] : '1'
	if (
		process.env.REAL !== '1' ||
		process.env.CHECKOUT !== undefined ||
		process.env.PROBE !== undefined ||
		!baseline?.trim() ||
		!model ||
		/[=\s@]/.test(model) ||
		!/^\w[\w.-]*(?:\/[\w.-]+)+$/.test(agentTo(`${model}@box`).model ?? '') ||
		!names.length ||
		new Set(names).size !== names.length ||
		names.some((name) => !Object.hasOwn(probes, name)) ||
		!/^([1-9]|10)$/.test(repeat)
	) {
		console.error(
			`${usage}\nLeave CHECKOUT and PROBE unset. Name each probe once; repeat 1–10 times.`,
		)
		return 2
	}
	const after = path.resolve(import.meta.dirname, '..')
	let before
	try {
		before = realpathSync(baseline)
		for (const file of ['examples/lib.js', 'server/server.js', 'runner/runner.js']) {
			if (realpathSync(path.join(before, file)) === realpathSync(path.join(after, file)))
				throw new Error(`Use a different baseline checkout: same ${file}`)
		}
	} catch (error) {
		console.error(error.message)
		return 2
	}
	const work = path.join(after, '.work')
	mkdirSync(work, { recursive: true })
	const logs = mkdtempSync(path.join(work, 'agent-probes-'))
	console.log(`${model}\nbefore: ${before}\nafter:  ${after}\nlogs:   ${logs}`)
	const running = new Set()
	let interrupted = 0
	function stop(signal) {
		interrupted = signal === 'SIGINT' ? 130 : 143
		for (const child of running) child.kill('SIGTERM')
	}
	process.on('SIGINT', stop)
	process.on('SIGTERM', stop)

	async function run(probe, trial, side, checkout) {
		const file = path.join(logs, `${probe}.${trial}.${side}.log`)
		const label = `${probe} ${trial} ${side}`
		try {
			// Use a file, not a pipe: done() exits immediately after printing the score.
			const fd = openSync(file, 'wx')
			const child = spawn(process.execPath, [process.argv[1], model, '--exact'], {
				env: { ...process.env, PROBE: probe, CHECKOUT: checkout },
				stdio: ['ignore', fd, fd],
			})
			closeSync(fd)
			running.add(child)
			const [code, signal] = await once(child, 'close')
			running.delete(child)
			const log = readFileSync(file, 'utf8')
			const scores = log.match(/^score .+$/gm) ?? []
			if (scores.length !== 1) {
				const errors = log.match(/^(?:FAIL |\w*Error: ).+$/gm) ?? []
				throw new Error([`${scores.length} scores, exit ${signal ?? code}`, ...errors].join('; '))
			}
			const score = JSON.parse(scores[0].slice(6))
			if (
				score.case !== 'agent-probes' ||
				score.model?.split('@')[0] !== model ||
				!['steps', 'errors', 'input', 'output', 'cacheRead', 'wall_ms'].every((key) =>
					Number.isFinite(score[key]),
				) ||
				!Array.isArray(score.failed) ||
				score.pass !== !score.failed.length ||
				code !== (score.pass ? 0 : 1)
			)
				throw new Error(`inconsistent score, exit ${signal ?? code}: ${scores[0]}`)
			const result = score.pass ? 'PASS' : `FAIL: ${score.failed.join('; ')}`
			return {
				pass: score.pass,
				line: `${label} ${result} (steps ${score.steps}, errors ${score.errors}, ${score.input} in, ${score.output} out, ${score.cacheRead} cached, ${score.wall_ms} ms) ${file}`,
			}
		} catch (error) {
			return { line: `${label} MISSING: ${error.message} ${file}` }
		}
	}

	const total = { before: 0, after: 0 }
	for (const probe of names) {
		const passed = { before: 0, after: 0 }
		for (let trial = 1; trial <= Number(repeat); trial++) {
			const pair = await Promise.all([
				run(probe, trial, 'before', before),
				run(probe, trial, 'after', after),
			])
			for (const result of pair) console.log(result.line)
			if (interrupted || pair.some((result) => result.pass === undefined)) return interrupted || 2
			if (pair[0].pass) passed.before++
			if (pair[1].pass) passed.after++
		}
		console.log(
			`${probe} passed: ${passed.before}/${repeat} before → ${passed.after}/${repeat} after`,
		)
		total.before += passed.before
		total.after += passed.after
	}
	const count = names.length * Number(repeat)
	if (names.length > 1)
		console.log(`Total passed: ${total.before}/${count} before → ${total.after}/${count} after`)
	return total.before === count && total.after === count ? 0 : 1
}
