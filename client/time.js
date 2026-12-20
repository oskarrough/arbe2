/** When things were said: a row's time on hover, and the quiet lines where a day changes or an hour passes */
import html from '@solidjs/html'
import { createSignal, Show } from 'solid-js'
import { span } from './clock.js'

/** One clock for every time on screen, a minute at a time */
const [minute, setMinute] = createSignal(Date.now())
setInterval(() => setMinute(Date.now()), 60_000)

const HOUR = 3_600_000
export const withinHours = (time, hours) => time >= minute() - hours * HOUR
/** Midnight before `time`, local */
export const dayOf = (time) => new Date(time).setHours(0, 0, 0, 0)
/** 14:32, whatever the locale's habit */
export const clockOf = (time) =>
	new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** now, 4m, 2h today; before today, the clock time */
const ago = (time, now) => {
	const passed = Math.max(0, now - time)
	if (passed < 60_000) return 'now'
	if (passed < HOUR) return `${Math.floor(passed / 60_000)}m`
	if (dayOf(time) === dayOf(now)) return `${Math.floor(passed / HOUR)}h`
	return clockOf(time)
}

/** How long ago, as a card says it: now, 4m, 2h today; before today, Yesterday or the day */
export const agoNow = (time) => {
	const now = minute()
	return dayOf(time) === dayOf(now) ? ago(time, now) : dayLabel(time, now)
}

/** How long since `time` in its largest unit, 2m, 3h, 2d; nothing under a minute */
export const lasted = (time) => {
	const passed = minute() - time
	if (passed < 60_000) return ''
	if (passed < HOUR) return `${Math.floor(passed / 60_000)}m`
	if (passed < 24 * HOUR) return `${Math.floor(passed / HOUR)}h`
	return `${Math.floor(passed / (24 * HOUR))}d`
}

/** The local time a subscription resets, including the day outside today. */
export const resetAt = (time) => {
	const now = minute()
	const clock = clockOf(time)
	if (time <= now) return `Reset due · ${clock}`
	if (dayOf(time) === dayOf(now)) return `Resets at ${clock}`
	const day = dayLabel(time, now)
	return `Resets ${day === 'Tomorrow' ? 'tomorrow' : day} at ${clock}`
}

/** A subscription reset, to the minute today and to the hour further out. */
export const countdown = (time) => {
	const left = time - minute()
	if (left <= 0) return 'Reset due'
	const unit = left >= 24 * HOUR ? HOUR : 60_000
	return `Resets in ${span(Math.max(unit, Math.floor(left / unit) * unit)).replace(/([dh])(?=\d)/g, '$1 ')}`
}

/** How far off a time ahead is: in 4m, in 2h today, else its weekday and clock time */
export const ahead = (time) => {
	const now = minute()
	const left = time - now
	if (left < 60_000) return 'in a moment'
	if (left < HOUR) return `in ${Math.round(left / 60_000)}m`
	if (dayOf(time) === dayOf(now)) return `in ${Math.round(left / HOUR)}h`
	return `${new Date(time).toLocaleDateString('en-GB', { weekday: 'short' })} at ${clockOf(time)}`
}

/** Today, Tomorrow, Yesterday, or Tue 18 Nov, with the year when it isn't this one */
export const dayLabel = (time, now) => {
	const days = Math.round((dayOf(now) - dayOf(time)) / (24 * HOUR))
	if (days === 0) return 'Today'
	if (days === -1) return 'Tomorrow'
	if (days === 1) return 'Yesterday'
	const date = new Date(time)
	return date.toLocaleDateString('en-GB', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }),
	})
}

/** Whether a message at `time` after one at `before` opens a new day, an hour later the same day, or neither */
export const breakOf = (before, time) =>
	before === undefined || time === undefined
		? undefined
		: dayOf(before) !== dayOf(time)
			? 'day'
			: time - before > HOUR
				? 'hour'
				: undefined

/** A row's time, linked to the message when it has an address; the full date and time on hover, then `note` */
export function Stamp(props) {
	const label = () => ago(props.time, minute())
	return html`
		<${Show} when=${() => props.time !== undefined}>
			<time
				class="stamp"
				datetime=${() => new Date(props.time).toISOString()}
				title=${() => [new Date(props.time).toLocaleString(), props.note].filter(Boolean).join(' · ')}
			>
				<${Show} when=${() => props.href} fallback=${label}>
					<a href=${() => props.href} onClick=${(event) => props.onClick(event)}>${label}</a>
				<//>
			</time>
		<//>
	`
}

/** Where a day changes, its name; where an hour passed the same day, the clock time */
export const Break = (props) => html`
	<li
		class="break mute"
		data-break=${() => props.kind}
		title=${() => new Date(props.time).toLocaleString()}
	>
		<span
			>${() => (props.kind === 'day' ? dayLabel(props.time, minute()) : clockOf(props.time))}</span
		>
	</li>
`
