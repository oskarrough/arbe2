/** Renders Mermaid code blocks as diagrams in messages. */
import { defineExtension } from '@earendil-works/pi-durable'

export const on = true

export function server() {
	return {
		extension: defineExtension({
			name: 'arbe.mermaid',
			sections: [
				{
					key: 'mermaid',
					tag: false,
					render: () =>
						'When a diagram would explain something better than prose, write it in a fenced `mermaid` code block.',
				},
			],
		}),
	}
}
