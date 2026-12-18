# house.go feeds this script and its HOUSE_* settings to a login shell (in WSL on Windows).
# The app reads <WSL distro>:<log file> first, then the action's result. The detached run
# and update actions get the same script with HOUSE_SCRIPT empty.
set -u
state="${XDG_STATE_HOME:-$HOME/.local/state}/arbe-desktop"
own="${XDG_DATA_HOME:-$HOME/.local/share}/arbe-desktop"
mkdir -p "$state" "$own"
release="$own/arbe"
log="$state/house.log"
pidfile="$state/house.pid"
# Holds the house's token while its first-time setup runs
setup="$state/house.setup"
if [ -n "$HOUSE_SCRIPT" ]; then
	echo "${WSL_DISTRO_NAME:-}:$log"
	if [ -n "${HOUSE_SHELL:-}" ]; then
		# Keep the executable to check after an update, and the reported version in case WSL can't run it.
		app="${HOUSE_APP:-}"
		case "$app" in
		/* | '') ;;
		*) app="$(wslpath -u "$app")" || app= ;;
		esac
		info="$(printf '%s\n%s' "$HOUSE_SHELL" "$app")"
		if [ "$info" != "$(cat "$state/app-info" 2> /dev/null)" ]; then
			file="$(mktemp "$state/app-info.XXXXXX")" && printf '%s\n%s\n' "$HOUSE_SHELL" "$app" > "$file" && mv -f "$file" "$state/app-info"
		fi
	fi
fi

# The house this app started: the process in the pid file, alive, carrying the token start gave it; nothing else counts
ours() {
	[ -r "$pidfile" ] || return 1
	read -r pid token port started < "$pidfile" || return 1
	[ "${port:-}" = - ] && port=
	[ -n "$pid" ] && kill -0 "$pid" 2> /dev/null || return 1
	if [ -r "/proc/$pid/environ" ]; then
		tr '\0' '\n' < "/proc/$pid/environ" | grep -qx "ARBE_DESKTOP_HOUSE=$token"
	else
		# macOS has no /proc: a process leading its own group, as setsid made it, that started when the house did, so a
		# pid used again by something else isn't taken for it
		[ "$(ps -o pgid= -p "$pid" | tr -d ' ')" = "$pid" ] && [ -n "${started:-}" ] && [ "$(began "$pid")" = "$started" ]
	fi
}

# When process $1 started, as ps tells it
began() { ps -o lstart= -p "$1" | sed 's/^ *//'; }

# The house this app started, on the window's server's port: the only one stop ends and status calls running
here() { ours && [ -n "${port:-}" ] && [ "$port" = "${HOUSE_PORT:-}" ]; }

# The default command, arbe, never means whatever arbe comes first on PATH: it's the arbe checkout the house starts
# in, if it is one, else the app's own copy, each run by its path
checkout() { [ "$HOUSE_COMMAND" = arbe ] && [ -f "$HOUSE_DIR/bin.js" ] && grep -q '"name": "arbe"' "$HOUSE_DIR/package.json" 2> /dev/null; }
own_arbe() { [ "$HOUSE_COMMAND" = arbe ] && ! checkout; }

# mygo.config.ts and scripts/release.sh read this same public key for app and house releases.
update_key=0IOUbgQBfrOBWn+70aFQIM2KcbLbWm/nZBzKTYg8vVg=

sha256() { if command -v sha256sum > /dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d ' ' -f 1; }

# Node 24 or newer on PATH: the shell's own, else ours, fetched the first time from nodejs.org
node_on_path() {
	command -v node > /dev/null && [ "$(node -p 'process.versions.node.split(".")[0] >= 24' 2> /dev/null)" = true ] && return 0
	PATH="$own/node/bin:$PATH"
	export PATH
	[ -x "$own/node/bin/node" ] && "$own/node/bin/node" --version > /dev/null 2>&1 && return 0
	case "$(uname -s)-$(uname -m)" in
	Darwin-arm64) platform=darwin-arm64 ;;
	Darwin-x86_64) platform=darwin-x64 ;;
	Linux-x86_64) platform=linux-x64 ;;
	Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
	*)
		echo "No Node download for $(uname -sm). Install Node 24 or newer." >&2
		return 1
		;;
	esac
	# Node 26 links libatomic.so.1, missing on a fresh Ubuntu (including WSL).
	case "$platform" in linux-*) major=24 ;; *) major=26 ;; esac
	dist=https://nodejs.org/dist/latest-v$major.x
	line="$(curl -fsSL "$dist/SHASUMS256.txt" | grep " node-v[0-9.]*-$platform.tar.gz$")" || {
		echo "Couldn't reach nodejs.org" >&2
		return 1
	}
	file="${line##* }"
	next="$own/node.next"
	rm -rf "$next" && mkdir -p "$next"
	echo "Fetching ${file%.tar.gz}"
	curl -fsSL "$dist/$file" -o "$next/$file" || return 1
	[ "$(sha256 "$next/$file")" = "${line%% *}" ] || {
		echo "$file doesn't match its checksum" >&2
		return 1
	}
	tar -xzf "$next/$file" -C "$next" --strip-components=1 && rm "$next/$file" &&
		"$next/bin/node" --version > /dev/null && rm -rf "$own/node" && mv "$next" "$own/node"
}

# The newest release on GitHub, a tag v<major>.<minor>.<patch>: prints its tag and commit, and writes it as JSON to $1
# with its notes and signature, from the tag's message, and the Arbe app it needs, from its package.json, unchecked
# until fetch_arbe has verified the files. The tags come from the list git fetches, which GitHub doesn't count against
# its API's 60 requests an hour; the tag's message, through the API, only for a tag $1 doesn't already hold.
# ARBE_REPO and ARBE_TAGS point a rehearsal elsewhere.
newest_release() {
	node --input-type=module -e '
		const { readFileSync, writeFileSync } = await import("node:fs")
		const [file, repo, prefix] = process.argv.slice(1)
		const get = async (route) => {
			const response = await fetch(`https://api.github.com/repos/${repo}/git/${route}`, {
				headers: { accept: "application/vnd.github+json" },
				signal: AbortSignal.timeout(30_000),
			})
			if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
			return response.json()
		}
		// A network that swallows requests gives up rather than holding the app on its starting page
		const listed = await fetch(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, {
			signal: AbortSignal.timeout(30_000),
		})
		if (!listed.ok) throw new Error(`GitHub answered ${listed.status}`)
		// Lines of "<sha> refs/tags/<tag>", and for an annotated tag another, "<commit> refs/tags/<tag>^{}"
		const refs = new Map()
		for (const [, sha, name, peeled] of (await listed.text()).matchAll(/([0-9a-f]{40}) refs\/tags\/([^\s^]+)(\^\{\})?/g)) {
			const ref = refs.get(name) ?? { tag: name, sha, commit: sha }
			if (peeled) ref.commit = sha
			else ref.sha = sha
			refs.set(name, ref)
		}
		const version = (tag) => tag.slice(prefix.length).split(".").map(Number)
		const newer = (a, b) => version(a.tag).reduce((sign, n, i) => sign || Math.sign(n - version(b.tag)[i]), 0) > 0
		const tags = [...refs.values()].filter(({ tag }) => {
			const parts = version(tag)
			return tag.startsWith(prefix) && parts.length === 3 && parts.every((n) => Number.isInteger(n) && n >= 0)
		})
		if (!tags.length) throw new Error(`${repo} has no release yet`)
		const { tag, sha, commit } = tags.reduce((best, ref) => (newer(ref, best) ? ref : best))
		let known
		try {
			known = JSON.parse(readFileSync(file, "utf8"))
		} catch {}
		if (known?.tag !== tag || known?.commit !== commit) {
			let at = "", notes = [], signature = ""
			if (sha !== commit) {
				const object = await get(`tags/${sha}`)
				at = object.tagger.date
				notes = object.message.split("\n").map((line) => line.trim()).filter(Boolean)
				signature = notes.find((line) => line.startsWith("Signature: "))?.slice("Signature: ".length) ?? ""
				notes = notes.filter((line) => !line.startsWith("Signature: "))
			}
			const shell = await fetch(`https://raw.githubusercontent.com/${repo}/${commit}/package.json`, {
				signal: AbortSignal.timeout(30_000),
			})
				.then((response) => response.json())
				.then((json) => json.engines?.["arbe-desktop"]?.match(/\d+\.\d+\.\d+/)?.[0] ?? "", () => "")
			writeFileSync(file, JSON.stringify({ tag, commit, at, notes, signature, shell }) + "\n")
		}
		console.log(`${tag} ${commit}`)
	' "$1" "${ARBE_REPO:-oskarrough/arbe2}" "${ARBE_TAGS:-v}"
}

# The digest a release's signature covers: SHA-256 over its tag and each of its files, path and SHA-256, in order.
# scripts/release.sh signs it from git archive; GitHub's tarball of the same commit gives the same digest.
digest() {
	node --input-type=module -e '
		const { createHash } = await import("node:crypto")
		const { lstatSync, readdirSync, readFileSync, readlinkSync } = await import("node:fs")
		const path = await import("node:path")
		const [dir, tag] = process.argv.slice(1)
		const sha = (data) => createHash("sha256").update(data).digest("hex")
		const files = readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter((entry) => !entry.isDirectory())
			.map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
			.sort()
		const lines = files.map((file) => {
			const full = path.join(dir, file)
			return `${sha(lstatSync(full).isSymbolicLink() ? readlinkSync(full) : readFileSync(full))} ${file}\n`
		})
		console.log(sha(`${tag}\n${lines.join("")}`))
	' "$1" "$2"
}

# Whether the files in $1 are release $2 as signed, $3, with the update key
verify() {
	node --input-type=module -e '
		const { createPublicKey, verify } = await import("node:crypto")
		const [digest, signature, key] = process.argv.slice(1)
		const x = Buffer.from(key, "base64").toString("base64url")
		const publicKey = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" })
		try {
			process.exit(verify(null, Buffer.from(digest, "hex"), publicKey, Buffer.from(signature, "base64")) ? 0 : 1)
		} catch {
			process.exit(1)
		}
	' "$(digest "$1" "$2")" "$3" "$update_key"
}

# Whether app version $1 is older than the minimum $2. Local builds count as their numeric version.
too_old() {
	[ -n "$1" ] && [ -n "$2" ] || return 1
	node -e '
		const version = (text) => text.split(/[-+]/)[0].split(".").map(Number)
		const [have, need] = process.argv.slice(1).map(version)
		process.exit(need.reduce((sign, n, i) => sign || Math.sign(n - (have[i] ?? 0)), 0) > 0 ? 0 : 1)
	' "$1" "$2"
}

# When the house looks on its own, read the installed app, which may have changed since it started this house.
app_version() {
	if [ -z "$HOUSE_SCRIPT" ] && [ -r "$state/app-info" ]; then
		reported= app=
		{ read -r reported; read -r app; } 2> /dev/null < "$state/app-info"
		case "$app" in
		/*)
			version="$("$app" --version 2> /dev/null)" || version=
			if printf '%s\n' "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.+-]+)?$'; then
				printf '%s\n' "$version"
				return
			fi
			;;
		esac
		if [ -n "$reported" ]; then
			printf '%s\n' "$reported"
			return
		fi
	fi
	printf '%s\n' "${HOUSE_SHELL:-}"
}

# GitHub's latest release points at the published desktop build, not its tag while the builds are still running.
published_app() {
	url="$(curl -fsSIL --max-time 10 -o /dev/null -w '%{url_effective}' "https://github.com/${ARBE_REPO:-oskarrough/arbe2}/releases/latest")" || return 1
	printf '%s\n' "$url" | sed -n 's|^https://github.com/[^/]*/[^/]*/releases/tag/desktop-v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)$|\1|p'
}

# The newest release into $release.next with its packages, unless $release runs it, it's already there or it didn't
# come up here before (2). It's built in arbe.staging and moved in whole, so a folder named arbe.next is always complete.
# A release that isn't signed with the update key fails (1); one that needs a newer Arbe app waits for it (3).
fetch_arbe() {
	staging="$release.staging"
	found="$state/newest.json"
	rm -rf "$staging" && mkdir -p "$staging"
	newest="$(newest_release "$found")" || {
		echo "Couldn't find the latest house release" >&2
		return 1
	}
	tag="${newest% *}"
	commit="${newest#* }"
	for dir in "$release" "$release.next"; do
		[ "$(release_of "$dir")" = "$tag" ] && rm -rf "$staging" && return 2
	done
	if [ "$(cat "$release.bad" 2> /dev/null)" = "$tag" ]; then
		rm -rf "$staging"
		echo "House release $tag stopped during startup. Wait for a newer release." >&2
		return 4
	fi
	echo "Downloading house release $tag"
	curl -fsSL --connect-timeout 30 --speed-limit 1 --speed-time 30 "https://codeload.github.com/${ARBE_REPO:-oskarrough/arbe2}/tar.gz/$commit" | tar -xz -C "$staging" --strip-components=1 || return 1
	if ! verify "$staging" "$tag" "$(field "$found" signature)"; then
		echo "Signature check failed for house release $tag. It was not installed." >&2
		rm -rf "$staging"
		return 1
	fi
	need="$(node -p 'require(process.argv[1]).engines?.["arbe-desktop"]?.match(/\d+\.\d+\.\d+/)?.[0] ?? ""' "$staging/package.json")"
	# HOUSE_NEXT is the app version about to replace this one, which stage fetches for
	if [ -n "$need" ] && too_old "${HOUSE_NEXT:-$(app_version)}" "$need"; then
		published="$(published_app)"
		if [ -z "$published" ]; then
			next_step="Couldn't check whether that app update is available. Check for an update in the Arbe app."
		elif too_old "$published" "$need"; then
			next_step="That app update isn't available yet. Try again after it comes out."
		else
			next_step="Open the Arbe app and install its update, then try again."
		fi
		echo "House release $tag needs Arbe $need or newer. $next_step" >&2
		rm -rf "$staging"
		return 3
	fi
	echo "Installing house packages"
	(cd "$staging" && npm install --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error) || return 1
	cp "$found" "$staging/.release"
	rm -rf "$release.next" && mv "$staging" "$release.next"
}

# A string field of a JSON file, as JSON.stringify wrote it; empty without one
field() { sed -n "s/.*\"$2\":\"\([^\"]*\)\".*/\1/p" "$1" 2> /dev/null; }

# The release an arbe folder runs, from its .release; empty without one
release_of() { field "$1/.release" tag; }

# A release staged beside $release takes its place, as the server does when it restarts; the one before waits in
# arbe.old until the new one comes up, when the server deletes it
take_staged() {
	[ -f "$release.next/.release" ] || return 0
	rm -rf "$release.old"
	if [ -d "$release" ]; then mv "$release" "$release.old" || return 1; fi
	mv "$release.next" "$release"
}

# This script again, as a process of its own that outlives the app's wait for this one: its arguments go before sh
again() {
	printf '%s\n' "$HOUSE_SCRIPT" > "$state/house.sh"
	action="$1"
	shift
	"$@" env HOUSE_DIR="$HOUSE_DIR" HOUSE_COMMAND="$HOUSE_COMMAND" HOUSE_PORT="${HOUSE_PORT:-}" HOUSE_SHELL="${HOUSE_SHELL:-}" HOUSE_SCRIPT= sh "$state/house.sh" "$action" >> "$log" 2>&1 < /dev/null &
}

# Ends the house's process group: TERM, then KILL after $1 seconds
end_house() {
	kill -TERM -"$pid" 2> /dev/null
	tries=0
	while kill -0 -"$pid" 2> /dev/null && [ $tries -lt $(($1 * 4)) ]; do
		sleep 0.25
		tries=$((tries + 1))
	done
	kill -KILL -"$pid" 2> /dev/null && sleep 0.5
	if kill -0 -"$pid" 2> /dev/null; then
		echo "Process group $pid is still running" >&2
		return 1
	fi
	rm -f "$pidfile" "$setup"
}

case "${1:-status}" in
start)
	if ours; then
		# An older app's house has no port in its pid file
		if [ -n "${port:-}" ] && [ -n "${HOUSE_PORT:-}" ] && [ "$port" != "$HOUSE_PORT" ]; then
			echo "The house is running on port $port. Connect to that port or stop the house first." >&2
			exit 1
		fi
		echo running
		exit 0
	fi
	cd "$HOUSE_DIR" || {
		echo "No folder $HOUSE_DIR" >&2
		exit 1
	}
	[ -f "$log" ] && [ "$(wc -c < "$log")" -gt 5000000 ] && mv "$log" "$log.1"
	touch "$log" || exit 1
	from=$(( $(wc -c < "$log") + 1 ))
	printf '\n── %s: %s in %s\n' "$(date '+%F %T')" "$HOUSE_COMMAND" "$PWD" >> "$log"
	# Its own session and process group, so it outlives the window and one kill reaches all of it
	token="$(date +%s)$$"
	# macOS has no setsid; perl's does the same
	if command -v setsid > /dev/null; then group=setsid; else group="perl -MPOSIX=setsid -e setsid;exec(@ARGV) --"; fi
	# mise's shims find only the tools mise installed; its exec puts node's own bin, where npm put arbe, on PATH
	command -v mise > /dev/null && group="$group mise exec --"
	# The token goes in first, so the process carries it while mise installs tools, before it runs anything of arbe's
	again run env ARBE_DESKTOP_HOUSE="$token" $group
	echo "$! $token ${HOUSE_PORT:--} $(began $!)" > "$pidfile"
	sleep 1
	if ! ours; then
		echo "The house stopped during startup. Log: $log" >&2
		tail -c +"$from" "$log" | tail -n 15 >&2
		exit 1
	fi
	echo "log-from $from"
	if own_arbe && [ ! -f "$release/bin.js" ]; then
		echo installing
	else
		echo started
	fi
	;;
run)
	cd "$HOUSE_DIR" || exit 1
	# arbe on the port the window waits on, not its default
	if [ -n "${HOUSE_PORT:-}" ]; then
		PORT="$HOUSE_PORT"
		export PORT
	fi
	[ "$HOUSE_COMMAND" = arbe ] || exec sh -c "$HOUSE_COMMAND"
	if checkout; then
		node_on_path || exit 1
		exec node "$HOUSE_DIR/bin.js"
	fi
	if [ ! -f "$release/bin.js" ]; then
		echo "${ARBE_DESKTOP_HOUSE:-}" > "$setup"
		echo "Preparing the first house release"
		node_on_path && fetch_arbe
		code=$?
		rm -f "$setup"
		[ $code -eq 0 ] || [ $code -eq 2 ] || exit 1
	fi
	node_on_path || exit 1
	take_staged || exit 1
	# A release that stops before it comes up, with the one before it still in arbe.old, makes way for that one again,
	# and fetch_arbe passes it over; the server's restart into a staged release counts too.
	while :; do
		node "$release/bin.js"
		code=$?
		[ -f "$release.old/bin.js" ] || exit $code
		bad="$(release_of "$release")"
		echo "$(date '+%F %T'): House release $bad stopped during startup. Restoring $(release_of "$release.old")"
		echo "$bad" > "$release.bad"
		rm -rf "$release" && mv "$release.old" "$release" || exit 1
	done
	;;
needs-shell)
	# Only the house looks for releases. Tell the app if the last one it found needs a newer app.
	own_arbe && [ -f "$release/bin.js" ] || exit 0
	found="$state/newest.json"
	tag="$(field "$found" tag)"
	need="$(field "$found" shell)"
	[ -n "$need" ] && [ "$(release_of "$release")" != "$tag" ] || exit 0
	node_on_path || exit 1
	if too_old "$HOUSE_SHELL" "$need"; then echo "needs-shell $tag $need"; fi
	;;
update | stage)
	if [ "$1" = stage ]; then
		# The app is about to update itself and wants the newest release HOUSE_NEXT runs.
		own_arbe && [ -f "$release/bin.js" ] || exit 0
	else
		[ -f "$release/.release" ] || exit 1
	fi
	node_on_path || exit 1
	lock="$own/update.lock"
	# Publish the folder and its pid together: an app already installed reads update.lock/pid.
	holder="$(mktemp -d "$own/update.XXXXXX")" || exit 1
	echo $$ > "$holder/pid" || exit 1
	trap 'rm -rf "$holder"' EXIT
	tries=0
	until node -e '
		const { symlinkSync } = require("node:fs")
		try { symlinkSync(process.argv[1], process.argv[2]) }
		catch (error) { if (error.code !== "EEXIST") throw error; process.exit(1) }
	' "$holder" "$lock"; do
		# Only the waiter that removes the dead holder's own pid file can release its lock.
		previous="$(readlink "$lock" 2> /dev/null)"
		case "$previous" in
		"$own"/update.??????)
			if read -r pid < "$previous/pid" && ! kill -0 "$pid" 2> /dev/null; then
				rm "$previous/pid" && rm "$lock" && rmdir "$previous"
			fi
			;;
		'')
			# An older app claims a directory first, then writes pid. Leave an empty one alone.
			(
				cd "$lock" && [ ! -L "$lock" ] && [ . -ef "$lock" ] &&
					read -r pid < pid && ! kill -0 "$pid" && rm pid && rmdir "$lock"
			) 2> /dev/null
			;;
		esac
		[ $tries -lt 600 ] || {
			echo "Another house update has been running for ten minutes" >&2
			exit 1
		}
		sleep 1
		tries=$((tries + 1))
	done
	trap 'rm -f "$lock"; rm -rf "$holder"' EXIT
	fetch_arbe
	code=$?
	if [ "$1" = stage ]; then
		case $code in
		0 | 2 | 3 | 4) echo "staged $(release_of "$release.next")" ;;
		*) exit 1 ;;
		esac
	else
		case $code in
		0) echo "$(date '+%F %T'): House release $tag is ready to install." ;;
		2) exit 0 ;;
		*) exit 1 ;;
		esac
	fi
	;;
cancel-setup)
	# First-time setup only, as run marked it; a house with arbe set up serves agents, and keeps running
	if ours && [ "$(cat "$setup" 2> /dev/null)" = "$token" ]; then
		end_house 5 || exit 1
		rm -rf "$release.staging" "$own/node.next"
	fi
	echo stopped
	;;
stop)
	# The tray's Stop arbe: the house this app started on this server's port, as kill -TERM on the pid file does
	if here; then
		end_house 30 || exit 1
	elif ours; then
		echo "The house Arbe started is on port ${port:-unknown}. Connect to that port to stop it." >&2
		exit 1
	fi
	echo stopped
	;;
check-app)
	published="$(published_app)"
	if [ -z "$published" ]; then
		echo "Couldn't find the latest published Arbe app. Check GitHub before releasing the house." >&2
		exit 1
	fi
	if too_old "$published" "$2"; then
		echo "The house needs Arbe $2 or newer, but the latest published app is $published. Wait for the app release before tagging the house." >&2
		exit 1
	fi
	;;
digest)
	# For scripts/release.sh, which signs it
	digest "$2" "$3"
	;;
verify)
	# For scripts/release.sh, which checks the tag it's about to push
	verify "$2" "$3" "$4"
	;;
key | serving)
	case "${DB_PATH:-/}" in /*) ;; *) cd "$HOUSE_DIR" || exit 1 ;; esac
	data="${XDG_DATA_HOME:-$HOME/.local/share}/arbe"
	store="${DB_PATH:-$data/arbe.sqlite}"
	case "${ARBE_HOUSE:-default}" in
	default) ;;
	*[!a-z0-9-]* | -*) exit 1 ;;
	*) store="$data/houses/$ARBE_HOUSE/arbe.sqlite" ;;
	esac
	if [ "$1" = key ]; then
		cat "$(dirname "$store")/owner.key" 2> /dev/null
		exit $?
	fi
	# ports.json is the last listener, not necessarily the current holder of this store.
	holder="$(cat "$store.lock" 2> /dev/null)" || exit 1
	case "$holder" in '' | *[!0-9]* | 0) exit 1 ;; esac
	kill -0 "$holder" 2> /dev/null || exit 1
	printf 'serving %s ' "$holder"
	cat "$(dirname "$store")/ports.json"
	;;
login)
	# pi in a terminal of its own, where you log in to a model with /login; the runner reads its logins as they change
	if command -v pi > /dev/null; then
		pi="$(command -v pi)"
	else
		node_on_path || exit 1
		pi="$release/node_modules/.bin/pi"
		[ -x "$pi" ] || {
			echo "There's no pi here to log in with: npm i -g @earendil-works/pi-coding-agent" >&2
			exit 1
		}
	fi
	# Both paths are shell literals in the command the terminal runs later.
	quote() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
	file="$state/login.command"
	cat > "$file" <<- EOF
		#!/bin/sh
		PATH=$(quote "$PATH")
		export PATH
		cd
		clear
		echo "Type /login and pick a provider. Close this window when you're done."
		echo
		exec $(quote "$pi")
	EOF
	chmod +x "$file"
	if [ "$(uname -s)" = Darwin ]; then
		open "$file"
	elif [ -n "${WSL_DISTRO_NAME:-}" ]; then
		cmd.exe /c start "" wsl.exe -d "$WSL_DISTRO_NAME" -e sh "$file" 2> /dev/null
	else
		for terminal in x-terminal-emulator gnome-terminal konsole xfce4-terminal kitty alacritty foot xterm; do
			command -v "$terminal" > /dev/null || continue
			[ "$terminal" = gnome-terminal ] && flag=-- || flag=-e
			setsid "$terminal" $flag sh "$file" > /dev/null 2>&1 < /dev/null &
			exit 0
		done
		echo "No terminal to open; run $pi and type /login" >&2
		exit 1
	fi
	;;
*)
	# elsewhere: the house this app started, on another port than the window's server
	if here; then echo running; elif ours; then echo elsewhere; else echo stopped; fi
	;;
esac
