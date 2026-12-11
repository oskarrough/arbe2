/**
 * Lets a thread work in its own checkout of its folder's repo instead of the main one: a jj workspace, or a git worktree
 * on a branch of its own, made on its runner before its agent first runs, and removed when the thread is archived if
 * nothing in it is uncommitted and no open thread works in it. One pruning looks after goes as soon as a run ends if
 * everything in it is pushed, and comes back from main with the next. Each lives in
 * `$XDG_DATA_HOME/arbe/checkouts/<repo>/<thread>-<title>` on the runner.
 */
import { realpathSync } from 'node:fs'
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
 * Like REMOVE.jj, for a checkout pruned because its thread is idle or archived, and stricter, since a thread may come
 * back to it. It removes only a folder in its repo's checkouts folder that the repo lists as workspace $NAME at that
 * path, with nothing in it but what a remote has: no uncommitted changes, no commit missing from every remote, and no
 * ignored file besides node_modules and `.work/`, which installs and scratch fill. Any command failing stops it before
 * the removal, as does another workspace inside it, a merge or a bookmark on its working copy, whose tip alone wouldn't make it again. With $CHECK
 * set it changes nothing, jj's record of the folder included, and says `removable <tip>`; else `removed <tip>`, or why
 * it stayed: `gone` for no folder and no workspace by its name, `elsewhere`, `stale`, `nested <count>`, `dirty <count>`, `merge <parents>`, `unpushed <count>`, `named`, or
 * `ignored <count> <first names>`.
 *
 * $ARCHIVE names a bookmark to save what's dirty or unpushed under instead of keeping it for that, past every other
 * check: the working copy, or its parent if that's empty, becomes the parent of a new empty one, so no later edit
 * rewrites it, and the bookmark is created there or moved forward to it in one jj operation, then read back:
 * `saved <commit> <dirty> <unpushed>`, the folder left for FINISH; with $CHECK `archivable <dirty> <unpushed>`. A
 * bookmark already elsewhere is `taken <bookmark>`, one that didn't read back `unsaved <bookmark>`.
 */
const PRUNE = String.raw`set -euo pipefail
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
if [ -L "$dest/.jj" ] || [ ! -d "$dest/.jj" ] || [ -L "$dest/.jj/repo" ] || [ ! -f "$dest/.jj/repo" ] ||
	[ "$(cd "$dest/.jj" && cd "$(cat repo)" 2>/dev/null && pwd -P || :)" != "$store" ]; then
	echo stale; exit 0
fi
(cd "$dest" && jj --ignore-working-copy workspace list -T 'if(current_workspace, name ++ "\0")') > "$lists/current"
[ "$(tr -d '\0' < "$lists/current")" = "$NAME" ] || { echo stale; exit 0; }
[ "$(cd "$dest" && jj --ignore-working-copy workspace root)" = "$dest" ] || { echo stale; exit 0; }
jj -R "$MAIN" --ignore-working-copy workspace list -T 'name ++ "\0" ++ root ++ "\0"' > "$lists/workspaces"
registered=
nested=0
while IFS= read -r -d '' name && IFS= read -r -d '' at; do
	at=$(cd "$at" 2>/dev/null && pwd -P || printf '%s' "$at")
	if [ "$name" = "$NAME" ] && [ "$at" = "$dest" ]; then registered=1
	elif [ "${'$'}{at#"$dest"/}" != "$at" ]; then nested=$((nested + 1)); fi
done < "$lists/workspaces"
[ -n "$registered" ] || { echo stale; exit 0; }
if [ "$nested" -gt 0 ]; then echo "nested $nested"; exit 0; fi
cd "$dest"
# A dry run asks jj only what it recorded and looks for edits since on disk; a real one has jj record them first
if [ -n "${'$'}{CHECK:-}" ]; then changed=$(jj --ignore-working-copy diff -r @ --summary); else changed=$(jj diff -r @ --summary); fi
dirty=0
if [ -n "$changed" ]; then dirty=$(printf '%s\n' "$changed" | wc -l); fi
if [ "$dirty" -gt 0 ] && [ -z "${'$'}{ARCHIVE:-}" ]; then echo "dirty $dirty"; exit 0; fi
jj --ignore-working-copy log --no-graph -r 'parents(@)' -T 'commit_id ++ "\n"' > "$lists/parents"
if [ "$(wc -l < "$lists/parents")" != 1 ]; then echo "merge $(wc -l < "$lists/parents")"; exit 0; fi
jj --ignore-working-copy log --no-graph -r '::@- ~ ::remote_bookmarks()' -T 'commit_id ++ "\n"' > "$lists/unpushed"
jj --ignore-working-copy log --no-graph -r '@ ~ ::remote_bookmarks() ~ (empty() & description(exact:""))' -T 'commit_id ++ "\n"' > "$lists/kept"
unpushed=$(wc -l < "$lists/unpushed")
if [ -s "$lists/kept" ] && [ "$dirty" = 0 ]; then unpushed=$((unpushed + 1)); fi
if [ "$unpushed" -gt 0 ] && [ -z "${'$'}{ARCHIVE:-}" ]; then echo "unpushed $unpushed"; exit 0; fi
# The save's own bookmark, left on the working copy by a save the house never heard end, names nothing
jj --ignore-working-copy log --no-graph -r @ -T 'local_bookmarks.map(|b| b.name() ++ "\n").join("")' > "$lists/named"
grep -vxF -- "${'$'}{ARCHIVE:-}" "$lists/named" > "$lists/others" || :
jj --ignore-working-copy log --no-graph -r '@ & tags()' -T 'commit_id ++ "\n"' >> "$lists/others"
if [ -s "$lists/others" ]; then echo named; exit 0; fi
jj --ignore-working-copy file list -T 'path ++ "\0"' > "$lists/tracked.raw"
LC_ALL=C sort -z "$lists/tracked.raw" > "$lists/tracked"
# Every file on disk but jj's own, the git link, scratch and installs, sorted, into $1
on_disk() {
	find . \( -path ./.jj -type d -o -path ./.git -type f -o -path ./.work -type d -o -name node_modules -type d \) -prune -o ! -type d -printf '%P\0' > "$lists/disk.raw"
	LC_ALL=C sort -z "$lists/disk.raw" > "$1"
}
on_disk "$lists/disk"
if [ -n "${'$'}{CHECK:-}" ]; then
	find . \( -path ./.jj -type d -o -path ./.git -type f -o -path ./.work -type d -o -name node_modules -type d \) -prune -o ! -type d -cnewer .jj/working_copy/tree_state -printf '%P\0' > "$lists/newer"
	LC_ALL=C comm -z -13 "$lists/disk" "$lists/tracked" >> "$lists/newer"
	if [ -s "$lists/newer" ] && [ -z "${'$'}{ARCHIVE:-}" ]; then echo "dirty $(tr -cd '\0' < "$lists/newer" | wc -c)"; exit 0; fi
	if [ -s "$lists/newer" ] && [ "$dirty" = 0 ]; then dirty=$(tr -cd '\0' < "$lists/newer" | wc -c); fi
fi
# A dry run can't tell a new file jj would record from an ignored one, so it counts it as ignored
LC_ALL=C comm -z -23 "$lists/disk" "$lists/tracked" > "$lists/ignored"
if [ -s "$lists/ignored" ]; then
	echo "ignored $(tr -cd '\0' < "$lists/ignored" | wc -c) $(head -z -n 3 "$lists/ignored" | tr '\n\0' '? ')"
	exit 0
fi
if [ "$dirty" -gt 0 ] || [ "$unpushed" -gt 0 ]; then
	# Where a save goes: the working copy if it holds anything, else its parent; a dry run looks at what jj recorded
	save=$(jj --ignore-working-copy log --no-graph -r 'coalesce(@ ~ (empty() & description(exact:"")), @-)' -T 'commit_id')
	# The bookmark's one plain target, empty for none; anything else, a conflict or a deletion merged with a move, is no id
	target() { jj --ignore-working-copy "$@" bookmark list -T 'if(!remote, if(conflict, "conflict", normal_target.commit_id()) ++ "\n")' "exact:$ARCHIVE" 2>/dev/null; }
	plain() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }
	# Only one behind what would be saved can move forward to it
	behind() {
		local was=$1 rev=$2
		shift 2
		[ -z "$was" ] || { plain "$was" && [ -n "$(jj --ignore-working-copy "$@" log --no-graph -r "$was & ::$rev" -T 'commit_id')" ]; }
	}
	before=$(target)
	behind "$before" @ 2>/dev/null || { echo "taken $ARCHIVE"; exit 0; }
	if [ -n "${'$'}{CHECK:-}" ]; then echo "archivable $dirty $unpushed"; exit 0; fi
	# The save becomes the parent of a new empty working copy, so a later edit can never rewrite it, nor move the bookmark
	if [ "$(jj --ignore-working-copy log --no-graph -r @ -T 'commit_id')" = "$save" ]; then
		jj new >&2
		save=$(jj --ignore-working-copy log --no-graph -r @- -T 'commit_id')
	fi
	# Set against the operation it was checked at: one jj ran meanwhile is merged with it, a conflict not overwritten
	op=$(jj --ignore-working-copy op log -n 1 --no-graph -T 'id')
	before=$(target --at-op "$op")
	behind "$before" "$save" --at-op "$op" 2>/dev/null || { echo "taken $ARCHIVE"; exit 0; }
	if [ -n "$before" ]; then
		# Moved only from where it is, behind this save, so an earlier save stays in this one
		jj --ignore-working-copy --at-op "$op" bookmark move "exact:$ARCHIVE" --from "$before" --to "$save" >&2
	else
		jj --ignore-working-copy --at-op "$op" bookmark create "$ARCHIVE" -r "$save" >&2
	fi
	# Saved only once another jj reads it back from the repo as this save, its one plain target
	if [ "$(target -R "$MAIN")" != "$save" ]; then
		if [ -n "$before" ]; then echo "taken $ARCHIVE"; else echo "unsaved $ARCHIVE"; fi
		exit 0
	fi
	echo "saved $save $dirty $unpushed"
	exit 0
fi
tip=$(jj --ignore-working-copy log --no-graph -r @- -n 1 -T 'commit_id.short(12)')
if [ -n "${'$'}{CHECK:-}" ]; then echo "removable $tip"; exit 0; fi
cd /
jj -R "$MAIN" workspace forget "$NAME" >&2
rm -rf "$dest"
echo "removed $tip"`

/**
 * Removes a checkout PRUNE saved at $SAVE under bookmark $ARCHIVE once it checks, at its path, that nothing changed
 * since the save: still workspace $NAME there, the bookmark still at the save, its working copy the save or empty on
 * top of it, no file newer than jj's last look, every file on disk one jj tracks, and no workspace inside it. Then
 * `jj workspace forget` and the folder goes: `removed`, also when an earlier try got that far. Otherwise it stays:
 * `changed <bookmark>`, or `orphan` for a folder jj no longer lists, or no folder where jj lists one, left for a person.
 */
const FINISH = String.raw`set -euo pipefail
lists=$(mktemp -d)
trap 'rm -rf "$lists"' EXIT
q() { jj -R "$MAIN" --ignore-working-copy "$@"; }
q workspace list -T 'name ++ "\0" ++ root ++ "\0"' > "$lists/workspaces"
registered=
nested=0
while IFS= read -r -d '' name && IFS= read -r -d '' at; do
	at=$(cd "$at" 2>/dev/null && pwd -P || printf '%s' "$at")
	if [ "$name" = "$NAME" ] && [ "$at" = "$DEST" ]; then registered=1
	elif [ "$name" = "$NAME" ]; then registered=elsewhere
	elif [ "${'$'}{at#"$DEST"/}" != "$at" ]; then nested=$((nested + 1)); fi
done < "$lists/workspaces"
if [ ! -e "$DEST" ] && [ ! -L "$DEST" ]; then
	if [ -z "$registered" ]; then echo removed; else echo orphan; fi
	exit 0
fi
[ "$registered" = 1 ] || { echo orphan; exit 0; }
if [ -L "$DEST" ] || [ ! -d "$DEST" ] || [ "$(cd "$DEST" && pwd -P)" != "$DEST" ]; then echo orphan; exit 0; fi
# The folder itself is that workspace of this repo, as PRUNE checked, not something else put at its path
store=$(cd "$MAIN/.jj/repo" && pwd -P)
if [ -L "$DEST/.jj" ] || [ ! -d "$DEST/.jj" ] || [ -L "$DEST/.jj/repo" ] || [ ! -f "$DEST/.jj/repo" ] ||
	[ "$(cd "$DEST/.jj" && cd "$(cat repo)" 2>/dev/null && pwd -P || :)" != "$store" ]; then
	echo orphan; exit 0
fi
[ "$(cd "$DEST" && jj --ignore-working-copy workspace list -T 'if(current_workspace, name)')" = "$NAME" ] || { echo orphan; exit 0; }
[ "$(cd "$DEST" && jj --ignore-working-copy workspace root)" = "$DEST" ] || { echo orphan; exit 0; }
changed() { echo "changed $ARCHIVE"; exit 0; }
[ "$nested" = 0 ] || changed
[ "$(q bookmark list -T 'if(!remote, if(conflict, "conflict", normal_target.commit_id()) ++ "\n")' "exact:$ARCHIVE" 2>/dev/null)" = "$SAVE" ] || changed
q log --no-graph -r "$NAME@ & ($SAVE | ($SAVE+ & empty() & description(exact:\"\") & ~merges()))" -T 'commit_id ++ "\n"' > "$lists/at"
[ -s "$lists/at" ] || changed
[ -f "$DEST/.jj/working_copy/tree_state" ] || changed
cd "$DEST"
find . \( -path ./.jj -type d -o -path ./.git -type f -o -path ./.work -type d -o -name node_modules -type d \) -prune -o ! -type d -cnewer .jj/working_copy/tree_state -printf '%P\0' > "$lists/newer"
[ ! -s "$lists/newer" ] || changed
find . \( -path ./.jj -type d -o -path ./.git -type f -o -path ./.work -type d -o -name node_modules -type d \) -prune -o ! -type d -printf '%P\0' | LC_ALL=C sort -z > "$lists/disk"
q file list -r "$NAME@" -T 'path ++ "\0"' | LC_ALL=C sort -z > "$lists/tracked"
cmp -s "$lists/disk" "$lists/tracked" || changed
cd /
jj -R "$MAIN" workspace forget "$NAME" >&2
rm -rf "$DEST"
echo removed`

/** How long before pruning saves what's on no remote under a bookmark and removes the checkout anyway */
const SAVE_AFTER_MS = 7 * 24 * 60 * 60 * 1000

/** Why a checkout is kept, from what PRUNE or REMOVE said: `dirty 3` is "3 files have uncommitted changes" */
const keptBecause = (outcome, detail) => {
	const [count, ...names] = detail.split(' ')
	const plural = count !== '1'
	if (outcome === 'dirty')
		return `${count} ${plural ? 'files have' : 'file has'} uncommitted changes`
	if (outcome === 'unpushed') return `${count} ${plural ? 'commits are' : 'commit is'} on no remote`
	if (outcome === 'ignored')
		return `${count} untracked or ignored ${plural ? 'files' : 'file'}, like ${names.filter(Boolean).join(', ')}`
	if (outcome === 'stale')
		return "its folder is no workspace of the repo at that path, so what's in it can't be checked"
	if (outcome === 'nested')
		return `${count} other ${plural ? 'workspaces live' : 'workspace lives'} inside it`
	if (outcome === 'merge') return `its working copy merges ${count} commits`
	if (outcome === 'named') return 'a bookmark or tag points at its working copy'
	if (outcome === 'elsewhere') return "it isn't in its repo's checkouts folder"
	if (outcome === 'taken') return `bookmark ${count} already holds other work, so it wasn't saved`
	if (outcome === 'unsaved')
		return `bookmark ${count} didn't read back as set, so it wasn't removed`
	if (outcome === 'changed') return `its files changed while it was saved under ${count}`
	if (outcome === 'orphan')
		return "its folder and jj's workspace list disagree after it was saved, so it's left for you"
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
		const [parent] = await run(
			doc.runner,
			doc.main,
			MAKE[doc.kind],
			{ DEST: doc.path, NAME: doc.name, BRANCH: doc.branch, AGAIN: again ? '1' : '' },
			signal,
		)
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

	const notPrunable = async (threadId) =>
		(await core.busy(threadId)) ? 'its thread is working' : ''

	/** How long since a thread's last message, archived or not; NaN without one */
	async function idleFor(threadId) {
		const [last] = await core.exact((all) =>
			all('select max(at) as at from arbe_messages where thread_id = ?', threadId),
		)
		return Date.now() - Date.parse(last?.at ?? '')
	}

	/**
	 * The bookmark pruning saves a thread's checkout under if it's on no remote: `archived/<thread>`, once the thread has
	 * no work going and no message for more than a week; else ''
	 */
	async function savesUnder(threadId) {
		if (await core.busy(threadId)) return ''
		return (await idleFor(threadId)) > SAVE_AFTER_MS ? `archived/${threadId}` : ''
	}

	/**
	 * Removes an archived thread's checkout if it's clean and no open thread works in it, as a fork of it does; else
	 * keeps it, saying why. Unarchived before its runner could remove it, the thread works in it again; stopped, it's kept.
	 * With `prune`, the thread may be open but not working, its checkout is checked as PRUNE does, and one no longer prunable
	 * goes back to how it `was`. With `ended`, a checkout that stays goes back to how it was without saying so, as it would
	 * after every turn. A thread archived while
	 * pruning looked, open when it began (`hidden` false), skipped archiving's removal, so pruning hands it over in the
	 * commit that would keep it; if its thread is working again, that run's end does it. With `archive`, pruning saves
	 * what's on no remote under `archived/<thread>` if the thread is still a week idle, keeps the saved tip and moves
	 * to its finish phase, which removes it, even after a restart. Its result is `{outcome, why}`, `archived` with the
	 * `bookmark` and `tip` too.
	 */
	const Remove = defineTask({
		name: 'arbe.checkout-remove',
		version: 1,
		initial: () => /** @type {{phase: string, save?: string}} */ ({ phase: 'remove' }),
		phases: {
			async remove(task, rt, ctx) {
				const { conversationId: threadId, input } = task
				const prune = input?.prune === true
				const ended = input?.ended === true
				await core.runners.online((await core.snapshot(Checkout, threadId)).runner, rt.signal)
				// Read again: a runner renamed while this waited wakes it under its new name
				const doc = await core.snapshot(Checkout, threadId)
				const notNow = prune || ended ? await notPrunable(threadId) : ''
				if (notNow || (!prune && !(await core.thread(threadId)).hidden))
					return rt.commit(async (tx) => {
						const now = await tx.doc(Checkout, threadId)
						if (prune) Object.assign(now, { state: input.was, note: input.note })
						else Object.assign(now, { state: 'made', note: '' })
						return finished('completed', { outcome: 'kept', why: notNow })
					}, ctx)
				// Asked to save, it saves only if the thread is still a week idle
				const saving = input?.archive === true ? await savesUnder(threadId) : ''
				const users = await core.workingIn(doc.runner, doc.path, threadId)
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
								...(prune ? { ARCHIVE: saving } : {}),
							},
							rt.signal,
						)
					} catch (error) {
						if (rt.signal.aborted) throw error
						said = `failed ${error.message}`
					}
				const [outcome, save] = said.split(' ')
				if (outcome !== 'saved') return settle(task, doc, said, users, rt, ctx)
				// Saved and read back: its tip is kept before anything is removed, so a restart from here finishes the removal
				await rt.commit(async (tx) => {
					Object.assign(await tx.doc(Checkout, threadId), { tip: save.slice(0, 12) })
					return { status: /** @type {const} */ ('running'), checkpoint: { phase: 'finish', save } }
				}, ctx)
				return finish(
					{ ...task, state: { ...task.state, checkpoint: { phase: 'finish', save } } },
					rt,
					ctx,
				)
			},
			finish,
		},
		abort: ({ conversationId: threadId }, rt, ctx) =>
			rt.commit(async (tx) => {
				const now = await tx.doc(Checkout, threadId)
				if (now.state === 'removing')
					Object.assign(now, { state: 'kept', note: 'its removal was stopped' })
				return finished('aborted')
			}, ctx),
	})

	/** Removes a checkout its Remove saved, wherever an earlier try left it, then settles as `archived` */
	async function finish(task, rt, ctx) {
		const { conversationId: threadId } = task
		const { save } = /** @type {any} */ (task.state).checkpoint
		await core.runners.online((await core.snapshot(Checkout, threadId)).runner, rt.signal)
		const doc = await core.snapshot(Checkout, threadId)
		let said
		try {
			;[said] = await run(
				doc.runner,
				doc.main,
				FINISH,
				{
					DEST: doc.path,
					NAME: doc.name,
					MAIN: doc.main,
					ARCHIVE: `archived/${threadId}`,
					SAVE: save,
				},
				rt.signal,
			)
		} catch (error) {
			if (rt.signal.aborted) throw error
			said = `failed ${error.message}`
		}
		return settle(
			task,
			doc,
			said === 'removed' ? `archived ${save.slice(0, 12)}` : said,
			[],
			rt,
			ctx,
		)
	}

	/**
	 * Ends a Remove with what its runner `said`: removed, archived at a tip or gone, else kept and why. A thread archived
	 * while pruning looked, open when it began, is handed over to archiving's removal instead
	 */
	function settle({ conversationId: threadId, input }, doc, said, users, rt, ctx) {
		const prune = input?.prune === true
		const ended = input?.ended === true
		const [outcome, ...rest] = said.split(' ')
		const detail = rest.join(' ')
		return rt.commit(async (tx) => {
			const now = await tx.doc(Checkout, threadId)
			if (outcome === 'removed' || outcome === 'gone' || outcome === 'archived') {
				const archived = outcome === 'archived' ? `archived/${threadId}` : ''
				Object.assign(now, { state: 'removed', note: '', ...(detail ? { tip: detail } : {}) })
				await core.trailed(tx, threadId, undefined, 'checkout-removed', {
					path: doc.path,
					...(doc.branch ? { branch: doc.branch } : { tip: detail }),
					...(archived ? { archived } : {}),
				})
				return finished('completed', {
					outcome: archived ? 'archived' : 'removed',
					why: '',
					...(archived ? { bookmark: archived, tip: detail } : {}),
				})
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
			// Pruned again each week, a checkout kept for the same reason says so in its trail once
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
	 * Prunes every checkout in scope that's no longer needed, one at a time, waiting for each: `{removed, archived, kept,
	 * counts}`, each checkout as `{thread, path, why}`, one archived also with the `bookmark` its work is saved under and
	 * its `tip`. A dry run changes nothing and estimates what it would remove or archive, keeping one with a file touched
	 * since jj last looked unless it would archive it
	 */
	async function pruneOnce(dryRun) {
		const removed = []
		const archived = []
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
			let why = doc.kind === 'jj' ? await notPrunable(threadId) : 'only jj checkouts are pruned'
			if (!why && !core.runners.isOnline(doc.runner)) why = `${doc.runner} is offline`
			const saving = why ? '' : await savesUnder(threadId)
			let saved
			if (!why && dryRun) {
				const users = await core.workingIn(doc.runner, doc.path, threadId)
				if (users.length)
					why = `${users.length === 1 ? 'thread' : 'threads'} ${users.join(', ')} still ${users.length === 1 ? 'works' : 'work'} in it`
				else {
					const [said] = await run(doc.runner, doc.main, PRUNE, {
						DEST: doc.path,
						NAME: doc.name,
						MAIN: doc.main,
						CHECK: '1',
						ARCHIVE: saving,
					}).catch((error) => [`failed ${error.message}`])
					const [outcome, ...rest] = said.split(' ')
					if (outcome === 'archivable') saved = { bookmark: saving }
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
							...(saving ? { archive: true } : {}),
						},
						background(threadId),
					)
				})
				const result = task && (await core.waitForTask(task)).state.outcome
				why =
					result?.status !== 'completed'
						? 'its removal was stopped'
						: result.result.outcome === 'removed' || result.result.outcome === 'archived'
							? ''
							: result.result.why
				if (!why && result.result.outcome === 'archived')
					saved = { bookmark: result.result.bookmark, tip: result.result.tip }
			}
			if (why) kept.push({ ...one, why })
			else if (saved) archived.push({ ...one, ...saved })
			else removed.push(one)
		}
		return {
			dryRun,
			removed,
			archived,
			kept,
			counts: { removed: removed.length, archived: archived.length, kept: kept.length },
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
	const logPrune = ({ removed, archived, kept, counts }) => {
		const name = (one) => path.basename(one.path)
		console.log(
			`checkouts pruned: ${counts.removed} removed, ${counts.archived} archived, ${counts.kept} kept`,
		)
		for (const one of removed) console.log(`  removed ${name(one)}`)
		for (const one of archived)
			console.log(`  archived ${name(one)}: saved under ${one.bookmark} at ${one.tip}`)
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

	return {
		serve,
		ownCheckout,
		checkoutHolding,
		beforeRun,
		async archiving(tx, id) {
			const doc = await tx.doc(Checkout, id)
			if (doc.state === 'made' || doc.state === 'kept') {
				doc.state = 'removing'
				await tx.createTask(Remove, {}, background(id))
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
			if ((doc?.state !== 'made' && doc?.state !== 'kept') || doc.kind !== 'jj') return
			const scope = await pruneScope()
			if (doc.main !== scope.main || doc.runner !== scope.runner) return
			if (!core.runners.isOnline(doc.runner)) return
			await core.commit(async (tx) => {
				const now = await tx.doc(Checkout, threadId)
				if (now.state !== doc.state) return
				now.state = 'removing'
				// An archived thread's checkout still here missed archiving's removal, which it gets now
				const hidden = (await core.threadIn(tx, threadId)).hidden === true
				await tx.createTask(
					Remove,
					hidden
						? { ended: true }
						: { prune: true, ended: true, was: doc.state, note: doc.note, hidden },
					background(threadId),
				)
			})
		},
		start: () => void pruneDaily(),
		extension: defineExtension({ name: 'arbe.checkouts', tasks: [Remove] }),
	}
}
