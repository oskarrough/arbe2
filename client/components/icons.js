/** The client's icons: one set of strokes on a 24-unit grid at a stroke of 2, drawn in the button's own colour and sized by base.css's `svg.icon` to 16px or, beside small text, 12px, so the stroke is 1.33px or 1px wherever they sit */
import html from '@solidjs/html'

const paths = {
	up: 'M12 19V5M6 11l6-6 6 6',
	back: 'M15 6l-6 6 6 6',
	plus: 'M12 5v14M5 12h14',
	download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
	expand: 'M15 4h5v5M20 4l-6 6M9 20H4v-5M4 20l6-6',
	close: 'M6 6l12 12M18 6L6 18',
	next: 'M9 6l6 6-6 6',
	// A window with a column marked, the thread list on the left and the side panel on the right; open, it's filled
	'panel-left': 'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 5v14',
	'panel-left-open':
		'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM9 5v14M6.5 7v10',
	'panel-right': 'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM15 5v14',
	'panel-right-open':
		'M5 5h14a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM15 5v14M17.5 7v10',
	check: 'M5 12l5 5 9-10',
	// iOS's Share: a tray with an arrow out of it
	share:
		'M12 3v12M8 7l4-4 4 4M8 10H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2',
	// Three dots in a row, Safari's More; upright, Android's browser menu
	more: 'M5 12h.01M12 12h.01M19 12h.01',
	menu: 'M12 5v.01M12 12v.01M12 19v.01',
	// Two sheets, the copy on top
	copy: 'M10 9h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1zM15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4',
	// A pushpin, head up, point down
	pin: 'M9 4h6M10 4v5l-3 4h10l-3-4V4M12 13v7',
	// A sticky note with its corner turned up
	note: 'M4 4h16v10l-6 6H4zM14 20v-6h6',
	search: 'M20 20l-4.35-4.35M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0',
	// A screen on its stand, a machine that runs agents
	computer:
		'M5 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM8 20h8M12 16v4',
	// The clock's face is the schedule ring's circle
	clock: 'M12 8v4l2.5 2.5M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0',
	again: 'M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5',
	// A bin and its lid, for what deletes; × only closes
	trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
	// Six teeth and an open hub, few enough to stay a gear at 16px
	settings:
		'M9.69 5.66L10.24 2.92L13.76 2.92L14.31 5.66L16.34 6.83L18.98 5.93L20.75 8.99L18.65 10.83L18.65 13.17L20.75 15.01L18.98 18.07L16.34 17.17L14.31 18.34L13.76 21.08L10.24 21.08L9.69 18.34L7.66 17.17L5.02 18.07L3.25 15.01L5.35 13.17L5.35 10.83L3.25 8.99L5.02 5.93L7.66 6.83ZM14.25 12a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0',
}

export const Icon = (props) =>
	html`<svg
		class="icon"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d=${() => paths[props.name]} />
	</svg>`
