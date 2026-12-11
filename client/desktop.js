/**
 * What the Arbe app adds to the page: its window's buttons kept clear of, its own right-click menus, notifications, its
 * version and updates. In a browser there's no `window.mygo`, and none of it.
 */
import { createEffect, createRoot, createSignal } from 'solid-js'
import { report } from './components/notice.js'

const mygo = /** @type {any} */ (window).mygo
/** The panes side by side, threads and their side columns */
const PANES = '.threads > :is(.thread, .side)'
if (mygo) {
	document.documentElement.dataset.desktop = ''
	clearOfControls()
}

/**
 * The window's own buttons sit over the top right of the page. Whichever pane reaches under them, the last one or, once
 * the panes scroll sideways, the one at the window's edge, gets `--under-controls`: how far it reaches in, which its
 * header keeps clear of.
 */
function clearOfControls() {
	let queued = false
	const measure = () => {
		queued = false
		const root = document.documentElement
		const inset =
			Number.parseFloat(getComputedStyle(root).getPropertyValue('--mygo-titlebar-inset-right')) || 0
		const edge = root.clientWidth - inset
		const panes = /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll(PANES))
		for (const pane of panes) {
			const { left, right } = pane.getBoundingClientRect()
			const under = Math.min(Math.max(right - edge, 0), right - left)
			pane.style.setProperty('--under-controls', `${Math.round(under)}px`)
		}
	}
	const queue = () => {
		if (queued) return
		queued = true
		requestAnimationFrame(measure)
	}
	// Panes open, close and get dragged wider; the window resizes, goes full screen and scrolls the panes sideways
	const sizes = new ResizeObserver(queue)
	const panesChanged = (record) =>
		record.target.matches?.('.threads') ||
		[...record.addedNodes].some(
			(node) => node.matches?.('.threads') || node.querySelector?.('.threads'),
		)
	new MutationObserver((records) => {
		if (!records.some(panesChanged)) return
		for (const pane of document.querySelectorAll(PANES)) sizes.observe(pane)
		queue()
	}).observe(document, { childList: true, subtree: true })
	addEventListener('resize', queue)
	addEventListener('scroll', queue, true)
	mygo.on('mygo:title-bar', queue)
}

/** Shows `labels`, `''` for a separator, as the window's own menu at the pointer, and resolves the index picked, or -1; null in a browser, where menu.js draws its own */
export const desktopMenu = mygo ? (labels) => mygo.call('Desktop.Menu', labels) : null

/** The text selected inside `element`, if any */
export const selectedIn = (element) => {
	const selection = document.getSelection()
	return selection && !selection.isCollapsed && element.contains(selection.anchorNode)
		? selection.toString()
		: ''
}

/** The desktop app's version, asked once; empty in a browser, or in an app too old to say */
const [desktopVersion, setDesktopVersion] = createSignal('')
mygo?.call('Desktop.Version').then(setDesktopVersion, () => {})
export { desktopVersion }

/** The newer Arbe app its last check found, empty for none; installing it brings the house the app started up on its
 * newest code first, then opens the app's update window */
const [shellUpdate, setShellUpdate] = createSignal('')
mygo?.call('Desktop.ShellUpdate').then(setShellUpdate, () => {})
mygo?.on('shell-update', (version) => setShellUpdate(String(version ?? '')))
export { shellUpdate }
export const installShellUpdate = () => mygo.call('Desktop.InstallUpdate')
/**
 * What the app's house controls offer now, as the tray shows them, `{ours, down, update, startsWhenDown, local}`: Restart
 * and Stop the house only for the house the app started on the window's port, Start the house while nothing listens
 * there; commandPath is where this app added the terminal launcher; null in a browser, or in an app too old to say
 */
const [house, setHouse] = createSignal(null)
mygo?.call('Desktop.HouseState').then(setHouse, () => {})
mygo?.on('house', setHouse)
export { house }
/** The house's controls, the tray's and the House menu's own code; null in a browser */
export const houseControls = mygo
	? {
			stop: () => mygo.call('Desktop.StopHouse').catch(report),
			start: () => mygo.call('Desktop.StartHouse').catch(report),
			startWhenDown: (on) => mygo.call('Desktop.SetStartWhenDown', on).catch(report),
			openLog: () => mygo.call('Desktop.OpenHouseLog').catch(report),
			quit: () => mygo.call('Desktop.Quit').catch(report),
			/** Tells the app whether an update waits, for the tray's Update and restart, and hears it pressed */
			updates: (waiting, run) => {
				createRoot(() =>
					createEffect(waiting, (now) => {
						mygo.call('Desktop.UpdateWaiting', Boolean(now)).catch(() => {})
					}),
				)
				mygo.on('house-update', () => run())
			},
		}
	: null
/** Opens the app's form for another house's invite link or address; null in a browser, which opens the link itself */
export const joinHouse = mygo ? () => mygo.call('Desktop.JoinHouse').catch(report) : null
/** Points the app at the house an invite link or address names, starting it again there; null in a browser */
export const setServer = mygo ? (link) => mygo.call('Desktop.SetServer', link) : null

/**
 * Tells the app when a thread finishes, fails or starts waiting for you, from the thread list the socket keeps current;
 * the app shows it as a notification unless its window has the focus. A thread is told only on a change it was seen
 * before, so the list's first arrival tells nothing.
 */
export function notifyChanges(rows) {
	if (!mygo) return
	const seen = new Map()
	const said = { waiting: 'Waiting for you', done: 'Done', error: 'Failed' }
	createRoot(() =>
		createEffect(rows, (list) => {
			for (const row of list) {
				const before = seen.get(row.id)
				seen.set(row.id, row.status)
				if (before === undefined || before === row.status || !said[row.status]) continue
				if (row.status === 'waiting' || before === 'working')
					mygo.call('Desktop.Notify', row.id, row.title, said[row.status]).catch(() => {})
			}
		}),
	)
}
