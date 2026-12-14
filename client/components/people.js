import { copyText } from '../copy-text.js'
import html from '@solidjs/html'
import { createMemo, createRoot, createSignal, For, Show } from 'solid-js'
import { api, write } from '../feed.js'
import { runners } from '../lists.js'
import { isOwner, me, server } from '../server.js'
import { Sure } from './sure.js'
import { busy, Busy } from '../busy.js'
import { report } from './notice.js'
import { tidyName } from './runner.js'
import { unmarked } from '../agent.js'
import { Popover } from './popover.js'
import { renderSVG } from 'uqr'

const [invites, setInvites] = createSignal(
	/** @type {{name: string, at: string, link: string | null, message: string | null}[]} */ ([]),
)
export const otherInvites = createRoot(() =>
	createMemo(() => invites().filter((invite) => `~${invite.name}` !== me())),
)
const [reach, setReach] = createSignal({ address: '', serve: '', fix: null })
const [share, setShare] = createSignal('')
const [machine, setMachine] = createSignal('https://login.tailscale.com/admin/machines')
export const loadInvites = () =>
	api('/api/invites')
		.then(({ invites, address, serve, fix, share, machine }) => {
			setInvites(invites)
			setReach({ address, serve, fix })
			setShare(share)
			setMachine(machine)
		})
		.catch(report)

const [newInvite, setNewInvite] = createSignal(null)
const [deviceLink, setDeviceLink] = createSignal('')
export const forgetLinks = () => {
	setNewInvite(null)
	setDeviceLink('')
}
export const houseAddress = () => reach().address
const unreachable = () => houseAddress() === null
const removeInvite = (name) =>
	write(`/api/invites/${encodeURIComponent(name)}`, undefined, 'DELETE')

function Unreachable() {
	const admin = html`<a href="https://login.tailscale.com/admin/dns" target="_blank" rel="noopener"
		>Tailscale’s DNS settings</a
	>`
	const reachHint = () => {
		const serve = html`<code>${reach().serve}</code>`
		switch (reach().fix) {
			case 'service':
				return html`Run ${serve} to share this machine instead of the Tailscale Service.`
			case 'tailscale':
				return html`Tailscale isn’t running here: run <code>tailscale up</code>, then ${serve}.`
			case 'magicdns':
				return html`MagicDNS is off for your tailnet: turn it on, with HTTPS, in ${admin}, then run
				${serve}.`
			case 'https':
				return html`HTTPS is off for your tailnet: turn it on in ${admin}, then run ${serve}.`
			case 'operator':
				return html`Tailscale lets only root and its operator change Serve: run
					<code>sudo tailscale set --operator=$USER</code> once, then ${serve}.`
			default:
				return html`Run ${serve} here.`
		}
	}
	return html`<li data-find="reach">
		<div>
			<span
				>${() => (reach().fix === 'service' ? 'Other tailnets can’t reach this house' : 'Guests can’t reach this house yet')}</span
			>
			<small>${reachHint}</small>
		</div>
	</li>`
}

/** Draw the QR only while it is open: it carries a key. */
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

function CopyWithQR(props) {
	const [copied, setCopied] = createSignal(false)
	const copy = () =>
		copyText(props.text)
			.then(() => setCopied(true))
			.catch(report)
	return html`<div class="command">
		<pre>${() => props.text}</pre>
		<span class="actions">
			<button type="button" class="small" onClick=${(_event) => copy()}>
				${() => (copied() ? 'Copied' : (props.label ?? 'Copy'))}
			</button>
			<${Show} when=${() => props.qr}><${QR} link=${() => props.qr} /><//>
		</span>
	</div>`
}

function CopyInviteLink(props) {
	const [copied, setCopied] = createSignal(false)
	const copy = busy(
		async () => {
			await copyText(props.link)
			setCopied(true)
			setTimeout(() => setCopied(false), 2000)
		},
		{ instant: true },
	)
	return html`<button
		type="button"
		class="small"
		disabled=${() => copy.state() === 'busy'}
		onClick=${(_event) => copy()}
	>
		<${Busy} state=${copy.state}>${() => (copied() ? 'Copied' : 'Copy link')}<//>
	</button>`
}

function DeviceLink() {
	const ownLink = busy(async () => setDeviceLink((await api('/api/link', {})).link))
	return html`<${Show}
		when=${deviceLink}
		fallback=${html`<button
			type="button"
			class="small"
			disabled=${() => ownLink.state() === 'busy' || (!houseAddress() && reach().fix !== 'service')}
			onClick=${(_event) => ownLink()}
		>
			<${Busy} state=${ownLink.state}>Open on another device<//>
		</button>`}
	>
		<p class="mute">This link opens the house as you. Keep it on your own devices.</p>
		<${CopyWithQR} text=${deviceLink} qr=${deviceLink} />
	<//>`
}

export function Sharing() {
	const [name, setName] = createSignal('')
	const [error, setError] = createSignal('')
	const invite = busy(
		async () => {
			setError('')
			const { name: who, link } = await write('/api/invites', { name: name().trim() })
			setNewInvite({ name: who, link })
			setName('')
			await loadInvites()
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const saveShare = busy(
		async (given) => {
			setError('')
			if (given.trim() === share()) return
			setShare((await write('/api/share', { share: given })).share)
			await loadInvites()
		},
		{ onError: (failure) => setError(failure.message) },
	)
	const message = () => invites().find((invite) => invite.name === newInvite()?.name)?.message ?? ''
	const removeOthers = busy(async () => {
		for (const invite of otherInvites()) await removeInvite(invite.name)
		setNewInvite(null)
		await loadInvites()
	})
	return html`
		<ul class="rows">
			<li data-find="person-owner">
				<div>
					<span>${() => server().settings?.owner}</span>
					<small>${() => (isOwner() ? 'Owner · you' : 'Owner')}</small>
				</div>
				<${Show} when=${isOwner}><${DeviceLink} /><//>
			</li>
			<${Show} when=${() => !isOwner()}>
				<li data-find="person-me">
					<div>
						<span>${() => unmarked(me())}</span>
						<small>You, invited by ${() => server().settings?.owner}</small>
					</div>
					<${DeviceLink} />
				</li>
			<//>
			<${For} each=${otherInvites}>${(invite) => html`<${GuestRow} invite=${() => invite} />`}<//>
			<li class="connect-runner" data-find="invite">
				<div>
					<span>Invite someone</span>
					<small
						>Guests can use every runner here. Their agents run on yours as you. Send each link only
						to its guest.</small
					>
				</div>
				<form
					onSubmit=${(event) => {
						event.preventDefault()
						invite()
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
						class="small"
						disabled=${() => invite.state() === 'busy'}
						aria-busy=${() => invite.state() === 'busy'}
					>
						<${Busy} state=${invite.state}>Invite<//>
					</button>
				</form>
				<${Show} when=${() => error()}><p class="bad">${() => error()}</p><//>
			</li>
			<${Show} when=${unreachable}><${Unreachable} /><//>
			<${Show} when=${machine}>
				<li class="connect-runner" data-find="share" aria-disabled=${() => String(unreachable())}>
					<div>
						<span>Guests without your Tailscale</span
						><small
							>Your house only opens on your tailnet. Press Get the link, then in Tailscale: Share,
							turn on Reusable, Copy share link, and paste it here. Every invite then starts with
							it.</small
						>
					</div>
					<form
						onSubmit=${(event) => {
							event.preventDefault()
							saveShare(event.currentTarget.elements.share.value)
						}}
					>
						<input
							name="share"
							aria-label="Tailscale share link"
							placeholder="https://login.tailscale.com/admin/invite/…"
							spellcheck="false"
							autocomplete="off"
							disabled=${unreachable}
							value=${() => share()}
							onChange=${(event) => saveShare(event.currentTarget.value)}
						/>
						<button
							type="button"
							class="small"
							title="Opens this machine in Tailscale's admin"
							disabled=${unreachable}
							onClick=${(_event) => window.open(machine(), '_blank', 'noopener')}
						>
							Get the link
						</button>
					</form>
				</li>
			<//>
			<${Show} when=${() => !unreachable() && message()}>
				<li data-find="message">
					<div><span>Send to ${() => newInvite().name}</span></div>
					<${CopyWithQR} text=${message} label="Copy message" qr=${() => newInvite().link} />
				</li>
			<//>
			<${Show} when=${() => otherInvites().length}>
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
		</ul>
	`
}

function GuestRow(props) {
	const theirs = () =>
		runners.filter((runner) => runner.by === `~${props.invite.name}`).map((runner) => runner.name)
	const remove = busy(async () => {
		await removeInvite(props.invite.name)
		if (newInvite()?.name === props.invite.name) setNewInvite(null)
		await loadInvites()
	})
	return html`
		<li data-find=${() => `person-${props.invite.name}`}>
			<div>
				<span>${() => props.invite.name}</span>
				<small
					>${() => {
						const added = theirs()
						return added.length
							? `Added ${added.join(', ')}`
							: `Invited ${new Date(props.invite.at).toLocaleDateString()}`
					}}</small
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
			<${Show} when=${() => props.invite.link}>
				<${CopyInviteLink} link=${() => props.invite.link} />
			<//>
		</li>
	`
}
