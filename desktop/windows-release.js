// house.sh's install, stage, update and needs-shell for a native Windows house, which has no sh: same settings, output
// and update key, read from house.sh beside this file. It imports nothing of arbe's, since the app runs it before any
// release is installed. ARBE_TEST_RELEASE names a folder whose house.tar.gz and release.json stand in for GitHub's
// newest release, checked the same way.
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { homedir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

const action = process.argv[2]
const state = path.join(
	process.env.XDG_STATE_HOME || path.join(homedir(), '.local/state'),
	'arbe-desktop',
)
const own = path.join(
	process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share'),
	'arbe-desktop',
)
const release = path.join(own, 'arbe')
const found = path.join(state, 'newest.json')
const repo = process.env.ARBE_REPO || 'oskarrough/arbe2'
const run = (file, args, options) => execFileSync(file, args, { windowsHide: true, ...options })
const read = (file) => {
	try {
		return readFileSync(file, 'utf8')
	} catch {
		return ''
	}
}
const json = (file) => {
	try {
		return JSON.parse(read(file))
	} catch {
		return {}
	}
}
const releaseOf = (dir) => json(path.join(dir, '.release')).tag ?? ''
const sha = (data) => createHash('sha256').update(data).digest('hex')
const remove = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 10 })

// Whether app version have is older than the minimum need. Local builds count as their numeric version.
function tooOld(have, need) {
	if (!have || !need) return false
	const [a, b] = [have, need].map((text) => text.split(/[-+]/)[0].split('.').map(Number))
	return b.reduce((sign, n, i) => sign || Math.sign(n - (a[i] ?? 0)), 0) > 0
}

// The newest v<major>.<minor>.<patch> tag on GitHub, written to newest.json as house.sh's newest_release does
async function newestRelease() {
	const get = async (url, headers) => {
		const response = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) })
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
		return response
	}
	const listed = await (
		await get(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`)
	).text()
	const refs = new Map()
	for (const [, sha, tag, peeled] of listed.matchAll(
		/([0-9a-f]{40}) refs\/tags\/(v\d+\.\d+\.\d+)(\^\{\})?\s/g,
	)) {
		const ref = refs.get(tag) ?? { tag, sha, commit: sha }
		if (peeled) ref.commit = sha
		else ref.sha = sha
		refs.set(tag, ref)
	}
	const { tag, sha, commit } =
		[...refs.values()].sort((a, b) => a.tag.localeCompare(b.tag, 'en', { numeric: true })).at(-1) ??
		{}
	if (!tag) throw new Error(`${repo} has no release yet`)
	const known = json(found)
	if (known.tag !== tag || known.commit !== commit) {
		let at = '',
			notes = [],
			signature = ''
		if (sha !== commit) {
			const object = await (
				await get(`https://api.github.com/repos/${repo}/git/tags/${sha}`, {
					accept: 'application/vnd.github+json',
				})
			).json()
			at = object.tagger.date
			notes = object.message
				.split('\n')
				.map((line) => line.trim())
				.filter(Boolean)
			signature =
				notes.find((line) => line.startsWith('Signature: '))?.slice('Signature: '.length) ?? ''
			notes = notes.filter((line) => !line.startsWith('Signature: '))
		}
		const shell = await get(`https://raw.githubusercontent.com/${repo}/${commit}/package.json`)
			.then((response) => response.json())
			.then(
				(pkg) => pkg.engines?.['arbe-desktop']?.match(/\d+\.\d+\.\d+/)?.[0] ?? '',
				() => '',
			)
		writeFileSync(found, JSON.stringify({ tag, commit, at, notes, signature, shell }) + '\n')
	}
	return {
		tag,
		archive: async (file) => {
			const response = await get(`https://codeload.github.com/${repo}/tar.gz/${commit}`)
			writeFileSync(file, Buffer.from(await response.arrayBuffer()))
		},
	}
}

// The digest a release's signature covers: SHA-256 over its tag and each file's SHA-256 and path, in order. A link or
// anything else that isn't a plain file has no digest here, so its release fails the check.
function digest(dir, tag) {
	const entries = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(
		(entry) => !entry.isDirectory(),
	)
	if (entries.some((entry) => !entry.isFile())) return ''
	const files = entries
		.map((entry) =>
			path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'),
		)
		.sort()
	return sha(
		`${tag}\n${files.map((file) => `${sha(readFileSync(path.join(dir, file)))} ${file}\n`).join('')}`,
	)
}

function signed(dir, tag, signature) {
	const key = /^update_key=(\S+)$/m.exec(read(path.join(import.meta.dirname, 'house.sh')))?.[1]
	try {
		const x = Buffer.from(key, 'base64').toString('base64url')
		const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
		return verify(
			null,
			Buffer.from(digest(dir, tag), 'hex'),
			publicKey,
			Buffer.from(signature, 'base64'),
		)
	} catch {
		return false
	}
}

// The app this release has to run with: the one stage installs next, or the one app-info names when the house looks
function appVersion() {
	if (action === 'stage' && process.env.HOUSE_NEXT) return process.env.HOUSE_NEXT
	if (action !== 'update') return process.env.HOUSE_SHELL || ''
	const [reported, app] = read(path.join(state, 'app-info')).split(/\r?\n/)
	if (app && path.isAbsolute(app)) {
		try {
			const version = run(app, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim()
			if (/^\d+\.\d+\.\d+([-+][0-9A-Za-z.+-]+)?$/.test(version)) return version
		} catch {}
	}
	return reported || process.env.HOUSE_SHELL || ''
}

async function publishedApp() {
	const response = await fetch(`https://github.com/${repo}/releases/latest`, {
		method: 'HEAD',
		redirect: 'manual',
		signal: AbortSignal.timeout(10_000),
	}).catch(() => null)
	return (
		/^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/tag\/desktop-v(\d+\.\d+\.\d+)$/.exec(
			response?.headers.get('location') ?? '',
		)?.[1] ?? ''
	)
}

// house.sh's fetch_arbe: 0 staged in arbe.next, 1 failed, 2 already there, 3 needs a newer app, 4 stopped during startup
async function fetchArbe() {
	const staging = `${release}.staging`
	const archive = `${staging}.tar.gz`
	remove(staging)
	mkdirSync(staging)
	let newest
	try {
		const test = process.env.ARBE_TEST_RELEASE
		if (test) {
			const manifest = json(path.join(test, 'release.json'))
			if (!/^v\d+\.\d+\.\d+$/.test(manifest.tag)) throw new Error(`${test} has no release.json`)
			writeFileSync(found, JSON.stringify(manifest) + '\n')
			newest = {
				tag: manifest.tag,
				archive: async (file) => writeFileSync(file, readFileSync(path.join(test, 'house.tar.gz'))),
			}
		} else newest = await newestRelease()
	} catch (error) {
		console.error(error.message)
		console.error("Couldn't find the latest house release")
		return 1
	}
	const { tag } = newest
	const fail = (code, message) => {
		if (message) console.error(message)
		remove(staging)
		rmSync(archive, { force: true })
		return code
	}
	if ([release, `${release}.next`].some((dir) => releaseOf(dir) === tag)) return fail(2)
	if (read(`${release}.bad`).trim() === tag)
		return fail(4, `House release ${tag} stopped during startup. Wait for a newer release.`)
	console.log(`Downloading house release ${tag}`)
	const tar =
		process.platform === 'win32'
			? path.join(process.env.SystemRoot || String.raw`C:\Windows`, 'System32', 'tar.exe')
			: 'tar'
	try {
		await newest.archive(archive)
		run(tar, ['-xzf', archive, '-C', staging, '--strip-components=1'], { stdio: 'inherit' })
	} catch (error) {
		return fail(1, error.message)
	}
	rmSync(archive, { force: true })
	if (!signed(staging, tag, json(found).signature ?? ''))
		return fail(1, `Signature check failed for house release ${tag}. It was not installed.`)
	if (!existsSync(path.join(staging, 'desktop/windows-release.js')))
		return fail(1, `House release ${tag} doesn't support Windows yet. Wait for a newer release.`)
	const need =
		json(path.join(staging, 'package.json')).engines?.['arbe-desktop']?.match(
			/\d+\.\d+\.\d+/,
		)?.[0] ?? ''
	if (need && tooOld(appVersion(), need)) {
		const published = await publishedApp()
		const nextStep = !published
			? "Couldn't check whether that app update is available. Check for an update in the Arbe app."
			: tooOld(published, need)
				? "That app update isn't available yet. Try again after it comes out."
				: 'Open the Arbe app and install its update, then try again.'
		return fail(3, `House release ${tag} needs Arbe ${need} or newer. ${nextStep}`)
	}
	console.log('Installing house packages')
	// npm as it came with this Node: beside node.exe on Windows, under lib elsewhere
	const node = path.dirname(process.execPath)
	const npm = ['node_modules', '../lib/node_modules']
		.map((dir) => path.join(node, dir, 'npm/bin/npm-cli.js'))
		.find(existsSync)
	const flags = '--omit=dev --ignore-scripts --no-audit --no-fund --no-update-notifier'.split(' ')
	try {
		run(process.execPath, [npm, 'ci', ...flags], {
			cwd: staging,
			stdio: 'inherit',
			env: { ...process.env, PATH: `${node}${path.delimiter}${process.env.PATH ?? ''}` },
		})
	} catch {
		return fail(1, `Couldn't install the packages for house release ${tag}`)
	}
	writeFileSync(path.join(staging, '.release'), readFileSync(found))
	remove(`${release}.next`)
	renameSync(staging, `${release}.next`)
	return 0
}

// One update at a time. update.lock is a hard link, made in one step, to a file naming its holder's folder, which
// holds the holder's pid; no symlinks, so no administrator. Only the waiter that removes a dead holder's pid file
// releases its lock.
async function lock() {
	const file = path.join(own, 'update.lock')
	const holder = mkdtempSync(path.join(own, 'update.'))
	writeFileSync(path.join(holder, 'pid'), `${process.pid}\n`)
	writeFileSync(path.join(holder, 'lock'), path.basename(holder))
	process.once('exit', () => {
		if (read(file) === path.basename(holder)) rmSync(file, { force: true })
		remove(holder)
	})
	for (let tries = 0; ; tries++) {
		try {
			return linkSync(path.join(holder, 'lock'), file)
		} catch (error) {
			if (error.code !== 'EEXIST') throw error
		}
		const previous = read(file)
		const pid = /^update\.\w{6}$/.test(previous) && Number(read(path.join(own, previous, 'pid')))
		let alive = true
		try {
			if (pid) process.kill(pid, 0)
		} catch (error) {
			alive = error.code === 'EPERM'
		}
		if (!alive) {
			try {
				unlinkSync(path.join(own, previous, 'pid'))
				unlinkSync(file)
				remove(path.join(own, previous))
			} catch {}
		}
		if (tries >= 600) throw new Error('Another house update has been running for ten minutes')
		await sleep(1000)
	}
}

process.on('SIGTERM', () => process.exit(1)).on('SIGINT', () => process.exit(1))
mkdirSync(state, { recursive: true })
mkdirSync(own, { recursive: true })
try {
	if (action === 'needs-shell') {
		// Only the house looks for releases. Tell the app if the last one it found needs a newer app.
		const { tag, shell: need } = json(found)
		if (
			existsSync(path.join(release, 'bin.js')) &&
			need &&
			releaseOf(release) !== tag &&
			tooOld(process.env.HOUSE_SHELL, need)
		)
			console.log(`needs-shell ${tag} ${need}`)
	} else if (['install', 'stage', 'update'].includes(action)) {
		// stage: the app is about to update itself and wants the newest release HOUSE_NEXT runs. install: the first.
		if (action === 'stage' && !existsSync(path.join(release, 'bin.js'))) process.exit(0)
		if (action === 'update' && !existsSync(path.join(release, '.release'))) process.exit(1)
		await lock()
		const code = await fetchArbe()
		if (action === 'update') {
			if (code === 0)
				console.log(
					`${new Date().toLocaleString('sv-SE')}: House release ${json(found).tag} is ready to install.`,
				)
			else if (code !== 2) process.exit(1)
		} else if (code === 1 || (action === 'install' && code > 2)) process.exit(1)
		else console.log(`staged ${releaseOf(`${release}.next`)}`)
	} else throw new Error('Usage: node windows-release.js <install|stage|update|needs-shell>')
} catch (error) {
	console.error(error.message)
	process.exit(1)
}
