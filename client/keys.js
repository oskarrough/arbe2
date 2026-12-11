/**
 * Keybindings: the actions with a key, what each is bound to in this browser, and Settings → Keybindings to
 * change them. A key without Cmd or Ctrl, like `[`, never fires while you type in a field; one with it fires anywhere.
 * Kept per browser, like the theme: a key is a keyboard's and a layout's, and a Mac and a PC want different ones.
 */
import html from '@solidjs/html'
import { createSignal, For, onCleanup, Show } from 'solid-js'
import { server } from './server.js'

const mac = /Mac|iPhone|iPad/.test(navigator.platform)

/** The actions that take a key, their defaults, and the module each needs on */
const KEYED = [
	{ name: 'new', label: 'New thread', keys: ['Mod+Shift+o'] },
	{ name: 'list', label: 'Show or hide the sidebar', keys: ['['] },
	{ name: 'side', label: 'Show or hide the side panel', keys: [']'] },
	{ name: 'search', label: 'Search messages', keys: ['/'], module: 'search' },
	{ name: 'jump', label: 'Jump to…', keys: ['Mod+k', 'Mod+o'], module: 'jump' },
]
const shown = () => KEYED.filter((one) => !one.module || server().modules.includes(one.module))

const KEY = 'arbe.keys'
const readKeys = () => {
	try {
		return JSON.parse(localStorage.getItem(KEY) ?? '{}')
	} catch {
		return {}
	}
}
/** This browser's changed bindings by action; one not in it has its default */
const [changed, setChanged] = createSignal(readKeys())
const save = (next) => {
	setChanged(next)
	try {
		if (Object.keys(next).length) localStorage.setItem(KEY, JSON.stringify(next))
		else localStorage.removeItem(KEY)
	} catch {}
}
const keysOf = (name) => changed()[name] ?? KEYED.find((one) => one.name === name).keys

/** How a key reads: ⌘K on a Mac, Ctrl+K elsewhere, `[` as itself */
const keyText = (key) => {
	const parts = key.split(/\+(?!$)/)
	const last = parts.pop()
	const base = last === ' ' ? 'Space' : last.length === 1 ? last.toUpperCase() : last
	const marks = mac
		? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' }
		: { Mod: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' }
	const mods = parts.map((part) => marks[part])
	return mac ? [...mods, base].join('') : [...mods, base].join('+')
}
/** An action's first key, as it reads, for a menu row or a tooltip */
export const keyHint = (name) => {
	const key = keysOf(name)[0]
	return key ? keyText(key) : ''
}

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'OS'])
/** A key press as a binding: a character as itself, whatever Shift, Option or AltGr it took to type; otherwise its modifiers and key */
const keyOf = (event) => {
	if (MODIFIERS.has(event.key) || event.isComposing) return null
	// Windows reports AltGr as Ctrl and Alt both: it types a character, like `[` on a Danish keyboard
	const altGr = event.ctrlKey && event.altKey && !event.metaKey
	const command = mac
		? event.metaKey || event.ctrlKey
		: altGr || event.metaKey || event.ctrlKey || event.altKey
	if (altGr && event.key.length === 1 && !event.metaKey) return event.key
	if (event.key.length === 1 && !command) return event.key
	const mods = mac
		? [event.metaKey && 'Mod', event.ctrlKey && 'Ctrl']
		: [event.ctrlKey && 'Mod', event.metaKey && 'Meta']
	mods.push(event.altKey && 'Alt', event.shiftKey && 'Shift')
	const base = event.key.length === 1 ? event.key.toLowerCase() : event.key
	return [...mods.filter(Boolean), base].join('+')
}
/** Keys a binding can't take: the field's own editing and the browser's copy, paste, undo, reload and close */
const TAKEN = new Set([
	'Enter',
	'Backspace',
	'Delete',
	...[...'acvxzyrwtqf'].map((letter) => `Mod+${letter}`),
])
const plain = (key) => !/^(Mod|Ctrl|Meta|Alt)\+/.test(key)
const typing = (target) =>
	target instanceof Element &&
	Boolean(
		target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'),
	)

const runs = new Map()
/** What an action's key does, one handler each; answers the call that takes it back */
export const onKey = (name, run) => {
	runs.set(name, run)
	return () => runs.get(name) === run && runs.delete(name)
}

export function handleKey(event) {
	if (event.defaultPrevented) return false
	const key = keyOf(event)
	if (!key) return false
	if (plain(key) && typing(event.target)) return false
	const action = KEYED.find(
		(one) => keysOf(one.name).includes(key) && runs.has(one.name) && shown().includes(one),
	)
	if (!action) return false
	// A run that doesn't apply here, like the sidebar on a phone, answers false and leaves the key alone
	if (event.repeat) return true
	return runs.get(action.name)(event) !== false
}

addEventListener('keydown', (event) => {
	if (handleKey(event)) event.preventDefault()
})

/** Settings → Keybindings: each action's keys; press its button, then the new key */
export function Keybindings() {
	const [listening, setListening] = createSignal('')
	const [clash, setClash] = createSignal(null)
	// While it listens, the next key press anywhere is the new key and reaches nothing else; a click elsewhere or Escape gives up
	let listener
	const stop = () => {
		removeEventListener('keydown', listener, true)
		removeEventListener('pointerdown', stop, true)
		setListening('')
	}
	onCleanup(stop)
	const listen = (name) => {
		stop()
		setClash(null)
		setListening(name)
		listener = (event) => {
			if (event.key === 'Tab') return stop()
			event.preventDefault()
			event.stopPropagation()
			if (event.key === 'Escape') return stop()
			const key = keyOf(event)
			if (!key || event.repeat) return
			stop()
			if (TAKEN.has(key)) return void setClash({ name, text: `${keyText(key)} can't be rebound` })
			const other = shown().find((one) => one.name !== name && keysOf(one.name).includes(key))
			if (other) return void setClash({ name, text: `${keyText(key)} is already ${other.label}` })
			const same = KEYED.find((one) => one.name === name).keys
			const { [name]: _, ...rest } = changed()
			save(same.length === 1 && same[0] === key ? rest : { ...rest, [name]: [key] })
		}
		addEventListener('keydown', listener, true)
		// After this click's own events, so the click that starts listening doesn't stop it
		setTimeout(() => addEventListener('pointerdown', stop, true))
	}
	return html`<ul class="rows keybindings">
		<${For} each=${shown}
			>${(one) => html`
				<li data-find=${() => `key-${one.name}`}>
					<div>
						<span>${() => one.label}</span>
						<${Show} when=${() => clash()?.name === one.name}>
							<small class="clash">${() => clash().text}</small>
						<//>
					</div>
					<button
						type="button"
						class="small"
						aria-label=${() => `Change the key for ${one.label}`}
						aria-pressed=${() => String(listening() === one.name)}
						onClick=${(_event) => listen(one.name)}
					>
						<${Show}
							when=${() => listening() !== one.name}
							fallback=${html`<span class="mute">Press a key…</span>`}
						>
							<${For} each=${() => keysOf(one.name)}
								>${(key) => html`<kbd>${() => keyText(key)}</kbd>`}<//
							>
						<//>
					</button>
				</li>
			`}<//
		>
		<${Show} when=${() => Object.keys(changed()).length}>
			<li>
				<div>
					<span
						>${() => {
							const count = Object.keys(changed()).length
							return `${count} shortcut${count === 1 ? '' : 's'} changed`
						}}</span
					>
				</div>
				<button
					type="button"
					class="small"
					onClick=${(_event) => {
						setClash(null)
						save({})
					}}
				>
					Reset all
				</button>
			</li>
		<//>
	</ul>`
}

/** The page's entries for Settings search */
export const keyFinds = () =>
	shown().map((one) => ({
		id: `key-${one.name}`,
		label: one.label,
		text: 'keybinding shortcut key hotkey',
	}))
