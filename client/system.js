/** The client, server, threads and runners, with the routes between them. */
import html from '@solidjs/html'
import { createMemo, For, onSettled, Show } from 'solid-js'
import { connected, url } from './feed.js'
import { runners, threadOf } from './lists.js'
import { chat, columns, current, page } from './router.js'
import { server } from './server.js'
import { Inbox } from './inbox.js'
import { Search } from '../modules/search/client.js'
import { rowOf } from './agent.js'
import { recipients } from './composer.js'
import { Dot } from './dot.js'
import { Runner } from './runner.js'
import { Thread } from './thread.js'
import { Canvas } from '../modules/canvas/client.js'
import { Notes } from '../modules/notes/client.js'
import { Recap } from './recap.js'
import { MessageStory } from './trail.js'
import { onPhone, SidePages, sideOf } from './side.js'
import { isOut, pinned } from '../modules/notes/float.js'
import { DetailsPage } from './thread-details.js'
import { ThreadList } from './thread-list.js'
import { ListToggle } from './panel-toggle.js'
import { Wires } from './wires.js'
import { QuoteButton } from './quote.js'
import { Usage } from './usage.js'

const SIDE_PAGES = {
	notes: Notes,
	canvas: Canvas,
	story: MessageStory,
	recap: Recap,
	list: SidePages,
}

export function System() {
	const activePage = () => {
		const here = page()
		return here.kind !== 'threads' && server().modules.includes(here.kind) ? here.kind : 'threads'
	}
	/** The notes floating over the threads on screen, and the pinned one wherever you are */
	const floating = createMemo(() => {
		if (!server().modules.includes('notes')) return []
		const visible = onPhone() ? [current()] : columns()
		const ids = activePage() === 'threads' ? visible.filter(isOut) : []
		return pinned() && isOut(pinned()) && !ids.includes(pinned()) ? [...ids, pinned()] : ids
	})
	const shown = createMemo(
		() => columns().map(threadOf).filter(Boolean),
		// `columns` keeps its own ids stable; `.map`/`.filter` doesn't, so an unrelated thread update still rebuilt
		// this and reran every reader of the columns on screen.
		{ equals: (a, b) => a.length === b.length && a.every((row, i) => row === b[i]) },
	)
	const agents = createMemo(
		() =>
			shown().flatMap((thread) => thread.agents.map((agent) => ({ ...agent, thread: thread.id }))),
		// Each agent is a fresh `{...agent, thread}` object every run; compare what they say, not their identity.
		{
			equals: (a, b) =>
				a.length === b.length &&
				a.every(
					(agent, i) =>
						agent.thread === b[i].thread &&
						agent.conversation === b[i].conversation &&
						agent.status === b[i].status,
				),
		},
	)
	const connections = () => {
		const asking = recipients()
		const down = { fromSide: 'bottom', toSide: 'top', fromAt: 'to' }
		const row = (to) =>
			`[data-runner="${CSS.escape(to.runner)}"] [data-agent="${CSS.escape(rowOf(to))}"]`
		const state = (status) => (['working', 'blocked'].includes(status) ? status : '')
		/** @type {{ from: string, to: string, fromSide: string, toSide: string, fromAt: number | string, toAt: number, state: string }[]} */
		const edges = [
			{
				from: '.client',
				to: '.server',
				fromSide: 'right',
				toSide: 'left',
				fromAt: 18,
				toAt: 18,
				state: connected() ? '' : 'off',
			},
		]
		const reached = new Set([
			...asking.map((to) => to.runner),
			...agents().map((agent) => agent.to.runner),
		])
		for (const runner of runners)
			if (!reached.has(runner.name))
				edges.push({
					...down,
					from: '.server',
					to: `[data-runner="${CSS.escape(runner.name)}"]`,
					toAt: 40,
					state: connected() && runner.online ? '' : 'off',
				})
		for (const agent of agents()) {
			if (agent.thread === current() && asking.some((to) => rowOf(to) === rowOf(agent.to))) continue
			edges.push({
				...down,
				from: `[data-thread="${agent.thread}"]`,
				to: row(agent.to),
				toAt: -20,
				state: state(agent.status),
			})
		}
		for (const to of asking)
			edges.push({
				...down,
				from: '.thread.current .pick',
				to: row(to),
				toAt: -20,
				state:
					state(
						agents().find((agent) => agent.thread === current() && rowOf(agent.to) === rowOf(to))
							?.status,
					) || 'route',
			})
		return edges
	}
	return html`
		<div class="system">
			<${QuoteButton} />
			<${Show} when=${() => !chat()}><${Wires} connections=${connections} /><//>
			<div class="node client"><b>Client</b></div>
			<div class=${() => ['node', 'server', { off: !connected() }]}>
				<b><${Dot} state=${() => (connected() ? 'on' : '')} />Server</b>
				<small><code>${() => url}</code></small>
				<div class="body">
					<${ListToggle} />
					<${ThreadList} />
					<${ListEdge} />
					<div class="threads">
						<${Show} when=${() => activePage() === 'inbox'}>
							<${Inbox} />
						<//>
						<${Show} when=${() => activePage() === 'search'}>
							<${Search} />
						<//>
						<${Show} when=${() => activePage() === 'usage'}>
							<${Usage} />
						<//>
						<${For} each=${() => (activePage() === 'threads' ? columns() : [])}
							>${(id, index) => html`
								<${Show} when=${() => index() > 0 && !sideOf(columns()[index() - 1])}>
									<${ColumnEdge} id=${() => columns()[index() - 1]} />
								<//>
								<${Thread} id=${() => id} />
								<${Show} when=${() => sideOf(id)}>
									<${SideEdge} />
									<${Show} when=${() => sideOf(id)?.key} keyed>
										${(key) => html`<${SIDE_PAGES[key] ?? DetailsPage} id=${id} />`}
									<//>
									<${SideEdge} after />
								<//>
							`}<//
						>
						<${For} each=${floating}>${(id) => html`<${Notes} id=${id} floating />`}<//>
					</div>
				</div>
			</div>
			<div class="runners">
				<${For} each=${() => runners}
					>${(runner) => html` <${Runner} runner=${() => runner} agents=${() => agents()} /> `}<//
				>
			</div>
		</div>
	`
}

function ListEdge() {
	const list = (el) => el.parentElement.querySelector('.thread-list')
	/** How much wider than `row` the list is, plus what the row needs on one line */
	const fits = (edge, row) => {
		const room = row.getBoundingClientRect().width
		row.style.width = 'max-content'
		const needs = row.getBoundingClientRect().width
		row.style.width = ''
		return list(edge).getBoundingClientRect().width - room + needs
	}
	/** As narrow as the list's foot and top row let it: the gear and a short house name, Runners and Scheduled on one
	 * line, and Update too when `update`; the toggle, New thread and New bot beside a search field still wide enough
	 * to type in. A longer name gives way rather than widening the list. */
	const least = (edge, update = false) => {
		const foot = list(edge).querySelector(':scope > footer')
		if (!foot) return 160
		const updating = foot.querySelector('.update')
		if (updating && !update) updating.style.display = 'none'
		const name = foot.querySelector(':scope > .house-name > span')
		if (name) name.style.maxWidth = '6em'
		const footNeeds = fits(edge, foot)
		if (updating) updating.style.display = ''
		if (name) name.style.maxWidth = ''
		const top = list(edge).querySelector(':scope > menu')
		const search = top?.querySelector('li:has([role=search])')
		if (search) search.style.flex = '0 0 5rem'
		const topNeeds = top ? fits(edge, top) : 0
		if (search) search.style.flex = ''
		return Math.ceil(Math.max(footNeeds, topNeeds))
	}
	const fit = (edge, px) => Math.max(Math.round(Math.min(px, 640, innerWidth / 2)), least(edge))
	let edge
	/** A width saved narrower than the foot needs, or one a new runner or Inbox outgrew, goes up to it; Update widens
	 * the list only while it shows, unsaved, so it goes back to the chosen width after the restart */
	const raise = () => {
		// Hidden on a phone, where the list is a drawer of its own width
		if (!edge?.offsetParent) return
		// Renaming the house hides the rest of the foot; the width stays as it was until it's done
		if (list(edge).querySelector(':scope > footer > input')) return
		const needs = least(edge)
		if (list(edge).getBoundingClientRect().width < needs) listWidth.set(needs)
		const root = document.documentElement.style
		if (list(edge).querySelector('footer .update'))
			root.setProperty('--list-least', `${least(edge, true)}px`)
		else root.removeProperty('--list-least')
	}
	onSettled(() => {
		const foot = list(edge).querySelector(':scope > footer')
		const watcher = new MutationObserver(raise)
		if (foot) watcher.observe(foot, { childList: true, subtree: true, characterData: true })
		raise()
		document.fonts.ready.then(raise)
		addEventListener('resize', raise)
		return () => {
			watcher.disconnect()
			removeEventListener('resize', raise)
		}
	})
	return Edge({
		ref: (el) => (edge = el),
		label: 'Thread list width',
		width: (edge) => list(edge).offsetWidth,
		drag: (edge) => {
			const left = list(edge).getBoundingClientRect().left
			return (pointer) => listWidth.set(fit(edge, pointer.clientX - left))
		},
		set: (edge, px) => listWidth.set(px && fit(edge, px)),
		grow: 1,
		edge: 'list-edge',
	})
}

/** The side column's edges drag the same way, either side of it: the recap, details and canvas share its width. */
function SideEdge(props) {
	const fit = (px) => Math.round(Math.min(Math.max(px, 224), innerWidth * 0.7))
	const page = (el) => (props.after ? el.previousElementSibling : el.nextElementSibling)
	return Edge({
		label: 'Side column width',
		width: (edge) => page(edge).offsetWidth,
		drag: (edge) => {
			const rect = page(edge).getBoundingClientRect()
			const wanted = (pointer) =>
				props.after ? pointer.clientX - rect.left : rect.right - pointer.clientX
			// The threads beside it keep their own least width, so the page stops where it would squeeze one.
			return (pointer) => {
				sideWidth.set(fit(wanted(pointer)))
				sideWidth.set(Math.min(fit(wanted(pointer)), page(edge).offsetWidth))
			}
		},
		set: (edge, px) => sideWidth.set(px && fit(px)),
		get grow() {
			return props.after ? 1 : -1
		},
		edge: 'side-edge',
	})
}

/** The edge between two threads side by side sets the left one's width, kept per thread; the threads after it share the rest. */
function ColumnEdge(props) {
	let edge
	const column = () => edge.previousElementSibling
	const fit = (px) => Math.round(Math.max(px, 288))
	const apply = (px) => {
		column().style.flex = px ? `0 0 ${px}px` : ''
	}
	const set = (px) => {
		apply(px)
		columnWidths.set(props.id, px)
	}
	onSettled(() => {
		const shown = column()
		apply(columnWidths.get(props.id))
		return () => {
			shown.style.flex = ''
		}
	})
	return Edge({
		ref: (el) => (edge = el),
		label: 'Thread width',
		width: () => column().offsetWidth,
		drag: () => {
			const left = column().getBoundingClientRect()
			const right = edge.nextElementSibling.getBoundingClientRect()
			const most = left.width + right.width - 288
			return (pointer) => set(fit(Math.min(pointer.clientX - left.left, most)))
		},
		set: (_edge, px) => set(px && fit(px)),
		grow: 1,
		edge: 'column-edge',
	})
}

function Edge(props) {
	return html`
		<div
			ref=${(el) => props.ref?.(el)}
			class=${() => props.edge}
			role="separator"
			aria-orientation="vertical"
			aria-label=${() => props.label}
			tabindex="0"
			title="Drag to resize; double-click to reset"
			onPointerDown=${(event) => {
				const edge = event.currentTarget
				edge.setPointerCapture(event.pointerId)
				const move = props.drag(edge)
				const up = () => {
					edge.removeEventListener('pointermove', move)
					edge.removeEventListener('pointerup', up)
					document.body.classList.remove('resizing')
				}
				edge.addEventListener('pointermove', move)
				edge.addEventListener('pointerup', up)
				document.body.classList.add('resizing')
				event.preventDefault()
			}}
			onDblClick=${(event) => props.set(event.currentTarget, null)}
			onKeyDown=${(event) => {
				const step = { ArrowLeft: -16, ArrowRight: 16 }[event.key]
				if (!step) return
				event.preventDefault()
				props.set(event.currentTarget, props.width(event.currentTarget) + props.grow * step)
			}}
		></div>
	`
}

/** A dragged width stays here, on this device; a double-click puts it back. */
function width(key, property) {
	const apply = (px) => {
		if (px) document.documentElement.style.setProperty(property, `${px}px`)
		else document.documentElement.style.removeProperty(property)
	}
	try {
		apply(Number(localStorage.getItem(key)))
	} catch {}
	return {
		set(px) {
			apply(px)
			try {
				if (px) localStorage.setItem(key, String(px))
				else localStorage.removeItem(key)
			} catch {}
		},
	}
}
const listWidth = width('arbe.list-width', '--list-width')
const sideWidth = width('arbe.side-width', '--side-width')

/** Each thread's dragged width, by id, here on this device */
const columnWidths = {
	key: 'arbe.column-widths',
	all() {
		try {
			return JSON.parse(localStorage.getItem(this.key) ?? '{}')
		} catch {
			return {}
		}
	},
	get(id) {
		return this.all()[id]
	},
	set(id, px) {
		const all = this.all()
		if (px) all[id] = px
		else delete all[id]
		try {
			localStorage.setItem(this.key, JSON.stringify(all))
		} catch {}
	},
}
