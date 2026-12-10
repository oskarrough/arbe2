import { execFile } from 'node:child_process'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { personName } from '../lib/people.js'

const keyDigest = (key) => createHash('sha256').update(key).digest()
export const sha256 = (key) => keyDigest(key).toString('hex')

/** The address this request reached the server at, as a runner on another machine dials it */
export const origin = (req) =>
	`${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${String(req.headers.host).replace(/[^\w.:[\]-]/g, '')}`

const loopback = (address) =>
	/^(127\.|::ffff:127\.)/.test(address) || ['::1', '[::1]', 'localhost'].includes(address)

const loopbackHost = (req) => {
	try {
		return loopback(new URL(`http://${req.headers.host}`).hostname)
	} catch {
		return false
	}
}

export const agentRefused =
	'An agent writes here only through its own tools, never as a person. Put what you have to say, images as `![](path)`, in your answer; to reach another thread, use the send tool.'

export function createAuth({ file, bridge, getPort, getServePort, getOwner, scopedKey }) {
	/** The owner's key, written beside the store at first start: whoever can read the data folder is the owner */
	const ownerKeyFile = path.join(path.dirname(file), 'owner.key')
	if (!existsSync(ownerKeyFile))
		writeFileSync(ownerKeyFile, `aok_${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 })
	const ownerKey = readFileSync(ownerKeyFile, 'utf8').trim()

	const ownerKeyHash = keyDigest(ownerKey)

	// Cookies ignore ports, but each house has its own key.
	const keyCookie = () => `arbe_key_${getPort()}`

	// Reject other hostnames even on loopback: a DNS rebind can point one here.
	function answersTo(req, serve) {
		if (loopbackHost(req)) return true
		if (serve)
			return (
				/\.ts\.net(:\d+)?$/.test(String(req.headers.host)) ||
				req.headers.host === `${bridge}:${getServePort()}`
			)
		return Boolean(process.env.HOST) && !loopback(process.env.HOST)
	}

	const cookieKey = (req) => {
		const name = `${keyCookie()}=`
		return String(req.headers.cookie ?? '')
			.split(/;\s*/)
			.find((pair) => pair.startsWith(name))
			?.slice(name.length)
	}
	const bearerKey = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
	const keyIn = (req) => bearerKey(req) ?? cookieKey(req)

	const inviteNamesByKeyHash = new Map()
	function indexInviteKeys(invites) {
		inviteNamesByKeyHash.clear()
		for (const [name, { key }] of Object.entries(invites ?? {})) inviteNamesByKeyHash.set(key, name)
	}

	function senderForKey(key) {
		if (!key) return null
		const owner = getOwner()
		const hash = keyDigest(key)
		if (timingSafeEqual(hash, ownerKeyHash)) return owner
		const name = inviteNamesByKeyHash.get(hash.toString('hex'))
		// The owner may have taken this invite's name since it was made.
		return name && name !== owner ? personName(name) : null
	}

	// Without a key, only an unproxied request to the main listener can be the owner.
	function whoSent(req, serve) {
		const sender = senderForKey(keyIn(req))
		if (sender) return sender
		if (serve) return null
		const proxied = ['x-forwarded-for', 'forwarded', 'tailscale-user-login'].some(
			(header) => header in req.headers,
		)
		return loopback(req.socket.remoteAddress ?? '') && loopbackHost(req) && !proxied
			? getOwner()
			: null
	}

	/**
	 * Whether a request comes from an agent's command, on this machine, working for this server: a runner marks what its
	 * agents run with ARBE_AGENT_OF, the server they work for. Such a request reads but writes nothing, with the owner's key
	 * or without, so an agent never speaks as a person. Asked once per connection; only Linux says whose a connection is.
	 */
	const agentConnections = new WeakMap()
	function fromAgent(req) {
		const { socket } = req
		if (!loopback(socket.remoteAddress ?? '')) return false
		if (!agentConnections.has(socket)) agentConnections.set(socket, agentPeer(socket))
		return agentConnections.get(socket)
	}
	function agentPeer(socket) {
		const hex = (number) => `:${number.toString(16).toUpperCase().padStart(4, '0')}`
		let inode
		for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
			let text = ''
			try {
				text = readFileSync(table, 'utf8')
			} catch {
				continue
			}
			for (const line of text.split('\n').slice(1)) {
				const fields = line.trim().split(/\s+/)
				if (
					fields[1]?.endsWith(hex(socket.remotePort)) &&
					fields[2]?.endsWith(hex(socket.localPort))
				)
					inode = fields[9]
			}
		}
		if (!inode || inode === '0') return false
		const link = `socket:[${inode}]`
		const ports = [getPort(), getServePort()]
		return readdirSync('/proc').some((pid) => {
			if (!/^\d+$/.test(pid) || Number(pid) === process.pid) return false
			try {
				const marked = readFileSync(`/proc/${pid}/environ`, 'utf8')
					.split('\0')
					.find((pair) => pair.startsWith('ARBE_AGENT_OF='))
					?.slice('ARBE_AGENT_OF='.length)
				if (!marked || !ports.includes(Number(new URL(marked).port || 80))) return false
				return readdirSync(`/proc/${pid}/fd`).some((fd) => {
					try {
						return readlinkSync(`/proc/${pid}/fd/${fd}`) === link
					} catch {
						return false
					}
				})
			} catch {
				return false
			}
		})
	}

	// Only a key that once opened the house becomes the cookie.
	const missingKeyMessage = (req) =>
		cookieKey(req)
			? 'Your invite to this house was taken back'
			: 'This house lets in only people with a key'

	/** Who sent each request, settled before it's handled */
	const senders = new WeakMap()
	const user = (req) => senders.get(req)
	const setUser = (req, sender) => senders.set(req, sender)

	const ownerOnly = (req, refusal) => {
		if (user(req) !== getOwner()) throw Object.assign(new Error(refusal), { status: 403 })
	}

	/**
	 * A new key, `prefix` and 24 random bytes; with a caller's request key, made from it and the owner key instead, so a
	 * retry gets the same key again without the store ever holding it
	 */
	const newKey = (prefix, requestKey, ...about) =>
		`${prefix}${(requestKey === undefined
			? randomBytes(24)
			: createHmac('sha256', ownerKey)
					.update(JSON.stringify([prefix, ...about, scopedKey('key', requestKey)]))
					.digest()
					.subarray(0, 24)
		).toString('base64url')}`

	return {
		ownerKey,
		keyCookie,
		answersTo,
		bearerKey,
		keyIn,
		senderForKey,
		whoSent,
		fromAgent,
		missingKeyMessage,
		user,
		setUser,
		ownerOnly,
		indexInviteKeys,
		newKey,
	}
}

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

	// A Tailscale Service is reachable on the owner's tailnet, not a friend's.
	const reachableAt = async (req, { own = false } = {}) => {
		if (settings.config.address) return { address: settings.config.address, fix: null }
		const { machine, service } = await servedAt()
		const served = own ? (service ?? machine) : machine
		if (served) return { address: served, fix: null }
		if (service) return { address: null, fix: 'service' }
		const address = loopbackHost(req) ? onNetwork(origin(req)) : origin(req)
		return { address, fix: address === null ? await serveFix() : null }
	}

	const ownerLink = async (here) => {
		const { machine, service } = await servedAt()
		const address = settings.config.address || (service ?? machine ?? onNetwork(here))
		return address
			? { link: `${address}/#key=${ownerKey}`, fix: null }
			: { link: null, fix: await serveFix() }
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
