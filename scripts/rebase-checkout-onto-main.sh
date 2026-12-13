#!/usr/bin/env bash
set -euo pipefail

checkout_jj() {
  jj --no-pager --color=never "$@"
}
commits() {
  checkout_jj --ignore-working-copy log --revision="$1" --no-graph -T commit_id
}
stop() {
  echo "Stopped: $*" >&2
  exit 1
}

if [[ $# != 0 ]]; then
  echo 'Usage: pnpm rebase-checkout-onto-main' >&2
  exit 2
fi

checkout=$(checkout_jj --ignore-working-copy workspace root --name default)
[[ -d "$checkout/.jj/repo" ]] || stop "no main jj checkout at $checkout."
cd -- "$checkout"

check_conflicts() {
  local conflicts
  conflicts=$(commits '@ & conflicts()')
  if [[ -n "$conflicts" ]]; then
    echo "Stopped: conflicts in $checkout. Both versions are kept.${1:-}" >&2
    checkout_jj --ignore-working-copy resolve --list >&2
    exit 1
  fi
}

if ! status_error=$(checkout_jj status 2>&1 >/dev/null); then
  [[ "$status_error" == *'working copy is stale'* ]] || stop "$status_error"
  change=$(checkout_jj --ignore-working-copy log -r @ --no-graph -T change_id)
  siblings="change_id($change) ~ @"
  existing=$(commits "$siblings")
  [[ -z "$existing" ]] || stop "the stale working copy already has divergent changes. Nothing rebased."
  checkout_jj workspace update-stale
  recovered=$(commits "$siblings")
  if [[ -n "$recovered" ]]; then
    recovered=$(commits "exactly($siblings, 1)")
    checkout_jj squash --from "$recovered" --into @ -u
    check_conflicts " In the conflict markers, your later edit is under 'squashed revision'."
  fi
fi
checkout_jj git fetch --remote origin --branch main
tip=$(commits 'exactly(main@origin, 1)')
check_conflicts
parent=$(commits 'exactly(@-, 1)')
if [[ "$parent" != "$tip" ]]; then
  contained=$(commits "$parent & ::$tip")
  [[ -n "$contained" ]] || stop "the parent of $checkout ($parent) isn't on main@origin. Nothing rebased."
  children=$(commits '@+')
  [[ -z "$children" ]] || stop "other changes are based on the working copy in $checkout. Nothing rebased."
  checkout_jj rebase -r @ -o "$tip"
  check_conflicts
  parent=$(commits 'exactly(@-, 1)')
  [[ "$parent" == "$tip" ]] || stop "$checkout is on $parent, not $tip."
fi
echo "$checkout is on main@origin ($tip)."
if ! cmp -s pnpm-lock.yaml node_modules/.pnpm/lock.yaml; then
  echo "Warning: dependencies may be stale. Run pnpm install --frozen-lockfile in $checkout." >&2
fi
