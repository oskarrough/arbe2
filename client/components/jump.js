/**
 * Jump: the sidebar's Search, Cmd-K or Ctrl-K (and -O), or the key it's rebound to, opens one field over everything, the model picker's frame. Empty, it lists the threads
 * you opened last, the thread in view's own menu under its name, then the actions; typed, the threads whose title has
 * every word (archived ones too), the bots, the actions, found by their name or a word they also answer to ("new task"),
 * and with search on, the messages that match. The arrows walk the rows, Enter goes, Escape closes. An action can open a
 * second step in the same list, like "Choose theme"'s three choices; Escape there goes back to the first
 * step instead of closing. On a phone it's a full-screen sheet, Settings' frame, its × in the top left corner.
 */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, flush, For, onSettled, Show } from 'solid-js'
import { api, restart } from '../feed.js'
import { colorOf } from '../hues.js'
import { archivedThreads, bots, inboxWaits, threadOf, threadRows } from '../lists.js'
import {
	besideKey,
	current,
	drawer,
	page,
	openBeside,
	openInbox,
	openInsights,
	openThread,
} from '../router.js'
import { isOwner, server } from '../server.js'
import { matches } from '../matches.js'
import { house, houseControls, joinHouse } from '../desktop.js'
import { report } from './notice.js'
import { restartUpdate, updateShown } from './version.js'
import { Dot } from './dot.js'
import { Icon } from './icons.js'
import { placePopover } from './popover.js'
import { listKeys } from '../list-keys.js'
import { markMatches, nearMatch, searchFor } from '../../modules/search/client.js'
import { showMessage } from './thread.js'
import { startNewBot, threadMenu } from './thread-list.js'
import { openTaskForm } from './schedule.js'
import {
	chooseTheme,
	floating,
	LABEL as THEME_LABEL,
	theme,
	THEMES,
	toggleFloating,
} from '../theme.js'
import { openSettings, shownSettingsSections } from './settings.js'
import { listLabel, toggleList } from './panel-toggle.js'
import { sideOf, toggleShown } from '../side.js'
import { keyHint, onKey } from '../keys.js'

const RECENT = 'arbe.recent'
const readRecent = () => {
	try {
		return JSON.parse(localStorage.getItem(RECENT) ?? '[]')
	} catch {
		return []
	}
}
/** The threads this browser opened, newest first */
const [recent, setRecent] = createSignal(readRecent())

let show
/** The sidebar's Search */
export const openJump = () => show?.()

/** How long what's typed must be before the Messages section asks the server; it shows every match the server sends */
const SEARCH_FROM = 1
/** How well a name fits what's typed: 0 it is it, 1 it starts with it, 2 a word of it does, 3 it's somewhere */
const fit = (text, name) => {
	const typed = text.toLowerCase()
	const words = name.toLowerCase()
	if (words === typed) return 0
	if (words.startsWith(typed)) return 1
	return words.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(typed)) ? 2 : 3
}
/** Who wins a tie between sections: a bot, then the open thread's actions, then the rest, then threads; there are few of the first ones, and their names are what you'd type */
const TIE = { bots: 0.5, thread: 0.375, actions: 0.25 }
/** Other words an action answers to, so you find it by what you mean as well as by its name */
const ALSO = {
	'New thread': 'start chat conversation',
	'New bot': 'create agent',
	'Scheduled tasks': 'timers cron jobs',
	'Schedule a task': 'new task timer cron remind later',
	'Choose theme': 'dark light mode appearance colors',
	'Show the side panel': 'details right column',
	'Hide the side panel': 'details right column',
	Rename: 'title name',
	'Regenerate title': 'rename name new title auto',
	Fork: 'branch copy split',
	'Copy link': 'url share address',
	'Answer only when mentioned': 'pause quiet mentions only hold',
	'Answer without mentions too': 'resume unpause everyone',
	Archive: 'hide close done delete',
	Unarchive: 'restore bring back',
	'Update and restart': 'upgrade new version',
	Restart: 'reboot server',
	'Stop the house': 'shut down server kill',
	'Start the house': 'boot server run',
	'Start the house automatically': 'server auto boot',
	'Open house log': 'server crash logs',
	Documentation: 'docs help manual guide',
	'Quit Arbe': 'exit close app',
}
/** Update and restart, the same as the sidebar foot's Update */
const updateNow = restartUpdate()
/** The words an action also answers to; a label's trailing … (Rename…) doesn't count */
const alsoOf = ({ label, also }) => also ?? ALSO[label.replace(/…$/, '')] ?? ''
/** An exact name or first alias beats a partial name ("share" should find People first). */
const fitAction = (text, action) => {
	const also = alsoOf(action)
	if (text.toLowerCase() === also.split(' ', 1)[0]) return 0.5
	return matches(text, action.label)
		? fit(text, action.label.replace(/…$/, ''))
		: 3 + fit(text, also) / 4
}
/** The actions that answer to what's typed, best first */
const fittingActions = (text, actions) =>
	actions
		.filter((action) => matches(text, `${action.label} ${alsoOf(action)}`))
		.map((action) => ({ ...action, fit: fitAction(text, action) }))
		.sort((a, b) => a.fit - b.fit)
/** Opens a thread, or with Ctrl or Cmd held, opens it beside */
const opens = (id) => (event) => (besideKey(event) ? openBeside : openThread)(id)
/** An open popover that Jump opening would close: any but a manual one, like the @ list */
const OTHER_OPEN = '[popover]:not([popover="manual"], .jump):popover-open'
const phoneWidth = matchMedia('(max-width: 700px)')
const phone = () => phoneWidth.matches
/** On a phone it's a full-screen sheet; switched before it opens, and when the width crosses while it's shut */
const [narrow, setNarrow] = createSignal(phone())
phoneWidth.addEventListener('change', () => setNarrow(phone()))
const on = (module) => server().modules.includes(module)
/** Opens one of the list foot's popovers; on a phone the list comes in first, since they sit in it */
const inList = (open) => () => {
	if (phone()) drawer('list')
	open()
}

export function Jump() {
	let input, panel, list
	const [typed, setTyped] = createSignal('')
	const search = () => typed().trim()
	const [widgets, setWidgets] = createSignal({ for: '', rows: [] })
	const [hits, setHits] = createSignal({ for: '', rows: [] })
	// Closed, it builds no rows, so it tracks none of the threads it would list
	const [open, setOpen] = createSignal(false)
	// A second step in the same list, opened by an action like "Choose theme"; null at the first step
	const [step, setStep] = createSignal(null)
	const toStep = (next) => {
		setStep(next)
		input.value = ''
		setTyped('')
	}

	createEffect(current, (id) => {
		if (!id) return
		const next = [id, ...readRecent().filter((each) => each !== id)].slice(0, 30)
		setRecent(next)
		try {
			localStorage.setItem(RECENT, JSON.stringify(next))
		} catch {}
	})

	createEffect(
		() => (on('search') ? search() : ''),
		(text) => {
			if (text.length < SEARCH_FROM) return void setHits({ for: '', rows: [] })
			searchFor(text).then(
				(rows) => search() === text && setHits({ for: text, rows }),
				() => {},
			)
		},
	)

	createEffect(
		() => (on('html') ? search() : ''),
		(text) => {
			if (!text) return void setWidgets({ for: '', rows: [] })
			const timer = setTimeout(
				() =>
					api(`/api/html?query=${encodeURIComponent(text)}`).then(
						(rows) => search() === text && setWidgets({ for: text, rows }),
						() => {},
					),
				120,
			)
			return () => clearTimeout(timer)
		},
	)

	const actions = () =>
		[
			{ label: 'New thread', run: () => openThread(null) },
			on('bots') && {
				label: 'New bot',
				run: inList(startNewBot),
			},
			on('inbox') && {
				label: 'Inbox',
				note: String(inboxWaits() || ''),
				run: openInbox,
			},
			!phone() && { label: listLabel(), note: keyHint('list'), run: toggleList },
			!phone() &&
				page().kind === 'threads' && {
					label: sideOf(current()) ? 'Hide the side panel' : 'Show the side panel',
					note: keyHint('side'),
					run: () => toggleShown(current()),
				},
			{ label: 'Settings', note: keyHint('settings'), run: inList(openSettings) },
			...shownSettingsSections()
				.filter((section) => !section.inner)
				.map(({ id, label, also }) => ({
					key: `settings ${id}`,
					label,
					also,
					note: 'Settings',
					run: inList(() => openSettings(id)),
				})),
			// With a thread open, its own section's Schedule a task does this
			on('schedule') &&
				!current() && {
					label: 'Schedule a task',
					run: () => openTaskForm(),
				},
			{
				label: 'Choose theme',
				note: THEME_LABEL[theme()],
				// Opens a second step in the same list instead of running something and closing
				stepInto: true,
				run: () => toStep('theme'),
			},
			{ label: 'Floating panels', note: floating() ? 'on' : 'off', run: toggleFloating },
			updateShown() && { label: 'Update and restart', run: updateNow },
			{ label: 'Restart', run: () => restart().catch(report) },
			isOwner() && house()?.ours && { label: 'Stop the house', run: houseControls.stop },
			house() && {
				label: 'Start the house automatically',
				note: house().startsWhenDown ? 'on' : 'off',
				run: () => houseControls.startWhenDown(!house().startsWhenDown),
			},
			house() && { label: 'Open house log', run: houseControls.openLog },
			{
				label: 'Documentation',
				run: () => window.open('https://arbe.house/docs', '_blank', 'noopener'),
			},
			joinHouse && { label: 'Join another house…', run: joinHouse },
			houseControls && { label: 'Quit Arbe', run: houseControls.quit },
			on('insights') && { label: 'Open insights', run: () => openInsights() },
			on('insights') && { label: 'Open usage', run: () => openInsights('measure=usage') },
		]
			.filter(Boolean)
			.map((action) => ({ key: `action ${action.label}`, ...action }))

	/** The thread in view's own menu, the one its right-click opens */
	const threadActions = () => {
		const id = current()
		if (!id) return null
		// An archived thread isn't in the open list, so its row comes from the archived one
		const row = threadOf(id) ?? archivedThreads.find((each) => each.id === id)
		return {
			key: 'thread',
			title: row?.title || `thread ${id}`,
			options: threadMenu(id, { open: false, jump: true })
				.filter(Boolean)
				.map((action) => ({ ...action, key: `thread action ${action.label}` })),
		}
	}

	const threadOption = (row) => ({
		key: `thread ${row.id}`,
		label: row.title || `thread ${row.id}`,
		state: row.status,
		note: row.archived ? 'archived' : '',
		run: opens(row.id),
	})

	/** Choose theme's second step: the three choices, the one that's on noted as such, filtered like any other row */
	const themeOptions = () =>
		THEMES.filter((value) => matches(search(), THEME_LABEL[value])).map((value) => ({
			key: `theme ${value}`,
			label: THEME_LABEL[value],
			note: theme() === value ? 'current' : '',
			fit: fit(search(), THEME_LABEL[value]),
			run: () => chooseTheme(value),
		}))

	/** The threads whose title has every word, bots' homes aside. Best first: the title starting with what's typed,
	 * then a word of it, then anywhere; open before archived; opened lately before the rest */
	const found = (text, homes) => {
		const seen = new Map(recent().map((id, at) => [id, at]))
		const { open, archived } = threadRows()
		return [...open, ...archived]
			.filter((row) => !homes.has(row.id) && matches(text, row.title ?? ''))
			.map((row) => {
				const fits = fit(text, row.title)
				return {
					row,
					fits,
					rank: fits * 2 + (row.archived ? 1 : 0),
					seen: seen.get(row.id) ?? Infinity,
				}
			})
			.sort((a, b) => a.rank - b.rank || a.seen - b.seen || b.row.id - a.row.id)
			.slice(0, 20)
			.map(({ row, fits }) => ({ ...threadOption(row), fit: fits }))
	}

	const sections = createMemo(() => {
		if (!open()) return []
		if (step() === 'theme') return [{ title: 'Theme', options: themeOptions() }]
		const homes = new Set(bots.map((bot) => bot.home))
		if (!search()) {
			const lately = recent()
				.filter((id) => id !== current() && !homes.has(id))
				.map(threadOf)
				.filter(Boolean)
			const opened = new Set(recent())
			const rest = threadRows().open.filter(
				(row) => row.id !== current() && !homes.has(row.id) && !opened.has(row.id),
			)
			return [
				{
					title: 'Recent',
					options: [...lately, ...rest].slice(0, 8).map(threadOption),
				},
				threadActions(),
				{ title: 'Actions', options: actions() },
			].filter(Boolean)
		}
		const text = search()
		const shown = hits().for === text ? hits().rows : []
		const best = (section) =>
			Math.min(...section.options.map((option) => option.fit ?? 4)) - (TIE[section.key] ?? 0)
		const own = threadActions()
		return [
			{ title: 'Threads', options: found(text, homes) },
			own && { ...own, options: fittingActions(text, own.options) },
			{
				key: 'bots',
				title: 'Bots',
				options: bots
					.filter((bot) => matches(text, bot.name))
					.map((bot) => ({
						key: `bot ${bot.name}`,
						label: bot.name,
						color: bot.name,
						state: threadOf(bot.home)?.status,
						note: 'bot',
						fit: fit(text, bot.name),
						run: opens(bot.home),
					}))
					.sort((a, b) => a.fit - b.fit),
			},
			{
				key: 'actions',
				title: 'Actions',
				options: fittingActions(text, actions()),
			},
			{
				title: 'Widgets',
				options:
					widgets().for === text
						? widgets()
								.rows.map(({ thread, threadTitle, name, title }) => ({
									key: `widget ${thread} ${name}`,
									label: title,
									note: `${threadTitle || 'Untitled'} · #${thread}`,
									fit: Math.min(fit(text, title), fit(text, name)),
									run: () => openThread(thread, { widget: name }),
								}))
								.sort((a, b) => a.fit - b.fit)
						: [],
			},
			{
				title: 'Messages',
				options: on('search')
					? shown.map((hit) => ({
							key: `message ${hit.message}`,
							label: markMatches(nearMatch(hit.snippet)),
							note: hit.archived ? `${hit.title}, archived` : hit.title,
							run: (event) =>
								besideKey(event) ? openBeside(hit.thread) : showMessage(hit.thread, hit.message),
						}))
					: [],
			},
		]
			.filter((section) => section?.options.length)
			.sort((a, b) => best(a) - best(b))
	})
	const close = () => panel.hidePopover()
	/** Runs a row; a thread's or bot's, with Ctrl or Cmd held, opens beside; one that opens a second step stays open */
	const go = (option, event) => {
		if (!option.stepInto) close()
		option.run(event)
	}
	const keys = listKeys({
		field: () => input,
		list: () => list,
		fresh: () => `${step()} ${typed()} ${widgets().for === search() && widgets().rows.length > 0}`,
		escape: () => (step() ? toStep(null) : close()),
	})

	onSettled(() => {
		show = () => panel.showPopover()
		const off = onKey('jump', () => {
			// Over another open popover, like the model picker, it waits: opening would close that one
			if (!panel.matches(':popover-open') && document.querySelector(OTHER_OPEN)) return
			panel.togglePopover()
		})
		return () => {
			show = undefined
			off()
		}
	})

	return html`
		<div
			class=${() => ['popover model-picker jump', { 'modal sheet': narrow() }]}
			popover
			ref=${(el) => (panel = el)}
			onToggle=${(event) => {
				if (event.newState === 'open') {
					setOpen(true)
					flush()
					placePopover(panel)
					input.focus()
					return
				}
				setOpen(false)
				toStep(null)
			}}
		>
			<div class="model-controls">
				<search>
					<button type="button" class="ghost round close" aria-label="Close" onClick=${close}>
						<${Icon} name="close" />
					</button>
					<input
						type="search"
						role="combobox"
						aria-label=${() => (step() === 'theme' ? 'Choose a theme' : 'Search threads, bots, actions and messages')}
						aria-expanded="true"
						placeholder="Search"
						enterkeyhint="go"
						autocomplete="off"
						autocapitalize="none"
						autocorrect="off"
						spellcheck="false"
						ref=${(el) => (input = el)}
						onInput=${(event) => setTyped(event.currentTarget.value)}
						onKeyDown=${keys.keydown}
					/>
				</search>
				<ul
					role="listbox"
					ref=${(el) => (list = el)}
					aria-label=${() => (step() === 'theme' ? 'Theme' : 'Threads, bots and actions')}
				>
					<${For} each=${sections} keyed=${(section) => section.key ?? section.title}>
						${(section) => html`
							<li role="presentation">
								<h3>${() => section().title}</h3>
								<div class="models" role="group" aria-label=${() => section().title}>
									<${For} each=${() => section().options} keyed=${(option) => option.key}>
										${(option) => JumpRow(option, go)}
									<//>
								</div>
							</li>
						`}
					<//>
					<${Show} when=${() => !sections().length}>
						<li class="mute">Nothing matches</li>
					<//>
				</ul>
			</div>
		</div>
	`
}

/** A row like a mention's: its dot, its name, what it is at the end; the keys highlight it, a click or Enter goes */
function JumpRow(option, go) {
	return html`
		<button
			type="button"
			role="option"
			tabindex="-1"
			class="ghost model"
			onMouseDown=${(event) => event.preventDefault()}
			onClick=${(event) => go(option(), event)}
		>
			<${Show} when=${() => option().state !== undefined}
				><${Dot} state=${() => option().state}
			/><//>
			<span style=${() => (option().color ? colorOf(option().color) : '')}
				>${() => option().label}</span
			>
			<${Show} when=${() => option().note}><small>${() => option().note}</small><//>
		</button>
	`
}
