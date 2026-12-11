/**
 * A global install from GitHub keeps up with what it was installed from: `#main` for bun, `#semver:*` for npm and
 * pnpm with the documented install lines. GitHub writes the commit into `.commit` as it packs the archive every
 * package manager downloads; a checkout's `.commit` holds the placeholder, so a checkout is never an install.
 */
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPO = 'oskarrough/arbe2'
/** A dependency on GitHub, as package managers write it: owner/repo and the ref after `#` */
const GITHUB =
	/^(?:github:|(?:git\+)?(?:https|ssh):\/\/(?:git@)?github\.com\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?(?:#(.+))?$/

/** The commit a folder's `.commit` names, or null */
const commitIn = (dir) => {
	try {
		const commit = readFileSync(path.join(dir, '.commit'), 'utf8').trim()
		return /^[\da-f]{40}$/.test(commit) ? commit : null
	} catch {
		return null
	}
}

const above = (dir) => {
	const dirs = [dir]
	while (path.dirname(dirs.at(-1)) !== dirs.at(-1)) dirs.push(path.dirname(dirs.at(-1)))
	return dirs
}
const readJson = (file) => {
	try {
		return JSON.parse(readFileSync(file, 'utf8'))
	} catch {
		return null
	}
}

/**
 * How the arbe in `root` was installed: `by` which package manager, `from` the line it was installed from, the commit
 * it runs, and `run`, the command that fetches the newest; null for a checkout, a release or an install from before
 * `.commit`. bun and pnpm keep the line in their global folder's package.json; npm keeps nothing, so an npm install
 * follows releases, as the README's npm line does.
 * @param {string} root
 */
export function findInstall(root) {
	const commit = commitIn(root)
	if (!commit) return null
	// pnpm runs `arbe` from its global folder through a link into its store, which is where `root` is
	const entry = path.dirname(path.resolve(process.argv[1] ?? root))
	for (const dir of new Set([...above(root), ...above(entry)])) {
		const from = readJson(path.join(dir, 'package.json'))?.dependencies?.arbe
		if (typeof from !== 'string') continue
		const github = GITHUB.exec(from)
		if (!github) return null
		const [, repo, ref = null] = github
		if (path.basename(dir) === 'global' && existsSync(path.join(dir, 'bun.lock'))) {
			const home = path.dirname(path.dirname(dir))
			const bun = path.join(home, 'bin', 'bun')
			return {
				by: 'bun',
				from,
				repo,
				ref,
				commit,
				run: [existsSync(bun) ? bun : 'bun', ['update', '-g', 'arbe']],
				env: { BUN_INSTALL: home },
			}
		}
		if (dir.split(path.sep).includes('global') && existsSync(path.join(dir, 'pnpm-lock.yaml')))
			return { by: 'pnpm', from, repo, ref, commit, run: ['pnpm', ['add', '-g', from]], env: {} }
		return null
	}
	if (!root.endsWith(path.join('lib', 'node_modules', 'arbe'))) return null
	const from = `github:${REPO}#semver:*`
	return {
		by: 'npm',
		from,
		repo: REPO,
		ref: 'semver:*',
		commit,
		run: [
			'npm',
			['install', '-g', '--prefix', path.resolve(root, '../../..'), '--allow-git=all', from],
		],
		env: {},
	}
}

/**
 * The arbe in `root`, as a terminal runs it: `install` when a package manager put it there, `release` a release tag the
 * Arbe app installed, else a checkout; `commit` what it runs, `what` it is in a few words, and `update` the one line that brings it up
 * @param {string} root
 */
export function copyAt(root) {
	const install = findInstall(root)
	if (install) {
		const bun = install.by === 'bun' && install.env.BUN_INSTALL
		const usual = !bun || bun === path.join(os.homedir(), '.bun')
		const line = [
			usual ? path.basename(String(install.run[0])) : String(install.run[0]),
			...install.run[1],
		]
		return {
			install,
			commit: install.commit,
			what: `a ${install.by} install from ${install.from}`,
			update: `${usual ? '' : `BUN_INSTALL=${quoted(bun)} `}${line.map(quoted).join(' ')}`,
		}
	}
	const release = readJson(path.join(root, '.release'))
	if (release?.tag)
		return {
			release: String(release.tag),
			commit: release.commit ? String(release.commit) : commitIn(root),
			what: 'the house release installed by the Arbe app',
			update: 'choose Update in the Arbe app',
		}
	const packed = commitIn(root)
	if (packed)
		return {
			commit: packed,
			what: `an installed copy at ${root}`,
			update: 'run the line that installed it again',
		}
	let commit = null
	try {
		commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim()
	} catch {}
	return {
		commit,
		checkout: true,
		what: `the checkout at ${root}`,
		update: `pull the checkout at ${root}`,
	}
}
/** A word as a shell takes it back */
const quoted = (word) =>
	/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
/** A copy in a line: its release and commit, as far as known */
export const versionOf = (copy) =>
	[copy.release, copy.commit?.slice(0, 7)].filter(Boolean).join(' ') || 'an unknown commit'

/**
 * The commit `ref` names among a repo's refs: HEAD without one, the newest `v*` tag for any `semver:` range, else the
 * branch or tag of that name; null for a commit, which never moves
 * @param {Map<string, string>} refs
 * @param {string | null} ref
 */
function newestIn(refs, ref) {
	if (!ref) return refs.get('HEAD') ?? null
	const tag = (name) => refs.get(`refs/tags/${name}^{}`) ?? refs.get(`refs/tags/${name}`)
	if (ref.startsWith('semver:')) {
		const releases = [...refs.keys()]
			.map((name) => /^refs\/tags\/(v(\d+)\.(\d+)\.(\d+))$/.exec(name))
			.filter(Boolean)
			.map(([, name, ...parts]) => ({ name, parts: parts.map(Number) }))
			.sort((a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2])
		return releases.length ? (tag(releases.at(-1).name) ?? null) : null
	}
	return refs.get(`refs/heads/${ref}`) ?? tag(ref) ?? null
}

/** The release tag that names `commit`, or null */
const tagIn = (refs, commit) =>
	[...refs]
		.map(
			([name, sha]) =>
				sha === commit && /^refs\/tags\/(v\d+\.\d+\.\d+)(?:\^\{\})?$/.exec(name)?.[1],
		)
		.find(Boolean) ?? null

/**
 * The newest commit of what `install` was installed from, and the release tag of the commit it runs, if it's one, from
 * the refs GitHub lists for `git fetch`
 */
export async function newestOf(install) {
	const response = await fetch(
		`https://github.com/${install.repo}.git/info/refs?service=git-upload-pack`,
		{ signal: AbortSignal.timeout(15_000) },
	)
	if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
	const refs = new Map()
	for (const line of (await response.text()).split('\n')) {
		const ref = /^(?:0000)?[\da-f]{4}([\da-f]{40}) ([^\0\s]+)/.exec(line)
		if (ref) refs.set(ref[2], ref[1])
	}
	return { newest: newestIn(refs, install.ref), tag: tagIn(refs, install.commit) }
}

/** GitHub's answers by URL: a commit range never changes, and a house without a login may ask 60 times an hour */
const asked = new Map()

/** An install's commits up to `head`, newest first, from GitHub: since `since`, else the last 20 */
export async function commitsOf({ repo }, head, since) {
	const url = `https://api.github.com/repos/${repo}/${since ? `compare/${since}...${head}` : `commits?sha=${head}&per_page=20`}`
	if (!asked.has(url)) {
		const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
		const found = await response.json()
		const commits = since ? found.commits.toReversed() : found
		asked.set(
			url,
			commits.map(({ commit }) => ({
				subject: commit.message.split('\n')[0],
				at: commit.committer.date,
			})),
		)
	}
	return asked.get(url)
}

/**
 * Fetches the newest with the package manager that installed it, and answers the commit now installed, which the next
 * start runs. pnpm puts each install in a new folder, so it's read where `arbe` now leads.
 */
export const fetchNewest = (install) =>
	new Promise((resolve, reject) =>
		execFile(
			install.run[0],
			install.run[1],
			{ env: { ...process.env, ...install.env }, timeout: 10 * 60_000 },
			(error, _out, err) => {
				if (error)
					return reject(
						Object.assign(
							new Error(
								`${install.by} couldn't update arbe: ${err.trim().split(/\n/).at(-1) || error.message}`,
							),
							{ status: 502 },
						),
					)
				resolve(commitIn(path.dirname(realpathSync(process.argv[1]))))
			},
		),
	)

/**
 * A pnpm checkout whose lockfile moved since its last install gets one, so new code doesn't start against old packages:
 * a pull, a jj rebase or a worker bringing it up to main changes the lockfile and nothing else. Resolves to why the
 * install failed, or to nothing. An install by npm, pnpm or bun has no lockfile or no `node_modules/.pnpm` of its
 * own: its packages are its installer's to keep. bin.js runs it before anything that needs a package, so this file imports only Node's.
 */
export function installed(root, when, notice = console.log) {
	if (!existsSync(path.join(root, 'pnpm-lock.yaml'))) return Promise.resolve()
	if (!existsSync(path.join(root, 'node_modules/.pnpm'))) return Promise.resolve()
	const read = (file) => {
		try {
			return readFileSync(path.join(root, file), 'utf8')
		} catch {
			return ''
		}
	}
	if (read('pnpm-lock.yaml') === read('node_modules/.pnpm/lock.yaml')) return Promise.resolve()
	notice(`${when}: the lockfile changed; running pnpm install first`)
	return new Promise((resolve) =>
		execFile(
			'pnpm',
			['install', '--frozen-lockfile'],
			{ cwd: root, timeout: 10 * 60_000 },
			(error, out, err) =>
				resolve(
					error ? `pnpm install failed: ${err.trim() || out.trim() || error.message}` : undefined,
				),
		),
	)
}
