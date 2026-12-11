/**
 * Lets a thread work in its own checkout of its folder's repo instead of the main one: a jj workspace, or a git worktree
 * on a branch of its own, made on its runner before its agent first runs, and removed when the thread is archived if
 * nothing in it is uncommitted and no open thread works in it. Each lives in
 * `$XDG_DATA_HOME/arbe/checkouts/<repo>/<thread>-<title>` on the runner.
 */
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineDoc, defineExtension, defineTask } from '@earendil-works/pi-durable'
import { remoteEnv } from '../runner/protocol.js'
import { AGENT } from '../client/to.js'
import { background, finished } from '../lib/durable.js'

/**
 * Which repo a folder is in, the nearest where one is nested in another: its kind, the checkout it's in, that repo's
 * main checkout, where checkouts go, and the folder itself with symlinks resolved, as the first three are
 */
const DETECT = String.raw`
jjtop=$(jj root 2>/dev/null)
gittop=$(git rev-parse --show-toplevel 2>/dev/null)
if [ -n "$jjtop" ] && [ ${'$'}{#jjtop} -ge ${'$'}{#gittop} ]; then
	top=$(cd "$jjtop" && pwd -P); echo jj; echo "$top"
	if [ -f "$top/.jj/repo" ]; then (cd "$top/.jj" && cd "$(cat repo)/../.." && pwd -P); else echo "$top"; fi
elif [ -n "$gittop" ]; then
	top=$(cd "$gittop" && pwd -P)
	echo git; echo "$top"
	(cd "$(git rev-parse --path-format=absolute --git-common-dir)/.." && pwd -P)
else
	echo none; echo; echo
fi
echo "${'$'}{XDG_DATA_HOME:-$HOME/.local/share}"
pwd -P
`

/** Only reuse an install for the same lockfile. Linking node_modules would let an install in one checkout change another. */
const PACKAGES = String.raw`
if [ ! -e "$DEST/node_modules" ] && [ ! -L "$DEST/node_modules" ] &&
	cmp -s node_modules/.pnpm/lock.yaml "$DEST/pnpm-lock.yaml" && command -v pnpm >/dev/null; then
	(cd "$DEST" && CI=1 pnpm --config.manage-package-manager-versions=false install --offline --frozen-lockfile --ignore-scripts --ignore-pnpmfile) >&2 || :
fi`

/** Makes the checkout at $DEST unless it's there, again at $REV once it was removed, and prints where it started */
const MAKE = {
	jj: String.raw`set -e
if [ ! -d "$DEST" ]; then
	mkdir -p "$(dirname "$DEST")"
	# The nearest immutable ancestor can be behind main@origin if the main checkout is stale.
	jj workspace add --name "$NAME" -r "${'$'}{REV:-coalesce(present(main@origin), heads(::@ & immutable()))}" "$DEST" >&2
fi
${PACKAGES}
cd "$DEST"
jj log --no-graph -r @- -n 1 -T 'commit_id.short(12) ++ " " ++ description.first_line()'`,
	git: String.raw`set -e
if [ ! -d "$DEST" ]; then
	mkdir -p "$(dirname "$DEST")"
	if git show-ref --verify -q "refs/heads/$BRANCH"; then git worktree add "$DEST" "$BRANCH" >&2
	else git worktree add -b "$BRANCH" "$DEST" HEAD >&2; fi
fi
${PACKAGES}
git -C "$DEST" log -1 --format='%h %s' HEAD`,
}

/** Removes the checkout at $DEST if nothing in it is uncommitted: `removed <tip>`, `dirty <count>` or `gone` */
const REMOVE = {
	jj: String.raw`set -e
cd "$DEST" 2>/dev/null || { echo gone; exit 0; }
changed=$(jj diff -r @ --summary)
if [ -n "$changed" ]; then echo "dirty $(printf '%s\n' "$changed" | wc -l)"; exit 0; fi
tip=$(jj log --no-graph -r @- -n 1 -T 'commit_id.short(12)')
jj workspace forget "$NAME" >&2
cd / && rm -rf "$DEST"
echo "removed $tip"`,
	git: String.raw`set -e
cd "$DEST" 2>/dev/null || { echo gone; exit 0; }
changed=$(git status --porcelain)
if [ -n "$changed" ]; then echo "dirty $(printf '%s\n' "$changed" | wc -l)"; exit 0; fi
tip=$(git rev-parse --short HEAD)
cd "$MAIN" && git worktree remove "$DEST"
echo "removed $tip"`,
}

/** A title as a folder name: lowercase words joined by dashes, at most 40 characters */
const slug = (title) =>
	title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.slice(0, 40)
		.replace(/^-+|-+$/g, '')

export function server(core) {
	/**
	 * A thread's own checkout: `state` is '' for none, then `planned`, `made`, `removing`, and `removed` or `kept`.
	 * `cwd` is where its agent works, `path` plus the folder's place in the repo; `parent` the revision it started from.
	 */
	const Checkout = defineDoc({
		kind: 'arbe.checkout',
		version: 1,
		scope: 'conversation',
		history: 'latest',
		fork: 'initial',
		checkpointWhen: () => true,
		initial: () => ({
			state: '',
			kind: '',
			runner: '',
			main: '',
			path: '',
			cwd: '',
			name: '',
			branch: '',
			parent: '',
			tip: '',
			note: '',
		}),
	})

	/** Runs `script` in `cwd` on `runner` with `env`: its stdout's lines, or an error with what it printed */
	async function run(runner, cwd, script, env, signal) {
		let out = ''
		let err = ''
		const result = await remoteEnv(core.runners, runner, cwd).exec(
			['bash', '-c', script],
			{
				env,
				inheritEnv: true,
				onOutput: (text, _context, info) =>
					info.stream === 'stderr' ? (err += text) : (out += text),
			},
			{ ...BACKGROUND_CONTEXT, abortSignal: signal },
		)
		if (result.ok !== true) throw new Error(result.error.message)
		if (result.value.exitCode)
			throw new Error(err.trim().split('\n').slice(-3).join(' ') || `exit ${result.value.exitCode}`)
		return out.split('\n')
	}

	/** The repo `dir` on `runner` is in, or undefined outside one */
	async function repoOf(runner, dir, signal) {
		const [kind, top, main, data, here] = await run(runner, dir, DETECT, {}, signal)
		return kind === 'none' ? undefined : { kind, top, main, data, here }
	}

	/**
	 * Before a thread with its own checkout is made: checks its agent's folder is in a repo, and answers what puts the
	 * agent in a checkout named after the thread, in the commit that makes it: `(tx, id, title) => to`.
	 */
	async function ownCheckout(to, signal) {
		const runner = (await core.known())[to.runner]
		if (!core.runners.isOnline(to.runner))
			throw new Error(`${to.runner} is offline; a thread's own checkout is made there as it starts`)
		const folder = core.cwdOf(runner, to)
		const repo = await repoOf(to.runner, folder, signal)
		if (!repo)
			throw new Error(`${folder} is in no jj or git repo, so it has no checkouts of its own`)
		return async (tx, id, title) => {
			const name = [id, slug(title)].filter(Boolean).join('-')
			const at = path.join(repo.data, 'arbe', 'checkouts', path.basename(repo.main), name)
			const cwd = path.join(at, path.relative(repo.top, repo.here))
			Object.assign(await tx.doc(Checkout, id), {
				state: 'planned',
				kind: repo.kind,
				runner: to.runner,
				main: repo.main,
				path: at,
				cwd,
				name,
				branch: repo.kind === 'git' ? `arbe/${name}` : '',
			})
			return { ...to, dir: cwd }
		}
	}

	/** Before the thread's agent runs: its checkout, made if it's planned, or made again if archiving removed it */
	async function beforeRun(threadId, agent, signal) {
		const doc = await core.snapshot(Checkout, threadId)
		if (!['planned', 'removed'].includes(doc?.state)) return
		const row = await core.thread(threadId)
		if (row.agents[AGENT]?.conversation !== agent) return
		const to = await core.agentOf(agent, AGENT)
		if (to?.runner !== doc.runner || core.cwdOf((await core.known())[to.runner], to) !== doc.cwd)
			return
		const again = doc.state === 'removed'
		const [parent] = await run(
			doc.runner,
			doc.main,
			MAKE[doc.kind],
			{ DEST: doc.path, NAME: doc.name, BRANCH: doc.branch, REV: again ? doc.tip : '' },
			signal,
		)
		await core.commit(async (tx) => {
			const now = await tx.doc(Checkout, threadId)
			if (now.state !== doc.state) return
			now.state = 'made'
			now.note = ''
			if (!again) now.parent = parent
			await core.trailed(tx, threadId, undefined, 'checkout-made', {
				path: doc.path,
				...(again ? { tip: doc.tip } : { parent }),
			})
		})
	}

	/**
	 * Removes an archived thread's checkout if it's clean and no open thread works in it, as a fork of it does; else
	 * keeps it, saying why. Unarchived before its runner could remove it, the thread works in it again; stopped, it's kept.
	 */
	const Remove = defineTask({
		name: 'arbe.checkout-remove',
		version: 1,
		initial: () => ({ phase: 'remove' }),
		phases: {
			async remove({ conversationId: threadId }, rt, ctx) {
				const doc = await core.snapshot(Checkout, threadId)
				await core.runners.online(doc.runner, rt.signal)
				if (!(await core.thread(threadId)).hidden)
					return rt.commit(async (tx) => {
						Object.assign(await tx.doc(Checkout, threadId), { state: 'made', note: '' })
						return finished()
					}, ctx)
				const users = await core.workingIn(doc.runner, doc.path, threadId)
				let said = `used ${users.join(', ')}`
				if (!users.length)
					try {
						;[said] = await run(
							doc.runner,
							doc.main,
							REMOVE[doc.kind],
							{ DEST: doc.path, NAME: doc.name, MAIN: doc.main },
							rt.signal,
						)
					} catch (error) {
						if (rt.signal.aborted) throw error
						said = `failed ${error.message}`
					}
				const [outcome, ...rest] = said.split(' ')
				const detail = rest.join(' ')
				await rt.commit(async (tx) => {
					const now = await tx.doc(Checkout, threadId)
					if (outcome === 'removed' || outcome === 'gone') {
						Object.assign(now, { state: 'removed', note: '', ...(detail ? { tip: detail } : {}) })
						await core.trailed(tx, threadId, undefined, 'checkout-removed', {
							path: doc.path,
							...(doc.branch ? { branch: doc.branch } : { tip: detail }),
						})
					} else {
						const why =
							outcome === 'dirty'
								? `${detail} ${detail === '1' ? 'file has' : 'files have'} uncommitted changes`
								: outcome === 'used'
									? `${users.length === 1 ? 'thread' : 'threads'} ${detail} still ${users.length === 1 ? 'works' : 'work'} in it`
									: `couldn't remove it: ${detail}`
						Object.assign(now, { state: 'kept', note: why })
						await core.trailed(tx, threadId, undefined, 'checkout-kept', { path: doc.path, why })
					}
					return finished()
				}, ctx)
			},
		},
		abort: ({ conversationId: threadId }, rt, ctx) =>
			rt.commit(async (tx) => {
				const now = await tx.doc(Checkout, threadId)
				if (now.state === 'removing')
					Object.assign(now, { state: 'kept', note: 'its removal was stopped' })
				return finished('aborted')
			}, ctx),
	})

	/** A thread's own checkout, or null for none; an error for a thread that doesn't exist */
	async function threadCheckout(threadId) {
		await core.conversation(threadId)
		const doc = await core.snapshot(Checkout, threadId)
		return doc?.state ? doc : null
	}

	core.feed.define('checkout/', {
		keyOf: () => 'checkout',
		all: async (_viewer, param) => {
			const doc = await threadCheckout(Number(param))
			return doc ? [{ key: 'checkout', ...doc }] : []
		},
		match: (change, param) =>
			change.type === 'document' &&
			change.record.kind === Checkout.definition.kind &&
			change.conversationId === Number(param),
	})

	/**
	 * GET /api/threads/:id/checkouts is the thread's own checkout; GET /api/checkouts?runner=&dir= says whether a folder
	 * is in a repo, so the picker offers a checkout of its own
	 */
	async function serve(threadId, query, body) {
		if (threadId !== undefined) return threadCheckout(threadId)
		if (body !== undefined)
			throw new Error('GET /api/checkouts?runner=&dir= says which repo a folder is in')
		const name = query.get('runner')
		const runner = name && (await core.known())[name]
		if (!runner) throw new Error(`No runner named ${name}`)
		if (!core.runners.isOnline(name)) return { kind: null }
		const repo = await repoOf(name, core.cwdOf(runner, { dir: query.get('dir') ?? '' }))
		return { kind: repo?.kind ?? null }
	}

	return {
		serve,
		ownCheckout,
		beforeRun,
		async archiving(tx, id) {
			const doc = await tx.doc(Checkout, id)
			if (doc.state === 'made' || doc.state === 'kept') {
				doc.state = 'removing'
				await tx.createTask(Remove, {}, background(id))
			}
		},
		extension: defineExtension({ name: 'arbe.checkouts', tasks: [Remove] }),
	}
}
