#!/usr/bin/env bash
# Tags a signed house release on origin's main. See docs/releasing.md.
set -euo pipefail

notes_file="${1:-}"
if [ "$#" -gt 2 ] || [ -z "$notes_file" ]; then
	echo "Usage: pnpm release <notes-file> [version]" >&2
	exit 1
fi
if [ ! -f "$notes_file" ] || ! notes=$(cat -- "$notes_file") || [[ ! "$notes" =~ [^[:space:]] ]]; then
	echo "Write the release notes in $notes_file before tagging. See docs/releasing.md." >&2
	exit 1
fi
if grep -Eq '^[[:space:]]*Signature:([[:space:]]|$)' <<< "$notes"; then
	echo "Leave the Signature: line out of $notes_file; the release command adds it." >&2
	exit 1
fi

cd "$(dirname "$0")/.."

git fetch --quiet --tags origin main
commit=$(git rev-parse origin/main)
previous=$(git tag --list 'v*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)
if [ -n "${2:-}" ]; then
	version="${2#v}"
elif [ -n "$previous" ]; then
	IFS=. read -r major minor patch <<< "${previous#v}"
	version="$major.$minor.$((patch + 1))"
else
	version=$(node -p 'require("./package.json").version')
fi
tag="v$version"

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || {
	echo "$version isn't a version like 0.2.0" >&2
	exit 1
}
if git ls-remote --exit-code --tags origin "refs/tags/$tag" > /dev/null; then
	echo "$tag is already a release" >&2
	exit 1
fi
if [ -n "$previous" ] && [ -z "$(git rev-list -1 "$previous..$commit")" ]; then
	echo "main hasn't changed since $previous" >&2
	exit 1
fi

need=$(git show "$commit:package.json" | node -pe 'JSON.parse(require("fs").readFileSync(0)).engines?.["arbe-desktop"]?.match(/\d+\.\d+\.\d+/)?.[0] ?? ""')
if [ -n "$need" ]; then
	HOUSE_SCRIPT= sh desktop/house.sh check-app "$need"
fi

key="${MYGO_UPDATER_PRIVATE_KEY:-$(cat "${MYGO_UPDATER_KEY_FILE:-$HOME/.config/mygo/update-keys/mygo-update.key}")}" || {
	echo "There's no update key to sign $tag with; desktop/README.md says where it goes" >&2
	exit 1
}
files=$(mktemp -d)
trap 'rm -rf "$files"' EXIT
git archive "$commit" | tar -x -C "$files"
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

HOUSE_DIR= HOUSE_COMMAND= HOUSE_SCRIPT= sh desktop/house.sh verify "$files" "$tag" "$signature" || {
	echo "Signature didn't verify against the archived files; aborting $tag" >&2
	exit 1
}

git tag --annotate --cleanup=verbatim --message "$notes

Signature: $signature" "$tag" "$commit"
git push --quiet --no-follow-tags origin "refs/tags/$tag"
echo "Released main as $tag, with $(printf '%s\n' "$notes" | wc -l | tr -d ' ') changes since ${previous:-the start}"
