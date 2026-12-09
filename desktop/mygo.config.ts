// @ts-nocheck: read by mygo, not by arbe's checks, which have no Node types for .ts files
import { readFileSync } from 'node:fs'

/**
 * The version is the newest section of CHANGELOG.md, which is also the release notes the update window shows. A build
 * made anywhere but GitHub Actions says `-local` after it, in Settings, and counts as older than the release itself.
 */
const released = /^## (\d+\.\d+\.\d+\S*)/m.exec(
	readFileSync(new URL('./CHANGELOG.md', import.meta.url), 'utf8'),
)?.[1]
const version = process.env.GITHUB_ACTIONS ? released : `${released}-local`

// The house checks signatures before it has any other files; keep the shared key in its script.
const [, publicKey] = /^update_key=(\S+)$/m.exec(
	readFileSync(new URL('./house.sh', import.meta.url), 'utf8'),
)

export default {
	name: 'Arbe',
	/** The update files, installers and download links keep the name they had, so installs keep finding them */
	slug: 'arbe-desktop',
	identifier: 'run.arbe.desktop',
	version,
	updates: {
		publicKey,
		github: 'oskarrough/arbe2',
		tagPrefix: 'desktop-v',
	},
}
