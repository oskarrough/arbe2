/**
 * Updates and what they bring: the sidebar foot's Update, which restarts straight away, and What changed, a page in
 * Settings' House.
 */
import html from '@solidjs/html'
import { createEffect, createMemo, createSignal, For, onSettled, Show } from 'solid-js'
import { api, restart, restarting, update } from '../feed.js'
import { isOwner, server } from '../server.js'
import { report } from './notice.js'
import { busy, Busy } from '../busy.js'
import {
	desktopVersion,
	house,
	houseControls,
	installShellUpdate,
	shellUpdate,
} from '../desktop.js'
import { Icon } from './icons.js'
import { lasted } from '../time.js'

/** A commit that changes nothing a person would notice says so; those fold into one count */
const INTERNAL = /nothing changes for you/i

/** A commit's first seven characters; a release's tag is already short */
const shortCommit = (version) => (/^[\da-f]{40}$/.test(version) ? version.slice(0, 7) : version)
/** The house that's running: its release, or its starting commit rather than its checkout's HEAD after a pull. */
const runningVersion = () =>
	server().release ??
	server().install?.tag ??
	(server().install ? server().commit : server().startedCommit)
const shownVersion = (value) => value && shortCommit(value).replace(/^v(?=\d)/, '')
/** Whether the owner's restart is waiting: a server whose code changed, that has a newer release staged, or a global
 * install whose source has a newer commit */
const restarts = () =>
	(server().stale || server().staged || server().install?.newest) &&
	server().settings?.restarts &&
	isOwner()
const [checkoutCheck, setCheckoutCheck] = createSignal(null)
let checking = false
export async function checkCheckout() {
	if (checking) return
	checking = true
	setCheckoutCheck(null)
	try {
		setCheckoutCheck(await api('/api/checkout/check', {}))
	} catch {
		setCheckoutCheck({ error: "Couldn't check" })
	} finally {
		checking = false
	}
}
const canUpdateCheckout = () =>
	isOwner() && server().settings?.restarts && server().checkout && checkoutCheck()?.canUpdate
const updateLabel = () =>
	server().checkout && checkoutCheck()?.dirty && restarts() && !shellUpdate() ? 'Restart' : 'Update'
export const updateShown = () => canUpdateCheckout() || restarts() || Boolean(shellUpdate())
export const houseRestartShown = () => restarts() && !restarting() && !canUpdateCheckout()

/** Restart into the waiting update: the server's own restart, or a global install's fetch first, and the Arbe app's
 * install, which brings a house the app started up on its newest code before it swaps the app */
export function restartUpdate() {
	return busy(async () => {
		if (canUpdateCheckout()) return update()
		const restartHouse = () =>
			server().install?.newest && !server().stale && !server().staged ? update() : restart()
		if (!shellUpdate()) return restartHouse()
		// The app brings along a house it started, a release or a checkout; any other updates on its own first, and one
		// that can't doesn't hold up the app
		if (restarts() && (!house()?.ours || server().install)) await restartHouse().catch(report)
		await installShellUpdate()
	})
}
/** One status for the list, House and What changed. A staged release is already verified. */
const updateStatus = (foot = false) => {
	if (restarting() === 'stopped')
		return foot ? 'The server stopped' : 'The server stopped: start it again with arbe start.'
	if (restarting()) return foot ? '' : 'Restarting…'
	const { stale, staged, install, release, releaseChecked, checkout, commit, startedCommit } =
		server()
	const checked = checkout ? checkoutCheck() : (install?.checked ?? releaseChecked)
	// In the foot, Update says it on its own
	const waiting = (line) => (foot && updateShown() ? '' : line)
	const next =
		staged ||
		install?.newestTag ||
		install?.newest ||
		(checkout && checked?.canUpdate && checked.newest)
	if (next) return waiting(`${shownVersion(next)} is ready`)
	if (checkout && checked?.dirty)
		return foot ? "Can't update: local changes" : "Can't update: this checkout has local changes"
	if (stale)
		return waiting(
			commit && commit !== startedCommit
				? `${shownVersion(commit)} is ready`
				: 'Restart to use local changes',
		)
	if (shellUpdate()) return waiting(`App ${shownVersion(shellUpdate())} is ready`)
	if (!checkout && !install && !release) return ''
	if (!checked) return foot ? '' : 'Checking for updates…'
	if (checked.error) {
		if (foot) return "Can't check for updates"
		const fix = checkout
			? 'check access to origin/main'
			: install
				? 'check access to GitHub'
				: checked.error
		return `Can't check for updates: ${fix}`
	}
	if (checkout && !checked.onMain)
		return foot ? "Can't update: not on main" : "Can't update: switch this checkout to main"
	if (checkout && checked.ahead && checked.behind)
		return foot ? "Can't update: diverged" : "Can't update: this checkout has diverged from main"
	if (foot) return ''
	if (checkout && checked.ahead) return 'Ahead of main'
	const age = lasted(checked.at).replace(/m$/, ' min')
	return `Up to date · checked ${age ? `${age} ago` : 'just now'}`
}

/** Where a subject's headline ends and the quieter line under it starts: a colon or semicolon, or a comma before "and"
 * or "but" opening a clause of its own ("…, and Restart sits in What changed"), the joining word dropped */
const SPLIT = /[:;] |, (?:and|but) (?=[A-Z]|(?:a|an|the|its|each|every|your|any|one|so) )/

/** A subject as a headline and the quieter line under it, or all headline when it reads as one thought */
const splitSubject = (subject) => {
	const at = SPLIT.exec(subject)
	if (!at) return { headline: subject, detail: '' }
	const detail = subject.slice(at.index + at[0].length)
	return {
		headline: subject.slice(0, at.index),
		detail: detail[0].toUpperCase() + detail.slice(1),
	}
}

export function FootUpdate() {
	createEffect(
		() => server().checkout,
		(checkout) => {
			if (checkout) void checkCheckout()
		},
	)
	// While it restarts the line keeps what it said, so the foot and its button don't move up a line
	const status = createMemo((last) =>
		restarting() && restarting() !== 'stopped' ? last : updateStatus(true),
	)
	return html`<${Show} when=${status}
			><small class="mute update-status" title=${() => updateStatus()}>${status}</small><//
		>
		<${Show} when=${updateShown}><${UpdateButton} /><//>`
}

function UpdateButton() {
	const update = restartUpdate()
	const going = () => update.state() === 'busy' || Boolean(restarting())
	return html`<button
		type="button"
		class="primary small update"
		data-fuzz-skip
		title=${() => updateStatus()}
		disabled=${going}
		onClick=${(_e) => update()}
	>
		<span aria-hidden=${going}>${updateLabel}</span>
		<span aria-hidden=${() => !going()}>Restarting…</span>
	</button>`
}

const versions = () =>
	[
		runningVersion() && shownVersion(runningVersion()),
		desktopVersion() && `App ${desktopVersion()}`,
	]
		.filter(Boolean)
		.join(' · ')

/** The same change: subjects and times are all a change has to go by */
const sameChange = (one) => (other) => one.at === other.at && one.subject === other.subject

/** Changes as their changelog lines, the internal ones folded into one count */
function ChangeList(props) {
	const shown = () => props.changes.filter((change) => !INTERNAL.test(change.subject))
	const folded = () => props.changes.length - shown().length
	return html`<ul>
		<${For} each=${shown}>
			${(change) =>
				html`<li>
					<span>${() => splitSubject(change.subject).headline}</span>
					<${Show} when=${() => splitSubject(change.subject).detail}>
						<small>${() => splitSubject(change.subject).detail}</small>
					<//>
				</li>`}
		<//>
		<${Show} when=${() => folded() > 0}>
			<li>
				<small
					>${() => (shown().length ? 'Plus ' : '')}${folded} internal
					change${() => (folded() === 1 ? '' : 's')}</small
				>
			</li>
		<//>
	</ul>`
}

/**
 * What changed, a page in Settings: whether this house is up to date and, if not, what an update brings, with Update
 * beside it; what it already runs is folded under Earlier changes while an update waits. A checkout goes by Settings'
 * fresh check of main.
 */
export function WhatChanged() {
	const [coming, setComing] = createSignal(null)
	const [had, setHad] = createSignal([])
	const updateNow = restartUpdate()
	const going = () => Boolean(restarting()) || updateNow.state() === 'busy'
	// A checkout's coming changes reach up to main as its check fetched it, so they wait for the check
	createEffect(
		() => {
			const { checkout, staged, install, commit, stale } = server()
			return (
				(!checkout || checkoutCheck()) &&
				[staged, install?.newest, commit, stale, checkoutCheck()?.at].join(' ')
			)
		},
		(ready) => {
			if (ready) api('/api/changes/coming').then(({ commits }) => setComing(commits), report)
		},
	)
	onSettled(() => {
		api('/api/changes').then(({ commits }) => setHad(commits), report)
	})
	const earlier = () =>
		coming() === null ? [] : had().filter((change) => !coming().some(sameChange(change)))
	return html`<div class="version-list">
		<header>
			<p role="status">${() => updateStatus()}</p>
			<${Show} when=${() => updateShown() && !restarting()}>
				<button
					type="button"
					class="primary small"
					data-fuzz-skip
					disabled=${going}
					onClick=${(_e) => updateNow()}
				>
					<${Busy} state=${updateNow.state}>${updateLabel}<//>
				</button>
			<//>
			<${Show} when=${() => coming()?.length && !updateShown() && !restarting()}
				><small class="mute">Waiting for the owner to update</small><//
			>
		</header>
		<${Show} when=${() => coming()?.length}><${ChangeList} changes=${coming} /><//>
		<${Show} when=${() => earlier().length}>
			<details open=${() => !coming()?.length}>
				<summary>Earlier changes</summary>
				<${ChangeList} changes=${earlier} />
			</details>
		<//>
	</div>`
}

/** House's status and controls, and the versions it and the Arbe app run. */
export function HouseVersion(props) {
	const updateNow = restartUpdate()
	return html`<div data-find="version">
		<div class="house-version">
			<div>
				<span class="version-number selectable" role="status"
					>${() => [versions(), updateStatus()].filter(Boolean).join(' · ')}</span
				>
				<${Show} when=${() => updateShown() && !restarting()}>
					<button
						type="button"
						class="primary small"
						data-find=${() => (houseRestartShown() ? 'restart' : undefined)}
						data-fuzz-skip
						disabled=${() => updateNow.state() === 'busy'}
						onClick=${(_e) => updateNow()}
					>
						<${Busy} state=${updateNow.state}>${updateLabel}<//>
					</button>
				<//>
				<button
					type="button"
					data-find="changes"
					class="ghost small"
					onClick=${(_e) => props.onChanges()}
				>
					Changes <${Icon} name="next" />
				</button>
			</div>
		</div>
	</div>`
}

/** The Arbe app's tray offers Update and restart while one waits, and runs this page's own */
export const updateFromDesktop = () => houseControls?.updates(updateShown, restartUpdate())
