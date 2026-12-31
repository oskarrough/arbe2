/**
 * Shared HTML page limits, validation and iframe bootstrap for the `html` module.
 * Loaded on both the server (to check pages before saving) and the browser (to wrap them in a themed sandbox).
 */

export const MAX_HTML_BYTES = 512_000
export const MAX_TITLE_LENGTH = 200
export const MIN_HEIGHT = 80
export const MAX_INITIAL_HEIGHT = 2000
export const MAX_FIT_HEIGHT = 20_000
export const DEFAULT_HEIGHT = 240
export const MAX_DRAFT_LENGTH = 20_000

export const clampHeight = (height) =>
	Math.min(MAX_INITIAL_HEIGHT, Math.max(MIN_HEIGHT, Math.round(height)))

export const clampFitHeight = (height) =>
	Math.min(MAX_FIT_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height)))

export const normalizeTitle = (title) =>
	String(title ?? '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, MAX_TITLE_LENGTH) || 'HTML'

/** A file on a runner must begin like an HTML document (ignoring leading comments) so a renamed secret file can't be served as a page. */
export const isHtmlDocument = (text) =>
	/^(?:\s|<!--[\s\S]*?-->)*<(?:!doctype\s+html|html)[\s>]/i.test(text)

// Check stylesheets, style attributes and scripts while skipping comments whole.
const HTML_CSS_SOURCE =
	/<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<script(?=[\s/>])((?:=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|[^>])*)(?:>|$)([\s\S]*?)(?:<\/script\s*>|$)|<style(?=[\s/>])[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|<[a-z]((?:=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)|[^>])*)/gi
const TAG_STYLE =
	/\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))|=\s*(?:"[^"]*(?:"|$)|'[^']*(?:'|$)|[^\s>]*)/gi
const SCRIPT_STYLE =
	/<!--[\s\S]*?(?:-->|$)|<style(?=[\s/>])[^>]*(?:>|$)([\s\S]*?)(?:<\/style\s*>|$)|\sstyle\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s>]+))/gi
const VIEWPORT_HEIGHT_UNIT =
	/(?<![\w.+/\\-])[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?[sld]?v(?:h|b|max)(?![\w-])/i
const CSS_VIEWPORT_HEIGHT_UNIT = new RegExp(
	String.raw`\\[\s\S]|url\((?!\s*["'])[^)]*\)?|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\(?:\r\n|[\s\S])|[^"\\\r\n\f])*"?|'(?:\\(?:\r\n|[\s\S])|[^'\\\r\n\f])*'?|(${VIEWPORT_HEIGHT_UNIT.source})`,
	'gi',
)

const findInCss = (css) => {
	for (const [, found] of css.matchAll(CSS_VIEWPORT_HEIGHT_UNIT)) {
		if (found !== undefined) return found
	}
	return undefined
}

const findInAttrs = (source, pattern) => {
	for (const [, ...captures] of source.matchAll(pattern)) {
		for (const css of captures) {
			const found = css === undefined ? undefined : VIEWPORT_HEIGHT_UNIT.exec(css)?.[0]
			if (found !== undefined) return found
		}
	}
	return undefined
}

/** Returns the first viewport-height CSS length found (`100vh`, `50dvh`, `80vmax`, etc.), or undefined. */
export function findViewportHeight(html) {
	for (const [, scriptTag, script, sheet, tag] of html.matchAll(HTML_CSS_SOURCE)) {
		const found =
			script !== undefined
				? (findInAttrs(scriptTag ?? '', TAG_STYLE) ?? findInAttrs(script, SCRIPT_STYLE))
				: tag !== undefined
					? findInAttrs(tag, TAG_STYLE)
					: findInCss(sheet ?? '')
		if (found !== undefined) return found
	}
	return undefined
}

const CSP =
	"default-src 'none'; base-uri 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; media-src blob:; font-src data:; form-action 'none';"

const themeVars = `ink mute line tint edge ok wait pick danger radius radius-small
	font-text font-mono font-ui font-features text-ui text-ui-line space-1 space-2`.split(/\s+/)

const baseCss = (appearance, fullscreen, text) => `
@layer arbe {
	:root {
		color-scheme: ${appearance};
		${themeVars.map((name) => `--${name}:${text.getPropertyValue(`--${name}`)};`).join('')}
		--bg: Canvas;
		--chart-1: light-dark(#3b7be0,#60a5fa);
		--chart-2: light-dark(#0d9488,#2dd4bf);
		--chart-3: light-dark(#d97706,#fbbf24);
		--chart-4: light-dark(#9333ea,#c084fc);
		--chart-5: light-dark(#e11d48,#fb7185);
		--chart-6: light-dark(#65a30d,#a3e635);
		box-sizing: border-box;
		${fullscreen ? 'padding:20px;background:Canvas;' : 'scrollbar-width:none;'}
		color: var(--ink);
		font: ${text.fontSize}/${Number.parseFloat(text.lineHeight) / Number.parseFloat(text.fontSize)} var(--font-text);
		font-feature-settings: var(--font-features);
		-webkit-font-smoothing: antialiased;
		-webkit-text-size-adjust: 100%;
	}
	${fullscreen ? '' : 'html::-webkit-scrollbar{display:none;}'}
	*, *::before, *::after { box-sizing: inherit; }
	body { margin: 0; display: flow-root; }
	code, kbd, pre, samp { font-family: var(--font-mono); }
	button, input, select, textarea {
		font: inherit;
		color: var(--ink);
		accent-color: var(--ink);
	}
	button, input:not(:where([type=checkbox], [type=radio], [type=range], [type=color], [type=file], [type=image])), select, textarea {
		font-family: var(--font-ui);
		font-size: var(--text-ui);
		line-height: var(--text-ui-line);
		padding: calc(var(--space-1) + 1px) var(--space-2);
		border: 1px solid var(--line);
		border-radius: var(--radius-small);
		background: Canvas;
		min-width: 0;
		max-width: 100%;
	}
	button:enabled { cursor: pointer; }
	button[aria-pressed=true] { border-color: var(--edge); }
	@media (hover: hover) and (pointer: fine) {
		button:hover { border-color: var(--edge); }
	}
	@media (pointer: coarse) {
		input, select, textarea { font-size: 16px; }
	}
	:focus-visible { outline: 2px solid var(--pick); outline-offset: -2px; }
}`

// Keep Element.prototype.scrollIntoView inside an inline iframe from scrolling the outer thread.
const CONTAINED_SCROLL_INTO_VIEW =
	'Element.prototype.scrollIntoView=function(v){var o=v!==null&&(typeof v==="object"||typeof v==="function")?v:{block:v===undefined||v===null||v?"start":"end"},B=o.block||"start",I=o.inline||"nearest",H=o.behavior||"auto",m=function(z){return parseFloat(z)||0;},g=getComputedStyle(this),r=this.getBoundingClientRect(),t=r.top-m(g.scrollMarginTop),b=r.bottom+m(g.scrollMarginBottom),l=r.left-m(g.scrollMarginLeft),R=r.right+m(g.scrollMarginRight),x=0,y=0,e=this,f=g.position==="fixed",d=function(a,z,lo,hi,k){var L=z-a>hi-lo;return k==="start"?a-lo:k==="end"?z-hi:k==="center"?(a+z-lo-hi)/2:a<lo&&z>hi?0:a<lo?L?z-hi:a-lo:z>hi?L?a-lo:z-hi:0;},w=function(top,left,c,s,go){var p=function(n){return m(s["scrollPadding"+n]);},n=s.direction==="rtl"?c.clientWidth-c.scrollWidth:0,dy=d(t-y,b-y,top+p("Top"),top+c.clientHeight-p("Bottom"),B),dx=d(l-x,R-x,left+p("Left"),left+c.clientWidth-p("Right"),I);dy=Math.max(-c.scrollTop,Math.min(c.scrollHeight-c.clientHeight-c.scrollTop,dy));dx=Math.max(n-c.scrollLeft,Math.min(n+c.scrollWidth-c.clientWidth-c.scrollLeft,dx));if(dx||dy)go({left:dx,top:dy,behavior:H});x+=dx;y+=dy;},u=document.scrollingElement||document.documentElement;while(!f){e=e.parentElement||(e.getRootNode&&e.getRootNode().host);if(!e)break;if(e===u||e===document.documentElement)continue;var h=getComputedStyle(document.documentElement),s=getComputedStyle(e),c=e.getBoundingClientRect();if(e===document.body&&h.overflowX+h.overflowY==="visiblevisible")continue;if(/auto|scroll|hidden/.test(s.overflowX+s.overflowY))w(c.top+e.clientTop,c.left+e.clientLeft,e,s,e.scrollBy.bind(e));f=s.position==="fixed";}if(!f)w(0,0,u,getComputedStyle(u),window.scrollBy.bind(window));};'

// Runs inside the sandbox. Copy the drawing, not the controls around it.
/** @param {Window & typeof globalThis} window */
function imageBridge(window, post) {
	const { document, getComputedStyle, HTMLCanvasElement, Image, SVGElement, XMLSerializer } = window
	function drawing() {
		const candidates = [...document.querySelectorAll('svg,canvas')].filter((element) => {
			if (element.parentElement?.closest('svg')) return false
			const { width, height } = element.getBoundingClientRect()
			return width >= 64 && height >= 64
		})
		return candidates.length === 1 ? candidates[0] : null
	}

	// An SVG loaded as an image loses the page's styles, theme and current animation frame.
	async function rasterize(source) {
		const copy = /** @type {SVGSVGElement} */ (source.cloneNode(true))
		const originals = [source, ...source.querySelectorAll('*')]
		const properties =
			`color color-scheme fill fill-opacity stroke stroke-width stroke-opacity stroke-dasharray
			stroke-linejoin stroke-linecap stop-color stop-opacity opacity visibility display filter
			marker-start marker-mid marker-end clip-path mask paint-order transform transform-origin
			transform-box font-family font-size font-weight font-style letter-spacing text-anchor
			dominant-baseline`.split(/\s+/)
		for (const [index, node] of [copy, ...copy.querySelectorAll('*')].entries()) {
			if (!(node instanceof SVGElement)) continue
			const style = getComputedStyle(originals[index])
			for (const property of properties)
				node.style.setProperty(property, style.getPropertyValue(property))
			node.style.animation = 'none'
		}
		// Keep light lettering legible when a dark drawing is pasted onto white.
		let backdrop = source
		while (backdrop && getComputedStyle(backdrop).backgroundColor === 'rgba(0, 0, 0, 0)')
			backdrop = backdrop.parentElement
		copy.style.backgroundColor = backdrop ? getComputedStyle(backdrop).backgroundColor : 'Canvas'
		const { width, height } = source.getBoundingClientRect()
		copy.style.width = `${width}px`
		copy.style.height = `${height}px`
		const image = new Image()
		image.src =
			'data:image/svg+xml;charset=utf-8,' +
			encodeURIComponent(new XMLSerializer().serializeToString(copy))
		await image.decode()
		const scale = Math.min(2, 4096 / Math.max(width, height))
		const canvas = document.createElement('canvas')
		canvas.width = Math.round(width * scale)
		canvas.height = Math.round(height * scale)
		const context = canvas.getContext('2d')
		context.drawImage(image, 0, 0, canvas.width, canvas.height)
		return canvas
	}

	async function png() {
		const source = drawing()
		if (!source) return null
		const canvas = source instanceof HTMLCanvasElement ? source : await rasterize(source)
		// Chromium can defer toBlob for several seconds while a clipboard write is pending.
		return new Blob([Uint8Array.fromBase64(canvas.toDataURL().split(',')[1])], {
			type: 'image/png',
		})
	}

	window.addEventListener('load', () => {
		let available
		new window.ResizeObserver(() => {
			const found = !!drawing()
			if (found !== available) post({ type: 'drawing', available: found })
			available = found
		}).observe(document.body)
	})
	window.addEventListener('message', (event) => {
		const [port] = event.ports
		if (
			event.source !== window.parent ||
			!port ||
			event.data?.type !== 'png' ||
			event.data.arbeHtml !== 1
		)
			return
		png().then(
			(blob) => port.postMessage(blob),
			() => port.postMessage(null),
		)
	})
}

// Only the embedding page can authenticate to the house. A reply port keeps the recording
// with this document even if the frame navigates away while the download is in flight.
function audioBridge(window, token) {
	const { port1, port2 } = new MessageChannel()
	window.addEventListener('DOMContentLoaded', () => {
		port1.onmessage = ({ data }) => {
			port1.close()
			const player = window.document.querySelector('audio')
			if (player && data instanceof Blob) player.src = URL.createObjectURL(data)
		}
	})
	window.parent.postMessage({ arbeHtml: 1, type: 'audio', token }, '*', [port2])
}

// Inside the frame, Roam's stateBridge owns optimistic drafts, pending changes and rollback.
// A transferred port only reaches the document that opened it, never a later navigation.
function widgetBridge(window, make, token) {
	const { port1, port2 } = new MessageChannel()
	const state = make({
		post: ({ id, ops }) => port1.postMessage({ id, ops: JSON.stringify(ops) }),
		listen: (heard) => {
			port1.onmessage = ({ data }) => heard(data)
		},
	})
	window.parent.postMessage({ arbeHtml: 1, type: 'widget', token }, '*', [port2])
	let clicked = false
	window.addEventListener(
		'click',
		(event) => {
			if (!event.isTrusted) return
			clicked = true
			setTimeout(() => {
				clicked = false
			})
		},
		true,
	)
	async function propose(action) {
		if (!clicked) return false
		clicked = false
		const { port1: result, port2: respond } = new MessageChannel()
		return new Promise((resolve) => {
			result.onmessage = ({ data }) => {
				result.close()
				resolve(data === true)
			}
			port1.postMessage(action, [respond])
		})
	}
	return {
		state: Object.freeze(state),
		reply: (thread, text, question) => propose({ type: 'reply', thread, text, question }),
		dismiss: (thread, question) => propose({ type: 'dismiss', thread, question }),
	}
}

function preludeScript(fullscreen, audio, widget) {
	return `(function(){
var P=window.parent;
var post=function(msg){if(P&&P!==window)P.postMessage(Object.assign({arbeHtml:1},msg),"*");};
(${imageBridge})(window,post);
${audio ? `(${audioBridge})(window,${JSON.stringify(widget?.token ?? null)});` : ''}
var gestureAt=0;
var markGesture=function(e){if(e.isTrusted)gestureAt=Date.now();};
window.addEventListener("pointerdown",markGesture,true);
window.addEventListener("click",markGesture,true);
window.addEventListener("keydown",markGesture,true);
${widget ? widget.script : ''}
window.arbe=Object.freeze({
 ${widget ? `...(${widgetBridge})(window,globalThis.__piWidgetState,${JSON.stringify(widget.token)}),` : ''}
	draft:function(text,options){
		var active=(navigator.userActivation&&navigator.userActivation.isActive)||Date.now()-gestureAt<1500;
		if(!active)return false;
		var value=String(text==null?"":text);
		if(!value.trim())return false;
		post({type:"draft",text:value.slice(0,${MAX_DRAFT_LENGTH}),replace:Boolean(options&&options.replace)});
		return true;
	}
});
window.addEventListener("message",function(e){
	var d=e.data;
	if(!d||d.arbeHtml!==1)return;
	if(e.source===parent&&d.type==="fonts"){
		var face={weight:"400 700",style:"oblique 0deg 12deg"};
		document.fonts.add(new FontFace("ABC Areal",d.text,face));
		document.fonts.add(new FontFace("ABC Areal Mono",d.mono,face));
	}
	if(d.type==="theme"&&(d.appearance==="light"||d.appearance==="dark"||d.appearance==="light dark")){
		document.documentElement.style.colorScheme=d.appearance;
	}
});
document.addEventListener("click",function(e){
	if(!e.isTrusted)return;
	var a=e.composedPath().find(function(n){return n&&n.matches&&n.matches("a[href]");});
	if(a){
		var raw=(a.getAttribute("href")||"").trim();
		if(raw.charAt(0)==="#")return;
		e.preventDefault();
		if(raw.startsWith("/?thread="))post({type:"thread",url:raw});
		else if(/^https?:\\/\\//i.test(raw))post({type:"open-link",url:raw});
		return;
	}
	var t=e.composedPath()[0];
	var l=t&&t.closest?t.closest("label,a[href],button,input,select,textarea"):null;
	var c=l&&l.tagName==="LABEL"?l.control:null;
	if(c&&document.activeElement!==c)c.focus({preventScroll:true});
},true);
window.addEventListener("keydown",function(e){
	if(!e.isTrusted||e.isComposing)return;
	var t=e.composedPath()[0];
	var typing=t&&(t.isContentEditable||/^(?:INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
	var key=e.key;
	var isEsc=key==="Escape"&&!document.fullscreenElement&&!document.querySelector(":modal");
	var isCommand=(e.metaKey||e.ctrlKey)&&!e.altKey&&(key.toLowerCase()==="k"||key.toLowerCase()==="o");
	if(!isEsc&&!(isCommand&&!typing))return;
	var forward=function(v){
		window.removeEventListener("keydown",forward);
		if(v!==e||e.defaultPrevented)return;
		if(isCommand)e.preventDefault();
		post({type:"keydown",key:e.key,code:e.code,metaKey:e.metaKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,altKey:e.altKey,repeat:e.repeat});
	};
	window.addEventListener("keydown",forward);
	setTimeout(function(){window.removeEventListener("keydown",forward);});
},true);
window.addEventListener("error",function(e){
	post({type:"error",message:String((e&&e.message)||"Script error")});
});
window.addEventListener("unhandledrejection",function(e){
	var r=e&&e.reason;
	post({type:"error",message:String((r&&r.message)||r||"Unhandled error")});
});
${
	fullscreen
		? ''
		: `${CONTAINED_SCROLL_INTO_VIEW}
var lastH=0,ro,raf=0;
var measure=function(){
	raf=0;
	var body=document.body,root=document.documentElement;
	if(!body||!root)return;
	var rs=getComputedStyle(root);
	var pad=(parseFloat(rs.paddingTop)||0)+(parseFloat(rs.paddingBottom)||0);
	var rect=body.getBoundingClientRect().height;
	var h=Math.ceil(Math.max(rect,body.scrollHeight)+pad);
	if(h>0&&h!==lastH){lastH=h;post({type:"height",height:h});}
};
var schedule=function(){if(!raf)raf=requestAnimationFrame(measure);};
if(window.ResizeObserver){ro=new ResizeObserver(schedule);ro.observe(document.documentElement);}
document.addEventListener("DOMContentLoaded",function(){if(ro&&document.body)ro.observe(document.body);schedule();});
window.addEventListener("load",schedule);`
}
})();`
}

// Blank inert ranges (comments, scripts, styles, templates) without shifting offsets so we inject into the real head.
function blankNonMarkup(html) {
	const scan = html.replace(
		/<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
		(match) => ' '.repeat(match.length),
	)
	const parts = []
	let depth = 0
	let start = 0
	let at = 0
	for (const match of scan.matchAll(/<(\/?)template(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?\/?>/gi)) {
		if (!match[1]) {
			if (depth++ === 0) start = match.index
		} else if (depth > 0 && --depth === 0) {
			const end = match.index + match[0].length
			parts.push(scan.slice(at, start), ' '.repeat(end - start))
			at = end
		}
	}
	if (depth > 0) {
		parts.push(scan.slice(at, start), ' '.repeat(scan.length - start))
		at = scan.length
	}
	parts.push(scan.slice(at))
	return parts.join('')
}

/**
 * Wraps an HTML document (or fragment) with CSP, arbe's theme tokens and the frame prelude for `<iframe srcdoc>`.
 * Only injects inside an existing `<head>` or `<html>` when nothing executable precedes it, and ensures a doctype
 * so the page always renders in standards mode.
 * @param {string} html
 * @param {{ appearance?: 'light' | 'dark' | 'light dark', fullscreen?: boolean, text: CSSStyleDeclaration, audio?: boolean, widget?: {script:string, token:string} }} options
 */
export function wrapHtml(
	html,
	{ appearance = 'light dark', fullscreen = false, text, audio, widget },
) {
	const scan = blankNonMarkup(html)
	const hasCharset = /<meta\s[^<>]*charset/i.test(scan.slice(0, 4096))
	const hasViewport = /<meta\s[^<>]*name\s*=\s*["']?viewport/i.test(scan.slice(0, 4096))
	const head = [
		hasCharset ? '' : '<meta charset="utf-8">',
		hasViewport ? '' : '<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
		`<style id="arbe-theme">${baseCss(appearance, fullscreen, text)}</style>`,
		`<script>${preludeScript(fullscreen, audio, widget)}</script>`,
	].join('')
	// No widget markup, including scripts or malformed head tags, may run ahead of the policy.
	if (widget) return `<!doctype html>${head}${html}`
	const docStart = /^\s*(?:<!doctype[^>]*>\s*)?/i.exec(scan)
	const hasDoctype = /^\s*<!doctype\b/i.test(scan)
	const afterDoctype = docStart ? docStart[0].length : 0
	const htmlTag = /^<html(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan.slice(afterDoctype))
	if (htmlTag) {
		const htmlEnd = afterDoctype + htmlTag[0].length
		const headTag = /^\s*<head(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan.slice(htmlEnd))
		const prefix = hasDoctype ? '' : '<!doctype html>'
		if (headTag) {
			const at = htmlEnd + headTag[0].length
			return prefix + html.slice(0, at) + head + html.slice(at)
		}
		return `${prefix}${html.slice(0, htmlEnd)}<head>${head}</head>${html.slice(htmlEnd)}`
	}
	if (hasDoctype) {
		const headTag = /^\s*<head(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan.slice(afterDoctype))
		if (headTag) {
			const at = afterDoctype + headTag[0].length
			return html.slice(0, at) + head + html.slice(at)
		}
		return `${html.slice(0, afterDoctype)}<head>${head}</head>${html.slice(afterDoctype)}`
	}
	return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`
}
