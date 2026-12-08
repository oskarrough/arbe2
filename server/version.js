import { createHash } from 'node:crypto'
import { watch as watchFiles } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * What a reload of the page would get, as a short hash: the client's files as they are now, and the server's own code as
 * it started. A page compares it with the one it loaded with, so it knows when it is behind; a change to the client's
 * files names `server` on every socket.
 */
const hashOf = async (dir, recursive, pattern = /\.\w+$/) => {
	const names = (await readdir(dir, { recursive })).filter((name) => pattern.test(name)).sort()
	const bodies = await Promise.all(
		names.map((name) => readFile(path.join(dir, name)).catch(() => '')),
	)
	const hash = createHash('sha256')
	for (let index = 0; index < names.length; index++) hash.update(names[index]).update(bodies[index])
	return hash.digest('hex')
}
const root = path.dirname(import.meta.dirname)
/** The page's files: the client and the modules' client halves beside their server halves */
const pageDirs = ['client', 'modules'].map((dir) => path.join(root, dir))
/** The server's, runner's and CLI's code: bin.js, their folders, and the modules but for their client halves */
const codeFile = /\.js$/
const moduleServerCode = /^[\w-]+\.js$|\/server\.js$/
/** @type {[string, RegExp][]} */
const codeDirs = [
	...['server', 'runner', 'cli', 'lib'].map(
		(dir) => /** @type {[string, RegExp]} */ ([path.join(root, dir), codeFile]),
	),
	[path.join(root, 'modules'), moduleServerCode],
]
const serverCodeNow = async () => {
	const parts = await Promise.all([
		hashOf(root, false, codeFile),
		...codeDirs.map(([dir, pattern]) => hashOf(dir, true, pattern)),
	])
	const hash = createHash('sha256')
	for (const part of parts) hash.update(part)
	return hash.digest('hex')
}

/** Keeps `version.value` up to date: `client` what a reload of the page gets, `stale` whether the server's code changed since it started, so only a restart takes it up */
export async function watchVersion(version) {
	const serverCodeThen = await serverCodeNow()
	let rehashingServer
	const serverChanged = (pattern) => (_event, name) => {
		if (!pattern.test(String(name))) return
		clearTimeout(rehashingServer)
		rehashingServer = setTimeout(async () => {
			const stale = (await serverCodeNow()) !== serverCodeThen
			version.value = { ...version.value, stale }
		}, 150)
	}
	watchFiles(root, serverChanged(codeFile)).unref()
	for (const [dir, pattern] of codeDirs)
		watchFiles(dir, { recursive: true }, serverChanged(pattern)).unref()
	const clientVersion = async () => {
		const parts = await Promise.all(pageDirs.map((dir) => hashOf(dir, true)))
		const hash = createHash('sha256').update(serverCodeThen)
		for (const part of parts) hash.update(part)
		return hash.digest('hex').slice(0, 12)
	}
	const client = await clientVersion()
	version.value = { ...version.value, client }
	let rehashing
	/** Unref'd, so watching never keeps a stopping server alive */
	const clientChanged = () => {
		clearTimeout(rehashing)
		rehashing = setTimeout(async () => {
			const client = await clientVersion()
			version.value = { ...version.value, client }
		}, 150)
	}
	for (const dir of pageDirs) watchFiles(dir, { recursive: true }, clientChanged).unref()
}
