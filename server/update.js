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
			const sha = (text) => (/^[0-9a-f]{40}$/i.test(text?.trim() ?? '') ? text.trim() : null)
			const direct = sha(await readFile(path.join(gitDir, ref), 'utf8').catch(() => null))
			if (direct) return direct
			const common = await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => null)
			if (common) {
				const shared = await readFile(path.resolve(gitDir, common.trim(), ref), 'utf8').catch(
					() => null,
				)
				if (sha(shared)) return sha(shared)
			}
		}
	} catch {}
	return (await runGitIn(root, ['rev-parse', 'HEAD']).catch(() => '')) || null
}

/**
 * An installed arbe, as the Arbe app keeps one, runs a release: a tag, named with its commit and notes in `.release`
 * beside bin.js. A newer one staged in the folder beside it, `<folder>.next`, takes over at the next restart, and the
 * one it replaced waits in `<folder>.old` until this one listens, for the Arbe app to go back to if it never does. A
 * checkout has neither and updates from its own files.
 */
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

/** Tracks releases, global installs, and git checkouts for self-update, commit history, and Settings status. */
export async function createUpdate({
	root,
	startedCommit,
	feed,
	serverSources,
	ownerOnly,
	restartSoon,
}) {
	const gitDir = resolveGitDir(root)
	const runGit = (args, timeout = 5000) => runGitIn(root, args, timeout)
	/** git in the server's own folder; '' when it isn't a checkout, git is missing or the command fails */
	const git = (...args) => runGit(args).catch(() => '')

	/** The checkout's commits in `revisions`, newest first, as `{subject, at}` */
	async function gitLog(...revisions) {
		const log = await git('log', '--format=%cI%x09%s', ...revisions)
		return (log ? log.split('\n') : []).map((line) => ({
			subject: line.slice(line.indexOf('\t') + 1),
			at: line.split('\t')[0],
		}))
	}

	const release = readRelease(root)
	const nextDir = `${root}.next`
	const staged = feed.source(release && readRelease(nextDir))
	serverSources.push(staged)
	if (release) {
		watchFiles(path.dirname(nextDir), (_event, name) => {
			if (name === path.basename(nextDir)) staged.value = readRelease(nextDir)
		}).unref()
	}

	/**
	 * The newest release into `<folder>.next`, through the house.sh this release came with: the Arbe app keeps its own arbe
	 * in `<data>/arbe-desktop/arbe`, and the same script checks the signature and whether the app is new enough
	 */
	const stageNewest = () =>
		new Promise((resolve, reject) =>
			execFile(
				'sh',
				[path.join(root, 'desktop', 'house.sh'), 'update'],
				{
					env: {
						...process.env,
						HOUSE_SCRIPT: '',
						XDG_DATA_HOME: path.dirname(path.dirname(root)),
					},
					timeout: 10 * 60_000,
				},
				(error, _out, err) => {
					if (error)
						return reject(
							Object.assign(new Error(err.trim().split(/\n/).at(-1) || error.message), {
								status: 502,
							}),
						)
					staged.value = readRelease(nextDir)
					resolve(staged.value)
				},
			),
		)

	/** Puts the staged release where this one is, for the restart to start it; this one waits beside it to be deleted */
	const takeStaged = () => {
		if (!staged.value || readRelease(nextDir)?.tag !== staged.value.tag) return
		rmSync(`${root}.old`, { recursive: true, force: true })
		renameSync(root, `${root}.old`)
		try {
			renameSync(nextDir, root)
		} catch (error) {
			renameSync(`${root}.old`, root)
			throw error
		}
		console.log(`restart: from ${release.tag} to ${staged.value.tag}`)
	}

	const install = release ? null : findInstall(root)
	/** The commit a global install's package manager fetched, for the next restart to run */
	const fetched = feed.source(null)
	/**
	 * What the last look at a global install's source found: a newer commit, the release tag of the commit it runs, once
	 * GitHub's tags say it's one, and its failure, null once one ended. Pages hear of it only when that changes, not every
	 * minute; a page that shows when it looked asks for it
	 */
	const looked = feed.source({ newest: null, tag: null, error: undefined })
	let lookedAt = 0
	serverSources.push(fetched, looked)
	if (install) {
		const look = () =>
			newestOf(install).then(
				(found) => {
					lookedAt = Date.now()
					looked.value = {
						newest: found.newest && found.newest !== install.commit ? found.newest : null,
						tag: found.tag,
						error: null,
					}
				},
				(error) => {
					lookedAt = Date.now()
					looked.value = { ...looked.value, error: error.message }
				},
			)
		look()
		setInterval(look, 60_000).unref()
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

	/** The checkout's last check, for what an update brings */
	let lastCheck = null
	/** Only a fresh fetch of main can tell Settings whether the checkout is current. */
	async function checkCheckout() {
		if (!checkout) return null
		lastCheck = await standAgainstMain()
		return lastCheck
	}
	async function standAgainstMain() {
		try {
			await runGit(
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
			)
			const [counts, branch, status] = await Promise.all([
				runGit(['rev-list', '--left-right', '--count', 'HEAD...refs/remotes/origin/main']),
				runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
				runGit([
					'--no-optional-locks',
					'status',
					'--porcelain',
					'--untracked-files=normal',
					'--ignore-submodules=none',
				]),
			])
			const [ahead, behind] = counts.split(/\s+/).map(Number)
			return {
				ahead,
				behind,
				at: Date.now(),
				canUpdate: branch === 'main' && !status && !ahead && behind > 0,
			}
		} catch {
			return { error: "Couldn't check", at: Date.now() }
		}
	}

	/**
	 * What an update brings that the house doesn't run yet: a staged release's notes, a global install's newer commits, or
	 * a checkout's commits since it started, up to main as its last check fetched it
	 */
	async function comingChanges() {
		if (release)
			return (staged.value?.notes ?? []).map((subject) => ({ subject, at: staged.value.at }))
		if (install) {
			const { newest } = looked.value
			return newest ? await commitsOf(install, newest, install.commit).catch(() => []) : []
		}
		if (!checkout || !startedCommit) return []
		// Main's commits come only with an Update that can fast-forward to them; a restart brings just HEAD's
		return gitLog(
			'HEAD',
			...(lastCheck?.canUpdate ? ['refs/remotes/origin/main'] : []),
			`^${startedCommit}`,
		)
	}

	async function changes(since) {
		if (release) return { commits: release.notes.map((subject) => ({ subject, at: release.at })) }
		if (since !== null && !/^[\da-f]{7,40}$/.test(since)) return { commits: [] }
		// An install has no git history; GitHub's, up to the newest, includes what an update brings
		if (install) {
			const head = looked.value.newest ?? install.commit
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
			fetched.value = now === install.commit ? null : now
			return {
				commit: install.commit,
				staged: fetched.value,
				...(fetched.value && restartSoon(`updating to ${fetched.value.slice(0, 7)}`)),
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
			const stagedCommit = await git('rev-parse', 'HEAD')
			return { staged: stagedCommit, ...restartSoon(`updating to ${stagedCommit.slice(0, 7)}`) }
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
		await stageNewest()
		return {
			release: release.tag,
			staged: staged.value?.tag ?? null,
			...(staged.value && restartSoon(`updating to ${staged.value.tag}`)),
		}
	}

	async function info() {
		return {
			/** The commit a global install or the server's checkout is on; null for a release */
			commit: install?.commit ?? (await gitHead(root, gitDir)),
			startedCommit: release || install ? null : startedCommit,
			checkout,
			release: release?.tag ?? null,
			/** The newer release or commit its next restart runs */
			staged: staged.value?.tag ?? fetched.value ?? null,
			/**
			 * A global install: which package manager installed it, from what, the release tag of the commit it runs if it's
			 * one, the newer commit what it was installed from has, if any, and when it last looked and why that failed
			 */
			install: install && {
				by: install.by,
				from: install.from,
				tag: looked.value.tag,
				newest: looked.value.newest,
				checked:
					looked.value.error === undefined ? null : { at: lookedAt, error: looked.value.error },
			},
		}
	}

	const dropOldRelease = () => {
		if (release) rmSync(`${root}.old`, { recursive: true, force: true })
	}

	return {
		release,
		install,
		staged,
		info,
		changes,
		comingChanges,
		checkCheckout,
		updateServer,
		takeStaged,
		dropOldRelease,
	}
}
