/**
 * Lets a thread work in its own checkout of its folder's repo instead of the main one: a jj workspace, or a git worktree
 * on a branch of its own, made on its runner before its agent first runs, and removed when the thread is archived if
 * nothing in it is uncommitted and no open thread works in it. One pruning looks after goes as soon as a run ends if
 * everything in it is pushed, and comes back from main with the next; a day idle or archived, it goes with its
 * uncommitted or unpushed work too. Each lives in
 * `$XDG_DATA_HOME/arbe/checkouts/<repo>/<thread>-<title>` on the runner.
 *
 * Pruning looks after the checkouts of arbe's own code on the house's runner; `checkouts: {prune: {runner, repo}}` in
 * arbe.json names another. `arbe checkouts prune` does it on demand, and with `--dry-run` only says what it would do.
 */
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { defineDoc, defineExtension, defineTask } from '@earendil-works/pi-durable'
import { remoteEnv } from '../runner/protocol.js'
import { AGENT } from '../client/to.js'
import { background, finished } from '../lib/durable.js'
import { ScriptRun } from './script.js'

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

/** Makes the checkout at $DEST unless it's there, and prints where it started */
const MAKE = {
	jj: String.raw`set -e
if [ ! -e "$DEST" ] && [ ! -L "$DEST" ]; then
	mkdir -p "$(dirname "$DEST")"
	# A folder removed outside arbe can leave its workspace registered. Forget only our name and path.
	if [ -n "$AGAIN" ]; then
		workspaces=$(jj --ignore-working-copy workspace list -T 'name ++ "\t" ++ root ++ "\n"')
		if grep -Fxq -- "$NAME"$'\t'"$DEST" <<< "$workspaces"; then jj workspace forget "$NAME" >&2; fi
		gitdir=$(jj git root)
		worktrees=$(git --git-dir "$gitdir" worktree list --porcelain)
		if grep -Fxq -- "worktree $DEST" <<< "$worktrees" && [ ! -e "$DEST" ] && [ ! -L "$DEST" ]; then
			git --git-dir "$gitdir" worktree remove --force -- "$DEST" >&2
		fi
	fi
	# The nearest immutable ancestor can be behind main@origin if the main checkout is stale.
	jj workspace add --name "$NAME" -r 'coalesce(present(main@origin), heads(::@ & immutable()))' "$DEST" >&2
fi
[ -d "$DEST" ]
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

/**
 * Like REMOVE.jj, for a checkout pruned while its thread isn't working, and stricter, since a thread may come back to
 * it. It removes only a folder in its repo's checkouts folder that the repo lists as workspace $NAME at that path, with
 * nothing in it but what a remote has: no uncommitted changes, no commit missing from every remote, no merge or
 * bookmark on its working copy, whose tip alone wouldn't make it again, no file jj didn't record but one it ignores,
 * as scratch usually is, or one in node_modules, and no sparse working copy. Each workspace of the repo inside it must pass
 * the same checks on its own, and goes with it; any other repo inside it keeps it. Any command failing stops it before
 * the removal. With $CHECK set it changes nothing, jj's record of the folder included, and says `removable <tip>`;
 * else `removed <tip>`, or why it stayed: `gone` for no folder and no workspace by its name, `elsewhere`, `stale`,
 * `sparse`, `dirty <count>`, `merge <parents>`, `unpushed <count>`, `named`, `unrecorded <count> <first names>`, `repo <folder>`,
 * or `inside <folder>\t<why>` for a workspace inside it that stays.
 *
 * $DISCARD lets the folder go despite uncommitted changes or commits on no remote, never a workspace inside it that
 * has them: jj records the working copy first and keeps every commit, the last with work in it said as
 * `discarded <commit> <dirty> <unpushed>`; with $CHECK `discardable <dirty> <unpushed>`.
 */
const PRUNE = String.raw`set -euo pipefail
shopt -s inherit_errexit
# A dry run reads at jj's one current operation, so divergent ones fail it instead of being merged by a new one
if [ -n "${'$'}{CHECK:-}" ]; then jj() { command jj --at-op=@ "$@"; }; fi
lists=$(mktemp -d)
trap 'rm -rf "$lists"' EXIT
if [ -L "$DEST" ] || { [ -e "$DEST" ] && [ ! -d "$DEST" ]; }; then echo stale; exit 0; fi
if [ ! -e "$DEST" ]; then
	jj -R "$MAIN" --ignore-working-copy workspace list -T 'name ++ "\0"' > "$lists/names"
	found=0
	grep -zqxF -- "$NAME" "$lists/names" || found=$?
	if [ "$found" = 0 ]; then echo stale; elif [ "$found" = 1 ]; then echo gone; else exit "$found"; fi
	exit 0
fi
root=$(cd "${'$'}{XDG_DATA_HOME:-$HOME/.local/share}/arbe/checkouts/$(basename "$MAIN")" 2>/dev/null && pwd -P || :)
if [ -L "$DEST" ] || [ "$(cd "$DEST" && pwd -P)" != "$DEST" ] || [ -z "$root" ] || [ "$(dirname "$DEST")" != "$root" ]; then
	echo elsewhere; exit 0
fi
dest=$DEST
store=$(cd "$MAIN/.jj/repo" && pwd -P)
# Whether the folder $1 is workspace $2 of this repo, rooted there, with no link on the way
is_workspace() {
	[ ! -L "$1" ] && [ -d "$1" ] && [ "$(cd "$1" && pwd -P)" = "$1" ] || return 1
	[ ! -L "$1/.jj" ] && [ -d "$1/.jj" ] && [ ! -L "$1/.jj/repo" ] && [ -f "$1/.jj/repo" ] || return 1
	[ "$(cd "$1/.jj" && cd "$(cat repo)" 2>/dev/null && pwd -P || :)" = "$store" ] || return 1
	[ "$(cd "$1" && jj --ignore-working-copy workspace list -T 'if(current_workspace, name ++ "\0")' | tr -d '\0')" = "$2" ] || return 1
	[ "$(cd "$1" && jj --ignore-working-copy workspace root)" = "$1" ]
}
is_workspace "$dest" "$NAME" || { echo stale; exit 0; }
# The repo's other workspaces inside this one, by the path it lists or the one that resolves to
jj -R "$MAIN" --ignore-working-copy workspace list -T 'name ++ "\0" ++ root ++ "\0"' > "$lists/workspaces"
registered=
: > "$lists/inner"
while IFS= read -r -d '' name && IFS= read -r -d '' at; do
	real=$(cd "$at" 2>/dev/null && pwd -P || printf '%s' "$at")
	if [ "$name" = "$NAME" ] && [ "$real" = "$dest" ]; then registered=1
	elif [ "${'$'}{real#"$dest"/}" != "$real" ] || [ "${'$'}{at#"$dest"/}" != "$at" ]; then
		printf '%s\0%s\0' "$name" "$at" >> "$lists/inner"
	fi
done < "$lists/workspaces"
[ -n "$registered" ] || { echo stale; exit 0; }

# Judges workspace $2 at $1, leaving the workspaces inside it to their own judging; $3 set lets uncommitted or
# unpushed work go. Says clean <tip>, discard <commit> <dirty> <unpushed>, or why it stays
judge() {
	local at=$1 discard=$3 out=$lists/judge dirty=0 unpushed changed skipped inner found status
	rm -rf "$out"
	mkdir "$out"
	cd "$at"
	: > "$out/skip"
	while IFS= read -r -d '' skipped && IFS= read -r -d '' inner; do
		[ "${'$'}{inner#"$at"/}" = "$inner" ] || printf '%s\0' "${'$'}{inner#"$at"/}" >> "$out/skip"
	done < "$lists/inner"
	# Paths on stdin that aren't in a workspace inside this one
	outside() {
		local file skip
		if [ ! -s "$out/skip" ]; then cat; return; fi
		while IFS= read -r -d '' file; do
			while IFS= read -r -d '' skip; do [[ "$file" != "$skip"/* ]] || continue 2; done < "$out/skip"
			printf '%s\0' "$file"
		done
	}
	# A sparse working copy holds files jj doesn't look at. Known gap: arbe never makes one, so this is the only check
	[ "$(jj --ignore-working-copy sparse list)" = . ] || { echo sparse; return; }
	# A dry run asks jj only what it recorded and looks for edits since on disk; a real one has jj record them first
	if [ -n "${'$'}{CHECK:-}" ]; then changed=$(jj --ignore-working-copy diff -r @ --summary); else changed=$(jj diff -r @ --summary); fi
	if [ -n "$changed" ]; then dirty=$(printf '%s\n' "$changed" | wc -l); fi
	if [ "$dirty" -gt 0 ] && [ -z "$discard" ]; then echo "dirty $dirty"; return; fi
	jj --ignore-working-copy log --no-graph -r 'parents(@)' -T 'commit_id ++ "\n"' > "$out/parents"
	if [ "$(wc -l < "$out/parents")" != 1 ]; then echo "merge $(wc -l < "$out/parents")"; return; fi
	jj --ignore-working-copy log --no-graph -r '::@- ~ ::remote_bookmarks()' -T 'commit_id ++ "\n"' > "$out/unpushed"
	jj --ignore-working-copy log --no-graph -r '@ ~ ::remote_bookmarks() ~ (empty() & description(exact:""))' -T 'commit_id ++ "\n"' > "$out/kept"
	unpushed=$(wc -l < "$out/unpushed")
	if [ -s "$out/kept" ] && [ "$dirty" = 0 ]; then unpushed=$((unpushed + 1)); fi
	if [ "$unpushed" -gt 0 ] && [ -z "$discard" ]; then echo "unpushed $unpushed"; return; fi
	jj --ignore-working-copy log --no-graph -r @ -T 'local_bookmarks.map(|b| b.name() ++ "\n").join("")' > "$out/named"
	jj --ignore-working-copy log --no-graph -r '@ & tags()' -T 'commit_id ++ "\n"' >> "$out/named"
	if [ -s "$out/named" ]; then echo named; return; fi
	# Another repo inside it, which none of these checks see into: a clone, or a workspace jj no longer lists
	find . -path ./.jj -prune -o \( -name .jj -o -name .git \) -prune -printf '%P\0' > "$out/repos"
	while IFS= read -r -d '' found; do
		[ "${'$'}{found%/*}" != "$found" ] || continue
		found=${'$'}{found%/*}
		while IFS= read -r -d '' inner; do [[ "$found" != "$inner" && "$found" != "$inner"/* ]] || continue 2; done < "$out/skip"
		echo "repo $found"
		return
	done < "$out/repos"
	jj --ignore-working-copy file list -T 'path ++ "\0"' | LC_ALL=C sort -z > "$out/tracked"
	# Every file on disk but jj's own, the git link and installs, which can be tens of thousands
	find . \( -path ./.jj -type d -o -path ./.git -type f -o -name node_modules -type d \) -prune -o ! -type d -printf '%P\0' | outside | LC_ALL=C sort -z > "$out/disk"
	# Files jj didn't record and doesn't ignore: one too large to record, or new since it looked
	LC_ALL=C comm -z -23 "$out/disk" "$out/tracked" > "$out/untracked"
	: > "$out/ignored"
	if [ -s "$out/untracked" ]; then
		status=0
		# Known gap: git's ignore rules stand in for jj's, matched case-sensitively as jj does
		git -c core.ignoreCase=false --git-dir="$(jj --ignore-working-copy git root)" --work-tree=. check-ignore --no-index -z --stdin < "$out/untracked" > "$out/ignored.raw" || status=$?
		[ "$status" -le 1 ] || return "$status"
		LC_ALL=C sort -z "$out/ignored.raw" > "$out/ignored"
	fi
	LC_ALL=C comm -z -23 "$out/untracked" "$out/ignored" > "$out/unrecorded"
	if [ -n "${'$'}{CHECK:-}" ]; then
		# What a real run's recording would find: files it doesn't ignore touched since jj looked, or gone. One it didn't
		# record when it last looked stays unrecorded; one new since, it would record
		find . \( -path ./.jj -type d -o -path ./.git -type f -o -name node_modules -type d \) -prune -o ! -type d -cnewer .jj/working_copy/tree_state -printf '%P\0' | outside | LC_ALL=C sort -z | LC_ALL=C comm -z -23 - "$out/ignored" > "$out/newer"
		LC_ALL=C comm -z -23 "$out/unrecorded" "$out/newer" > "$out/declined"
		mv "$out/declined" "$out/unrecorded"
		LC_ALL=C comm -z -13 "$out/disk" "$out/tracked" >> "$out/newer"
		found=$(LC_ALL=C sort -zu "$out/newer" | tr -cd '\0' | wc -c)
		if [ "$found" -gt 0 ] && [ -z "$discard" ]; then echo "dirty $found"; return; fi
		if [ "$found" -gt 0 ] && [ "$dirty" = 0 ]; then dirty=$found; fi
	fi
	if [ -s "$out/unrecorded" ]; then
		echo "unrecorded $(tr -cd '\0' < "$out/unrecorded" | wc -c) $(head -z -n 3 "$out/unrecorded" | tr '\n\0' '? ')"
		return
	fi
	if [ "$dirty" -gt 0 ] || [ "$unpushed" -gt 0 ]; then
		# The last commit with work in it: the working copy if it holds anything, else its parent
		found=$(jj --ignore-working-copy log --no-graph -r 'coalesce(@ ~ (empty() & description(exact:"")), @-)' -T 'commit_id')
		[[ "$found" =~ ^[0-9a-f]{40}$ ]] || return 1
		echo "discard $found $dirty $unpushed"
		return
	fi
	found=$(jj --ignore-working-copy log --no-graph -r @- -n 1 -T 'commit_id.short(12)')
	[[ "$found" =~ ^[0-9a-f]{12}$ ]] || return 1
	echo "clean $found"
}

: > "$lists/forget"
while IFS= read -r -d '' name && IFS= read -r -d '' at; do
	inside=${'$'}{at#"$dest"/}
	is_workspace "$at" "$name" || { printf 'inside %s\t%s\n' "$inside" stale; exit 0; }
	said=$(judge "$at" "$name" '')
	[ "${'$'}{said%% *}" = clean ] || { printf 'inside %s\t%s\n' "$inside" "$said"; exit 0; }
	printf '%s\0' "$name" >> "$lists/forget"
done < "$lists/inner"
said=$(judge "$dest" "$NAME" "${'$'}{DISCARD:-}")
read -r outcome first dirty unpushed <<< "$said"
if [ "$outcome" != clean ] && [ "$outcome" != discard ]; then echo "$said"; exit 0; fi
if [ -n "${'$'}{CHECK:-}" ]; then
	if [ "$outcome" = clean ]; then echo "removable $first"; else echo "discardable $dirty $unpushed"; fi
	exit 0
fi
printf '%s\0' "$NAME" >> "$lists/forget"
mapfile -d '' forget < "$lists/forget"
cd /
jj -R "$MAIN" workspace forget "${'$'}{forget[@]}" >&2
rm -rf "$dest"
if [ "$outcome" = clean ]; then echo "removed $first"; else echo "discarded $first $dirty $unpushed"; fi`

/** How long an open thread goes without a message before pruning lets its uncommitted or unpushed work go */
const DISCARD_AFTER_MS = 24 * 60 * 60 * 1000

/** What a discarded checkout let go: "2 uncommitted files, 1 commit on no remote" */
const lostWork = ({ dirty, unpushed }) =>
	[
		dirty && `${dirty} uncommitted ${dirty === 1 ? 'file' : 'files'}`,
		unpushed && `${unpushed} ${unpushed === 1 ? 'commit' : 'commits'} on no remote`,
	]
		.filter(Boolean)
		.join(', ')

/** Why a checkout is kept, from what PRUNE or REMOVE said: `dirty 3` is "3 files have uncommitted changes" */
const keptBecause = (outcome, detail) => {
	if (outcome === 'inside') {
		const [folder, said = ''] = detail.split('\t')
		const [why, ...rest] = said.split(' ')
		return `workspace ${folder} inside it stays: ${keptBecause(why, rest.join(' '))}`
	}
	if (outcome === 'repo') return `another repo is inside it, at ${detail}`
	const [count, ...names] = detail.split(' ')
	const plural = count !== '1'
	if (outcome === 'dirty')
		return `${count} ${plural ? 'files have' : 'file has'} uncommitted changes`
	if (outcome === 'unpushed') return `${count} ${plural ? 'commits are' : 'commit is'} on no remote`
	if (outcome === 'unrecorded')
		return `${count} ${plural ? 'files' : 'file'} jj neither records nor ignores, like ${names.filter(Boolean).join(', ')}`
	if (outcome === 'stale')
		return "its folder is no workspace of the repo at that path, so what's in it can't be checked"
	if (outcome === 'sparse') return "its working copy is sparse, so jj doesn't see all its files"
	if (outcome === 'merge') return `its working copy merges ${count} commits`
	if (outcome === 'named') return 'a bookmark or tag points at its working copy'
	if (outcome === 'elsewhere') return "it isn't in its repo's checkouts folder"
	return `couldn't remove it: ${detail}`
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

	/**
	 * The thread whose own checkout holds `cwd` on `runner`: this one, or the one it was forked or started from, nearest
	 * first, as `[id, doc]`; a fork works in its source's
	 */
	async function checkoutHolding(threadId, runner, cwd) {
		for (let id = threadId; id; id = core.parentOf(id)) {
			const doc = await core.snapshot(Checkout, id)
			if (!doc?.state || doc.runner !== runner) continue
			const inside = path.relative(doc.path, cwd)
			if (!inside.startsWith('..') && !path.isAbsolute(inside)) return [id, doc]
		}
		return []
	}

	// Concurrent workspace adds contend for the main checkout's jj lock.
	const adding = new Map()
	async function addWorkspace(repo, make) {
		const previous = adding.get(repo) ?? Promise.resolve()
		const current = previous.then(make, make)
		adding.set(repo, current)
		try {
			return await current
		} finally {
			if (adding.get(repo) === current) adding.delete(repo)
		}
	}

	/**
	 * Before a thread's agent runs: the checkout it works in, its own or a fork's source's, made if it's planned, or made
	 * again if its folder is missing, once a removal under way has ended
	 */
	async function beforeRun(threadId, agent, signal) {
		const row = await core.thread(threadId)
		if (row.agents[AGENT]?.conversation !== agent) return
		const to = await core.agentOf(agent, AGENT)
		if (!to?.runner) return
		const cwd = core.cwdOf((await core.known())[to.runner], to)
		const [owner, found] = await checkoutHolding(threadId, to.runner, cwd)
		let doc = found
		// A removal can hand over to another as it ends, so wait until none is left
		for (let waited = true; doc?.state === 'removing' && waited;) {
			waited = false
			for (const task of await core.tasks({ conversationId: owner, kind: Remove.definition.name }))
				if (task.state.status !== 'terminal') {
					waited = true
					await core.waitForTask(task.id)
				}
			doc = await core.snapshot(Checkout, owner)
		}
		if (!doc || doc.state === 'removing' || (doc.state === 'planned' && owner !== threadId)) return
		const again = doc.state !== 'planned'
		if (doc.state === 'made' || doc.state === 'kept') {
			if (doc.kind !== 'jj') return
			const found = await remoteEnv(core.runners, doc.runner, doc.main).exists(doc.path, {
				...BACKGROUND_CONTEXT,
				abortSignal: signal,
			})
			if (found.ok !== true) throw new Error(found.error.message)
			if (found.value) return
		}
		const make = () =>
			run(
				doc.runner,
				doc.main,
				MAKE[doc.kind],
				{ DEST: doc.path, NAME: doc.name, BRANCH: doc.branch, AGAIN: again ? '1' : '' },
				signal,
			)
		const [parent] =
			doc.kind === 'jj' ? await addWorkspace(`${doc.runner}\0${doc.main}`, make) : await make()
		await core.commit(async (tx) => {
			const now = await tx.doc(Checkout, owner)
			if (now.state !== doc.state) return
			now.state = 'made'
			now.note = ''
			now.parent = parent
			await core.trailed(tx, owner, undefined, 'checkout-made', {
				path: doc.path,
				...(again ? { tip: parent.split(' ')[0] } : { parent }),
			})
		})
		if (again && doc.kind === 'jj')
			return '[Your checkout was recreated. Any unpushed edits are gone.]'
	}

	const notPrunable = (threadId, running) => (running.has(threadId) ? 'its thread is working' : '')

	/** How long since a thread's last message, archived or not; NaN without one */
	async function idleFor(threadId) {
		const [last] = await core.exact((all) =>
			all('select max(at) as at from arbe_messages where thread_id = ?', threadId),
		)
		return Date.now() - Date.parse(last?.at ?? '')
	}

	/** Once nothing is using a checkout, whether pruning may let its uncommitted or unpushed work go too. */
	async function discards(threadId) {
		if ((await core.thread(threadId)).hidden) return true
		return (await idleFor(threadId)) > DISCARD_AFTER_MS
	}

	/**
	 * Removes an archived thread's checkout if it's clean and no open thread works in it, as a fork of it does; else
	 * keeps it, saying why. Unarchived before its runner could remove it, the thread works in it again; stopped, it's kept.
	 * With `prune`, the thread may be open but not working, its checkout is checked as PRUNE does, and one no longer
	 * prunable goes back to how it `was`. With `ended`, a checkout that stays goes back to how it was without saying so,
	 * as it would after every turn. A thread archived while pruning looked, open when it began (`hidden` false), skipped
	 * archiving's removal, so pruning hands it over in the commit that would keep it; if its thread is working again,
	 * that run's end does it. With `discard`, pruning lets uncommitted or unpushed work go if the thread still may, as
	 * `discards` says. Its result is `{outcome, why}`, `discarded` with the `commit`, `dirty` and `unpushed` too.
	 */
	const Remove = defineTask({
		name: 'arbe.checkout-remove',
		version: 1,
		initial: () => ({ phase: 'remove' }),
		phases: {
			async remove(task, rt, ctx) {
				const { conversationId: threadId, input } = task
				const prune = input?.prune === true
				await core.runners.online((await core.snapshot(Checkout, threadId)).runner, rt.signal)
				// Read again: a runner renamed while this waited wakes it under its new name
				const doc = await core.snapshot(Checkout, threadId)
				// Once marked removing, later runs wait in beforeRun. Protect those already past it.
				const running = await core.workingThreads(ScriptRun.definition.name)
				const notNow = notPrunable(threadId, running)
				if (notNow || (!prune && !(await core.thread(threadId)).hidden))
					return rt.commit(async (tx) => {
						const now = await tx.doc(Checkout, threadId)
						// If work ended while we still held the checkout, its cleanup saw 'removing' and skipped it.
						if (
							notNow &&
							(await core.threadIn(tx, threadId)).hidden &&
							(await tx.task(running.get(threadId))).state.status === 'terminal'
						)
							await tx.createTask(Remove, {}, background(threadId))
						else if (prune) Object.assign(now, { state: input.was, note: input.note })
						else Object.assign(now, { state: 'made', note: '' })
						return finished('completed', { outcome: 'kept', why: notNow })
					}, ctx)
				const discard = prune && input?.discard === true && (await discards(threadId))
				const users = await core.workingIn(doc.runner, doc.path, threadId, running)
				let said = `used ${users.join(', ')}`
				// A runner renamed meanwhile hides its agents from workingIn under the old name
				if ((await core.snapshot(Checkout, threadId)).runner !== doc.runner)
					said = 'failed its runner was renamed while it was checked'
				else if (!users.length)
					try {
						;[said] = await run(
							doc.runner,
							doc.main,
							prune ? PRUNE : REMOVE[doc.kind],
							{
								DEST: doc.path,
								NAME: doc.name,
								MAIN: doc.main,
								// The runner's own environment is inherited, so both are always set here
								CHECK: '',
								DISCARD: discard ? '1' : '',
							},
							rt.signal,
						)
					} catch (error) {
						if (rt.signal.aborted) throw error
						said = `failed ${error.message}`
					}
				return settle(task, doc, said, users, rt, ctx)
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

	/**
	 * Ends a Remove with what its runner `said`: removed at a tip, discarded or gone, else kept and why. A thread archived
	 * while pruning looked, open when it began, is handed over to archiving's removal instead
	 */
	function settle({ conversationId: threadId, input }, doc, said, users, rt, ctx) {
		const prune = input?.prune === true
		const ended = input?.ended === true
		const [outcome, ...rest] = said.split(' ')
		const detail = rest.join(' ')
		return rt.commit(async (tx) => {
			const now = await tx.doc(Checkout, threadId)
			if (outcome === 'discarded') {
				const [commit, dirty, unpushed] = rest
				// Its next message makes it afresh, not at the work let go; the trail keeps that commit for a person
				Object.assign(now, {
					state: 'removed',
					tip: '',
					note: `its work was discarded, last at ${commit.slice(0, 12)}`,
				})
				await core.trailed(tx, threadId, undefined, 'checkout-removed', {
					path: doc.path,
					discarded: commit,
				})
				return finished('completed', {
					outcome: 'discarded',
					why: '',
					commit,
					dirty: Number(dirty),
					unpushed: Number(unpushed),
				})
			}
			if (outcome === 'removed' || outcome === 'gone') {
				Object.assign(now, { state: 'removed', note: '', ...(detail ? { tip: detail } : {}) })
				await core.trailed(tx, threadId, undefined, 'checkout-removed', {
					path: doc.path,
					...(doc.branch ? { branch: doc.branch } : { tip: detail }),
				})
				return finished('completed', { outcome: 'removed', why: '' })
			}
			if (prune && input.hidden === false && (await core.threadIn(tx, threadId)).hidden) {
				Object.assign(now, { state: 'removing', note: '' })
				await tx.createTask(Remove, {}, background(threadId))
				return finished('completed', { outcome: 'kept', why: '' })
			}
			if (ended && prune) {
				Object.assign(now, { state: input.was, note: input.note })
				return finished('completed', { outcome: 'kept', why: '' })
			}
			const why =
				outcome === 'used'
					? `${users.length === 1 ? 'thread' : 'threads'} ${detail} still ${users.length === 1 ? 'works' : 'work'} in it`
					: keptBecause(outcome, detail)
			// Pruned again each day, a checkout kept for the same reason says so in its trail once
			if (!prune || input.note !== why)
				await core.trailed(tx, threadId, undefined, 'checkout-kept', { path: doc.path, why })
			Object.assign(now, { state: 'kept', note: why })
			return finished('completed', { outcome: 'kept', why })
		}, ctx)
	}

	/**
	 * Which checkouts pruning looks at: those of one repo on one runner, by default this house's own code on the runner
	 * it lends; arbe.json's `checkouts: {prune: {runner, repo}}` names another
	 */
	async function pruneScope() {
		const { runner, repo } = core.config.checkouts?.prune ?? {}
		let main = ''
		try {
			main = realpathSync(repo ?? core.root)
		} catch {}
		return { runner: runner ?? (await core.ownRunner()), main }
	}

	/**
	 * Prunes every checkout in scope that's no longer needed, one at a time, waiting for each: `{removed, discarded, kept,
	 * counts}`, each checkout as `{thread, path, why}`, one discarded also with how many files were `dirty`, how many
	 * commits `unpushed`, and the last `commit` with its work. A dry run changes nothing and estimates what it would
	 * remove or discard, counting a file touched since jj last looked as changed, and has no commit
	 */
	async function pruneOnce(dryRun) {
		const removed = []
		const discarded = []
		const kept = []
		const scope = await pruneScope()
		for (const threadId of core.threadIds().toReversed()) {
			const doc = await core.snapshot(Checkout, threadId)
			if (doc?.state !== 'made' && doc?.state !== 'kept') continue
			if (doc.main !== scope.main) continue
			const one = { thread: threadId, path: doc.path }
			// The same repo's checkout under another runner's name is never checked here, only listed
			if (doc.runner !== scope.runner) {
				kept.push({ ...one, why: `it names runner ${doc.runner}, not ${scope.runner}` })
				continue
			}
			const running = await core.workingThreads(ScriptRun.definition.name)
			let why = doc.kind === 'jj' ? notPrunable(threadId, running) : 'only jj checkouts are pruned'
			if (!why && !core.runners.isOnline(doc.runner)) why = `${doc.runner} is offline`
			const discard = !why && (await discards(threadId))
			let lost
			if (!why && dryRun) {
				const users = await core.workingIn(doc.runner, doc.path, threadId, running)
				if (users.length)
					why = `${users.length === 1 ? 'thread' : 'threads'} ${users.join(', ')} still ${users.length === 1 ? 'works' : 'work'} in it`
				else {
					const [said] = await run(doc.runner, doc.main, PRUNE, {
						DEST: doc.path,
						NAME: doc.name,
						MAIN: doc.main,
						CHECK: '1',
						DISCARD: discard ? '1' : '',
					}).catch((error) => [`failed ${error.message}`])
					const [outcome, ...rest] = said.split(' ')
					if (outcome === 'discardable')
						lost = { dirty: Number(rest[0]), unpushed: Number(rest[1]) }
					else if (outcome !== 'removable' && outcome !== 'gone')
						why = keptBecause(outcome, rest.join(' '))
				}
			} else if (!why) {
				const task = await core.commit(async (tx) => {
					const now = await tx.doc(Checkout, threadId)
					if (now.state !== doc.state) return undefined
					now.state = 'removing'
					return tx.createTask(
						Remove,
						{
							prune: true,
							was: doc.state,
							note: doc.note,
							hidden: (await core.threadIn(tx, threadId)).hidden === true,
							...(discard ? { discard: true } : {}),
						},
						background(threadId),
					)
				})
				const result = task && (await core.waitForTask(task)).state.outcome
				why =
					result?.status !== 'completed'
						? 'its removal was stopped'
						: result.result.outcome === 'removed' || result.result.outcome === 'discarded'
							? ''
							: result.result.why
				if (!why && result.result.outcome === 'discarded') {
					const { commit, dirty, unpushed } = result.result
					lost = { commit, dirty, unpushed }
				}
			}
			if (why) kept.push({ ...one, why })
			else if (lost) discarded.push({ ...one, ...lost })
			else removed.push(one)
		}
		return {
			dryRun,
			removed,
			discarded,
			kept,
			counts: { removed: removed.length, discarded: discarded.length, kept: kept.length },
		}
	}

	/** One prune at a time: a second waits for the first */
	let pruning = Promise.resolve()
	const prune = (dryRun) => {
		const next = pruning.then(() => pruneOnce(dryRun))
		pruning = next.then(
			() => {},
			() => {},
		)
		return next
	}

	/** What a prune did, in the server's log: its counts, then each checkout kept and why */
	const logPrune = ({ removed, discarded, kept, counts }) => {
		const name = (one) => path.basename(one.path)
		console.log(
			`checkouts pruned: ${counts.removed} removed, ${counts.discarded} discarded, ${counts.kept} kept`,
		)
		for (const one of removed) console.log(`  removed ${name(one)}`)
		for (const one of discarded)
			console.log(`  discarded ${name(one)}: ${lostWork(one)}, last at ${one.commit}`)
		for (const one of kept) console.log(`  kept ${name(one)}: ${one.why}`)
	}

	/**
	 * Prunes once its runner is online after the server starts, then every day. Scope is read again each hour it waits,
	 * so a house that lends its runner later, or a runner renamed, is followed
	 */
	async function pruneDaily() {
		const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref())
		for (;;) {
			const { runner, main } = await pruneScope()
			const waiting = new AbortController()
			const online =
				runner && main
					? await Promise.race([
							core.runners.online(runner, waiting.signal).then(
								() => true,
								() => false,
							),
							sleep(3_600_000).then(() => false),
						])
					: (await sleep(3_600_000), false)
			waiting.abort()
			if (!online || !core.runners.isOnline(runner)) continue
			await prune(false).then(logPrune, (error) =>
				console.error(`checkouts prune: ${error.message}`),
			)
			await sleep(86_400_000)
		}
	}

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
	 * is in a repo, so the picker offers a checkout of its own; the owner's POST /api/checkouts `{prune, dryRun}` prunes
	 */
	async function serve(threadId, query, body, user) {
		if (threadId !== undefined) return threadCheckout(threadId)
		if (body?.prune === true) {
			if (user !== core.owner)
				throw Object.assign(new Error('Only the owner prunes checkouts'), { status: 403 })
			return prune(body.dryRun === true)
		}
		if (body !== undefined)
			throw new Error(
				'GET /api/checkouts?runner=&dir= says which repo a folder is in; POST {prune: true} prunes',
			)
		const name = query.get('runner')
		const runner = name && (await core.known())[name]
		if (!runner) throw new Error(`No runner named ${name}`)
		if (!core.runners.isOnline(name)) return { kind: null }
		const repo = await repoOf(name, core.cwdOf(runner, { dir: query.get('dir') ?? '' }))
		return { kind: repo?.kind ?? null }
	}

	async function archiving(tx, id) {
		const doc = await tx.doc(Checkout, id)
		if (doc.state === 'made' || doc.state === 'kept') {
			doc.state = 'removing'
			await tx.createTask(Remove, {}, background(id))
		}
	}

	return {
		serve,
		ownCheckout,
		checkoutHolding,
		beforeRun,
		archiving,
		// A quiet script doesn't trigger ended. Resume only the archive it held up.
		committed({ changes }) {
			for (const { type, value } of changes) {
				if (
					type !== 'task' ||
					value.kind !== ScriptRun.definition.name ||
					value.state.status !== 'terminal'
				)
					continue
				const id = core.archivedThreadOf(value.conversationId)
				if (id) core.commit((tx) => archiving(tx, id)).catch((error) => console.error(error))
			}
		},
		/** Before a runner is renamed: its threads' checkouts, read outside the commit, follow it in the commit */
		async renamingRunner(from, to) {
			const ids = []
			for (const id of core.threadIds())
				if ((await core.snapshot(Checkout, id))?.runner === from) ids.push(id)
			if (!ids.length) return undefined
			return async (tx) => {
				for (const id of ids) {
					const doc = await tx.doc(Checkout, id)
					if (doc.runner === from) doc.runner = to
				}
			}
		},
		/**
		 * Once a thread's work has ended: its own checkout, if pruning looks after it, is pruned now if it's clean and
		 * pushed, and made again from main when the thread carries on
		 */
		async ended(threadId) {
			const doc = await core.snapshot(Checkout, threadId)
			if (doc?.state !== 'made' && doc?.state !== 'kept') return
			const scope = await pruneScope()
			const prune =
				doc.kind === 'jj' &&
				doc.main === scope.main &&
				doc.runner === scope.runner &&
				core.runners.isOnline(doc.runner)
			await core.commit(async (tx) => {
				const now = await tx.doc(Checkout, threadId)
				if (now.state !== doc.state) return
				// Archiving during a run defers removal until now, even outside the prune scope.
				const hidden = (await core.threadIn(tx, threadId)).hidden === true
				if (!hidden && !prune) return
				now.state = 'removing'
				await tx.createTask(
					Remove,
					hidden ? {} : { prune: true, ended: true, was: doc.state, note: doc.note, hidden },
					background(threadId),
				)
			})
		},
		start: () => void pruneDaily(),
		extension: defineExtension({ name: 'arbe.checkouts', tasks: [Remove] }),
	}
}
