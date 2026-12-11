/**
 * Updates and what they bring: the sidebar foot's Update, which restarts straight away, and What changed, a page in
 * Settings' House.
 */
import html from '@solidjs/html'
import { createEffect, createSignal, For, onSettled, Show } from 'solid-js'
import { api, restart, restarting, update } from '../feed.js'
import { changes, isOwner, server } from '../server.js'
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
export const updateShown = () => restarts() || Boolean(shellUpdate())
const updateButtonShown = (canUpdateCheckout) =>
	updateShown() && !restarting() && !canUpdateCheckout
export const houseRestartShown = (checkout) => restarts() && updateButtonShown(checkout?.canUpdate)

/** Restart into the waiting update: the server's own restart, or a global install's fetch first, and the Arbe app's
 * install, which brings a house the app started up on its newest code before it swaps the app */
export function restartUpdate() {
	return busy(async () => {
		const restartHouse = () =>
			server().install?.newest && !server().stale && !server().staged ? update() : restart()
		if (!shellUpdate()) return restartHouse()
		// The app brings along a house it started, a release or a checkout; any other updates on its own first, and one
		// that can't doesn't hold up the app
		if (restarts() && (!house()?.ours || server().install)) await restartHouse().catch(report)
		await installShellUpdate()
	})
}
/** What a waiting update brings: the Arbe app's newer app, then how many commits since the server started, the staged
 * release, or a global install's newer commit */
const updateHead = () =>
	[shellUpdate() && `The Arbe app ${shellUpdate()} is out`, restarts() && houseHead()]
		.filter(Boolean)
		.join('; ')
const houseHead = () => {
	if (server().staged) return `arbe ${shortCommit(server().staged)} is ready`
	if (server().install?.newest && !server().stale)
		return `arbe ${shortCommit(server().install.newest)} is out`
	const count = changes().length
	if (!count) return 'arbe changed since it started'
	return `${count} change${count === 1 ? '' : 's'} since you restarted`
}

/** 3m ago, or just now */
const sinceThen = (at) => (lasted(at) ? `${lasted(at)} ago` : 'just now')

/** Where an installed house stands against a newer arbe. A release leaves update checks to the app. */
const standing = (checked) => {
	const { stale, staged, install, release } = server()
	if (stale || staged || install?.newest) return 'Waiting for the owner to update'
	if (install) {
		if (!checked) return "Hasn't checked for updates yet"
		if (checked.error) return `Couldn't check for updates: ${checked.error}`
		return 'Up to date'
	}
	if (release) return 'No update waiting'
	return 'Local checkout'
}

const checkoutStanding = (checked) => {
	if (!checked) return 'Checking for updates…'
	if (checked.error) return "Couldn't check"
	const { ahead, behind } = checked
	if (behind) return `${behind} commit${behind === 1 ? '' : 's'} behind main`
	return ahead ? 'Ahead of main' : 'Up to date'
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

/**
 * The sidebar foot's Update while the owner's restart is waiting: one click restarts, and the page comes back by itself
 * on the thread it showed. The sidebar widens to fit it while it shows.
 */
export function FootUpdate() {
	return html`<${Show} when=${updateShown}><${UpdateButton} /><//>`
}

function UpdateButton() {
	const update = restartUpdate()
	const going = () => update.state() === 'busy' || Boolean(restarting())
	return html`<button
		type="button"
		class="primary small update"
		data-fuzz-skip
		title=${updateHead}
		disabled=${going}
		onClick=${(_e) => update()}
	>
		<span aria-hidden=${going}>Update</span>
		<span aria-hidden=${() => !going()}>Restarting…</span>
	</button>`
}

const versions = () =>
	[
		runningVersion() && `House ${shownVersion(runningVersion())}`,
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
 * fresh check of main, passed in as `checkout`.
 */
export function WhatChanged(props) {
	const [coming, setComing] = createSignal(null)
	const [had, setHad] = createSignal([])
	const updateNow = restartUpdate()
	const updateCheckout = busy(() => update())
	const canUpdateCheckout = () => isOwner() && Boolean(props.checkout?.canUpdate)
	const press = () => (canUpdateCheckout() ? updateCheckout : updateNow)
	const canUpdate = () => canUpdateCheckout() || updateShown()
	const going = () => Boolean(restarting()) || press().state() === 'busy'
	// A checkout's coming changes reach up to main as its check fetched it, so they wait for the check
	createEffect(
		() => {
			const { checkout, staged, install, commit, stale } = server()
			return (
				(!checkout || props.checkout) &&
				[staged, install?.newest, commit, stale, props.checkout?.at].join(' ')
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
	const count = () => (coming() ?? []).filter((change) => !INTERNAL.test(change.subject)).length
	/** Main's commits an Update here can't bring: the checkout needs a pull by hand first */
	const pullFirst = () => (!props.checkout?.canUpdate && props.checkout?.behind) || 0
	const needs = () => (pullFirst() === 1 ? 'needs' : 'need')
	const standing = () => {
		if (restarting() === 'stopped') return 'The server stopped: start it again with arbe start.'
		if (restarting()) return 'Restarting…'
		const { checkout, install, release } = server()
		const all = coming()?.length ?? 0
		if (checkout && !props.checkout) return 'Checking for updates…'
		if (count()) return `${count()} change${count() === 1 ? '' : 's'} since yours`
		if (all) return `${all} internal change${all === 1 ? '' : 's'} since yours`
		if (shellUpdate() && !restarts()) return 'A new Arbe app is ready'
		if (canUpdate()) return 'An update is waiting'
		if (coming() === null) return ''
		if (props.checkout?.error || install?.checked?.error) return "Couldn't check"
		if (install && !install.checked) return "Hasn't checked for updates yet"
		if (pullFirst())
			return `${pullFirst()} change${pullFirst() === 1 ? '' : 's'} on main ${needs()} a pull first`
		return release ? 'No update waiting' : "You're up to date"
	}
	const aside = () => {
		if (pullFirst() && coming()?.length)
			return `${pullFirst()} more on main ${needs()} a pull first`
		if (coming()?.length && !canUpdate() && !restarting()) return 'Waiting for the owner to update'
		return ''
	}
	return html`<div class="version-list">
		<header>
			<p role="status">${standing}</p>
			<${Show} when=${() => canUpdate() && !restarting()}>
				<button
					type="button"
					class="primary small"
					data-fuzz-skip
					disabled=${going}
					onClick=${(_e) => press()()}
				>
					<${Busy} state=${() => press().state()}>Update<//>
				</button>
			<//>
			<${Show} when=${aside}><small class="mute">${aside}</small><//>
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
	const updateCheckout = busy(() => update())
	const working = () =>
		Boolean(restarting()) || [updateNow, updateCheckout].some((press) => press.state() === 'busy')
	const canUpdateCheckout = () => isOwner() && props.checkout?.canUpdate
	// Pages hear of a look only when its outcome changes, so the time comes from asking
	const [asked, setAsked] = createSignal(null)
	onSettled(() => {
		if (server().install)
			api('/api/server').then((info) => setAsked(info.install?.checked ?? null), report)
	})
	const checked = () => {
		const heard = server().install?.checked
		return (asked()?.at ?? 0) > (heard?.at ?? 0) ? asked() : heard
	}
	const checkedAt = () => (server().checkout ? props.checkout : checked())?.at
	const houseUpdate = () => {
		const { stale, staged, install, startedCommit, commit } = server()
		if (staged) return staged
		if (!stale) return install?.newest
		return startedCommit && commit && startedCommit !== commit ? commit : 'local changes'
	}
	const versionLine = () => {
		const app = shellUpdate() && !restarts()
		const name = app ? 'App' : 'House'
		const current = shownVersion(app ? desktopVersion() : runningVersion())
		const next = shownVersion(app ? shellUpdate() : houseUpdate())
		// Up to date, the line names what runs; What changed has no version numbers
		if (!next) return versions()
		return current ? `${app ? 'App ' : ''}${current} → ${next}` : `${name} update: ${next}`
	}
	const checkedTitle = () => (checkedAt() ? `Checked ${sinceThen(checkedAt())}` : undefined)
	return html`<div data-find="version">
		<div class="house-version">
			<div>
				<${Show} when=${versionLine}
					><span class="version-number selectable">${versionLine}</span><//
				>
				<${Show} when=${() => server().checkout && !restarting()}>
					<span role="status" title=${checkedTitle}>${() => checkoutStanding(props.checkout)}</span>
				<//>
				<${Show}
					when=${() => updateButtonShown(canUpdateCheckout())}
					fallback=${html`<${Show} when=${() => !server().checkout || restarting()}><span role="status" title=${checkedTitle}>${() => (restarting() === 'stopped' ? 'The server stopped: start it again with arbe start.' : restarting() ? 'Restarting…' : standing(checked()))}</span><//>`}
				>
					<button
						type="button"
						class="primary small"
						data-find=${() => (restarts() ? 'restart' : undefined)}
						data-fuzz-skip
						disabled=${working}
						onClick=${(_e) => updateNow()}
					>
						<${Busy} state=${updateNow.state}
							>${() => (restarts() ? 'Restart to update' : 'Update app')}<//
						>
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
		<${Show} when=${() => server().checkout && !restarting() && props.checkout?.behind > 0}>
			<footer class="checkout-update">
				<${Show} when=${canUpdateCheckout}>
					<button
						type="button"
						class="primary small"
						data-fuzz-skip
						disabled=${working}
						onClick=${(_e) => updateCheckout()}
					>
						<${Busy} state=${updateCheckout.state}>Update<//>
					</button>
				<//>
				<${Show}
					when=${() => server().checkout === 'git' && isOwner() && props.checkout?.behind > 0 && !canUpdateCheckout()}
				>
					<small class="mute selectable"
						>On main, run <code>git pull --ff-only origin main</code>, then restart.</small
					>
				<//>
			</footer>
		<//>
	</div>`
}

/** The Arbe app's tray offers Update and restart while one waits, and runs this page's own */
export const updateFromDesktop = () => houseControls?.updates(updateShown, restartUpdate())
