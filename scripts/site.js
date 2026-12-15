import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, realpathSync, rmSync, statSync, watch } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'

const types = {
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

if (process.argv[2] === '--detach') {
	const child = spawn(process.execPath, [process.argv[1]], { detached: true })
	child.stderr.pipe(process.stderr)
	child.on('exit', (code) => process.exit(code || 1))
	child.stdout.once('data', (ready) => {
		child.unref()
		process.stdout.write(ready, () => process.exit(0))
	})
} else if (process.argv[2]) {
	console.error('Usage: pnpm site [--detach]')
	process.exit(1)
} else {
	const preview = `site-${process.pid}`
	const dist = path.resolve('.work', preview)
	process.on('exit', () => rmSync(dist, { recursive: true, force: true }))
	for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0))

	let dirty = true
	for (const folder of ['site', 'docs', 'client']) {
		watch(folder, { recursive: true }, () => {
			dirty = true
		})
	}
	function build() {
		execFileSync(process.execPath, ['site/build.js', preview], { stdio: 'pipe' })
		dirty = false
	}
	build()
	const server = createServer((request, response) => {
		response.setHeader('Cache-Control', 'no-store')
		try {
			if (dirty) build()
			const url = new URL(request.url, 'http://localhost')
			const base = path.join(dist, path.normalize(decodeURIComponent(url.pathname)))
			const file = [base, `${base}.html`, path.join(base, 'index.html')].find((candidate) =>
				statSync(candidate, { throwIfNoEntry: false })?.isFile(),
			)
			if (!file || !realpathSync(file).startsWith(dist + path.sep))
				return response.writeHead(404).end('Not found')
			response.setHeader('Content-Type', types[path.extname(file)] ?? 'text/plain; charset=utf-8')
			response.end(readFileSync(file))
		} catch (error) {
			response.writeHead(500, { 'Content-Type': 'text/plain' }).end(error.message)
		}
	})
	server.listen(0, '127.0.0.1', () => {
		const listening = /** @type {import('node:net').AddressInfo} */ (server.address())
		const url = `http://127.0.0.1:${listening.port}`
		console.log(`site: ${url}/\ndocs: ${url}/docs\nstop: kill ${process.pid}`)
	})
}
