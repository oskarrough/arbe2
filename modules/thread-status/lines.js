import { span } from '#client/clock.js'

export function statusReason(reason, duration, threadTitle = undefined) {
	switch (reason.kind) {
		case 'working':
			return duration ? `Working · ${duration}` : 'Working'
		case 'question':
			return `${reason.working ? 'Still working; waiting' : 'Waiting'} on a person${reason.text ? `: ${reason.text}` : ''}`
		case 'offline':
			return `Offline: ${reason.runner}`
		case 'thread':
			return `Waiting for ${threadTitle ? `“${threadTitle}”` : `#${reason.thread}`}`
		case 'failed':
			return reason.text ? `Failed: ${reason.text}` : 'Failed'
		case 'done':
			return reason.text ? `Answered: ${reason.text}` : 'Answered'
		default:
			return 'Idle'
	}
}

export function statusLine({ id, title, reason }) {
	const minutes = Math.floor((Date.now() - reason.since) / 60_000)
	const duration =
		reason.since === undefined
			? ''
			: minutes > 0
				? span(minutes * 60_000).match(/^\d+[dhm]/)?.[0]
				: '<1m'
	return `#${id} ${title.replace(/\s+/g, ' ')} — ${statusReason(reason, duration)}${reason.address ? ` (${reason.address})` : ''}`
}
