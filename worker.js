import { githubRefs, latestTag } from './lib/releases.js'
// @ts-ignore -- wrangler bundles .html as text; Node never loads this file.
import notFoundPage from './site/404.html'

const wantsMarkdown = (accept) =>
	!!accept &&
	accept.split(',').some((part) => part.trim().toLowerCase().startsWith('text/markdown'))

// A browser asking for a page gets site/404.html; anything else gets an empty 404.
const notFound = (request) => {
	const browsing =
		request.method === 'GET' && !!request.headers.get('accept')?.includes('text/html')
	return browsing
		? new Response(notFoundPage, {
				status: 404,
				headers: { 'content-type': 'text/html; charset=utf-8' },
			})
		: new Response(null, { status: 404 })
}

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
			if (asset.status === 404) return notFound(request)
			return negotiable ? withVary(asset) : asset
		}
		return notFound(request)
	},
}
