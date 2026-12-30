import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { AgentDoc } from '@earendil-works/pi-durable'
import { DEFAULT_IMAGE_LIMITS } from '@earendil-works/pi-durable/tools'
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node'
import { marked } from 'marked'
import { audioUrl } from '../client/audio.js'
import { errorLine } from '../lib/util.js'
import { MAX_IMAGES, remoteEnv } from '../runner/protocol.js'
import { IMAGE_BYTES } from './http.js'

/**
 * A message as a page gets it: each image by its address and size instead of its bytes, so the browser fetches it
 * when it scrolls into view, keeps it cached, and holds its place before it loads
 */
export function addressed(id, entry) {
	if (!entry.data.images) return entry
	const images = entry.data.images.map(({ mimeType, data }, at) => ({
		type: 'image',
		mimeType,
		url: `/api/threads/${id}/images/${entry.id}-${at}`,
		...sizeOf(`${id}/${entry.id}/${at}`, data),
	}))
	return { ...entry, data: { ...entry.data, images } }
}
/** Each image's width and height as a page shows it, read once from its first bytes */
const imageSizes = new Map()
function sizeOf(key, data) {
	if (!imageSizes.has(key)) {
		// 64 KB holds the header of nearly every image; a JPEG with a large preview before its frame needs it whole
		const size =
			imageSize(Buffer.from(data.slice(0, 1 << 16), 'base64')) ??
			(data.length > 1 << 16 ? imageSize(Buffer.from(data, 'base64')) : undefined) ??
			{}
		imageSizes.set(key, size)
	}
	return imageSizes.get(key)
}
/** A PNG, GIF, WebP, BMP or JPEG's width and height, turned as its EXIF orientation turns it; undefined if unreadable */
function imageSize(bytes) {
	const sized = (width, height) => (width > 0 && height > 0 ? { width, height } : undefined)
	const ascii = (at, text) => bytes.toString('latin1', at, at + text.length) === text
	if (bytes.length < 30) return undefined
	if (ascii(1, 'PNG')) return sized(bytes.readUInt32BE(16), bytes.readUInt32BE(20))
	if (ascii(0, 'GIF')) return sized(bytes.readUInt16LE(6), bytes.readUInt16LE(8))
	if (ascii(0, 'BM')) return sized(bytes.readInt32LE(18), Math.abs(bytes.readInt32LE(22)))
	if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) {
		if (ascii(12, 'VP8 '))
			return sized(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff)
		if (ascii(12, 'VP8L')) {
			const bits = bytes.readUInt32LE(21)
			return sized((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
		}
		if (ascii(12, 'VP8X')) return sized(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1)
		return undefined
	}
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
	let turned = false
	for (let at = 2; at + 9 < bytes.length;) {
		if (bytes[at] !== 0xff) return undefined
		const marker = bytes[at + 1]
		if (marker === 0xff) {
			at++
			continue
		}
		const length = bytes.readUInt16BE(at + 2)
		// APP1's EXIF orientation 5 to 8 turns the picture a quarter, so the page shows it the other way round
		if (marker === 0xe1 && ascii(at + 4, 'Exif\0'))
			turned = [5, 6, 7, 8].includes(orientation(bytes.subarray(at + 10, at + 2 + length)))
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
			const [height, width] = [bytes.readUInt16BE(at + 5), bytes.readUInt16BE(at + 7)]
			return turned ? sized(height, width) : sized(width, height)
		}
		at += 2 + length
	}
	return undefined
}
/** A TIFF block's orientation tag, 1 when it has none */
function orientation(tiff) {
	if (tiff.length < 8) return 1
	const little = tiff[0] === 0x49
	const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
	const directory = little ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
	if (directory + 2 > tiff.length) return 1
	for (let entry = directory + 2, n = u16(directory); n-- && entry + 12 <= tiff.length; entry += 12)
		if (u16(entry) === 0x0112) return u16(entry + 8)
	return 1
}
/** Types a page may take as an image; any other is sent as bytes to download, never run */
const SHOWN_AS = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'])
/** One image of one message, its bytes, at the address `addressed` gives; a message never changes, so it caches for good */
export async function serveImage(handle, url, res) {
	const [, entryId, at] = /\/images\/(\d+)-(\d+)$/.exec(url.pathname) ?? []
	const entry = entryId
		? (
				await handle.entries(
					{
						order: 'ascending',
						minEntryId: /** @type {any} */ (Number(entryId)),
						maxEntryId: /** @type {any} */ (Number(entryId)),
					},
					1,
					undefined,
					context,
				)
			).items[0]
		: undefined
	const image =
		entry?.kind === 'arbe.message' && /** @type {any} */ (entry.data).images?.[Number(at)]
	if (!image) throw Object.assign(new Error('No such image'), { status: 404 })
	const bytes = Buffer.from(image.data, 'base64')
	res.writeHead(200, {
		'Content-Type': SHOWN_AS.has(image.mimeType) ? image.mimeType : 'application/octet-stream',
		'Content-Length': bytes.length,
		'Cache-Control': 'private, max-age=31536000, immutable',
		'X-Content-Type-Options': 'nosniff',
		'Content-Security-Policy': 'sandbox',
	})
	res.end(bytes)
}

/** Images as pi's ImageContent, which models take inline; the composer shrinks them to fit */
export function imageList(images) {
	if (images === undefined || images === null) return null
	const fits = (image) =>
		image?.type === 'image' &&
		/^image\/[\w.+-]+$/.test(image.mimeType) &&
		typeof image.data === 'string' &&
		image.data.length <= IMAGE_BYTES &&
		/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)
	if (!Array.isArray(images) || images.length > MAX_IMAGES || !images.every(fits))
		throw new Error(
			`images is a list of up to ${MAX_IMAGES} of pi's ImageContent, base64, 4.5 MB each`,
		)
	return images.length
		? images.map(({ mimeType, data }) => ({ type: /** @type {const} */ ('image'), mimeType, data }))
		: null
}

const SHOWN = /!\[[^\]]*\]\(\s*<?([^()<>\s]+)>?\s*\)/g
const SHOWN_TYPES = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.bmp': 'image/bmp',
}

/** Tag each occurrence so the Markdown lexer can tell a picture from the same syntax written in code. */
function picturePaths(body) {
	if (!body.includes('![')) return []
	const found = []
	const tag = `arbe-picture-${randomUUID()}-`
	const tagged = body.replace(SHOWN, (whole, file, index) => {
		if (/^[a-z][\w+.-]+:/i.test(file) || audioUrl.test(file)) return whole
		const label = `${tag}${found.length}-`
		found.push({ whole, file, index })
		const at = whole.lastIndexOf(file)
		return whole.slice(0, at) + label + whole.slice(at)
	})
	if (!found.length) return found
	const pictures = new Set()
	marked.walkTokens(marked.lexer(tagged), (token) => {
		if (token.type === 'image' && token.href.startsWith(tag))
			pictures.add(Number(token.href.slice(tag.length).split('-', 1)[0]))
	})
	return found.filter((_, index) => pictures.has(index))
}

export function createShown({ harness, known, runners, audio }) {
	let photon

	/**
	 * Each `![](path)` reads a runner file. A picture shrinks to what a model takes; a recording stays in the words
	 * by its house address. One the runner can't show says why.
	 * @param {AbortSignal} [signal]
	 */
	return async function shown(agent, body, signal) {
		const found = picturePaths(body)
		if (!found.length) return { words: body, images: null, routing: body }
		const doc = await harness.snapshot(AgentDoc, agent, context)
		const runner = doc?.model?.provider?.match(/^runner:(.+)$/)?.[1]
		const home = runner && (await known())[runner]?.home
		const env = runner && remoteEnv(runners, runner, doc.cwd)
		const reading = signal ? { ...context, abortSignal: signal } : context
		const images = []
		let recordings = 0
		let words = ''
		let routing = ''
		let cursor = 0
		for (const { whole, file: at, index } of found) {
			signal?.throwIfAborted()
			const file = home && /^~(?=\/|$)/.test(at) ? home + at.slice(1) : at
			const mimeType = SHOWN_TYPES[path.extname(file).toLowerCase()]
			const attachment = await (async () => {
				if (!env) return 'its runner is unknown'
				if (/\.(wav|mp3)$/i.test(file)) {
					if (++recordings > MAX_IMAGES) return `a message holds ${MAX_IMAGES} recordings`
					return { type: 'audio', url: await audio.save(env, file, reading) }
				}
				if (!mimeType) return 'not a png, jpeg, gif, webp, bmp, wav or mp3'
				if (images.length === MAX_IMAGES) return `a message holds ${MAX_IMAGES} images`
				const info = await env.fileInfo(file, reading)
				if (info.ok !== true) return errorLine(info.error, 'show image')
				if (info.value.size > 64 * 1024 * 1024) return 'over 64 MB'
				const bytes = await env.readBinaryFile(file, reading)
				if (bytes.ok !== true) return errorLine(bytes.error, 'show image')
				photon ??= createNodePhotonImages()
				const prepared = await (await photon).prepare(bytes.value, mimeType, DEFAULT_IMAGE_LIMITS)
				return prepared
					? {
							type: /** @type {const} */ ('image'),
							mimeType: prepared.mimeType,
							data: prepared.data,
						}
					: "it doesn't decode, or can't be shrunk to fit"
			})().catch((error) => errorLine(error, 'show attachment'))
			const around = body.slice(cursor, index)
			words += around
			routing += `${around} `
			if (typeof attachment === 'string') words += `(couldn't show ${at}: ${attachment})`
			else if (attachment.type === 'audio') words += `![](${attachment.url})`
			else images.push(attachment)
			cursor = index + whole.length
		}
		return {
			words: (words + body.slice(cursor)).replace(/\n{3,}/g, '\n\n').trim(),
			images: images.length ? images : null,
			routing: routing + body.slice(cursor),
		}
	}
}
