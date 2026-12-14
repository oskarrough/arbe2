// The welcome page's toys: strands behind the name that the pointer stirs and a tap blooms, the one-liners to copy, and module switches that flip.
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const STRANDS = 220
const STEPS = 110
const PACE = 0.88

const schemes = {
	light: {
		ink: 'hsl(30 4% 10%)',
		palette: [
			'lch(44 22 286)',
			'hsl(120 30% 40%)',
			'hsl(221 40% 44%)',
			'hsl(41 85% 40%)',
			'hsl(17 80% 47%)',
		],
	},
	dark: {
		ink: 'hsl(50 14% 96%)',
		palette: [
			'lch(66 22 286)',
			'hsl(120 35% 50%)',
			'hsl(221 50% 60%)',
			'hsl(41 88% 56%)',
			'hsl(17 80% 55%)',
		],
	},
}
const dark = matchMedia('(prefers-color-scheme: dark)')
const still = matchMedia('(prefers-reduced-motion: reduce)')

const container = document.querySelector('.field')
const canvas = document.createElement('canvas')
container.append(canvas)
const ctx = canvas.getContext('2d')

let width = 0
let height = 0
let cx = 0
let cy = 0
let scale = 0
let maxR = 0
let step = 0
let reach2 = 0

const resize = () => {
	const dpr = Math.min(window.devicePixelRatio || 1, 2)
	width = container.clientWidth
	height = container.clientHeight
	if (!width || !height) return
	canvas.width = Math.round(width * dpr)
	canvas.height = Math.round(height * dpr)
	ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
	cx = width / 2
	cy = height / 2
	scale = Math.min(width, height)
	maxR = Math.hypot(width, height) * 0.52
	step = scale / 235
	reach2 = (scale * 0.26) ** 2
}

let px = 0
let py = 0
let gx = 0
let gy = 0
let hasPointer = false
let activity = 0
let lastMove = -Infinity
let pulses = []

const pulseEnv = (t0, t) => {
	const age = t - t0
	if (age < 0.4 || age > 7) return 0
	return Math.min((age - 0.4) / 1.1, 1) * Math.max(1 - (age - 0.4) / 6.6, 0)
}

const vortices = [0, 1, 2, 3].map(() => ({ x: 0, y: 0, s: 0, f: 0 }))
let blooms = []

const prepare = (t) => {
	const at = t * PACE
	for (let i = 0; i < 3; i++) {
		const v = vortices[i]
		const phase = at * (0.03 + i * 0.008) + (i * Math.PI * 2) / 3
		v.x = cx + Math.cos(phase) * scale * 0.28
		v.y = cy + Math.sin(phase * 1.31) * scale * 0.24
		v.s = (i % 2 === 0 ? 1 : -1) * scale * scale * 0.22
		v.f = scale * scale * 0.02
	}
	const ghost = vortices[3]
	const autonomy = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(at * 0.06 + 1.7))
	const spin = Math.sin(at * 0.041 + 0.6) > -0.2 ? 1 : -1
	ghost.x = gx
	ghost.y = gy
	ghost.s = hasPointer ? spin * activity * autonomy * scale * scale * 0.1 : 0
	ghost.f = scale * scale * 0.012
	blooms = pulses.map((p) => ({ ...p, env: pulseEnv(p.t0, t) })).filter((b) => b.env > 0)
}

const out = [0, 0]
const field = (x, y, t) => {
	const at = t * PACE
	let vx = 0
	let vy = 0
	for (const v of vortices) {
		if (!v.s) continue
		const dx = x - v.x
		const dy = y - v.y
		const s = v.s / (dx * dx + dy * dy + v.f)
		vx += -dy * s
		vy += dx * s
	}
	const k = 5 / scale
	vx += Math.sin(y * k + at * 0.13) * 0.5
	vy += Math.cos(x * k * 0.9 - at * 0.1) * 0.5
	for (const b of blooms) {
		const dx = x - b.x
		const dy = y - b.y
		const d2 = dx * dx + dy * dy
		const g = (Math.exp(-d2 / reach2) * b.env * 2.2) / (Math.sqrt(d2) || 1)
		vx += dx * g
		vy += dy * g
	}
	const len = Math.sqrt(vx * vx + vy * vy) || 1
	out[0] = vx / len
	out[1] = vy / len
	return out
}

const trace = (x, y, t, steps) => {
	ctx.beginPath()
	ctx.moveTo(x, y)
	for (let j = 0; j < steps; j++) {
		const [vx, vy] = field(x, y, t)
		x += vx * step
		y += vy * step
		ctx.lineTo(x, y)
	}
	ctx.stroke()
}

const draw = (t) => {
	const { ink, palette } = schemes[dark.matches ? 'dark' : 'light']
	const at = t * PACE
	prepare(t)
	ctx.clearRect(0, 0, width, height)
	ctx.lineWidth = 0.66
	ctx.lineCap = 'round'
	ctx.lineJoin = 'round'

	for (let i = 0; i < STRANDS; i++) {
		const r = maxR * Math.sqrt((i + 0.5) / STRANDS) * (0.92 + 0.08 * Math.sin(at * 0.06 + i))
		const a = i * GOLDEN_ANGLE + at * 0.007
		const x = cx + Math.cos(a) * r
		const y = cy + Math.sin(a) * r

		let glow = 0
		for (const b of blooms) {
			const d2 = (x - b.x) ** 2 + (y - b.y) ** 2
			glow += Math.exp(-d2 / reach2) * b.env
		}
		glow = Math.min(glow, 1)

		if (i % 7 === 3) {
			ctx.strokeStyle = palette[(i * 3) % palette.length]
			ctx.globalAlpha = 0.45 + 0.3 * glow
		} else {
			ctx.strokeStyle = ink
			ctx.globalAlpha = 0.16 + 0.1 * Math.sin(i * 2.39) + 0.3 * glow
		}
		trace(x, y, t, STEPS * (0.4 + 0.6 * Math.abs(Math.sin(i * 1.7))))
	}

	for (const b of blooms) {
		const ring = scale * (0.02 + 0.025 * (t - b.t0))
		for (let i = 0; i < 28; i++) {
			const a = i * GOLDEN_ANGLE + b.t0
			const hue = palette[Math.floor(b.t0 * 10) % palette.length]
			ctx.strokeStyle = i % 4 === 0 ? hue : ink
			ctx.globalAlpha = (i % 4 === 0 ? 0.6 : 0.35) * b.env
			trace(b.x + Math.cos(a) * ring, b.y + Math.sin(a) * ring, t, 36)
		}
	}
	ctx.globalAlpha = 1
}

let raf = 0
let prev = 0
// Stop drawing while scrolled out of view.
let visible = true
const loop = (now) => {
	if (!visible) {
		raf = 0
		return
	}
	const t = now / 1000
	const dt = prev ? Math.min(t - prev, 0.1) : 0.016
	prev = t
	const ease = 1 - Math.exp(-dt / 3)
	gx += (px - gx) * ease
	gy += (py - gy) * ease
	const moving = t - lastMove < 0.6
	const tau = moving ? 2 : 6
	activity += ((moving ? 0.8 : 0) - activity) * (1 - Math.exp(-dt / tau))
	pulses = pulses.filter((p) => t - p.t0 < 7)
	draw(t)
	raf = still.matches ? 0 : requestAnimationFrame(loop)
}

const toLocal = (e) => {
	const rect = container.getBoundingClientRect()
	return [e.clientX - rect.left, e.clientY - rect.top]
}
// The hero is the field's parent, so the pointer stirs it over the text too.
const hero = container.parentElement
hero.addEventListener('pointermove', (e) => {
	;[px, py] = toLocal(e)
	if (!hasPointer) {
		gx = px
		gy = py
		hasPointer = true
	}
	lastMove = prev
})
hero.addEventListener('pointerdown', (e) => {
	if (e.target instanceof Element && e.target.closest('a')) return
	const [x, y] = toLocal(e)
	if (pulses.length < 6) pulses.push({ x, y, t0: prev })
	if (!raf) raf = requestAnimationFrame(loop)
})

const start = () => {
	resize()
	if (width && height && !raf) raf = requestAnimationFrame(loop)
}
new ResizeObserver(start).observe(container)
new IntersectionObserver(([entry]) => {
	visible = entry.isIntersecting
	if (visible && !raf) raf = requestAnimationFrame(loop)
}).observe(container)
dark.addEventListener('change', start)

// The band of block glyphs behind the picture, denser to the right, redrawn to fill it whenever it changes size.
const grain = document.querySelector('.grain')
const SHADES = ' ░▒▓'
const fill = () => {
	const style = getComputedStyle(grain)
	const measure = document.createElement('canvas').getContext('2d')
	measure.font = `${style.fontSize} ${style.fontFamily}`
	const cols = Math.ceil(grain.clientWidth / measure.measureText('▓').width) + 1
	const rows = Math.ceil(grain.clientHeight / Number.parseFloat(style.lineHeight)) + 1
	const lines = []
	for (let y = 0; y < rows; y++) {
		let line = ''
		for (let x = 0; x < cols; x++) {
			const wave = Math.sin(x * 0.19 + y * 0.43 + 1.3) * Math.cos(x * 0.05 - y * 0.31)
			const v = 0.3 + (x / cols) * 0.6 + wave * 0.3
			line += SHADES[Math.max(0, Math.min(3, Math.floor(v * 4)))]
		}
		lines.push(line)
	}
	// One line per row; the pre breaks them where each ends
	grain.replaceChildren(...lines.flatMap((line) => [line, document.createElement('br')]))
	snap(measure.measureText('▓').width, Number.parseFloat(style.lineHeight))
}

// The window and its caption sit on the glyphs' grid: each edge on a row and a column, so the lines behind them meet them square.
const snap = (column, row) => {
	const origin = grain.getBoundingClientRect()
	const boxes = /** @type {NodeListOf<HTMLElement>} */ (
		document.querySelectorAll('.stage .app, .stage .caption')
	)
	for (const box of boxes) {
		box.style.paddingBlock = box.style.translate = box.style.inlineSize = ''
		const rect = box.getBoundingClientRect()
		const top = (rect.top - origin.top) % row
		const left = (rect.left - origin.left) % column
		box.style.inlineSize = `${Math.floor((rect.width + left) / column) * column}px`
		// The extra height splits above and below, so text stays centred
		const extra = ((row - (rect.height % row)) % row) / 2
		const padding = getComputedStyle(box)
		box.style.paddingBlock = `calc(${padding.paddingTop} + ${extra}px) calc(${padding.paddingBottom} + ${extra}px)`
		box.style.translate = `${-left}px ${-top}px`
	}
}
document.fonts.ready.then(() => new ResizeObserver(fill).observe(grain))

document.querySelector('.wordmark button').addEventListener('click', () => {
	for (const element of document.querySelectorAll('.wordmark img, .picture .convo li')) {
		for (const animation of element.getAnimations()) animation.currentTime = 0
	}
})

// The footer's one-liners: a new one every few seconds, a random one when the rooster is tapped.
const taglines = [...document.querySelectorAll('.taglines span')]
let shown = 0
const show = (next) => {
	const old = taglines[shown]
	old.classList.replace('on', 'off')
	setTimeout(() => old.classList.remove('off'), 200)
	taglines[next].classList.add('on')
	shown = next
}
// Under reduced motion the lines change only when the rooster is tapped.
const rotate = () =>
	still.matches
		? 0
		: setInterval(() => {
				if (!taglines[shown].hasAttribute('contenteditable')) show((shown + 1) % taglines.length)
			}, 5000)
let timer = rotate()
document.querySelector('.hane').addEventListener('click', () => {
	let next = shown
	while (next === shown) next = Math.floor(Math.random() * taglines.length)
	show(next)
	clearInterval(timer)
	timer = rotate()
})

// The rooster can hop or be carried to another machine.
const machines = document.querySelector('.machines')
const perches = [...machines.querySelectorAll('[aria-pressed]')]
const eyes = perches.map((button) => button.querySelector('svg'))
const rooster = /** @type {HTMLButtonElement} */ (machines.querySelector('.rooster'))
let perched = 0
let dragged = false
let startX, startY

function follow(position) {
	eyes.forEach((face, index) => {
		const distance = Math.max(-1, Math.min(1, position - index))
		face.style.setProperty('--look', `${distance * 10}px`)
	})
}
follow(perched)

function hop(index) {
	follow(index)
	const from = rooster.getBoundingClientRect()
	for (const animation of rooster.getAnimations()) animation.cancel()
	rooster.style.left = `${((index + 0.5) * 100) / perches.length}%`
	rooster.style.top = ''
	const to = rooster.getBoundingClientRect()
	const across = from.left - to.left
	const down = from.top - to.top
	if (index !== perched) rooster.querySelector('svg').style.scale = index < perched ? '-1 1' : '1'
	if (!still.matches) {
		rooster.animate(
			[
				{ transform: `translate(${across}px, ${down}px)` },
				{
					transform: `translate(${across / 2}px, ${Math.min(0, down) - 36}px) rotate(${across > 0 ? -9 : 9}deg)`,
					offset: 0.45,
				},
				{ transform: 'scale(1.12, 0.88)', offset: 0.88 },
				{ transform: 'none' },
			],
			{ duration: 420, easing: 'ease-in-out' },
		)
	}
	perches[perched].setAttribute('aria-pressed', 'false')
	perched = index
	perches[index].setAttribute('aria-pressed', 'true')
	machines.querySelector('figcaption b').textContent = perches[index].textContent.trim()
}

perches.forEach((button, index) => button.addEventListener('click', () => hop(index)))
rooster.onpointerdown = (event) => {
	if (!event.isPrimary || event.button !== 0) return
	rooster.setPointerCapture(event.pointerId)
	dragged = false
	startX = event.clientX
	startY = event.clientY
}
rooster.onpointermove = (event) => {
	if (!rooster.hasPointerCapture(event.pointerId)) return
	if (!dragged && Math.hypot(event.clientX - startX, event.clientY - startY) < 5) return
	dragged = true
	const bounds = machines.getBoundingClientRect()
	follow(((event.clientX - bounds.left) * perches.length) / bounds.width - 0.5)
	rooster.style.left = `${Math.max(29, Math.min(bounds.width - 29, event.clientX - bounds.left))}px`
	rooster.style.top = `${Math.max(-36, Math.min(96, event.clientY - bounds.top - 26))}px`
}
rooster.onpointerup = (event) => {
	if (!dragged || !rooster.hasPointerCapture(event.pointerId)) return
	const bounds = machines.getBoundingClientRect()
	const index = Math.floor(((event.clientX - bounds.left) * perches.length) / bounds.width)
	hop(Math.max(0, Math.min(perches.length - 1, index)))
}
rooster.onpointercancel = () => hop(perched)
rooster.onclick = (event) => {
	if (!dragged || !event.detail) hop((perched + 1) % perches.length)
}

if (navigator.clipboard) {
	for (const command of document.querySelectorAll('.start .command')) {
		const button = command.querySelector('button')
		const content = command.firstElementChild
		button.hidden = false
		button.onclick = async () => {
			try {
				await navigator.clipboard.writeText(content.textContent.trim().replace(/\s+/g, ' '))
				button.textContent = 'Copied'
				setTimeout(() => {
					button.textContent = 'Copy'
				}, 1500)
			} catch {
				window.getSelection().selectAllChildren(content)
			}
		}
	}
}

// The hero's one-liner copies with the app's instant check
const install = document.querySelector('.hero .install')
if (navigator.clipboard && install) {
	const button = install.querySelector('button')
	const busy = /** @type {HTMLElement} */ (button.querySelector('.busy'))
	let timer
	button.hidden = false
	button.onclick = async () => {
		try {
			await navigator.clipboard.writeText(install.querySelector('code').textContent)
			clearTimeout(timer)
			busy.dataset.state = 'done'
			timer = setTimeout(() => delete busy.dataset.state, 1000)
		} catch {
			window.getSelection().selectAllChildren(install.querySelector('code'))
		}
	}
}

// The module switches flip, and that's all they do.
for (const toggle of document.querySelectorAll('.toggles .switch'))
	toggle.addEventListener('click', () =>
		toggle.setAttribute('aria-checked', String(toggle.getAttribute('aria-checked') !== 'true')),
	)

const floor = document.querySelector('.marbles')
if (floor) {
	const marbles = [...floor.querySelectorAll('button')].map((button) => ({
		button,
		left: 0,
		top: 0,
		vx: 0,
		vy: 0,
	}))
	let held = null
	let frame = 0
	let switchWidth = 0
	let switchHeight = 0
	let settling = 0
	let width = 0
	let height = 0

	function roll() {
		frame = 0
		let moving = false
		for (const [index, ball] of marbles.entries()) {
			ball.left += ball.vx
			ball.top += ball.vy
			for (const other of marbles.slice(0, index)) {
				const dx = ball.left - other.left
				const dy = ball.top - other.top
				const across = switchWidth - Math.abs(dx)
				const down = switchHeight - Math.abs(dy)
				if (across <= 0 || down <= 0) continue
				const normalX = across < down ? Math.sign(dx) || 1 : 0
				const normalY = across < down ? 0 : Math.sign(dy) || 1
				const overlap = Math.min(across, down)
				const share = ball === held ? 0 : other === held ? 1 : 0.5
				ball.left += normalX * overlap * share
				ball.top += normalY * overlap * share
				other.left -= normalX * overlap * (1 - share)
				other.top -= normalY * overlap * (1 - share)
				const impulse =
					Math.max(0, (other.vx - ball.vx) * normalX + (other.vy - ball.vy) * normalY) * 0.88
				if (ball !== held) {
					ball.vx += impulse * normalX
					ball.vy += impulse * normalY
				}
				if (other !== held) {
					other.vx -= impulse * normalX
					other.vy -= impulse * normalY
				}
				if (overlap > 0.5 && !held && settling > 0) moving = true
			}
		}
		for (const ball of marbles) {
			if (ball.left < 0 || ball.left > width) ball.vx *= -0.7
			if (ball.top < 0 || ball.top > height) ball.vy *= -0.7
			ball.left = Math.max(0, Math.min(width, ball.left))
			ball.top = Math.max(0, Math.min(height, ball.top))
			ball.vx *= 0.94
			ball.vy *= 0.94
			if (Math.hypot(ball.vx, ball.vy) > 0.12) moving = true
			else ball.vx = ball.vy = 0
			ball.button.style.translate = `${ball.left - ball.button.offsetLeft}px ${ball.top - ball.button.offsetTop}px`
		}
		settling--
		if (moving) frame = requestAnimationFrame(roll)
	}

	new ResizeObserver(() => {
		switchWidth = marbles[0].button.offsetWidth
		switchHeight = marbles[0].button.offsetHeight
		settling = 24
		width = floor.clientWidth - switchWidth
		height = floor.clientHeight - switchHeight
		const scatter = floor.clientWidth < 384 ? 10 : 24
		for (const ball of marbles) {
			ball.left = ball.button.offsetLeft + (Math.random() * 2 - 1) * scatter
			ball.top = ball.button.offsetTop + (Math.random() * 2 - 1) * scatter
		}
		if (!frame) roll()
	}).observe(floor)

	for (const ball of marbles) {
		const { button } = ball
		button.style.rotate = `${Math.random() * 10 - 5}deg`
		let dragged = false
		let lastX, lastY, lastTime, speedX, speedY
		button.onpointerdown = (event) => {
			if (held || event.button !== 0) return
			held = ball
			dragged = false
			lastX = event.clientX
			lastY = event.clientY
			lastTime = event.timeStamp
			ball.vx = ball.vy = 0
			button.setPointerCapture(event.pointerId)
		}
		button.onpointermove = (event) => {
			if (!button.hasPointerCapture(event.pointerId)) return
			const dx = event.clientX - lastX
			const dy = event.clientY - lastY
			if (!dragged && Math.hypot(dx, dy) < 5) return
			dragged = true
			const scale = 16 / Math.max(8, event.timeStamp - lastTime, Math.hypot(dx, dy) / 2)
			speedX = dx * scale
			speedY = dy * scale
			ball.left += dx
			ball.top += dy
			lastX = event.clientX
			lastY = event.clientY
			lastTime = event.timeStamp
			if (!frame) roll()
		}
		button.onlostpointercapture = (event) => {
			held = null
			settling = 24
			if (!frame) frame = requestAnimationFrame(roll)
			if (!dragged || still.matches || event.timeStamp - lastTime > 80) return
			ball.vx = speedX
			ball.vy = speedY
		}
		button.onclick = (event) => {
			if (!dragged || !event.detail)
				button.setAttribute('aria-checked', String(button.getAttribute('aria-checked') !== 'true'))
		}
	}
}

for (const button of document.querySelectorAll('.schedules button')) {
	const choices = [...button.parentElement.querySelectorAll('span')]
	button.addEventListener('click', () => {
		const alternatives = choices.filter((choice) => choice.hidden)
		for (const choice of choices) choice.hidden = true
		alternatives[Math.floor(Math.random() * alternatives.length)].hidden = false
	})
}
