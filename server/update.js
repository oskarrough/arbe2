import { execFile } from 'node:child_process'
import {
	existsSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	watch as watchFiles,
} from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { commitsOf, fetchNewest, findInstall, newestOf } from './install.js'

/** The checkout's .git folder, resolving a worktree's gitdir pointer, or null when this isn't a checkout */
function resolveGitDir(root) {
	const dot = path.join(root, '.git')
	if (!existsSync(dot)) return null
	try {
		const match = /^gitdir:\s*(.+)$/.exec(readFileSync(dot, 'utf8').trim())
		return match ? path.resolve(root, match[1].trim()) : null
	} catch (error) {
		return error.code === 'EISDIR' ? dot : null
	}
}

function runGitIn(root, args, timeout = 5000) {
	return new Promise((resolve, reject) =>
		execFile(
			'git',
			['-C', root, ...args],
			{ timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
			(error, out) => (error ? reject(error) : resolve(out.trim())),
		),
	)
}

/** Reads HEAD directly from .git without spawning git, falling back to `git rev-parse HEAD` for packed refs */
export async function gitHead(root, gitDir = resolveGitDir(root)) {
	if (!gitDir) return null
	try {
		const head = (await readFile(path.join(gitDir, 'HEAD'), 'utf8')).trim()
		if (/^[0-9a-f]{40}$/i.test(head)) return head
		const ref = /^ref:\s*(.+)$/.exec(head)?.[1]?.trim()
		if (ref) {
			const commitId = (text) => (/^[0-9a-f]{40}$/i.test(text?.trim() ?? '') ? text.trim() : null)
			const direct = commitId(await readFile(path.join(gitDir, ref), 'utf8').catch(() => null))
			if (direct) return direct
			const common = await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => null)
			if (common) {
				const shared = await readFile(path.resolve(gitDir, common.trim(), ref), 'utf8').catch(
					() => null,
				)
				const commit = commitId(shared)
				if (commit) return commit
			}
		}
	} catch {}
	return (await runGitIn(root, ['rev-parse', 'HEAD']).catch(() => '')) || null
}

const readRelease = (dir) => {
	try {
		const { tag, at, notes } = JSON.parse(readFileSync(path.join(dir, '.release'), 'utf8'))
		return {
			tag: String(tag),
			at: String(at ?? ''),
			notes: Array.isArray(notes) ? notes.map(String) : [],
		}
	} catch {
		return null
	}
}

const releaseChanges = ({ notes, at }) => notes.map((subject) => ({ subject, at }))

// The script’s stderr can include private paths and npm output. Only send the remedy to pages.
function releaseFailure(stderr) {
	if (stderr.includes('needs Arbe')) return 'update the Arbe app on this machine'
	if (stderr.includes('Signature check failed')) return 'wait for a correctly signed release'
	if (stderr.includes('stopped during startup'))
		return 'wait for a newer release after the failed restart'
	if (stderr.includes("Couldn't find the latest house release"))
		return 'check the house’s connection to GitHub'
	return 'check the house log on this machine'
}

/** The app's signed release downloader, also used by the terminal without a running house. Windows has no sh. */
export function fetchRelease(root) {
	const [file, args] =
		process.platform === 'win32'
			? [process.execPath, [path.join(root, 'desktop', 'windows-release.js'), 'update']]
			: ['sh', [path.join(root, 'desktop', 'house.sh'), 'update']]
	return new Promise((resolve, reject) =>
		execFile(
			file,
			args,
			{
				env: { ...process.env, HOUSE_SCRIPT: '', XDG_DATA_HOME: path.dirname(path.dirname(root)) },
				timeout: 10 * 60_000,
				windowsHide: true,
			},
			(error, _out, err) => {
				if (error)
					return reject(
						Object.assign(new Error(err.trim().split(/\n/).at(-1) || error.message), {
							status: 502,
							remedy: releaseFailure(err),
						}),
					)
				resolve(readRelease(`${root}.next`))
			},
		),
	)
}

// Keep the previous release for the desktop app to restore if this one never listens.
export function activateRelease(root, staged) {
	const nextDir = `${root}.next`
	const oldDir = `${root}.old`
	if (!staged || readRelease(nextDir)?.tag !== staged.tag) return
	rmSync(oldDir, { recursive: true, force: true })
	renameSync(root, oldDir)
	try {
		renameSync(nextDir, root)
	} catch (error) {
		renameSync(oldDir, root)
		throw error
	}
	return staged.tag
}

export async function createUpdate({
	root,
	startedCommit,
	feed,
	serverSources,
	ownerOnly,
	restartSoon,
}) {
	const gitDir = resolveGitDir(root)
	const runGit = (args, timeout) => runGitIn(root, args, timeout)
	/** git in the server's own folder; '' when it isn't a checkout, git is missing or the command fails */
	const git = (...args) => runGit(args).catch(() => '')

	async function gitLog(...revisions) {
		const log = await git('log', '--format=%cI%x09%s', ...revisions)
		return (log ? log.split('\n') : []).map((line) => ({
			subject: line.slice(line.indexOf('\t') + 1),
			at: line.split('\t')[0],
		}))
	}

	const release = readRelease(root)
	const nextDir = `${root}.next`
	const oldDir = `${root}.old`
	const stagedRelease = feed.source(release && readRelease(nextDir))
	const releaseChecked = feed.source(null)
	serverSources.push(stagedRelease, releaseChecked)
	if (release) {
		watchFiles(path.dirname(nextDir), (_event, name) => {
			if (name === path.basename(nextDir)) stagedRelease.value = readRelease(nextDir)
		}).unref()
	}

	/** @type {Promise<void> | null} */
	let staging = null
	const stageRelease = () =>
		(staging ??= fetchRelease(root)
			.then(
				(staged) => {
					stagedRelease.value = staged
					releaseChecked.value = { at: Date.now(), error: null }
				},
				(error) => {
					releaseChecked.value = { at: Date.now(), error: error.remedy }
					throw error
				},
			)
			.finally(() => {
				staging = null
			}))

	if (release) {
		const checkRelease = () =>
			stageRelease().catch((error) => console.warn('House update:', error.message))
		checkRelease()
		setInterval(checkRelease, 10 * 60_000).unref()
	}

	const activateStagedRelease = () => {
		const tag = activateRelease(root, stagedRelease.value)
		if (tag) console.log(`restart: from ${release.tag} to ${tag}`)
	}

	const install = release ? null : findInstall(root)
	const stagedCommit = feed.source(null)
	const installCheck = feed.source({ newest: null, newestTag: null, tag: null, checked: null })
	serverSources.push(stagedCommit, installCheck)
	if (install) {
		const checkInstall = () =>
			newestOf(install).then(
				(found) => {
					installCheck.value = {
						newest: found.newest && found.newest !== install.commit ? found.newest : null,
						newestTag: found.newest !== install.commit ? found.newestTag : null,
						tag: found.tag,
						checked: { at: Date.now(), error: null },
					}
				},
				(error) => {
					installCheck.value = {
						...installCheck.value,
						newest: null,
						newestTag: null,
						checked: { at: Date.now(), error: error.message },
					}
				},
			)
		checkInstall()
		setInterval(checkInstall, 60_000).unref()
	}

	const checkout =
		!install &&
		!release &&
		gitDir &&
		(await git('rev-parse', '--show-toplevel')) === realpathSync(root)
			? existsSync(path.join(root, '.jj', 'repo'))
				? 'jj'
				: 'git'
			: null
	/** When the checkout's HEAD last moved, so pages hear of it even if its code didn't change */
	const headMoved = feed.source(0)
	serverSources.push(headMoved)
	if (checkout && gitDir) {
		const logs = path.resolve(gitDir, 'logs')
		let settling
		if (existsSync(logs))
			watchFiles(logs, (_event, name) => {
				if (name !== 'HEAD') return
				clearTimeout(settling)
				settling = setTimeout(() => (headMoved.value = Date.now()), 150)
			}).unref()
	}

	let checkoutCheck = null
	/** @type {Promise<string> | null} All tabs reload together. Share the fetch, not the check for edits before Update. */
	let fetching = null
	async function checkCheckout() {
		if (!checkout) return null
		try {
			fetching ??= runGit(
				[
					'fetch',
					'--no-tags',
					'--no-prune',
					'--no-recurse-submodules',
					'--no-write-fetch-head',
					'--refmap=',
					'origin',
					'+refs/heads/main:refs/remotes/origin/main',
				],
				15_000,
			).finally(() => {
				fetching = null
			})
			await fetching
			const [counts, branch, status, newest] = await Promise.all([
				runGit(['rev-list', '--left-right', '--count', 'HEAD...refs/remotes/origin/main']),
				runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
				runGit([
					'--no-optional-locks',
					'status',
					'--porcelain',
					'--untracked-files=normal',
					'--ignore-submodules=none',
				]),
				runGit(['rev-parse', 'refs/remotes/origin/main']),
			])
			const [ahead, behind] = counts.split(/\s+/).map(Number)
			checkoutCheck = {
				ahead,
				behind,
				newest,
				dirty: Boolean(status),
				onMain: branch === 'main',
				at: Date.now(),
				canUpdate: branch === 'main' && !status && !ahead && behind > 0,
			}
		} catch {
			checkoutCheck = { error: "Couldn't check", at: Date.now() }
		}
		return checkoutCheck
	}

	/**
	 * What an update brings that the house doesn't run yet: a staged release's notes, a global install's newer commits, or
	 * a checkout's commits since it started, up to main as its last check fetched it
	 */
	async function comingChanges() {
		if (release) return stagedRelease.value ? releaseChanges(stagedRelease.value) : []
		if (install) {
			const { newest } = installCheck.value
			return newest ? await commitsOf(install, newest, install.commit).catch(() => []) : []
		}
		if (!checkout || !startedCommit) return []
		// Main's commits come only with an Update that can fast-forward to them; a restart brings just HEAD's
		return gitLog(
			'HEAD',
			...(checkoutCheck?.canUpdate ? ['refs/remotes/origin/main'] : []),
			`^${startedCommit}`,
		)
	}

	async function changes(since) {
		if (release) return { commits: releaseChanges(release) }
		if (since !== null && !/^[\da-f]{7,40}$/.test(since)) return { commits: [] }
		// An install has no git history; GitHub's, up to the newest, includes what an update brings
		if (install) {
			const head = installCheck.value.newest ?? install.commit
			return { commits: await commitsOf(install, head, since).catch(() => []) }
		}
		return {
			commits: await gitLog(...(since === null ? ['-n', '20', 'HEAD'] : [`${since}..HEAD`])),
		}
	}

	async function updateServer(req) {
		ownerOnly(req, 'Only the owner updates the server')
		if (install) {
			const now = await fetchNewest(install)
			stagedCommit.value = now === install.commit ? null : now
			return {
				commit: install.commit,
				staged: stagedCommit.value,
				...(stagedCommit.value && restartSoon(`updating to ${stagedCommit.value.slice(0, 7)}`)),
			}
		}
		if (checkout) {
			const found = await checkCheckout()
			if (found?.error) throw Object.assign(new Error(found.error), { status: 502 })
			if (!found?.canUpdate)
				throw Object.assign(
					new Error('Update needs a clean checkout on main that can fast-forward'),
					{
						status: 409,
					},
				)
			await runGit(['merge', '--ff-only', '--no-autostash', 'refs/remotes/origin/main'], 0).catch(
				() => {
					throw Object.assign(new Error("Couldn't fast-forward main"), { status: 409 })
				},
			)
			const head = await git('rev-parse', 'HEAD')
			return { staged: head, ...restartSoon(`updating to ${head.slice(0, 7)}`) }
		}
		if (!release)
			throw Object.assign(
				new Error(
					'no release to update here: pull a checkout, or run the line that installed it again',
				),
				{
					status: 409,
				},
			)
		await stageRelease()
		// Another house or the terminal may already have swapped the shared copy.
		const next = stagedRelease.value ?? readRelease(root)
		const staged = next && next.tag !== release.tag ? next.tag : null
		return {
			release: release.tag,
			staged,
			...(staged && restartSoon(`updating to ${staged}`)),
		}
	}

	async function info() {
		return {
			commit: install?.commit ?? (await gitHead(root, gitDir)),
			startedCommit: release || install ? null : startedCommit,
			checkout,
			release: release?.tag ?? null,
			releaseChecked: releaseChecked.value,
			staged: stagedRelease.value?.tag ?? stagedCommit.value ?? null,
			install: install && {
				by: install.by,
				from: install.from,
				...installCheck.value,
			},
		}
	}

	const dropOldRelease = () => {
		if (release) rmSync(oldDir, { recursive: true, force: true })
	}

	return {
		release,
		install,
		stagedRelease,
		info,
		changes,
		comingChanges,
		checkCheckout,
		updateServer,
		activateStagedRelease,
		dropOldRelease,
	}
}
