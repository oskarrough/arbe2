/** Every example, as many at once as there are cores, each with its own server, port and store. The slowest start
 * first, by the times the last run wrote to .work/examples-took.json, so the run ends when its longest example does.
 * While the machine is busier than its cores, as when another thread runs them too, it starts no more than half as
 * many: crowded examples miss their timing checks */
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'

const files = readdirSync(import.meta.dirname)
	.filter((f) => /^\d{2,}-.*\.js$/.test(f) && (process.env.REAL || !f.includes('real-model')))
	.sort()
const timesPath = `${import.meta.dirname}/../.work/examples-took.json`
let took = {}
try {
	took = JSON.parse(readFileSync(timesPath, 'utf8'))
} catch {}
const running = new Set()
process.on('exit', () => {
	for (const child of running) child.kill('SIGTERM')
})
process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))

const run = (file) =>
	new Promise((resolve) => {
		const began = performance.now()
		const child = execFile(
			process.execPath,
			[`${import.meta.dirname}/${file}`],
			{ maxBuffer: 1e8, timeout: 180000 },
			(e, out, err) => {
				running.delete(child)
				const seconds = (performance.now() - began) / 1000
				if (!e) took[file] = Number(seconds.toFixed(1))
				console.log(`\n# ${file} ${seconds.toFixed(1)}s\n${out}${err}`.trimEnd())
				resolve(e ? [file] : [])
			},
		)
		running.add(child)
	})
const cores = availableParallelism()
const queue = files.toSorted((a, b) => (took[b] ?? 60) - (took[a] ?? 60))
const started = performance.now()
const failed = (
	await Promise.all(
		Array.from({ length: Math.max(2, cores) }, async () => {
			const mine = []
			while (queue.length) {
				if (running.size >= cores / 2 && loadavg()[0] > cores) {
					await new Promise((resolve) => setTimeout(resolve, 250))
					continue
				}
				mine.push(...(await run(queue.shift())))
			}
			return mine
		}),
	)
)
	.flat()
	.sort()
try {
	mkdirSync(`${import.meta.dirname}/../.work`, { recursive: true })
	writeFileSync(timesPath, JSON.stringify(took, null, '\t'))
} catch {}
const seconds = `${((performance.now() - started) / 1000).toFixed(1)}s`
console.log(
	failed.length
		? `\n${failed.length} of ${files.length} failed in ${seconds}: ${failed.join(', ')}`
		: `\nall ${files.length} ok in ${seconds}`,
)
process.exit(failed.length ? 1 : 0)
