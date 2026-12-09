/**
 * Updates and what they bring: the sidebar foot's Update, which restarts straight away, and What changed, a page in
 * Settings' House.
 */
import html from '@solidjs/html'
import { createSignal, For, onSettled, Show } from 'solid-js'
import { api, restart, restarting, update } from './feed.js'
import { changes, isOwner, server } from './server.js'
import { report } from './notice.js'
import { busy, Busy } from './busy.js'
import { desktopVersion, house, houseControls, installShellUpdate, shellUpdate } from './desktop.js'
import { Icon } from './icons.js'
import { lasted } from './time.js'

/** This browser's newest version seen: a device's state, like the sidebar width, not a person's */
const SEEN_VERSION = 'arbe.seenVersion'
/** A commit that changes nothing a person would notice says so; those fold into one line per group */
const INTERNAL = /nothing changes for you/i

/** The installed release's tag, or the commit a checkout or global install runs */
const version = () => server().release ?? server().commit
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

const [seen, setSeen] = createSignal(localStorage.getItem(SEEN_VERSION))
/** Whether a restart brought a version newer than the one this browser last looked at; a checkout pulled but not
 * yet restarted isn't running its news */
const hasNews = () => {
	const v = version()
	return Boolean(v) && !server().stale && seen() !== null && seen() !== v
}
const markSeen = () => {
	const v = version()
	if (!v || seen() === v) return
	localStorage.setItem(SEEN_VERSION, v)
	setSeen(v)
}
const changesPath = () => {
	const since = !server().release && hasNews() ? seen() : null
	return `/api/changes${since ? `?since=${since}` : ''}`
}

/** 24 Nov, with the year when it isn't this one */
const dayOfCommit = (at) => {
	const date = new Date(at)
	return date.toLocaleDateString('en-GB', {
		day: 'numeric',
		month: 'short',
		...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }),
	})
}

/** Commits grouped by day, or as one group under the release's tag on an installed copy; each group's commits that
 * say nothing changes for the person fold into one count, the rest kept in order */
const groupChanges = (commits, release) => {
	const groups = []
	let open
	for (const commit of commits) {
		const label = release ?? dayOfCommit(commit.at)
		if (!open || open.label !== label) {
			open = { label, items: [], folded: 0 }
			groups.push(open)
		}
		if (INTERNAL.test(commit.subject)) open.folded++
		else open.items.push(commit)
	}
	return groups
}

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

/** What changed, a page in Settings: the newest commits or the installed release's notes, grouped by day, with a dot
 * on each one this browser hadn't seen or a waiting restart brings. Opening it marks the running version seen. */
export function WhatChanged() {
	const [commits, setCommits] = createSignal([])
	const [isNews, setIsNews] = createSignal(false)
	const groups = () => groupChanges(commits(), server().release)
	/** A commit the waiting restart brings: in the server's checkout, not yet running */
	const waiting = (commit) =>
		Boolean(restarts()) &&
		changes().some((change) => change.at === commit.at && change.subject === commit.subject)
	onSettled(() => {
		setIsNews(hasNews())
		api(changesPath()).then(({ commits }) => setCommits(commits), report)
		markSeen()
	})
	return html`<div class="version-list">
		<${Show} when=${versions}><p class="mute selectable">${versions}</p><//>
		<${Show} when=${updateShown}><p class="mute">${updateHead}</p><//>
		<ol>
			<${For} each=${groups}>
				${(group) =>
					html`<li>
						<h3>${() => group.label}</h3>
						<ul>
							<${For} each=${() => group.items}>
								${(commit) =>
									html`<li data-new=${() => isNews() || waiting(commit) || undefined}>
										<span>${() => splitSubject(commit.subject).headline}</span>
										<${Show} when=${() => splitSubject(commit.subject).detail}>
											<small>${() => splitSubject(commit.subject).detail}</small>
										<//>
									</li>`}
							<//>
							<${Show} when=${() => group.folded > 0}>
								<li>
									<small
										>Plus ${() => group.folded} internal
										change${() => (group.folded === 1 ? '' : 's')}</small
									>
								</li>
							<//>
						</ul>
					</li>`}
			<//>
		</ol>
	</div>`
}

/** House's status and controls; What changed has the installed versions and their notes. */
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
		// Only an update needs its versions: up to date, the running one is Changes' tooltip
		if (!next) return ''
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
					title=${() => runningVersion() && `Running ${shownVersion(runningVersion())}`}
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
