/** Settings' Sharing: the house as others reach it, then everyone in it, each with the link that brings a device in as
 * them. The owner invites, copies anyone's link and removes people; a guest sees the house and their own link. */
import { copyText } from './copy-text.js'
import html from '@solidjs/html'
import { createSignal, For, Show } from 'solid-js'
import { api, me, runners, server, write } from './server.js'
import { Sure } from './sure.js'
import { busy, Busy } from './busy.js'
import { report } from './notice.js'
import { tidyName } from './runner.js'
import { unmarked } from './agent.js'
import { Popover } from './popover.js'
import { renderSVG } from 'uqr'

export const [invited, setInvited] = createSignal(
	/** @type {{name: string, at: string, link: string | null, message: string | null}[]} */ ([]),
)
/** Where someone on another machine reaches the house, null when nobody can, the port Serve should point at, and what
 * keeps Serve from giving an address: 'tailscale', 'magicdns', 'https', 'operator', 'serve', or 'service' when only a
 * Tailscale Service, which other tailnets can't reach, serves the house */
const [reach, setReach] = createSignal({ address: '', serve: '', fix: null })
/** The Tailscale share link the house keeps for every invite's message, and this machine's page in Tailscale's admin;
 * null for a house with an address of its own, which nobody reaches by sharing this machine */
const [share, setShare] = createSignal('')
const [machine, setMachine] = createSignal('https://login.tailscale.com/admin/machines')
/** Who holds an invite and where the house is reached, asked again each time Settings opens; the owner's to ask */
export const loadInvites = () =>
	api('/api/invites')
		.then((got) => {
			setInvited(got.invites)
			setReach({ address: got.address, serve: got.serve, fix: got.fix })
			setShare(got.share)
			setMachine(got.machine)
		})
		.catch(report)
/** The last invite made here, {name, link}, whose message is ready to copy */
const [shown, setShown] = createSignal(null)
/** The asker's own link, shown until Settings closes */
const [deviceLink, setDeviceLink] = createSignal('')
export const forgetLink = () => {
	setShown(null)
	setDeviceLink('')
}

const owns = () => me() === server().settings?.owner
/** The address the house is shared at: Serve's for the owner, or the one a guest came by */
export const houseAddress = () => (owns() ? reach().address : location.origin)
const serveCommand = () => reach().serve

/** Why nobody else, or nobody on another tailnet, can reach the house, and the one step that fixes it */
function Unreachable() {
	const admin = html`<a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noopener"
		>Tailscale’s DNS settings</a
	>`
	return html`<li data-find="reach">
		<div>
			<span
				>${() => (reach().fix === 'service' ? 'Other tailnets can’t reach this house' : 'Guests can’t reach this house yet')}</span
			>
			<small>
				${() =>
					({
						service: html`Run <code>${serveCommand}</code> to share this machine instead of the
							Tailscale Service.`,
						tailscale: html`Tailscale isn’t running here: run <code>tailscale up</code>, then
							<code>${serveCommand}</code>.`,
						magicdns: html`MagicDNS is off for your tailnet: turn it on, with HTTPS, in ${admin},
							then run <code>${serveCommand}</code>.`,
						https: html`HTTPS is off for your tailnet: turn it on in ${admin}, then run
							<code>${serveCommand}</code>.`,
						operator: html`Tailscale lets only root and its operator change Serve: run
							<code>sudo tailscale set --operator=$USER</code> once, then
							<code>${serveCommand}</code>.`,
					})[reach().fix] ?? html`Run <code>${serveCommand}</code> here.`}</small
			>
		</div>
	</li>`
}

/** A link as a QR code to scan with a phone, drawn only once its button is pressed, since the link is a key */
function QR(props) {
	let code
	return html`<${Popover}
		class="qr"
		end=${true}
		button=${html`<button type="button" class="small">QR</button>`}
		onToggle=${(event) => {
			code.innerHTML =
				event.newState === 'open' ? renderSVG(props.link, { border: 2, pixelSize: 4 }) : ''
		}}
	>
		<div ref=${(el) => (code = el)} role="img" aria-label="QR code of the link"></div>
	<//>`
}

/** A link shown with its copy in the corner, and its QR code when `qr` is the link to draw */
function Link(props) {
	const [copied, setCopied] = createSignal(false)
	const copy = () =>
		copyText(props.link)
			.then(() => setCopied(true))
			.catch(report)
	return html`<div class="command">
		<pre>${() => props.link}</pre>
		<span class="actions">
			<button type="button" class="small" onClick=${(_event) => copy()}>
				${() => (copied() ? 'Copied' : (props.label ?? 'Copy'))}
			</button>
			<${Show} when=${() => props.qr}><${QR} link=${() => props.qr} /><//>
		</span>
	</div>`
}

/** Copies a link, saying so on the button for a moment; `get` makes it when there's none to copy yet */
function CopyLink(props) {
	const [copied, setCopied] = createSignal(false)
	const copy = busy(async () => {
		await copyText(await props.get())
		setCopied(true)
		setTimeout(() => setCopied(false), 2000)
	})
	return html`<button
		type="button"
		class="small"
		disabled=${() => copy.state() === 'busy'}
		onClick=${(_event) => copy()}
	>
		<${Busy} state=${copy.state}>${() => (copied() ? 'Copied' : props.label)}<//>
	</button>`
}

/** The asker's own link, which brings another device of theirs in as them; once shown, it takes the button's place */
function OwnLink() {
	const ownLink = busy(async () => setDeviceLink((await api('/api/link', {})).link))
	return html`<${Show}
		when=${deviceLink}
		fallback=${html`<button
			type="button"
			class="small"
			disabled=${() =>
				ownLink.state() === 'busy' || (!houseAddress() && !(owns() && reach().fix === 'service'))}
			onClick=${(_event) => ownLink()}
		>
			<${Busy} state=${ownLink.state}>Open on another device<//>
		</button>`}
	>
		<p class="mute">This link opens the house as you. Keep it on your own devices.</p>
		<${Link} link=${deviceLink} qr=${deviceLink} />
	<//>`
}

export function Sharing() {
	const [name, setName] = createSignal('')
	const [error, setError] = createSignal('')
	const add = busy(
		async () => {
			setError('')
			const { name: who, link } = await write('/api/invites', { name: name().trim() })
			setShown({ name: who, link })
			setName('')
			await loadInvites()
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const keepShare = busy(
		async (given) => {
			setError('')
			if (given.trim() === share()) return
			setShare((await write('/api/share', { share: given })).share)
			await loadInvites()
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const unreachable = () => reach().address === null
	/** The message for the last invite made here, as the house words it with the share link it keeps */
	const message = () => invited().find((person) => person.name === shown()?.name)?.message ?? ''
	const removeOthers = busy(async () => {
		for (const person of invited())
			await write(`/api/invites/${encodeURIComponent(person.name)}`, undefined, 'DELETE')
		setShown(null)
		await loadInvites()
	})
	return html`
		<ul class="rows">
			<li data-find="person-owner">
				<div>
					<span>${() => server().settings?.owner}</span>
					<small>${() => (owns() ? 'Owner · you' : 'Owner')}</small>
				</div>
				<${Show} when=${owns}><${OwnLink} /><//>
			</li>
			<${Show} when=${() => !owns()}>
				<li data-find="person-me">
					<div>
						<span>${() => unmarked(me())}</span>
						<small>You, invited by ${() => server().settings?.owner}</small>
					</div>
					<${OwnLink} />
				</li>
			<//>
			<${Show} when=${owns}>
				<${For} each=${invited}>${(person) => html`<${Person} person=${() => person} />`}<//>
				<li class="connect-runner" data-find="invite">
					<div>
						<span>Invite someone</span>
						<small
							>Guests can use every runner here. Their agents run on yours as you. Send each link
							only to its guest.</small
						>
					</div>
					<form
						onSubmit=${(event) => {
							event.preventDefault()
							add()
						}}
					>
						<input
							aria-label="Who to invite"
							placeholder="Name"
							spellcheck="false"
							autocomplete="off"
							required
							value=${() => name()}
							onInput=${(event) => setName(tidyName(event.currentTarget))}
						/>
						<button
							type="submit"
							disabled=${() => add.state() === 'busy'}
							aria-busy=${() => add.state() === 'busy'}
						>
							<${Busy} state=${add.state}>Invite<//>
						</button>
					</form>
					<${Show} when=${() => error()}><p class="bad">${() => error()}</p><//>
				</li>
				<${Show} when=${unreachable}><${Unreachable} /><//>
				<${Show} when=${machine}>
					<li class="connect-runner" data-find="share" aria-disabled=${() => String(unreachable())}>
						<div>
							<span>Tailscale share link</span
							><small>Lets people on other tailnets reach this machine.</small>
						</div>
						<form
							onSubmit=${(event) => {
								event.preventDefault()
								keepShare(event.currentTarget.elements.share.value)
							}}
						>
							<input
								name="share"
								aria-label="Tailscale share link"
								placeholder="Paste share link"
								spellcheck="false"
								autocomplete="off"
								disabled=${unreachable}
								value=${() => share()}
								onChange=${(event) => keepShare(event.currentTarget.value)}
							/>
							<button
								type="button"
								class="small"
								title="This machine in Tailscale: Share, then Copy share link, with Reusable on"
								disabled=${unreachable}
								onClick=${(_event) => window.open(machine(), '_blank', 'noopener')}
							>
								Open Tailscale
							</button>
						</form>
					</li>
				<//>
				<${Show} when=${() => !unreachable() && message()}>
					<li data-find="message">
						<div><span>Send to ${() => shown().name}</span></div>
						<${Link} link=${message} label="Copy message" qr=${() => shown().link} />
					</li>
				<//>
				<${Show} when=${() => invited().length}>
					<li data-find="remove-others">
						<div>
							<span>Guest access</span>
							<small
								>Removing all guests revokes their links. They lose access on their next
								request.</small
							>
						</div>
						<${Sure}
							class="small"
							ask="Remove all?"
							disabled=${() => removeOthers.state() === 'busy'}
							onConfirm=${(_event) => removeOthers()}
							><${Busy} state=${removeOthers.state}>Remove others<//><//
						>
					</li>
				<//>
			<//>
		</ul>
	`
}

function Person(props) {
	const theirs = () =>
		runners.filter((runner) => runner.by === `~${props.person.name}`).map((runner) => runner.name)
	const remove = busy(async () => {
		await write(`/api/invites/${encodeURIComponent(props.person.name)}`, undefined, 'DELETE')
		if (shown()?.name === props.person.name) setShown(null)
		await loadInvites()
	})
	/** An invite from before links could be shown again gets a new one, which closes the old */
	const link = async () => {
		if (props.person.link) return props.person.link
		const { link: made } = await write('/api/invites', { name: props.person.name })
		await loadInvites()
		return made
	}
	return html`
		<li data-find=${() => `person-${props.person.name}`}>
			<div>
				<span>${() => props.person.name}</span>
				<small
					>${() =>
						theirs().length
							? `Added ${theirs().join(', ')}`
							: `Invited ${new Date(props.person.at).toLocaleDateString()}`}</small
				>
			</div>
			<${Sure}
				class="small"
				ask="Remove?"
				why="Their link stops working and their runners go offline."
				disabled=${() => remove.state() === 'busy'}
				onConfirm=${(_event) => remove()}
				><${Busy} state=${remove.state}>Remove<//><//
			>
			<${CopyLink}
				label=${() => (props.person.link ? 'Copy link' : 'New link')}
				get=${(_e) => link()}
			/>
			<${Show} when=${() => !props.person.link}
				><small>Getting a new link revokes the old one.</small><//
			>
		</li>
	`
}
