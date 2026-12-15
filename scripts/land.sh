#!/usr/bin/env bash
set -euo pipefail

land_jj() { LC_ALL=C jj --no-pager --color=never "$@"; }
ro_jj() { land_jj --ignore-working-copy "$@"; }
commits() { ro_jj log --revision="$1" --no-graph -T 'commit_id ++ "\n"'; }
stop() { echo "Stopped: $*" >&2; exit 1; }
check_hold() {
  local hold
  hold=$(ro_jj config list -T 'if(name == "arbe.land-hold", value)')
  [[ -z "$hold" || "$hold" == false ]] || stop 'sprint hold (arbe.land-hold).'
}
check_working_copy() {
  local checked
  checked=$(land_jj log --revision='@' --no-graph -T 'commit_id ++ "\n"')
  if [[ "$checked" != "$working_copy" ]]; then
    ro_jj diff --summary --from "$working_copy" --to "$checked" >&2
    stop 'the working copy changed; review the edits before landing.'
  fi
}

from_checkout=false
if [[ ${1-} == --from-checkout ]]; then
  from_checkout=true; shift
  [[ $# == 1 && $1 =~ ^[a-z0-9]+$ ]] || stop 'usage: pnpm land --from-checkout <commit-id>'
fi
[[ $# -le 1 && ${1-@-} =~ ^(@-|[a-z0-9]+)$ ]] || stop 'usage: pnpm land [commit-id]'

workspace=$(ro_jj workspace root)
if $from_checkout; then
  [[ "$workspace" == "$(pwd -P)" && -d .jj/repo ]] || stop 'run --from-checkout from the root of the main checkout.'
else
  [[ "$workspace" == "$(pwd -P)" && -f .jj/repo ]] ||
    stop "run from the root of your own jj workspace (.work/<name> or a thread's own checkout), not the main checkout."
fi

# Every land syncs this checkout, regardless of which workspace it starts in.
checkout=$(ro_jj workspace root --name default)
[[ -d "$checkout/.jj/repo" ]] || stop "no main jj checkout at $checkout."
exec 9<"$checkout/.jj"
if ! flock -n 9; then
  echo 'Waiting for another land to finish.' >&2
  flock 9 || stop 'could not lock the repository.'
fi

check_hold
[[ -n $(land_jj log --revision='@ & empty() ~ (conflicts() | merges())' --no-graph -T 'commit_id ++ "\n"') ]] ||
  stop 'the working copy must be clean.'
tip=$(commits 'exactly(@-, 1)')
[[ $# == 0 || $1 == @- || $(commits "exactly($1, 1)") == "$tip" ]] ||
  stop 'the commit must be the parent of the working copy (@-).'
owner=$(ro_jj log -r @ --no-graph -T 'working_copies.filter(|w| w.current_workspace()).map(|w| w.name()).join("")')
[[ -n "$owner" ]] || stop 'cannot identify the workspace.'

browser_and_docs='glob:"**/*.md" | glob:"client/components/*.js" | glob:"client/*.css" | glob:"client/*.html"'

for attempt in 1 2 3; do
  land_jj git fetch --remote origin --branch main
  base=$(commits 'exactly(main@origin, 1)')
  stack="$base..$tip"
  members=$(commits "$stack")
  [[ -n "$members" ]] || stop 'there are no commits to land.'
  root=$(commits "exactly(roots($stack), 1)")
  root_parent=$(commits "$root-")
  if $from_checkout && [[ "$root" != "$tip" || "$root_parent" != "$base" ]]; then
    stop 'the checkout commit must be a single commit directly on main@origin; nothing rebased.'
  fi
  [[ -z $(commits "$stack & (empty() | conflicts() | merges())") ]] ||
    stop 'the stack has an empty commit, a conflict or a merge.'
  [[ -z $(commits "$root:: ~ ($stack | @)") ]] || stop 'other work is based on this stack.'

  while IFS= read -r member; do
    owners=$(ro_jj evolog -r "$member" --no-graph -T 'if(operation.description().starts_with("commit "), operation.workspace_name() ++ "\n")')
    [[ "${owners%%$'\n'*}" == "$owner@" ]] || stop "commit $member wasn't committed in this workspace."
  done <<< "$members"
  [[ -z $(commits "main ~ ::$base") ]] || stop 'local main has changes not on main@origin.'

  if ! $from_checkout && [[ "$root_parent" != "$base" ]]; then
    land_jj rebase -s "$root" -o "$base"
    tip=$(commits 'exactly(@-, 1)')
  fi
  [[ -z $(commits "($base..$tip | @) & conflicts() | ($base..$tip) & empty()") ]] ||
    stop 'the stack or working copy has a conflict, or a commit is empty.'
  working_copy=$(land_jj log --revision="@ & empty() & children($tip)" --no-graph -T 'commit_id ++ "\n"')
  [[ -n "$working_copy" ]] || stop 'the working copy changed before the check.'

  pnpm check 9<&- || stop 'pnpm check failed.'
  check_working_copy
  if [[ -n $(commits "$base..$tip & files(~($browser_and_docs))") ]]; then
    pnpm examples 9<&- || stop 'examples failed; nothing pushed.'
  else
    echo 'Only Markdown, client components, CSS or HTML changed; skipping examples.'
  fi
  check_working_copy
  check_hold

  # Pin what we checked without publishing the bookmark locally so a rejected push leaves main untouched.
  operation=$(ro_jj op log --no-graph -n 1 -T id)
  [[ $(ro_jj --at-op "$operation" log --no-graph -T commit_id -r "@ & $working_copy & empty()") == "$working_copy" ]] ||
    stop 'the working copy changed after the check.'
  [[ -z $(ro_jj --at-op "$operation" log --no-graph -T commit_id -r "main ~ ::$base") ]] ||
    stop 'local main has changes not on the checked main@origin.'
  output=$(ro_jj --at-op "$operation" --no-integrate-operation bookmark set main -r "$tip" 2>&1) || stop "$output"
  [[ "$output" =~ Operation\ left\ uncommitted[^$'\n']*:\ ([a-f0-9]+)$ ]] || stop "$output"
  pending=${BASH_REMATCH[1]}
  check_hold

  if output=$(ro_jj --at-op "$pending" git push --remote origin --bookmark main 2>&1); then
    printf '%s\n' "$output"
    break
  fi
  echo "$output" >&2
  [[ "$output" == *'Failed to push some bookmarks'* && "$attempt" -lt 3 ]] || stop 'push failed.'
  echo 'Push refused; fetching and checking again.' >&2
done

land_jj git fetch --remote origin --branch main || stop 'push succeeded, but main@origin could not be confirmed.'
[[ $(commits "$tip & ::main@origin") == "$tip" ]] || stop 'the pushed commit is not on main@origin.'
ARBE_SKIP_FETCH=1 pnpm rebase-checkout-onto-main 9<&- ||
  stop "PUSHED $tip — CHECKOUT NOT SYNCED. Report the sync error above; do not land again."
echo "$tip"
