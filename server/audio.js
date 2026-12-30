import { createHash } from 'node:crypto'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { getOrThrow } from '@earendil-works/pi-durable/env'

// Like runner HTML, check the file itself before publishing it, not just its name.
function recording(bytes, extension) {
	if (extension === 'wav')
		return (
			bytes.length >= 44 &&
			bytes.toString('latin1', 0, 4) === 'RIFF' &&
			bytes.toString('latin1', 8, 12) === 'WAVE'
		)
	// An MPEG Layer III frame, optionally after an ID3v2 tag.
	let start = 0
	if (bytes.toString('latin1', 0, 3) === 'ID3') {
		if (bytes.length < 10 || bytes.subarray(6, 10).some((byte) => byte > 127)) return false
		start = 10 + bytes.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0)
	}
	return (
		bytes.length >= start + 4 &&
		bytes[start] === 255 &&
		(bytes[start + 1] & 0xe6) === 0xe2 &&
		(bytes[start + 1] & 0x18) !== 8 &&
		(bytes[start + 2] & 0xf0) !== 0xf0 &&
		(bytes[start + 2] & 12) !== 12
	)
}

/** Audio shares the picture store, never a Pi message payload. The suffix keeps its keys disjoint from image hashes. */
export function createAudio(db) {
	async function save(env, file, context) {
		const extension = /\.(wav|mp3)$/i.exec(file)?.[1].toLowerCase()
		if (!extension) throw new Error('Expected a WAV or MP3 file')
		const reader = getOrThrow(await env.openBinaryReader(file, undefined, context))
		try {
			const { size } = getOrThrow(await reader.info(context))
			if (size > 64 * 1024 * 1024) throw new Error('over 64 MB')
			const bytes = Buffer.alloc(size)
			// Bound the base64 and JSON copies on both ends of a runner call.
			for (let at = 0; at < size;) {
				const part = getOrThrow(
					await reader.read(at, Math.min(4 * 1024 * 1024, size - at), context),
				)
				if (!part.length) throw new Error('The recording changed while reading')
				bytes.set(part, at)
				at += part.length
			}
			if (!recording(bytes, extension))
				throw new Error(`Invalid ${extension.toUpperCase()} recording`)
			const name = `${createHash('sha256').update(bytes).digest('hex')}.${extension}`
			await db.run('insert or ignore into arbe_images (hash, data) values (?, ?)', name, bytes)
			return `/api/audio/${name}`
		} finally {
			await reader.close(BACKGROUND_CONTEXT)
		}
	}

	async function serve(req, name, _url, res) {
		const row =
			/^[a-f0-9]{64}\.(wav|mp3)$/.test(name) &&
			(await db.get('select length(data) as size from arbe_images where hash = ?', name))
		if (!row) throw Object.assign(new Error('No such recording'), { status: 404 })
		const { size } = row
		const headers = {
			'Accept-Ranges': 'bytes',
			'Content-Type': name.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
			'Cache-Control': 'private, max-age=31536000, immutable',
			'X-Content-Type-Options': 'nosniff',
			'Content-Security-Policy': 'sandbox',
			'Cross-Origin-Resource-Policy': 'same-origin',
		}
		let start = 0
		let end = size - 1
		const range = req.method === 'GET' && /^bytes=(\d*)-(\d*)$/i.exec(req.headers.range ?? '')
		if (range) {
			start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
			if (range[1] && range[2]) end = Math.min(end, Number(range[2]))
			if (start > end) {
				res.writeHead(416, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` })
				return res.end()
			}
			res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
		}
		const length = end - start + 1
		const bytes =
			req.method === 'HEAD'
				? undefined
				: (
						await db.get(
							'select substr(data, ?, ?) as bytes from arbe_images where hash = ?',
							start + 1,
							length,
							name,
						)
					).bytes
		res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': length })
		res.end(bytes)
	}
	return { save, serve }
}
