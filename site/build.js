import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Marked } from 'marked'

const siteDir = import.meta.dirname
const rootDir = path.dirname(siteDir)
const docsDir = path.join(rootDir, 'docs')
const clientDir = path.join(rootDir, 'client')
const preview = process.argv[2]
if (preview && !/^site-\d+$/.test(preview)) throw new Error(`Invalid preview folder: ${preview}`)
const distDir = preview ? path.join(rootDir, '.work', preview) : path.join(siteDir, 'dist')
const repoBlobBase = 'https://github.com/oskarrough/arbe2/blob/main/'

const escapeHtml = (text) =>
	text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const slugify = (text) =>
	text
		.replace(/<[^>]+>/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9\s-]/g, '')
		.trim()
		.replace(/\s+/g, '-')

const titleFromSlug = (slug) => {
	const base = path.posix.basename(slug)
	return base.charAt(0).toUpperCase() + base.slice(1).replace(/-/g, ' ')
}

async function listMarkdown(dir, prefix = '') {
	const entries = await readdir(dir, { withFileTypes: true })
	const files = []
	for (const entry of entries) {
		if (entry.name.startsWith('.')) continue
		const rel = prefix ? `${prefix}/${entry.name}` : entry.name
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) {
			files.push(...(await listMarkdown(full, rel)))
		} else if (entry.isFile() && entry.name.endsWith('.md')) {
			files.push({ rel, full })
		}
	}
	return files.sort((a, b) => a.rel.localeCompare(b.rel))
}

function parseDoc(rel, raw) {
	const slug = rel.replace(/\.md$/, '')
	const parts = slug.split('/')
	const group = parts.length > 1 ? titleFromSlug(parts[0]) : 'More'
	const heading = raw.match(/^#\s+(.+)$/m)
	const title = heading ? heading[1].trim() : titleFromSlug(slug)
	const lines = raw.split(/\r?\n/)
	let description = ''
	for (const line of lines) {
		const trimmed = line.trim()
		if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('```') || trimmed.startsWith('>'))
			continue
		description = trimmed
			.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
			.replace(/[`*_]/g, '')
			.slice(0, 180)
		break
	}
	return { rel, slug, group, title, description, raw }
}

function rewriteHref(href, docRel, docSlugs) {
	if (!href || /^(?:https?:|mailto:|tel:|#|\/)/.test(href)) return href
	const [rawPath, hash] = href.split('#')
	if (!rawPath) return href
	const fromDir = path.posix.dirname(`docs/${docRel}`)
	const resolved = path.posix.normalize(path.posix.join(fromDir, rawPath))
	if (resolved.startsWith('docs/') && resolved.endsWith('.md')) {
		const targetSlug = resolved.slice('docs/'.length, -'.md'.length)
		if (docSlugs.has(targetSlug)) {
			return `${docHref(targetSlug)}${hash ? `#${hash}` : ''}`
		}
	}
	if (!resolved.startsWith('..')) {
		return `${repoBlobBase}${resolved}${hash ? `#${hash}` : ''}`
	}
	return href
}

function renderMarkdown(doc, docSlugs) {
	const seenIds = new Map()
	const marked = new Marked({
		gfm: true,
		breaks: false,
		renderer: {
			heading({ tokens, depth }) {
				const text = this.parser.parseInline(tokens)
				const base = slugify(text) || 'section'
				const count = seenIds.get(base) ?? 0
				seenIds.set(base, count + 1)
				const id = count ? `${base}-${count}` : base
				return `<h${depth} id="${escapeHtml(id)}">${text}</h${depth}>\n`
			},
			link({ href, title, tokens }) {
				const text = this.parser.parseInline(tokens)
				const target = rewriteHref(href, doc.rel, docSlugs)
				const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
				return `<a href="${escapeHtml(target)}"${titleAttr}>${text}</a>`
			},
		},
	})
	return String(marked.parse(doc.raw))
}

// The sidebar: each group and its pages, in order. A page not named here falls under its folder's name, or "More".
const docsNav = [
	['Getting started', ['index', 'quickstart', 'models']],
	[
		'Using arbe',
		[
			'threads',
			'bots',
			'widgets',
			'scheduling',
			'inbox',
			'friends',
			'runners',
			'team',
			'server',
			'observability',
			'modules',
		],
	],
	['Building on arbe', ['cli', 'api', 'writing-modules']],
]

function groupDocs(docs) {
	const bySlug = new Map(docs.map((doc) => [doc.slug, doc]))
	const groups = docsNav.map(([title, slugs]) => [
		title,
		slugs.map((slug) => bySlug.get(slug)).filter(Boolean),
	])
	const named = new Set(docsNav.flatMap(([, slugs]) => slugs))
	const rest = new Map()
	for (const doc of docs) {
		if (named.has(doc.slug)) continue
		rest.set(doc.group, [...(rest.get(doc.group) ?? []), doc])
	}
	for (const list of rest.values()) list.sort((a, b) => a.title.localeCompare(b.title))
	return [...groups, ...[...rest.entries()].sort(([a], [b]) => a.localeCompare(b))]
}

const docHref = (slug) => (slug === 'index' ? '/docs' : `/docs/${slug}`)

function sidebarHtml(groups, activeSlug) {
	return groups
		.map(([group, items]) => {
			const links = items
				.map((doc) => {
					const current = doc.slug === activeSlug ? ' aria-current="page"' : ''
					return `<li><a href="${escapeHtml(docHref(doc.slug))}"${current}>${escapeHtml(doc.title)}</a></li>`
				})
				.join('')
			return `<details open><summary>${escapeHtml(group)}</summary><ul>${links}</ul></details>`
		})
		.join('')
}

function pageHtml({ title, description, mdPath, bodyHtml, groups, activeSlug }) {
	const mdActions = mdPath
		? `<div class="md-actions"><button type="button" data-copy-md="${escapeHtml(mdPath)}">Copy .md</button><span aria-hidden="true">·</span><a href="${escapeHtml(mdPath)}">View markdown</a></div>`
		: ''

	return `<!doctype html>
<html lang="en">
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
	<meta name="color-scheme" content="light dark" />
	<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fcfcfb" />
	<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#100f0f" />
	<style>html{color-scheme:light dark;background:light-dark(hsl(40 14% 99%),hsl(30 4% 6%))}</style>
	<title>${escapeHtml(title)} · arbe docs</title>
	<meta name="description" content="${escapeHtml(description || 'arbe documentation')}" />
	<link rel="icon" type="image/png" href="/icons/96.png" sizes="96x96" />
	<link rel="shortcut icon" href="/icons/favicon.ico" />
	<link rel="apple-touch-icon" href="/icons/180.png" />
	<link rel="stylesheet" href="/base.css" />
	<link rel="alternate" type="text/markdown" href="/llms-full.txt" title="All of the docs as one text file" />
	<link rel="stylesheet" href="/docs.css" />
	<body class="docs">
		<header class="docs-bar">
			<a class="docs-wordmark" href="/docs" aria-label="arbe docs">
				<img src="/icons/hane.jpg" alt="" width="800" height="999" />arbe
			</a>
			<nav class="site-links" aria-label="Site">
				<a href="/">Home</a>
				<a href="/changelog">Changelog</a>
				<a href="https://github.com/oskarrough/arbe2">Source</a>
			</nav>
			<button type="button" class="nav-toggle" aria-expanded="false">Menu</button>
		</header>
		<div class="docs-shell">
			<aside class="docs-nav" aria-label="Documentation">
				${sidebarHtml(groups, activeSlug)}
				<div class="docs-meta">
					<span class="docs-site">
						<a href="/">Home</a>
						<a href="/changelog">Changelog</a>
						<a href="https://github.com/oskarrough/arbe2">Source</a>
					</span>
					<a href="/docs/llms.txt">llms.txt</a>
					<a href="/docs/llms-full.txt">llms-full.txt</a>
				</div>
			</aside>
			<main class="docs-main">
				<article class="docs-prose">
					${bodyHtml}
					${mdActions}
				</article>
			</main>
		</div>
		<script>
			const toggle = document.querySelector('.nav-toggle')
			if (toggle) {
				toggle.addEventListener('click', () => {
					const open = document.body.classList.toggle('nav-open')
					toggle.setAttribute('aria-expanded', String(open))
					toggle.textContent = open ? 'Close' : 'Menu'
				})
			}
			const copy = document.querySelector('[data-copy-md]')
			if (copy) {
				copy.addEventListener('click', async () => {
					const res = await fetch(copy.dataset.copyMd)
					if (!res.ok) return
					await navigator.clipboard.writeText(await res.text())
					const label = copy.textContent
					copy.textContent = 'Copied'
					setTimeout(() => (copy.textContent = label), 1500)
				})
			}
		</script>
	</body>
</html>
`
}

async function copyStaticSite() {
	const entries = await readdir(siteDir, { withFileTypes: true })
	for (const entry of entries) {
		if (entry.name === 'dist' || entry.name === 'build.js') continue
		await cp(path.join(siteDir, entry.name), path.join(distDir, entry.name), { recursive: true })
	}
	await cp(path.join(clientDir, 'base.css'), path.join(distDir, 'base.css'))
	await cp(path.join(clientDir, 'fonts'), path.join(distDir, 'fonts'), { recursive: true })
	await cp(path.join(clientDir, 'icons'), path.join(distDir, 'icons'), { recursive: true })
}

async function buildDocs() {
	const files = await listMarkdown(docsDir)
	const docs = await Promise.all(
		files.map(async ({ rel, full }) => parseDoc(rel, await readFile(full, 'utf8'))),
	)
	const docSlugs = new Set(docs.map((doc) => doc.slug))
	const groups = groupDocs(docs)
	const outDocs = path.join(distDir, 'docs')
	await mkdir(outDocs, { recursive: true })

	for (const doc of docs) {
		if (doc.slug === 'index') {
			await writeFile(path.join(outDocs, 'index.md'), doc.raw)
			continue
		}
		const pageDir = path.join(outDocs, doc.slug)
		await mkdir(pageDir, { recursive: true })
		const mdOut = path.join(outDocs, `${doc.slug}.md`)
		await mkdir(path.dirname(mdOut), { recursive: true })
		await writeFile(mdOut, doc.raw)

		const html = pageHtml({
			title: doc.title,
			description: doc.description,
			mdPath: `/docs/${doc.slug}.md`,
			bodyHtml: renderMarkdown(doc, docSlugs),
			groups,
			activeSlug: doc.slug,
		})
		await writeFile(path.join(pageDir, 'index.html'), html)
	}

	const frontDoc = docs.find((doc) => doc.slug === 'index')
	if (!frontDoc) throw new Error('docs/index.md is the docs front page; it is missing')
	await writeFile(
		path.join(outDocs, 'index.html'),
		pageHtml({
			title: frontDoc.title,
			description: frontDoc.description,
			mdPath: '/docs/index.md',
			bodyHtml: renderMarkdown(frontDoc, docSlugs),
			groups,
			activeSlug: 'index',
		}),
	)

	const llmsTxt = [
		'# arbe',
		'',
		'> Documentation for arbe, a group chat where some of us are agents. Everything in one file: https://arbe.house/llms-full.txt',
		'',
		...groups.flatMap(([group, items]) => [
			`## ${group}`,
			'',
			...items.map(
				(doc) =>
					`- [${doc.title}](https://arbe.house/docs/${doc.slug}.md)${doc.description ? `: ${doc.description}` : ''}`,
			),
			'',
		]),
	].join('\n')
	await writeFile(path.join(outDocs, 'llms.txt'), llmsTxt)
	await writeFile(path.join(distDir, 'llms.txt'), llmsTxt)

	const llmsFull = docs
		.map((doc) => `<!-- /docs/${doc.slug}.md -->\n\n${doc.raw.trim()}`)
		.join('\n\n---\n\n')
	await writeFile(path.join(outDocs, 'llms-full.txt'), `${llmsFull}\n`)
	await writeFile(path.join(distDir, 'llms-full.txt'), `${llmsFull}\n`)

	return docs.length
}

await rm(distDir, { recursive: true, force: true })
await mkdir(distDir, { recursive: true })
await copyStaticSite()
const count = await buildDocs()
console.log(`Built site/dist (${count} docs)`)
