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
	const group = parts.length > 1 ? titleFromSlug(parts[0]) : 'Docs'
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
			return `/docs/${targetSlug}${hash ? `#${hash}` : ''}`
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

const docsOrder = ['server', 'modules', 'api', 'sandboxes', 'team-house', 'building-modules']

function groupDocs(docs) {
	const groups = new Map()
	for (const doc of docs) {
		const list = groups.get(doc.group) ?? []
		list.push(doc)
		groups.set(doc.group, list)
	}
	const rank = (slug) => {
		const idx = docsOrder.indexOf(slug)
		return idx === -1 ? docsOrder.length : idx
	}
	for (const list of groups.values()) {
		list.sort((a, b) => rank(a.slug) - rank(b.slug) || a.title.localeCompare(b.title))
	}
	return [...groups.entries()].sort(([a], [b]) => {
		if (a === 'Docs') return -1
		if (b === 'Docs') return 1
		return a.localeCompare(b)
	})
}

function sidebarHtml(groups, activeSlug) {
	return groups
		.map(([group, items]) => {
			const links = items
				.map((doc) => {
					const current = doc.slug === activeSlug ? ' aria-current="page"' : ''
					return `<li><a href="/docs/${escapeHtml(doc.slug)}"${current}>${escapeHtml(doc.title)}</a></li>`
				})
				.join('')
			return `<details open><summary>${escapeHtml(group)}</summary><ul>${links}</ul></details>`
		})
		.join('')
}

function pageHtml({ title, description, mdPath, bodyHtml, groups, activeSlug }) {
	const mdActions = mdPath
		? `<div class="md-actions"><button type="button" data-copy-md="${escapeHtml(mdPath)}">Copy as .md</button><span aria-hidden="true">·</span><a href="${escapeHtml(mdPath)}">View as .md</a></div>`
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
	<link rel="stylesheet" href="/docs.css" />
	<body class="docs">
		<header class="docs-bar">
			<button type="button" class="nav-toggle" aria-label="Toggle navigation" aria-expanded="false">Menu</button>
			<nav class="site-links" aria-label="Site">
				<a href="/">Home</a>
				<a href="/changelog">Changelog</a>
				<a href="https://github.com/oskarrough/arbe2">Source</a>
			</nav>
		</header>
		<div class="docs-shell">
			<aside class="docs-nav" aria-label="Documentation">
				<a class="docs-wordmark" href="/" aria-label="arbe">
					<img src="/icons/hane.jpg" alt="" width="800" height="999" />arbe
				</a>
				${sidebarHtml(groups, activeSlug)}
				<div class="docs-meta">
					<a href="/docs/llms.txt">llms.txt</a>
					<a href="/docs/llms-full.txt">llms-full.txt</a>
				</div>
			</aside>
			<main class="docs-main">
				<article class="docs-prose">
					${mdActions}
					${bodyHtml}
				</article>
			</main>
		</div>
		<script>
			const toggle = document.querySelector('.nav-toggle')
			if (toggle) {
				toggle.addEventListener('click', () => {
					const open = document.body.classList.toggle('nav-open')
					toggle.setAttribute('aria-expanded', String(open))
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

	const indexMd = [
		'# arbe docs',
		'',
		'Every page has a markdown twin at `/docs/<slug>.md` or via `Accept: text/markdown`.',
		'',
		...groups.flatMap(([group, items]) => [
			`## ${group}`,
			'',
			...items.map((doc) => `- [${doc.title}](/docs/${doc.slug}) — ${doc.description}`),
			'',
		]),
	].join('\n')
	await writeFile(path.join(outDocs, 'index.md'), indexMd)

	const indexList = groups
		.map(([group, items]) => {
			const rows = items
				.map(
					(doc) =>
						`<li><a href="/docs/${escapeHtml(doc.slug)}">${escapeHtml(doc.title)}</a>${doc.description ? `<p>${escapeHtml(doc.description)}</p>` : ''}</li>`,
				)
				.join('')
			return `<h2>${escapeHtml(group)}</h2><ul class="docs-index">${rows}</ul>`
		})
		.join('')
	await writeFile(
		path.join(outDocs, 'index.html'),
		pageHtml({
			title: 'Docs',
			description: 'Documentation for arbe.',
			mdPath: '/docs/index.md',
			bodyHtml: `<h1>arbe docs</h1><p>Plain documentation rendered from <code>docs/*.md</code>. Append <code>.md</code> to any page or send <code>Accept: text/markdown</code>.</p>${indexList}`,
			groups,
			activeSlug: '',
		}),
	)

	const llmsTxt = [
		'# arbe',
		'',
		'> Documentation for arbe, a group chat where some of us are agents.',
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

	const llmsFull = docs
		.map((doc) => `<!-- /docs/${doc.slug}.md -->\n\n${doc.raw.trim()}`)
		.join('\n\n---\n\n')
	await writeFile(path.join(outDocs, 'llms-full.txt'), `${llmsFull}\n`)

	return docs.length
}

await rm(distDir, { recursive: true, force: true })
await mkdir(distDir, { recursive: true })
await copyStaticSite()
const count = await buildDocs()
console.log(`Built site/dist (${count} docs)`)
