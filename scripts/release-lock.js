import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

// Only the two inputs from origin/main, never node_modules (npm would drop other platforms).
const [, , folder, version] = process.argv
process.chdir(folder)
const manifest = JSON.parse(readFileSync('package.json', 'utf8'))
manifest.version = version
const [tree] = JSON.parse(
	execFileSync(
		'pnpm',
		['list', '--ignore-workspace', '--lockfile-only', '--prod', '--json', '--depth', 'Infinity'],
		{ encoding: 'utf8' },
	),
)
const versions = new Map()
const parents = []
function collect(dependencies) {
	for (const [name, dependency] of Object.entries(dependencies)) {
		if (!versions.has(name)) versions.set(name, new Set())
		versions.get(name).add(dependency.version)
		if (dependency.dependencies) {
			parents.push([name, dependency])
			collect(dependency.dependencies)
		}
	}
}
collect(tree.dependencies)

// Seed npm with the tested versions. Pin each version to the parent that uses it,
// then have it reconcile the lock against the real manifest, without the temporary pins.
const pinned = structuredClone(manifest)
for (const name of Object.keys(pinned.dependencies))
	pinned.dependencies[name] = tree.dependencies[name].version
for (const [name, choices] of versions) {
	if (choices.size === 1 && !pinned.dependencies[name] && !pinned.devDependencies[name])
		pinned.overrides[name] ??= [...choices][0]
}
// A nested npm override keeps the parent's own pin under ".".
for (const [parent, dependency] of parents) {
	const key = versions.get(parent).size === 1 ? parent : `${parent}@${dependency.version}`
	for (const [name, child] of Object.entries(dependency.dependencies)) {
		if (versions.get(name).size === 1) continue
		const existing = pinned.overrides[key]
		if (typeof existing === 'string') pinned.overrides[key] = { '.': existing }
		pinned.overrides[key] ??= {}
		pinned.overrides[key][name] = child.version
	}
}
const registry = 'https://registry.npmjs.org/'
for (const pkg of [pinned, manifest]) {
	writeFileSync('package.json', `${JSON.stringify(pkg, null, '\t')}\n`)
	execFileSync(
		'npm',
		[
			'install',
			'--package-lock-only',
			'--ignore-scripts',
			'--no-audit',
			'--no-fund',
			`--registry=${registry}`,
		],
		{ stdio: 'inherit' },
	)
}

const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
for (const [name, expected] of Object.entries(pinned.dependencies)) {
	const actual = packages[`node_modules/${name}`]?.version
	if (actual !== expected) throw new Error(`npm chose ${name}@${actual}, pnpm locked ${expected}`)
}
const packageName = (path) => path.split('node_modules/').at(-1)
const names = new Set(Object.keys(packages).map(packageName))
for (const [path, entry] of Object.entries(packages)) {
	if (!path) continue
	if (!entry.resolved?.startsWith(registry) || !entry.integrity)
		throw new Error(`Expected a public npm tarball with integrity for ${path}`)
	if (entry.dev) continue
	const name = packageName(path)
	if (manifest.overrides[name] !== entry.version && !versions.get(name)?.has(entry.version))
		throw new Error(
			`npm chose ${name}@${entry.version} outside pnpm-lock.yaml and package.json overrides`,
		)
	for (const optional of Object.keys(entry.optionalDependencies ?? {})) {
		if (!names.has(optional)) throw new Error(`npm left out ${optional} from ${name}`)
	}
}
