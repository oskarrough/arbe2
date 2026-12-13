/** GitHub advertises both the tag and the commit behind each annotated tag. */
export async function githubRefs(repo) {
	const response = await fetch(`https://github.com/${repo}.git/info/refs?service=git-upload-pack`, {
		signal: AbortSignal.timeout(15_000),
	})
	if (!response.ok) throw new Error(`GitHub answered ${response.status}`)
	const refs = new Map()
	for (const line of (await response.text()).split('\n')) {
		const ref = /^(?:0000)?[\da-f]{4}([\da-f]{40}) ([^\0\s]+)/.exec(line)
		if (ref) refs.set(ref[2], ref[1])
	}
	return refs
}

/** Only house releases, never desktop-v* or preview tags. */
export function latestTag(refs) {
	const releases = [...refs.keys()]
		.map((name) => /^refs\/tags\/(v(\d+)\.(\d+)\.(\d+))$/.exec(name))
		.filter(Boolean)
		.map(([, name, ...parts]) => ({ name, parts: parts.map(Number) }))
		.sort((a, b) => a.parts[0] - b.parts[0] || a.parts[1] - b.parts[1] || a.parts[2] - b.parts[2])
	return releases.at(-1)?.name
}
