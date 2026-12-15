import { githubRefs, latestTag } from './lib/releases.js'

const wantsMarkdown = (accept) =>
	!!accept &&
	accept.split(',').some((part) => part.trim().toLowerCase().startsWith('text/markdown'))

const withVary = (response, contentType) => {
	const headers = new Headers(response.headers)
	headers.set('Vary', 'Accept')
	if (contentType) headers.set('Content-Type', contentType)
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	})
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url)
		if (url.pathname === '/arbe.tgz') {
			const repo = 'oskarrough/arbe2'
			const tag = latestTag(await githubRefs(repo))
			if (!tag) return new Response('No house release found', { status: 502 })
			return Response.redirect(`https://github.com/${repo}/archive/refs/tags/${tag}.tar.gz`, 302)
		}
		if (env?.ASSETS && (url.pathname === '/docs' || url.pathname.startsWith('/docs/'))) {
			const negotiable =
				(request.method === 'GET' || request.method === 'HEAD') &&
				!url.pathname.endsWith('.md') &&
				!url.pathname.endsWith('.txt')
			if (negotiable && wantsMarkdown(request.headers.get('accept'))) {
				const clean = url.pathname.replace(/\/+$/, '')
				const mdPath = clean === '/docs' ? '/docs/index.md' : `${clean}.md`
				const twin = await env.ASSETS.fetch(new Request(new URL(mdPath, url), request))
				if (twin.ok) return withVary(twin, 'text/markdown; charset=utf-8')
			}
			const asset = await env.ASSETS.fetch(request)
			return negotiable ? withVary(asset) : asset
		}
		return new Response(null, { status: 404 })
	},
}
