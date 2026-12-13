// The house unhides its own link when serving the page. Keep the file version on disk.
const response = await fetch(location.pathname, { cache: 'no-store' })
let source = (await response.text()).replace(
	'<a href="/">Your house',
	'<a href="/" hidden data-house>Your house',
)
const key = 'welcome2-draft'
const draft = JSON.parse(localStorage.getItem(key) || 'null')
const stale = draft && draft.source !== source
const changes = new Map(stale ? [] : draft?.changes)
const fields = []

// Plaintext editors display the tabs and line breaks used to indent the HTML.
function unindent(element) {
	for (const node of element.childNodes) {
		if (!node.textContent.includes('\n')) continue
		let text = node.textContent.replace(/[ \t]*\n[ \t]*/g, ' ')
		if (node === element.firstChild) text = text.trimStart()
		if (node === element.lastChild) text = text.trimEnd()
		node.textContent = text
	}
}

// Keep offsets into the original file. Serialising the live page would save the
// animation, shuffled examples, open questions and editor controls along with the copy.
function edit() {
	fields.length = 0
	for (const tag of ['p', 'h2', 'summary', 'span', 'a']) {
		const blocks = [
			...source.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}\\s*>`, 'g')),
		]
		const elements = document.querySelectorAll(tag)
		if (blocks.length !== elements.length)
			throw new Error('The draft changed. Reload before editing.')
		elements.forEach((element, index) => {
			if (
				!(element instanceof HTMLElement) ||
				!element.matches(
					'h2, summary, p:not(.taglines,.links,.downloads,.actions,.cta), .links a, .button, .who, .schedules span, .taglines span',
				)
			)
				return
			const [block, content] = blocks[index]
			const start = blocks[index].index + block.indexOf('>') + 1
			const end = start + content.length
			const inline = [...element.children]
			const read = () =>
				[...element.childNodes].map((node) => [
					node instanceof Element ? inline.indexOf(node) : -1,
					node.textContent,
				])
			unindent(element)
			const original = read()
			// Only text is new. Links, highlights and other inline elements come from the page.
			const nodes = (parts) =>
				parts.map(([position, text]) => {
					const node = inline[position]?.cloneNode(false) ?? document.createTextNode('')
					node.textContent = text
					return node
				})
			if (changes.has(start)) {
				const parts = changes.get(start)
				const restored = nodes(parts)
				element.replaceChildren(...restored)
				unindent(element)
				parts.forEach(([position], index) => {
					if (position >= 0) inline[position] = restored[index]
				})
			}
			element.contentEditable = 'plaintext-only'
			element.oninput = () => {
				const parts = read()
				if (JSON.stringify(parts) === JSON.stringify(original)) changes.delete(start)
				else changes.set(start, parts)
				remember()
			}
			fields.push({ start, end, nodes })
		})
	}
}
function html() {
	if (stale) return draft.output
	let file = source
	for (const { start, end, nodes } of fields.toSorted((left, right) => right.start - left.start)) {
		if (!changes.has(start)) continue
		const copy = document.createElement('div')
		copy.append(...nodes(changes.get(start)))
		file = file.slice(0, start) + copy.innerHTML + file.slice(end)
	}
	return file
}

const bar = document.createElement('div')
bar.id = 'edit-welcome'
bar.innerHTML = `<style>
body.welcome [contenteditable] { cursor: text; user-select: text; outline-offset: 4px; }
[contenteditable]:hover, [contenteditable]:focus { outline: 1px dashed var(--lavender-ink); }
#edit-welcome {
	position:fixed; bottom:1rem; left:50%; transform:translateX(-50%); z-index:10;
	display:flex; align-items:center; gap:.75rem; width:max-content; max-width:95vw;
	padding:.5rem .75rem; background:var(--paper); border:1px solid var(--frame);
	border-radius:10px; box-shadow:0 3px 12px #0001; font-size:var(--text-ui)
}
#edit-welcome button { white-space:nowrap; cursor:pointer; padding:.25rem .5rem; border-radius:4px }
#edit-welcome button:last-child { background:var(--lavender-ink); color:var(--paper) }
</style>
<output></output><button>Discard</button><button>Download</button><button>Save</button>`
document.body.append(bar)
const status = bar.querySelector('output')
const [discard, download, save] = bar.querySelectorAll('button')
function remember() {
	discard.disabled = save.disabled = !changes.size
	status.textContent = changes.size ? 'Draft saved in this browser' : 'Click text to edit'
	if (changes.size)
		localStorage.setItem(key, JSON.stringify({ source, changes: [...changes], output: html() }))
	else localStorage.removeItem(key)
}
if (stale) {
	status.textContent = 'The page changed. Download your previous draft or discard it to edit.'
	save.disabled = true
} else {
	edit()
	remember()
}
for (const details of document.querySelectorAll('details')) details.open = true
document.addEventListener('click', (event) => {
	if (event.target instanceof Element && event.target.closest('summary, a')) event.preventDefault()
})
discard.onclick = () => {
	if (!confirm('Discard your changes to the welcome page?')) return
	localStorage.removeItem(key)
	location.reload()
}
download.onclick = () => {
	const link = document.createElement('a')
	link.download = 'welcome.html'
	link.href = URL.createObjectURL(new Blob([html()], { type: 'text/html' }))
	link.click()
	setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
let handle
save.hidden = !('showOpenFilePicker' in window)
save.title = 'Choose client/welcome.html'
document.addEventListener('keydown', (event) => {
	if (event.key === 's' && (event.ctrlKey || event.metaKey)) {
		event.preventDefault()
		if (save.hidden || stale) download.click()
		else save.click()
	}
})
save.onclick = async () => {
	if (!('showOpenFilePicker' in window) || typeof window.showOpenFilePicker !== 'function') return
	save.disabled = true
	try {
		if (!handle) [handle] = await window.showOpenFilePicker({ id: 'welcome' })
		if (handle.name !== 'welcome.html') {
			handle = null
			status.textContent = 'Choose client/welcome.html'
			return
		}
		const writer = await handle.createWritable()
		const file = await handle.getFile()
		if ((await file.text()) !== source) {
			await writer.abort()
			handle = null
			status.textContent = 'The file changed. Download your draft before reloading.'
			return
		}
		const output = html()
		document.querySelector('main').inert = true
		await writer.write(output)
		await writer.close()
		source = output
		changes.clear()
		edit()
		localStorage.removeItem(key)
		status.textContent = 'Saved to welcome.html'
		discard.disabled = true
	} catch (error) {
		if (error.name !== 'AbortError') status.textContent = error.message
	} finally {
		document.querySelector('main').inert = false
		save.disabled = !changes.size
	}
}
