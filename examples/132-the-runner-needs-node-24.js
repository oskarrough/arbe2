/** An unsupported Node.js is refused before the runner installer writes anything or downloads its updater. */
import { spawnSync } from 'node:child_process'
import { existsSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { base, check, dir, done, server } from './lib.js'

await server()
const script = await (await fetch(`${base}/connect-runner`)).text()
const data = path.join(dir, 'data')
const env = { ...process.env, PATH: dir, XDG_DATA_HOME: data }
const expected = /^arbe's runner needs Node 24 or newer: https:\/\/nodejs\.org\/en\/download\/?\s*$/
const withoutNode = spawnSync('/bin/sh', { input: script, env, encoding: 'utf8' })
check(
	withoutNode.status === 1 &&
		expected.test(withoutNode.stderr) &&
		!withoutNode.stdout &&
		!existsSync(data),
	'without Node or Bun, the runner says where to get Node before doing anything else',
	withoutNode,
)
const systemNode = '/usr/bin/node'
const major = Number(
	spawnSync(systemNode, ['-p', 'process.versions.node.split(".")[0]'], { encoding: 'utf8' }).stdout,
)
if (major > 0 && major < 24) {
	symlinkSync(systemNode, path.join(dir, 'node'))
	const oldNode = spawnSync('/bin/sh', { input: script, env, encoding: 'utf8' })
	check(
		oldNode.status === 1 && expected.test(oldNode.stderr) && !oldNode.stdout && !existsSync(data),
		'with old Node, the runner refuses before downloading its updater',
		oldNode,
	)
}
done()
