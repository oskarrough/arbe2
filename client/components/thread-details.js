/** Details and tools for the thread on screen, or the one about to start. */
import html from '@solidjs/html'
import { createMemo, createSignal, For, Show } from 'solid-js'
import { statusReason } from '../../modules/thread-status/lines.js'
import { lasted } from '../time.js'
import { Icon } from './icons.js'
import { Panes } from './panes.js'
import { Sections } from './sections.js'
import { openSide, PageTabs, sideSection, SideToggle } from '../side.js'
import { api, feedView } from '../feed.js'
import { colorOf } from '../hues.js'
import {
	forkedFrom,
	homeBot,
	inboxQuestions,
	setMentionsOnly,
	renameThread,
	threadOf,
	threadRows,
	regenerateTitle,
	retitling,
} from '../lists.js'
import { people } from '../messages.js'
import { archiveThread, family, newThreadTools, openThread, setNewThreadTools } from '../router.js'
import { server } from '../server.js'
import { formatAgent, shortLabel } from '../agent.js'
import { Prompt, BotSettings, botThreadIds, ForgetBot } from './bot.js'
import { sidebarFold } from './panel-toggle.js'
import {
	SectionToggle,
	ThreadListLink,
	previewThreads,
	stateOf,
	ThreadItem,
	urgency,
} from './thread-list.js'
import { Switch } from './dot.js'
import { messagesOnly, setMessagesOnly } from './thread-view.js'
import { PiSource } from './pi-sessions.js'
import { ThreadInsights } from './thread-insights.js'
import { threadSpent } from './usage.js'
import { openTaskForm, ThreadTasks, threadTasks } from './schedule.js'
import { agent, folderOf, openPicker, unpickBot } from './composer.js'
import { EditInPlace } from './edit-in-place.js'
import { Sure } from './sure.js'
import { Busy, busy } from '../busy.js'
import { CheckoutDetails } from './checkouts.js'

const threadsFold = sidebarFold('arbe.details-threads-shut')

/** A reason's line without the word its dot already says: how long it's been working, what it answered, why it failed */
const withoutStatus = (reason, line) =>
	['working', 'done', 'failed'].includes(reason.kind)
		? line.replace(/^(Working|Answered|Failed)(: | · )?/, '') || undefined
		: line

/** Show the live branches by default. Opening the fold brings back the quiet threads in tree order. */
function PieceItem(props) {
	const hidden = () => props.piece.threads.length - props.piece.preview.length
	const root = () =>
		props.open || props.piece.preview.length ? props.piece.root : props.piece.lead
	return html`<${ThreadItem}
			thread=${() => props.piece.root.thread}
			state=${() => root().state}
			note=${() => (props.piece.root.hasReason ? props.piece.root.note : root().note)}
			statusLabel=${() => root().label}
			address=${() => props.piece.root.address}
			count=${hidden}
			open=${() => props.open}
			onFold=${(event) => props.onFold(event)}
		/>
		<${For} each=${() => (props.open ? props.piece.threads : props.piece.preview)}>
			${(member) =>
				html`<${ThreadItem}
					thread=${() => member.thread}
					state=${() => member.state}
					statusLabel=${() => member.label}
					note=${() => member.note}
					address=${() => member.address}
					depth=${() => member.level}
				/>`}
		<//>`
}

/**
 * A thread's details as a page of the side column, the same list for a thread and a bot's home, built as Settings is:
 * its threads, its scheduled tasks, widgets, settings and Insights, each a row with its count or total that opens its own
 * page in the column, with ‹ back. Above the rows, up to five live threads. A bot's settings add the bot's own.
 */
export function DetailsPage(props) {
	const id = () => props.id
	const here = createMemo(
		() => id() && (threadOf(id()) ?? threadRows().archived.find((row) => row.id === id())),
	)
	const bot = () => homeBot(id())
	const archive = busy(() => archiveThread(id(), !here()?.archived))
	// A bot's home is named for it already, so only who else is there; each once, as an ask's line names them
	const removable = createMemo(() =>
		(here()?.agents ?? []).filter(
			({ to, visiting }) =>
				!visiting && to?.home && to.home !== id() && homeBot(to.home)?.dreams !== id(),
		),
	)
	const members = () => [
		...new Map(
			[
				...(people[id()] ?? []),
				...(here()?.agents ?? []).filter((agent) => !agent.visiting).map((agent) => agent.name),
			]
				.filter((name) => name !== bot()?.name && !removable().some((agent) => agent.name === name))
				.map((name) => [shortLabel(name), name]),
		).values(),
	]
	const parentOf = (member) => {
		const thread = threadOf(member)
		return thread?.parent ?? forkedFrom(thread)
	}
	/**
	 * The thread's own line of descent: ancestors up to the root, itself, and its own descendants.
	 * No siblings or cousins. A root thread's line is still every one of its children.
	 */
	const lineage = () => {
		const ids = family()
		if (!ids.includes(id())) return ids
		const ancestors = new Set()
		for (let above = parentOf(id()); ids.includes(above); above = parentOf(above))
			ancestors.add(above)
		const descendants = new Set()
		const open = [id()]
		while (open.length) {
			const parent = open.pop()
			for (const child of ids)
				if (!descendants.has(child) && parentOf(child) === parent) {
					descendants.add(child)
					open.push(child)
				}
		}
		return ids.filter(
			(member) => member === id() || ancestors.has(member) || descendants.has(member),
		)
	}
	const setPage = (section) => openSide(id(), 'details', section)
	/** Every thread around this one: the bot's, or the thread's own line without itself */
	const others = createMemo(() =>
		bot()
			? botThreadIds(bot())
			: lineage()
					.filter((member) => member !== id())
					.filter(threadOf),
	)
	const statusRows = feedView(
		() =>
			id() &&
			others().length &&
			server().modules.includes('thread-status') &&
			`thread-status/${id()}`,
	)
	const reasons = createMemo(() => new Map(statusRows().map((row) => [row.id, row.reason])))
	const questions = createMemo(
		() => new Map(inboxQuestions.toReversed().map((item) => [item.thread, item.question])),
	)
	const memberOf = (thread, level) => {
		const reason = reasons().get(thread.id)
		const state = stateOf(thread)
		const note =
			reason && reason.kind !== 'idle'
				? withoutStatus(
						reason,
						statusReason(
							reason,
							reason.since && (lasted(reason.since) || '<1m'),
							reason.kind === 'thread' ? threadOf(reason.thread)?.title : undefined,
						),
					)
				: state === 'waiting'
					? questions().get(thread.id)?.data?.body?.trim().split('\n')[0]
					: thread.unread?.answers[0].opening
		const label = reason
			? undefined
			: state === 'waiting' && thread.agents.some((agent) => agent.status === 'working')
				? 'Still working'
				: level && state === 'working'
					? 'Working'
					: undefined
		return {
			thread,
			level,
			state,
			note,
			label,
			address: reason?.address,
			hasReason: Boolean(reason),
			waitingForThread: reason?.kind === 'thread',
		}
	}
	const preview = createMemo(() => previewThreads(others()))
	/**
	 * The threads around this one as pieces of work: each thread whose parent isn't among them, with everything
	 * under it. Sort by the most urgent member, then by latest activity. Keep the path to each live
	 * member visible, even when the thread that asked it has gone quiet.
	 */
	const pieces = () => {
		const list = others().map(threadOf)
		const ids = new Set(list.map((thread) => thread.id))
		const children = Map.groupBy(
			list.filter((thread) => ids.has(parentOf(thread.id))),
			(thread) => parentOf(thread.id),
		)
		const under = (thread, level) => {
			const member = memberOf(thread, level)
			const childrenBelow = (children.get(thread.id) ?? []).flatMap((child) =>
				under(child, level + 1),
			)
			const visible =
				member.waitingForThread ||
				['working', 'waiting', 'offline', 'error'].includes(member.state) ||
				childrenBelow.some((child) => child.visible)
			return [{ ...member, visible }, ...childrenBelow]
		}
		return list
			.filter((thread) => !ids.has(parentOf(thread.id)))
			.map((thread) => {
				const [root, ...threads] = under(thread, 0)
				const lead = threads.reduce(
					(best, member) =>
						urgency(member.state) < urgency(best.state) ||
						(member.state === best.state && member.thread.latest > best.thread.latest)
							? member
							: best,
					root,
				)
				return {
					root,
					threads,
					lead,
					preview: threads.filter((member) => member.visible),
					latest: Math.max(root.thread.latest, ...threads.map((member) => member.thread.latest)),
				}
			})
			.sort((a, b) => urgency(a.lead.state) - urgency(b.lead.state) || b.latest - a.latest)
	}
	/** Pieces opened to show their quiet branches too */
	const [unfolded, setUnfolded] = createSignal(new Set())
	const fold = (id) =>
		setUnfolded((open) => {
			const next = new Set(open)
			if (!next.delete(id)) next.add(id)
			return next
		})
	const pieceItem = (piece) =>
		html`<${PieceItem}
			piece=${() => piece}
			open=${() => unfolded().has(piece.root.thread.id)}
			onFold=${(_event) => fold(piece.root.thread.id)}
		/>`
	const scheduling = () => server().modules.includes('schedule')
	const tasks = threadTasks({
		get thread() {
			return scheduling() ? id() : null
		},
	})
	const spent = threadSpent(() => (server().modules.includes('insights') ? id() : null))
	/** Where its agent works and what it may use */
	const place = () => html`
		<h3>Folder</h3>
		<p class="folder" title="The model picker moves it">
			${() => folderOf(id()) ?? 'Its runner’s own'}
		</p>
		<${Show} when=${() => server().modules.includes('checkouts')}>
			<${CheckoutDetails} thread=${id()} />
		<//>
		<h3>Tools</h3>
		<${Tools} thread=${id()} />
	`
	const settings = () =>
		html`<div class="thread-settings" data-thread=${id()}>
			<${Show} when=${() => server().modules.includes('pi-sessions')}>
				<${PiSource} thread=${id()} />
			<//>
			<${Show} when=${() => !bot()}
				><${Title} thread=${id()} title=${() => here()?.title ?? ''}
			/><//>
			<div class="hands">
				<${Switch}
					title="Hide tool calls and other activity for a clearer conversation."
					on=${() => messagesOnly(id())}
					onToggle=${(on) => setMessagesOnly(id(), on)}
					><span>Messages only</span><//
				>
			</div>
			<${Show} when=${() => members().length > 1 || removable().length}>
				<h3>In this thread</h3>
				<p id="members">
					<${For} each=${() => members()}>
						${(name, index) => [
							() => (index() ? ', ' : ''),
							html`<span title=${() => name} style=${() => colorOf(name)}
								>${() => shortLabel(name)}</span
							>`,
						]}
					<//>
				</p>
				<${For} each=${removable}>
					${(member) => {
						const remove = busy(async () => {
							const thread = id()
							const home = member.to.home
							await api(`/api/threads/${thread}/remove-bot`, { home })
							unpickBot(thread, home)
						})
						return html`<div class="thread-bot">
							<span style=${() => colorOf(member.name)}>${() => member.name}</span>
							<${Sure}
								class="ghost small"
								ask="Remove?"
								disabled=${() => remove.state() === 'busy'}
								onConfirm=${(_event) => remove()}
							>
								<${Busy} state=${remove.state}>Remove from thread<//>
							<//>
						</div>`
					}}
				<//>
			<//>
			<${Show}
				when=${bot}
				keyed
				fallback=${html`<h3>Model</h3>
					<button
						type="button"
						class="thread-model"
						onClick=${(event) => openPicker(event.currentTarget)}
					>
						${() => (agent(id()) ? formatAgent(agent(id())) : 'Pick a model')}
					</button>
					<button
						type="button"
						class="ghost small prompt-link"
						onClick=${(_event) => setPage('prompt')}
					>
						See what the agent gets
					</button>
					${place()}`}
				>${(found) =>
					html`<${BotSettings}
						bot=${() => found}
						place=${() => place()}
						onPrompt=${(_event) => setPage('prompt')}
					/>`}<//
			>
			<${Show} when=${() => !bot()}>
				<${Sure}
					class="archive"
					title=${() => (here()?.archived ? 'Bring this thread back' : 'Move it out of the list')}
					disabled=${() => archive.state() === 'busy'}
					onConfirm=${(_event) => archive()}
					><${Busy} state=${archive.state}
						>${() => (here()?.archived ? 'Unarchive this thread' : 'Archive this thread')}<//
					><//
				>
			<//>
			<${Show} when=${bot} keyed>${(found) => html`<${ForgetBot} bot=${() => found} />`}<//>
		</div>`
	// Keep these pages mounted while work in other threads changes the list of sections.
	const settingsSection = createMemo(() => {
		id()
		return { id: 'settings', label: 'Settings', page: settings }
	})
	const promptSection = createMemo(() => {
		id()
		return {
			id: 'prompt',
			parent: 'settings',
			label: bot() ? 'What the bot gets' : 'What the agent gets',
			page: () => html`<${Prompt} bot=${bot} thread=${id} />`,
		}
	})
	const insightsSection = createMemo(() => {
		id()
		return {
			id: 'insights',
			label: 'Insights',
			note: spent,
			page: () =>
				html`<${ThreadInsights} thread=${id} tasks=${() => (scheduling() ? tasks().length : 0)} />`,
		}
	})
	const widgets = feedView(
		() => id() && server().modules.includes('html') && `html-widgets/${id()}`,
	)
	const sections = () =>
		[
			others().length && {
				id: 'threads',
				label: 'Threads',
				listed: false,
				page: () =>
					html`<ul class="thread-family">
						<${For} each=${pieces}>${pieceItem}<//>
					</ul>`,
			},
			scheduling() && {
				id: 'tasks',
				label: 'Scheduled tasks',
				note: () => String(tasks().length || ''),
				actions: () =>
					html`<button
						type="button"
						class="ghost small"
						aria-label="New task"
						title="New task"
						onClick=${(_event) => openTaskForm(id())}
					>
						<${Icon} name="plus" />
					</button>`,
				page: () =>
					html`<${ThreadTasks} thread=${id()} />
						<${Show} when=${() => !tasks().length}><p class="mute">No tasks yet.</p><//>`,
			},
			widgets().length && {
				id: 'widgets',
				label: 'Widgets',
				note: () => String(widgets().length),
				page: () =>
					html`<ul class="rows">
						<${For} each=${widgets}
							>${({ name, title }) =>
								html`<li>
									<button
										type="button"
										class="row"
										onClick=${() => openThread(id(), { widget: name })}
									>
										<div>
											<span>${title}</span>${title !== name && html`<small>${name}</small>`}
										</div>
										<${Icon} name="expand" />
									</button>
								</li>`}<//
						>
					</ul>`,
			},
			settingsSection(),
			promptSection(),
			server().modules.includes('insights') && insightsSection(),
		].filter(Boolean)
	return html`
		<aside class="side thread-details" aria-label="Thread details">
			<${Show}
				when=${id}
				fallback=${html`<${Panes}
					title="New thread"
					head=${html`<${PageTabs} id=${id()} />`}
					closer=${(_) => html`<${SideToggle} id=${id()} />`}
				>
					<h2>New thread</h2>
					<${Tools} />
				<//>`}
			>
				<${Sections}
					title="Details"
					sections=${sections}
					open=${() => sideSection(id())}
					onOpen=${setPage}
					wide=${false}
					search=${false}
					head=${html`<${PageTabs} id=${id()} />`}
					closer=${(_) => html`<${SideToggle} id=${id()} />`}
					onClose=${(_event) => openSide(id(), null)}
					above=${html`<${Show} when=${() => others().length}>
						<h2 class="thread-heading"><${SectionToggle} label="Threads" fold=${threadsFold} /></h2>
						<ul class="thread-family" hidden=${threadsFold.shut}>
							<${For} each=${preview}
								>${(thread) => html`<${ThreadItem} thread=${() => thread} address=${() => reasons().get(thread.id)?.address} />`}<//
							>
							<${ThreadListLink}
								label="All threads"
								count=${() => others().length}
								onOpen=${(_event) => setPage('threads')}
							/>
						</ul>
					<//>`}
				/>
			<//>
		</aside>
	`
}

function Title(props) {
	// The model writes a new one, and the request answers once it's written or why it wasn't; till then the button turns
	const [failed, setFailed] = createSignal('')
	const regenerate = busy(
		() => {
			setFailed('')
			return regenerateTitle(props.thread)
		},
		{ onError: (failure) => setFailed(`No new title: ${failure.message}`) },
	)
	const asking = () => regenerate.state() === 'busy' || retitling().has(props.thread)
	const state = () => (retitling().has(props.thread) ? 'busy' : regenerate.state())
	return html`<h2 class="thread-title">
			<${EditInPlace}
				class="bare"
				aria-label="Thread title"
				title="Rename this thread"
				value=${() => props.title}
				onSave=${(next) => renameThread(props.thread, next)}
			/>
			<${Show} when=${() => server().modules.includes('auto-title') && !homeBot(props.thread)}>
				<button
					type="button"
					class="ghost small"
					aria-label=${() => (asking() ? 'Writing a new title' : 'New title')}
					title=${() => (asking() ? 'Writing a new title…' : 'Ask the model for a new title')}
					disabled=${asking}
					onClick=${(_event) => regenerate()}
				>
					<${Busy} state=${state}><${Icon} name="again" /><//>
				</button>
			<//>
		</h2>
		<${Show} when=${failed}>
			<small class="title-failed" role="alert">${failed}</small>
		<//>`
}

function Tools(props) {
	const tools = () => (props.thread ? threadOf(props.thread)?.tools : newThreadTools())
	const save = (path, body) => api(`/api/threads/${props.thread}/${path}`, body)
	const apply = (list) => {
		const tools = list?.length ? list : null
		if (props.thread) return save('tools', { tools })
		setNewThreadTools(tools)
	}
	const here = () => props.thread && threadOf(props.thread)
	return html`
		<div class="hands">
			<${Switch}
				on=${() => !!tools()}
				title="Its agents read and ask, but can’t edit files or run commands"
				onToggle=${(on) => apply(on ? HANDS_OFF : null)}
				><span>Hands off</span><//
			>
			<${EditInPlace}
				placeholder="every tool"
				aria-label="Thread tools"
				spellcheck="false"
				class="tools"
				title="tools, as pi --tools takes them: read,send or -write,-edit,-bash"
				value=${() => (tools() ?? []).join(',')}
				onSave=${(next) => apply(next.split(/[\s,]+/).filter(Boolean))}
			/>
		</div>
		<${Show} when=${() => here() && !homeBot(props.thread)}>
			<div class="hands">
				<${Switch}
					on=${() => !!here().mentionsOnly}
					title="Only @mentions and named recipients get an answer; replies already on their way finish"
					onToggle=${(on) => setMentionsOnly(props.thread, on)}
					><span>Answer only when mentioned</span><//
				>
			</div>
		<//>
		<${Show} when=${() => typeof here()?.memory === 'boolean'}>
			<div class="hands">
				<${Switch} on=${() => here().memory} onToggle=${(on) => save('memory', { on })}
					><span>Memory</span><//
				>
			</div>
		<//>
	`
}

const HANDS_OFF = ['-write', '-edit', '-bash']
