#!/usr/bin/env bash
set -euo pipefail

land_jj() {
  LC_ALL=C jj --no-pager --color=never "$@"
}
commits() {
  land_jj log --revision="$1" --no-graph -T 'commit_id ++ "\n"'
}
stop() {
  echo "Stopped: $*" >&2
  exit 1
}
check_hold() {
  local hold
  hold=$(land_jj config list -T 'if(name == "arbe.land-hold", value)')
  [[ -z "$hold" || "$hold" == false ]] || stop 'sprint hold (arbe.land-hold).'
}
check_working_copy() {
  local checked_copy
  checked_copy=$(commits '@')
  if [[ "$checked_copy" != "$working_copy" ]]; then
    land_jj diff --summary --from "$working_copy" --to "$checked_copy" >&2
    stop 'the working copy changed; review the edits before landing.'
  fi
}

from_checkout=false
if [[ ${1-} == --from-checkout ]]; then
  from_checkout=true
  shift
  [[ $# == 1 && $1 =~ ^[a-z0-9]+$ ]] || stop 'usage: pnpm land --from-checkout <commit-id>'
fi
[[ $# -le 1 && ${1-@-} =~ ^(@-|[a-z0-9]+)$ ]] || stop 'usage: pnpm land [commit-id]'
workspace=$(land_jj workspace root)
if $from_checkout; then
  [[ "$workspace" == "$(pwd -P)" && -d .jj/repo ]] ||
    stop 'run --from-checkout from the root of the main checkout.'
else
  [[ "$workspace" == "$(pwd -P)" && -f .jj/repo ]] ||
    stop "run from the root of your own jj workspace (.work/<name> or a thread's own checkout), not the main checkout."
fi
# Every land syncs this checkout, regardless of which workspace it starts in.
checkout=$(land_jj --ignore-working-copy workspace root --name default)
[[ -d "$checkout/.jj/repo" ]] || stop "no main jj checkout at $checkout."
exec 9<"$checkout/.jj"
if ! flock -n 9; then
  echo 'Waiting for another land to finish.' >&2
  flock 9 || stop 'could not lock the repository.'
fi
check_hold
[[ -n $(commits '@ & empty() ~ (conflicts() | merges())') ]] || stop 'the working copy must be clean.'
tip=$(commits 'exactly(@-, 1)')
requested=$(commits "exactly(${1-@-}, 1)")
[[ "$requested" == "$tip" ]] || stop 'the commit must be the parent of the working copy (@-).'
owner=$(land_jj log -r @ --no-graph -T 'working_copies.filter(|workspace| workspace.current_workspace()).map(|workspace| workspace.name()).join("")')
[[ -n "$owner" ]] || stop 'cannot identify the workspace.'

for attempt in 1 2 3; do
  land_jj git fetch --remote origin --branch main
  base=$(commits 'exactly(main@origin, 1)')
  stack="$base..$tip"
  members=$(commits "$stack")
  [[ -n "$members" ]] || stop 'there are no commits to land.'
  root=$(commits "exactly(roots($stack), 1)")
  if $from_checkout && [[ "$root" != "$tip" || $(commits "$tip-") != "$base" ]]; then
    stop 'the checkout commit must be a single commit directly on main@origin; nothing rebased.'
  fi
  unusable=$(commits "$stack & (empty() | conflicts() | merges())")
  [[ -z "$unusable" ]] || stop 'the stack has an empty commit, a conflict or a merge.'
  descendants=$(commits "$root:: ~ ($stack | @)")
  [[ -z "$descendants" ]] || stop 'other work is based on this stack.'
  while IFS= read -r member; do
    # Workers share a Git identity. Use the workspace that committed the change, not its author.
    owners=$(land_jj evolog -r "$member" --no-graph -T 'if(operation.description().starts_with("commit "), operation.workspace_name() ++ "\n")')
    [[ "${owners%%$'\n'*}" == "$owner@" ]] || stop "commit $member wasn't committed in this workspace."
  done <<< "$members"
  sideways=$(commits "main ~ ::$base")
  [[ -z "$sideways" ]] || stop 'local main has changes not on main@origin.'

  if ! $from_checkout; then
    land_jj rebase -s "$root" -o "$base"
    tip=$(commits 'exactly(@-, 1)')
  fi
  unusable=$(commits "($base..$tip | @) & conflicts() | ($base..$tip) & empty()")
  [[ -z "$unusable" ]] || stop 'the stack or working copy has a conflict, or a commit is empty.'
  working_copy=$(commits "@ & empty() & children($tip)")
  [[ -n "$working_copy" ]] || stop 'the working copy changed before the check.'
  pnpm check 9<&- || stop 'pnpm check failed.'
  check_working_copy
  browser_and_docs='glob:"**/*.md" | glob:"client/components/*.js" | glob:"client/*.css" | glob:"client/*.html"'
  needs_examples=$(commits "$base..$tip & files(~($browser_and_docs))")
  if [[ -n "$needs_examples" ]]; then
    pnpm examples 9<&- || stop 'examples failed; nothing pushed.'
  else
    echo 'Only Markdown, client components, CSS or HTML changed; skipping examples.'
  fi
  check_working_copy
  check_hold

  # Pin what we checked without publishing the bookmark locally. A rejected push then leaves
  # main alone, and another workspace can't swap in an unchecked target between set and push.
  operation=$(land_jj op log --no-graph -n 1 -T id)
  pinned=$(land_jj --at-op "$operation" log --no-graph -T commit_id -r "@ & $working_copy & empty()")
  [[ "$pinned" == "$working_copy" ]] || stop 'the working copy changed after the check.'
  sideways=$(land_jj --at-op "$operation" log --no-graph -T commit_id -r "main ~ ::$base")
  [[ -z "$sideways" ]] || stop 'local main has changes not on the checked main@origin.'
  output=$(land_jj --at-op "$operation" --no-integrate-operation bookmark set main -r "$tip" 2>&1) || stop "$output"
  [[ "$output" =~ Operation\ left\ uncommitted[^$'\n']*:\ ([a-f0-9]+)$ ]] || stop "$output"
  pending=${BASH_REMATCH[1]}
  check_hold
  if output=$(land_jj --at-op "$pending" git push --remote origin --bookmark main 2>&1); then
    printf '%s\n' "$output"
    break
  fi
  echo "$output" >&2
  [[ "$output" == *'Failed to push some bookmarks'* && "$attempt" -lt 3 ]] || stop 'push failed.'
  echo 'Push refused; fetching and checking again.' >&2
done

land_jj git fetch --remote origin --branch main || stop 'push succeeded, but main@origin could not be confirmed.'
confirmed=$(commits "$tip & ::main@origin")
[[ "$confirmed" == "$tip" ]] || stop 'the pushed commit is not on main@origin.'
if ! pnpm rebase-checkout-onto-main 9<&-; then
  stop "PUSHED $tip — CHECKOUT NOT SYNCED. Report the sync error above; do not land again."
fi
echo "$tip"
