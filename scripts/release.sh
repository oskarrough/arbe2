#!/usr/bin/env bash
# Release origin/main to the desktop app and arbe.house.
set -euo pipefail

stop() {
	echo "$*" >&2
	exit 1
}

dry_run=false
if [[ $# -gt 0 && ${!#} == --dry-run ]]; then
	dry_run=true
	set -- "${@:1:$#-1}"
fi
[[ $# -ge 1 && $# -le 2 ]] || stop "Usage: pnpm release <notes-file> [version] [--dry-run]"

cd "$(dirname "$0")/.."
[[ -f $1 ]] && notes=$(cat -- "$1") && [[ "$notes" =~ [^[:space:]] ]] ||
	stop "Write the release notes in $1 before tagging. See docs/releasing.md."
if grep -Eq '^[[:space:]]*Signature:([[:space:]]|$)' <<< "$notes"; then
	stop "Leave the Signature: line out of $1. The release command adds it."
fi

git fetch --quiet --tags origin main
commit=$(git rev-parse origin/main)
previous=$(git tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)
if [[ -n ${2:-} ]]; then
	tag="v${2#v}"
elif [[ -n $previous ]]; then
	IFS=. read -r major minor patch <<< "${previous#v}"
	tag="v$major.$minor.$((patch + 1))"
else
	tag="v$(git show "$commit:package.json" | node -pe 'JSON.parse(require("fs").readFileSync(0)).version')"
fi
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || stop "Expected a version like 0.2.0"
if git show-ref --verify --quiet "refs/tags/$tag"; then
	stop "$tag already exists"
fi
if [[ -n $previous && -z $(git rev-list -1 "$previous..$commit") ]]; then
	stop "main hasn't changed since $previous"
fi
need=$(git show "$commit:package.json" | node -pe 'JSON.parse(require("fs").readFileSync(0)).engines?.["arbe-desktop"]?.match(/\d+\.\d+\.\d+/)?.[0] ?? ""')
if [ -n "$need" ]; then
	HOUSE_SCRIPT= sh desktop/house.sh check-app "$need"
fi
if $dry_run; then
	echo "Would sign and tag $commit as $tag with these notes:"
	printf '%s\n' "$notes"
	exit
fi

mkdir -p .work
files=$(mktemp -d "$PWD/.work/release.XXXXXXXX")
trap 'rm -rf "$files"' EXIT
# Build from origin/main in a private index. Archive the new commit so .commit names it too.
commit=$(
	set -e
	export GIT_INDEX_FILE="$files/index"
	git read-tree "$commit"
	manifest=$(git show "$commit:package.json" | node -e '
		const pkg = JSON.parse(require("fs").readFileSync(0))
		pkg.version = process.argv[1]
		console.log(JSON.stringify(pkg, null, "\t"))
	' "${tag#v}" | git hash-object -w --stdin)
	git update-index --cacheinfo "100644,$manifest,package.json"
	tree=$(git write-tree)
	git commit-tree "$tree" -p "$commit" -m "Release $tag"
)
rm "$files/index"
git archive "$commit" | tar -x -C "$files"

key="${MYGO_UPDATER_PRIVATE_KEY:-$(cat "${MYGO_UPDATER_KEY_FILE:-$HOME/.config/mygo/update-keys/mygo-update.key}")}" ||
	stop "There's no update key to sign $tag with. See desktop/README.md."
digest=$(HOUSE_DIR= HOUSE_COMMAND= HOUSE_SCRIPT= sh desktop/house.sh digest "$files" "$tag")
signature=$(KEY="$key" node -e '
	const crypto = require("node:crypto")
	const key = Buffer.from(process.env.KEY.trim(), "base64")
	const jwk = { kty: "OKP", crv: "Ed25519", d: key.subarray(0, 32).toString("base64url"), x: key.subarray(32).toString("base64url") }
	if (jwk.x !== Buffer.from(process.argv[2], "base64").toString("base64url"))
		throw new Error("This update key isn'"'"'t the one the Arbe app checks with, mygo.config.ts'"'"'s publicKey")
	const privateKey = crypto.createPrivateKey({ key: jwk, format: "jwk" })
	console.log(crypto.sign(null, Buffer.from(process.argv[1], "hex"), privateKey).toString("base64"))
' "$digest" "$(sed -n 's/^update_key=//p' desktop/house.sh)")
HOUSE_DIR= HOUSE_COMMAND= HOUSE_SCRIPT= sh desktop/house.sh verify "$files" "$tag" "$signature" ||
	stop "The signature for $tag didn't verify."

git tag --annotate --cleanup=verbatim --message "$notes

Signature: $signature" "$tag" "$commit"
if ! git push --atomic --quiet --no-follow-tags origin "$commit:refs/heads/main" "refs/tags/$tag"; then
	git tag -d "$tag"
	stop "Couldn't push main and $tag together. Check origin before retrying."
fi
echo "Released main as $tag, with $(printf '%s\n' "$notes" | wc -l | tr -d ' ') changes since ${previous:-the start}"
