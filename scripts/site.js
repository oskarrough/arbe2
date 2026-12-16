/** `pnpm site [--detach] [--tailscale]`: preview the public site and docs, rebuilding on refresh after edits. */
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync, realpathSync, rmSync, statSync, watch } from 'node:fs'
import { createServer } from 'node:http'
import { BlockList } from 'node:net'
import path from 'node:path'
import { parseArgs } from 'node:util'

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css',
	'.js': 'text/javascript',
	'.md': 'text/markdown; charset=utf-8',
	'.woff2': 'font/woff2',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.ico': 'image/x-icon',
	'.svg': 'image/svg+xml',
}

const {
	values: { detach, tailscale },
} = parseArgs({ options: { detach: { type: 'boolean' }, tailscale: { type: 'boolean' } } })

if (detach) {
	const child = spawn(
		process.execPath,
		tailscale ? [process.argv[1], '--tailscale'] : [process.argv[1]],
		{
			detached: true,
			stdio: ['ignore', 'pipe', 'pipe'],
		},
	)
	child.stderr.pipe(process.stderr)
	child.on('exit', (code) => process.exit(code || 1))
	let ready = ''
	child.stdout.on('data', (chunk) => {
		ready += chunk
		if (!/^stop: kill \d+$/m.test(ready)) return
		child.stdout.destroy()
		child.stderr.destroy()
		child.unref()
		process.stdout.write(ready, () => process.exit(0))
	})
} else {
	let host = '127.0.0.1'
	if (tailscale) {
		host = execFileSync('tailscale', ['ip', '-4'], { encoding: 'utf8' }).trim()
		const tailnet = new BlockList()
		tailnet.addSubnet('100.64.0.0', 10)
		if (!tailnet.check(host))
			throw new Error('Expected a Tailscale IPv4 address from tailscale ip -4')
	}

	const preview = `site-${process.pid}`
	const dist = path.resolve('.work', preview)
	process.on('exit', () => rmSync(dist, { recursive: true, force: true }))
	for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))

	let dirty = true
	for (const folder of ['site', 'docs', 'client'])
		watch(folder, { recursive: true }, () => (dirty = true))
	const build = () => (
		execFileSync(process.execPath, ['site/build.js', preview], { stdio: 'pipe' }),
		(dirty = false)
	)
	build()

	const server = createServer((request, response) => {
		response.setHeader('Cache-Control', 'no-store')
		try {
			const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
			if (dirty) build()
			const base = path.join(dist, path.normalize(pathname))
			const file = [base, `${base}.html`, path.join(base, 'index.html')].find((candidate) =>
				statSync(candidate, { throwIfNoEntry: false })?.isFile(),
			)
			if (!file || !realpathSync(file).startsWith(dist + path.sep))
				return response
					.writeHead(404, { 'Content-Type': MIME['.html'] })
					.end(readFileSync(path.join(dist, '404.html')))
			response.setHeader('Content-Type', MIME[path.extname(file)] ?? 'text/plain; charset=utf-8')
			response.end(request.method === 'HEAD' ? undefined : readFileSync(file))
		} catch (error) {
			const badUrl = error instanceof URIError
			response
				.writeHead(badUrl ? 400 : 500, { 'Content-Type': 'text/plain' })
				.end(badUrl ? 'Bad request' : tailscale ? 'Preview unavailable' : error.message)
		}
	})

	server.listen(0, host)
	await once(server, 'listening')
	const { address, port } = /** @type {import('node:net').AddressInfo} */ (server.address())
	const url = `http://${address}:${port}`
	for (const page of ['/', '/docs']) {
		const res = await fetch(url + page, {
			method: 'HEAD',
			redirect: 'error',
			signal: AbortSignal.timeout(5000),
		})
		if (!res.ok) throw new Error(`Preview check failed for ${page}: ${res.status}`)
	}
	console.log(`site: ${url}/\ndocs: ${url}/docs\nstop: kill ${process.pid}`)
}
