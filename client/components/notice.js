/**
 * What went wrong, above the active composer's input, or above the inbox's answer box it came from; goes by itself.
 * `held` is an error that stays until its owner lets it go, like a failed send's beside its draft; a newer one shows over it.
 */
import html from '@solidjs/html'
import { Icon } from './icons.js'
import { createEffect, createSignal, Show } from 'solid-js'

const [notice, setNotice] = createSignal(
	/** @type {{text: string, from?: symbol}} */ ({ text: '' }),
	{ equals: false },
)
/** `from` is the Notice that shows it, when one place shouldn't show another's, like one inbox answer among several */
export const report = (error, /** @type {symbol} */ from = undefined) => {
	setNotice({ text: error?.message ?? String(error), from })
}

export function Notice(props) {
	const fresh = () => (notice().from === props.from ? notice().text : '')
	const text = () => fresh() || props.held || ''
	createEffect(fresh, (text) => {
		if (!text) return
		const timer = setTimeout(() => setNotice({ text: '' }), 6000)
		return () => clearTimeout(timer)
	})
	return html`
		<${Show} when=${text}>
			<p class="notice" role="alert">
				<span>${text}</span>
				<button
					type="button"
					class="ghost small"
					aria-label="Dismiss"
					onClick=${(_e) => (fresh() ? setNotice({ text: '' }) : props.onDismiss?.())}
				>
					<${Icon} name="close" />
				</button>
			</p>
		<//>
	`
}
