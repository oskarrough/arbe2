import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { personName } from '../lib/util.js'

export const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** The address this request reached the server at, as a runner on another machine dials it */
export const origin = (req) =>
	`${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${String(req.headers.host).replace(/[^\w.:[\]-]/g, '')}`

export const loopback = (address) =>
	/^(127\.|::ffff:127\.)/.test(address) || ['::1', '[::1]', 'localhost'].includes(address)

export const loopbackHost = (req) => {
	try {
		return loopback(new URL(`http://${req.headers.host}`).hostname)
	} catch {
		return false
	}
}

export const agentRefused =
	'An agent writes here only through its own tools, never as a person. Put what you have to say, images as `![](path)`, in your answer; to reach another thread, use the send tool.'

/** Who is asking: owner key file, cookies and bearer tokens, invite key index, host checks, and agent peer detection. */
export function createAuth({ file, bridge, getPort, getServePort, getOwner, scopedKey }) {
	/** The owner's key, written beside the store at first start: whoever can read the data folder is the owner */
	const ownerKeyFile = path.join(path.dirname(file), 'owner.key')
	if (!existsSync(ownerKeyFile))
		writeFileSync(ownerKeyFile, `aok_${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 })
	const ownerKey = readFileSync(ownerKeyFile, 'utf8').trim()

	/** The cookie a browser keeps its key in, the owner's or an invite's; per port, since cookies ignore ports */
	const keyCookie = () => `arbe_key_${getPort()}`
	const isOwnerKey = (given) =>
		timingSafeEqual(
			createHash('sha256').update(given).digest(),
			createHash('sha256').update(ownerKey).digest(),
		)

	/** A name the page is reached by that this listener answers to: on the main one, any while HOST opens it to the network,
	 * else only this machine's own; Serve's, a tailnet name, this machine's or Docker's bridge, as boxes dial it. A page on another name, as DNS rebinding
	 * makes one, gets nothing. */
	function answersTo(req, serve) {
		if (loopbackHost(req)) return true
		if (serve)
			return (
				/\.ts\.net(:\d+)?$/.test(String(req.headers.host)) ||
				req.headers.host === `${bridge}:${getServePort()}`
			)
		return Boolean(process.env.HOST) && !loopback(process.env.HOST)
	}

	/** The house key a browser keeps for this port */
	const cookieKey = (req) => {
		const name = `${keyCookie()}=`
		return String(req.headers.cookie ?? '')
			.split(/;\s*/)
			.find((pair) => pair.startsWith(name))
			?.slice(name.length)
	}
	const bearerKey = (req) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
	const keyIn = (req) => bearerKey(req) ?? cookieKey(req)

	/** Invite key hashes indexed at startup and on every invite change */
	const inviteNamesByKeyHash = new Map()
	function indexInviteKeys(invites) {
		inviteNamesByKeyHash.clear()
		for (const [name, { key }] of Object.entries(invites ?? {})) inviteNamesByKeyHash.set(key, name)
	}

	function senderForKey(key) {
		if (!key) return null
		const owner = getOwner()
		if (isOwnerKey(key)) return owner
		const name = inviteNamesByKeyHash.get(sha256(key))
		// The owner may have taken this invite's name since it was made.
		return name && name !== owner ? personName(name) : null
	}

	/**
	 * Who sent a request, from how it arrived, never from a name it gives: the owner's key, as a bearer or the cookie, is
	 * the owner anywhere, and an invite's key is its guest. Without one, only a request straight from this machine, on the
	 * main listener and not through a proxy, is the owner. A tailnet login alone is nobody: null.
	 */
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
		// Only a process marked as working for this server can make it an agent's, so only those have their sockets looked at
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

	const nobody = (req) =>
		cookieKey(req)
			? // Only a key that once opened the house becomes the cookie
				'Your invite to this house was taken back'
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
		cookieKey,
		bearerKey,
		keyIn,
		senderForKey,
		whoSent,
		fromAgent,
		nobody,
		user,
		setUser,
		ownerOnly,
		indexInviteKeys,
		newKey,
	}
}
