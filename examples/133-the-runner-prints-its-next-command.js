/** The curl installer prints a reusable command with the runner's name only once. */
import { execFile } from 'node:child_process'
import { symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { api, base, check, configDir, done, home, repo, server } from './lib.js'

await server()
const { connect } = (await api('POST', '/api/runners', { name: 'laptop' })).json
const { version } = await (await fetch(`${base}/runner/bundle`)).json()
// Already up to date; exercise the real installer without downloading npm packages.
writeFileSync(path.join(home, 'version'), version)
symlinkSync(path.join(repo, 'runner'), path.join(home, 'runner'), 'dir')
const env = {
	...process.env,
	HOME: home,
	ARBE_HOME: home,
	XDG_CONFIG_HOME: configDir,
	XDG_DATA_HOME: configDir,
}
for (const command of [connect, connect.replace('--name laptop', '--name=laptop')]) {
	const { stdout } = await promisify(execFile)('sh', ['-c', `${command} --help`], {
		env,
		timeout: 10000,
	})
	const next = stdout.split('\n').find((line) => line.startsWith('Next time, without curl:'))
	check(
		next?.match(/'--name(?:=laptop'|' 'laptop')/g)?.length === 1 && next.includes("'--key-file'"),
		'the next command names laptop once and uses the saved key',
		next,
	)
}
done()
