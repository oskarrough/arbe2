import { githubRefs, latestTag } from './lib/releases.js'

export default {
	async fetch(request) {
		if (new URL(request.url).pathname !== '/arbe.tgz') return new Response(null, { status: 404 })
		const repo = 'oskarrough/arbe2'
		const tag = latestTag(await githubRefs(repo))
		if (!tag) return new Response('No house release found', { status: 502 })
		return Response.redirect(`https://github.com/${repo}/archive/refs/tags/${tag}.tar.gz`, 302)
	},
}
