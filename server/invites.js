import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import { promisify } from 'node:util'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { personName } from '../lib/people.js'
import { loopback, loopbackHost, origin, sha256 } from './auth.js'

/** A localhost address as another machine dials it while HOST=0.0.0.0 opens the server to the network: this machine's
 * tailnet IP, or its first other one; null when it isn't one or there's none */
function onNetwork(server) {
	if (process.env.HOST !== '0.0.0.0' || !loopback(new URL(server).hostname)) return null
	const interfaces = os.networkInterfaces()
	const address = [...(interfaces.tailscale0 ?? []), ...Object.values(interfaces).flat()].find(
		(net) => net.family === 'IPv4' && !net.internal,
	)?.address
	return address ? server.replace(new URL(server).hostname, address) : null
}

const run = promisify(execFile)
async function tailscaleJson(...args) {
	const { stdout } = await run('tailscale', args, { timeout: 3000 })
	return JSON.parse(stdout)
}

async function tailscaleMachine() {
	const machines = 'https://login.tailscale.com/admin/machines'
	try {
		const status = await tailscaleJson('status', '--json')
		const ip = status.Self?.TailscaleIPs?.find((ip) => ip.includes('.'))
		return ip ? `${machines}/${ip}` : machines
	} catch {
		return machines
	}
}

/** The first step that would make Serve available on this machine. */
async function serveFix() {
	try {
		const status = await tailscaleJson('status', '--json')
		if (status.BackendState !== 'Running') return 'tailscale'
		if (!status.CurrentTailnet?.MagicDNSEnabled) return 'magicdns'
		if (!status.CertDomains?.length) return 'https'
	} catch {
		return 'tailscale'
	}
	if (process.platform !== 'linux' || process.getuid() === 0) return 'serve'
	try {
		const { OperatorUser = '' } = await tailscaleJson('debug', 'prefs')
		return [os.userInfo().username, String(process.getuid())].includes(OperatorUser)
			? 'serve'
			: 'operator'
	} catch {
		return 'serve'
	}
}

export function createInvites({
	getServePort,
	serveAt,
	settings,
	readConfig,
	writeConfig,
	inConfigTurn,
	ownerKey,
	owner,
	houseName,
	newKey,
	indexInviteKeys,
	harness,
	commit,
	once,
	scopedKey,
	Invites,
	Keys,
	Makers,
	runners,
	closeGuestSockets,
	uninvitedHooks,
}) {
	// Ask each time: Tailscale can change Serve without restarting the house.
	async function servedAt() {
		const none = { machine: null, service: null }
		const servePort = getServePort()
		if (!servePort) return none
		const here = new RegExp(
			String.raw`^(?:https?://)?(?:127\.0\.0\.1|localhost|\[::1\])?:?${servePort}/?$`,
		)
		const addressIn = ({ TCP = {}, Web = {} } = {}) => {
			const found = Object.entries(Web).find(([, { Handlers = {} }]) =>
				Object.values(Handlers).some((handler) => here.test(String(handler?.Proxy ?? ''))),
			)?.[0]
			if (!found) return null
			const [, host, at] = /^(.+):(\d+)$/.exec(found) ?? []
			const secure = TCP[at]?.HTTPS
			const defaultPort = (secure && at === '443') || (!secure && at === '80')
			return `${secure ? 'https' : 'http'}://${host}${defaultPort ? '' : `:${at}`}`
		}
		try {
			const { Services = {}, ...machine } = await tailscaleJson('serve', 'status', '--json')
			return {
				machine: addressIn(machine),
				service: Object.values(Services).map(addressIn).find(Boolean) ?? null,
			}
		} catch {
			return none
		}
	}

	/** Whether a house answers at `address`, as another node's Serve passes it on; a Serve with nothing behind it says 502 */
	async function answersAt(address) {
		try {
			const res = await fetch(`${address}/api/server`, { signal: AbortSignal.timeout(3000) })
			return res.status < 500
		} catch {
			return false
		}
	}

	// A Tailscale Service is reachable on the owner's tailnet, not a friend's.
	const reachableAt = async (req, { own = false } = {}) => {
		const { machine, service } = await servedAt()
		const given = settings.config.address
		if (given)
			return {
				address: given,
				fix: machine || service || (await answersAt(given)) ? null : 'address',
			}
		const served = own ? (service ?? machine) : machine
		if (served) return { address: served, fix: null }
		if (service) return { address: null, fix: 'service' }
		const address = loopbackHost(req) ? onNetwork(origin(req)) : origin(req)
		return { address, fix: address === null ? await serveFix() : null }
	}

	const ownerLink = async (here) => {
		const { machine, service } = await servedAt()
		const address = settings.config.address || (service ?? machine ?? onNetwork(here))
		return {
			link: `${address ?? here}/#key=${ownerKey}`,
			fix: address ? null : await serveFix(),
		}
	}

	const houseAddress = async () => {
		if (settings.config.address) return settings.config.address
		const { service, machine } = await servedAt()
		return service ?? machine
	}

	/** An invite's key, from its seed and the owner key, so its link can be shown again while the store holds no key */
	const inviteKey = (name, seed) => newKey('aik_', seed, name)

	async function inviteSharing(fix) {
		return {
			serve: serveAt(),
			fix,
			share: settings.config.share ?? '',
			machine: settings.config.address ? null : await tailscaleMachine(),
		}
	}

	function inviteMessage(link, address) {
		if (!link || address === null) return null
		const share = settings.config.share
		return share
			? `1. Join my machine on Tailscale: ${share}\n2. Then open ${houseName()} on arbe: ${link}`
			: `Open ${houseName()} on arbe: ${link}`
	}

	const saveShare = (given) =>
		inConfigTurn(async () => {
			const share = typeof given === 'string' ? given.trim() : ''
			if (share && !/^https:\/\/\S+$/.test(share))
				throw new Error('a Tailscale share link starts with https://')
			const { config: onDisk } = await readConfig()
			for (const config of [onDisk, settings.config])
				if (share) config.share = share
				else delete config.share
			writeConfig(onDisk)
			return share
		})

	async function listInvites(req) {
		const invites = (await harness.snapshot(Invites, context)) ?? {}
		const { address, fix } = await reachableAt(req)
		const server = address ?? origin(req)
		return {
			address,
			...(await inviteSharing(fix)),
			invites: Object.entries(invites).map(([name, { seed, key: hash, at }]) => {
				const key = seed && inviteKey(name, seed)
				// A restored store may have only the hash or a different owner key.
				const link = key && sha256(key) === hash ? `${server}/#key=${key}` : null
				return { name, at, link, message: inviteMessage(link, address) }
			}),
		}
	}

	/** A retry with the same request key must not close the guest's sockets again. */
	async function invite(name, server, requestKey) {
		if (!/^[\w.-]{1,40}$/.test(name))
			throw new Error('name who you invite: letters, digits, dot, dash or underscore')
		if (name === owner) throw new Error(`${name} is the owner`)
		const seed = requestKey ?? randomBytes(18).toString('base64url')
		const key = inviteKey(name, seed)
		const hash = sha256(key)
		const replaced = await commit(async (tx) => {
			const all = await tx.doc(Invites)
			if (all[name]?.key === hash) return false
			all[name] = { key: hash, seed, at: new Date().toISOString() }
			return true
		})
		indexInviteKeys(await harness.snapshot(Invites, context))
		if (replaced) closeGuestSockets(personName(name), `${name} was invited again`)
		return { name, key, link: `${server}/#key=${key}` }
	}

	async function uninvite(name, requestKey) {
		const guest = personName(name)
		const result = await once(
			scopedKey(`uninvite ${name}`, requestKey),
			`uninvite ${name}`,
			async (tx) => {
				const all = await tx.doc(Invites)
				if (!all[name])
					throw Object.assign(new Error(`Nobody named ${name} is invited`), { status: 404 })
				delete all[name]
				const [keyed, makers] = [await tx.doc(Keys), await tx.doc(Makers)]
				const theirs = Object.keys(keyed).filter((runner) => makers[runner] === guest)
				for (const runner of theirs) delete keyed[runner]
				return { uninvited: name, runners: theirs }
			},
		)
		indexInviteKeys(await harness.snapshot(Invites, context))
		closeGuestSockets(guest, `${name}'s invite was taken back`)
		for (const runner of result.runners) runners.kick(runner, 4001, `${runner} was revoked`)
		for (const hook of uninvitedHooks) await hook(guest)
		return result
	}

	return {
		reachableAt,
		ownerLink,
		houseAddress,
		listInvites,
		inviteSharing,
		inviteMessage,
		saveShare,
		invite,
		uninvite,
	}
}
