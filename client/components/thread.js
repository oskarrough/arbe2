/** A thread owns its message subscription while it is on screen. */
import html from '@solidjs/html'
import { Icon } from './icons.js'
import {
	createEffect,
	createMemo,
	onCleanup,
	createProjection,
	createRoot,
	createSignal,
	createStore,
	For,
	getOwner,
	onSettled,
	runWithOwner,
	Show,
	Switch,
	Match,
	untrack,
} from 'solid-js'
import { api, caughtUp, feedView, subscribeView, url as houseUrl } from '../feed.js'
import { colorOf, tintOf } from '../hues.js'
import {
	archivedThreads,
	askerOf,
	bots,
	dismissQuestion,
	familyOf,
	forkedFrom,
	forksIn,
	homeBot,
	homeOf,
	inboxQuestions,
	sidebarReady,
	threadOf,
	threadRows,
	titleOf,
	shownTitle,
} from '../lists.js'
import {
	earlier,
	entries,
	loadEarlier,
	pagers,
	people,
	keepFailed,
	prependOlder,
	retrySend,
	sendMessage,
	watchThread,
} from '../messages.js'
import {
	besideKey,
	closeWidget,
	closeColumn,
	columnAddress,
	columns,
	current,
	followThread,
	fork,
	hrefOf,
	newThreadTools,
	openBeside,
	openThread,
	page,
} from '../router.js'
import { isPerson, me, server } from '../server.js'
import { addressOf, widgetLink } from '../address.js'
import { authorLabel, doing, setDoing, shortLabel, unmarked } from '../agent.js'
import {
	Activity,
	answersIn,
	conversations,
	cutOf,
	Exchange,
	heardAgents,
	litIn,
	newestCut,
	timesOf,
	Turn,
	turnsOf,
} from './run.js'
import { agoNow, Break, Stamp } from '../time.js'
import { appendQuote, Composer } from './composer.js'
import { selectedIn } from '../desktop.js'
import { copyText } from '../copy-text.js'
import { menuBelow, withMenu } from './menu.js'
import { threadMenu } from './thread-list.js'
import { Dot } from './dot.js'
import { ImportPiSession } from './pi-sessions.js'
import { Notice, report } from './notice.js'
import { requestKey } from '../request-key.js'
import { Busy, busy } from '../busy.js'
import { imageKey, imageUrl, lightboxes } from '../images.js'
import { markdown, questionLine, questionRest } from '../markdown.js'
import { messageDiagrams } from '../mermaid.js'
import { inboxBeside, onPhone, openSide, SideToggle, sideOf, toggleSide } from '../side.js'
import { NotesRow, noteToggle } from '../../modules/notes/client.js'
import { HtmlRow, PinButton } from '../../modules/html/client.js'
import { ScheduledRun, ScheduledTaskSet, ThreadTasks } from './schedule.js'
import {
	messagesOnly as messagesOnlyIn,
	setMessagesOnly,
	PIPELINE,
	stageOn,
} from './thread-view.js'
import { MESSAGE_STAGES, runStages, storedRows } from '../rows.js'
import { askEntry } from '../full-entry.js'

/** Same items, same order, by reference: lets a `.filter`/`.map` that recomputes on an unrelated change keep the
 * array it last returned, instead of a fresh-but-equal one that reruns every reader of it. */
const sameItems = (a, b) => a.length === b.length && a.every((item, i) => item === b[i])

/** A folded summary's text, without the literal <summary> wrapper tags some memories still carry */
const stripSummaryTag = (text) =>
	(text ?? '').replace(/^\s*<\/?summary>\s*\n?/im, '').replace(/\n\s*<\/?summary>\s*$/im, '')

/** Its first line of words, without the markdown around them, to stand for it folded */
const firstLine = (text) =>
	(
		stripSummaryTag(text)
			.split('\n')
			.find((line) => line.trim()) ?? ''
	)
		.replace(/^\s*(#+|[-*>]|\d+\.)\s*/, '')
		.replace(/[*_`]/g, '')
		.trim()

/** A memory line over messages the agent hasn't summarized yet, whose lines open from the server */
const unsummarized = (row) => row.text.includes('not summarized yet')

/** The message a row's `li` carries as `data-entry`: its own, else an exchange's answer, else its question; a group's newest that has one */
const entryOf = (row) =>
	row.group
		? row.group.map(entryOf).findLast((id) => id !== undefined)
		: (row.entry?.id ?? row.answer?.id ?? row.question?.id)

/** Each asked thread's first message, the question, and its answer if it had one yet, for the home of the bot it asks; `null` when it isn't one */
const [questions, setQuestions] = createStore({}, { shallow: true })
/** Each thread's runs of a task that starts a new thread each run, as `?ran` last read them, newest 50 */
const [runs, setRuns] = createStore({}, { shallow: true })
/** Each asked thread's latest look, with its status then; an unanswered one is looked at again when that moves */
const fetched = new Map()
/** Rows a thread opens on; as many more come each time you scroll near the top */
const SHOWN = 40

export function Thread(props) {
	/** An archived thread isn't in the open list, so its row comes from the archived one */
	const thread = createMemo(
		() => threadOf(props.id) ?? archivedThreads.find((row) => row.id === props.id),
	)
	const messages = () => entries[props.id] ?? []
	const messagesOnly = () => messagesOnlyIn(props.id)
	const forks = createMemo(() => (messagesOnly() ? new Map() : forksIn(props.id)), {
		equals: (before, after) =>
			before.size === after.size &&
			[...after].every(([key, ids]) => before.has(key) && sameItems(before.get(key), ids)),
	})
	/** Each message's position in the thread, from 0, as memory counts them */
	const positions = createMemo(() => new Map(messages().map((entry, at) => [entry.id, at])))
	/** In a bot's home, the threads others asked it in: it's their one agent, and they started outside its family. A room has more than one. */
	const askedHere = createMemo(
		() => {
			if (messagesOnly()) return []
			const bot = homeBot(props.id)
			if (!bot) return []
			const family = new Set(familyOf(props.id).map((member) => member.id))
			return threadRows().open.filter(
				(other) =>
					other.parent !== null &&
					!family.has(other.id) &&
					other.agents.length === 1 &&
					other.agents[0].name === bot.name,
			)
		},
		{ equals: sameItems },
	)
	// Fetched once, and again while unanswered each time the asked thread's status moves, as it does when the answer lands:
	// every thread that moved in one read
	createEffect(
		() =>
			askedHere()
				.filter((other) => questions[other.id] !== null && !questions[other.id]?.answer)
				.map((other) => `${other.id} ${other.status}`),
		(seen) => {
			const looks = new Map()
			for (const [id, status] of seen.map((key) => key.split(' '))) {
				if (fetched.get(id)?.status === status) continue
				const look = { status }
				fetched.set(id, look)
				looks.set(id, look)
			}
			if (!looks.size) return
			api(`/api/threads/${props.id}/bots?asked=${[...looks.keys()].join(',')}`)
				.then((found) => {
					for (const { thread, question, answer } of found) {
						const id = String(thread)
						// A look that a newer one overtook would write what it saw over what that one found
						if (fetched.get(id) !== looks.get(id)) continue
						// Asked a moment ago, its question may not be in yet; the next look asks again
						if (!question) {
							fetched.delete(id)
							continue
						}
						setQuestions((all) => {
							all[id] = question.data.from ? { question, answer: answer ?? undefined } : null
						})
					}
				})
				.catch(report)
		},
	)
	/** The threads under this one, where a task that starts a new thread each run has its runs */
	const under = createMemo(
		() =>
			!props.id || homeBot(props.id) || !server().modules.includes('schedule')
				? []
				: threadRows().open.filter((other) => other.parent === props.id),
		{ equals: sameItems },
	)
	const widgets = feedView(
		() => props.id && server().modules.includes('html') && `html-widgets/${props.id}`,
	)
	const pickWidget = (event) => {
		const id = props.id
		const items = widgets().map(({ name, title }) => ({
			label: title,
			run: () => openThread(id, { widget: name }),
		}))
		if (items.length === 1) items[0].run()
		else menuBelow(event.currentTarget, items)
	}
	/** Its tasks, while it has no agent of its own to write to, as a task's thread that starts a new thread each run doesn't */
	const tasksHere = feedView(() =>
		props.id &&
		!homeBot(props.id) &&
		server().modules.includes('schedule') &&
		thread()?.agents.length === 0
			? `schedule/${props.id}`
			: null,
	)
	/**
	 * A task's thread, where each run starts a thread of its own: there's no one here to write to, so its foot is the
	 * task, to edit or run now, and a follow-up goes in a run's thread, whose agent did the work
	 */
	const taskThread = () =>
		thread()?.agents.length === 0 &&
		!homeBot(props.id) &&
		((runs[props.id]?.length ?? 0) > 0 || (tasksHere() ?? []).some((task) => task.to))
	/** Runs still waiting for their first answer; until the read lands, any child could be one */
	let waiting = null
	/** The latest read, so an older one that answers late can't put back what a newer one dropped */
	let reading = 0
	// Read once there's a thread under it, and again each time one comes or goes or a run not yet answered moves
	createEffect(under, (children, previous) => {
		if (!children.length) return
		// Archiving a thread can make room for an older run among the newest 50.
		if (
			children.length === previous?.length &&
			children.every(
				(child, index) =>
					child.id === previous[index].id &&
					(child.status === previous[index].status || waiting?.has(child.id) === false),
			)
		)
			return
		const id = props.id
		const read = ++reading
		waiting = null
		api(`/api/threads/${id}/schedule?ran`)
			.then((found) => {
				if (read !== reading) return
				waiting = new Set(found.filter((run) => !run.answer).map((run) => run.thread))
				setRuns((all) => void (all[id] = found))
			})
			.catch(report)
	})
	const [unfolded, setUnfolded] = createSignal(false)
	/** Whether this thread's feed has sent its first page since it opened, so the messages on hand aren't a stale page */
	const [fed, setFed] = createSignal({ arrived: () => false })
	const [openedGaps, setOpenedGaps] = createStore({})
	/** Where the messages on screen start: the oldest one, while there are more before it */
	const start = createMemo(() =>
		earlier[props.id] ? (messages().find((entry) => !entry.sending)?.id ?? 0) : -Infinity,
	)
	/** Each agent's turns and cuts, worked out again only when its own conversation grows, not when a message lands */
	const owner = getOwner()
	const memos = new Map()
	const perConversation = (conversation) => {
		if (!memos.has(conversation))
			runWithOwner(owner, () =>
				memos.set(conversation, {
					turns: createMemo(() => turnsOf(conversation)),
					cut: createMemo(() => cutOf(conversation)),
					times: createMemo(() => timesOf(conversation)),
				}),
			)
		return memos.get(conversation)
	}
	/** The newest compaction's cut, once the messages on screen reach it */
	const cut = createMemo(() => {
		if (messagesOnly()) return null
		const newest = newestCut(
			(thread()?.agents ?? []).map((agent) => perConversation(agent.conversation).cut()),
		)
		return newest && newest.at >= start() ? newest : null
	})
	/** Scrolled near the top, the rows above come, then the page before, unless what's above is folded into memory lines */
	const nearTop = () => {
		if (!list || scrollMode.kind === 'gliding' || list.scrollTop >= list.clientHeight) return
		const first = rows.findIndex((row) => row.at >= effectiveFrom())
		const top = first < 0 ? rows.length : first
		if (top > 0) {
			hold()
			return setShownFrom(rows[Math.max(0, top - SHOWN)].at)
		}
		if (earlier[props.id] && (!cut() || unfolded())) loadEarlier(props.id)
	}
	/** Each row as last built, by key, so one that didn't change is handed back as the same object */
	let built = new Map()
	/**
	 * The thread's messages with each agent turn after the last message its delivery held, and a live one while it works,
	 * shaped by rows.js's stages
	 */
	const rows = createProjection(
		() => {
			const all = messages()
			const agents = thread()?.agents ?? []
			/** When a message was written: its own time, else, from before messages carried one, when its agent answered it or was asked by it */
			const timeOf = (entry) => {
				if (entry.data.createdAt) return Date.parse(entry.data.createdAt)
				const answer = entry.data.answer
				if (answer) return perConversation(answer.conversation).times().said.get(answer.entry)
				const times = agents
					.map((agent) => perConversation(agent.conversation).times().asked.get(entry.id))
					.filter((time) => time !== undefined)
				return times.length ? Math.min(...times) : undefined
			}
			const newest = cut()
			const from = start()
			const ctx = {
				id: props.id,
				messages: all,
				agents,
				doing: doing[props.id],
				turnsOf: (conversation) => perConversation(conversation).turns(),
				timeOf,
				forks: forks(),
				answerOf: answersIn(all),
				askedHere: askedHere(),
				// An archived run leaves the thread list, and its row with it
				runs: (runs[props.id] ?? []).filter((run) => threadOf(run.thread)),
				questions,
				dismissed: thread()?.dismissed ?? [],
				cut: newest,
				unfolded: unfolded(),
				// Only what lies among the messages on screen; older rows come with their page
				inPage: (row) => row.at >= from,
			}
			const rows = messagesOnly()
				? runStages(storedRows(ctx), ctx, MESSAGE_STAGES)
				: runStages(storedRows(ctx), ctx, PIPELINE, stageOn)
			// The diff skips a row handed back as the same object, so an update costs the rows it touched
			const next = new Map()
			const keep = (row) => {
				const before = built.get(row.key)
				for (const field of ['activity', 'group'])
					if (row[field]) {
						row[field] = row[field].map(keep)
						if (before?.[field] && sameItems(row[field], before[field])) row[field] = before[field]
					}
				const same =
					before &&
					Object.keys(row).length === Object.keys(before).length &&
					Object.keys(row).every((key) => row[key] === before[key])
				const kept = same ? before : row
				next.set(row.key, kept)
				return kept
			}
			const reused = rows.map(keep)
			built = next
			return reused
		},
		[],
		{ key: 'key' },
	)
	// A cut among the messages on screen comes whole; one sent cut before they reached it is asked for, and waited on
	createEffect(
		() => (fed().arrived() && /** @type {any} */ (cut())?.partial) || null,
		(partial) => {
			if (partial) askEntry(partial.agent, partial.at)
		},
	)
	/** The list waits for its messages, each agent's conversation, the views that say who's who (you, the owner, the
	 * bots) and a whole summary at its cut, so it shows folded and with your messages on your side at once instead of shifting */
	const ready = () =>
		sidebarReady() &&
		!(fed().arrived() && /** @type {any} */ (cut())?.partial) &&
		!!entries[props.id] &&
		!!thread() &&
		thread().agents.every((agent) => conversations[agent.conversation])
	/**
	 * Where the rows on screen start, by `at`: a thread opens on its newest SHOWN rows, and those above come in as you
	 * scroll up, so a long thread costs its end, not all it has. `null` until the viewer has scrolled.
	 */
	const [shownFrom, setShownFrom] = createSignal(null)
	/**
	 * Where they started before any scroll: the newest SHOWN once the first rows are laid out, then stays put so a
	 * message landing below adds a row instead of moving the top. A memo instead of an effect-set signal, so it never
	 * tears against `onScreen` reading the same settle.
	 */
	const initialFrom = createMemo((prev) => {
		if (prev !== undefined || !ready()) return prev
		// A thread shorter than that shows all it has, and a row that comes in later above, like a task's run, too
		if (rows.length) return rows.length > SHOWN ? rows.at(-SHOWN).at : -Infinity
		return messages().length && !messagesOnly() ? undefined : -Infinity
	})
	const effectiveFrom = () => shownFrom() ?? initialFrom() ?? -Infinity
	const onScreen = createMemo(
		() => (ready() ? rows.filter((row) => row.at >= effectiveFrom()) : []),
		// `.filter` builds a fresh array even when it holds the same rows; equal, it reruns nobody
		{ equals: sameItems },
	)
	// A page with only side exchanges has no row to resize or scroll to bring in the page before it.
	createEffect(
		() => messagesOnly() && fed().arrived() && ready() && !onScreen().length,
		(empty) => {
			if (empty) requestAnimationFrame(nearTop)
		},
	)
	/** Every image in the messages loaded so far, in order, each with the message it came in */
	const images = createMemo(
		() =>
			messages().flatMap((entry) =>
				entry.data.withdrawn
					? []
					: (entry.data.images ?? []).map((image) => ({ image, entry: entry.id })),
			),
		// A fresh wrapper per image every run; equal by what they hold, a message without images leaves the lightbox be
		{
			equals: (a, b) =>
				a.length === b.length &&
				a.every((row, i) => row.entry === b[i].entry && row.image === b[i].image),
		},
	)
	const [viewing, setViewing] = createSignal(null)
	/** A message's own row, if it has one here rather than inside an ask line or folded into memory */
	const holds = (row, entry) =>
		row.entry?.id === entry ||
		row.answer?.id === entry ||
		row.question?.id === entry ||
		row.incoming?.some((question) => question.id === entry) ||
		!!row.group?.some((one) => holds(one, entry))
	const rowOf = (entry) => rows.find((row) => holds(row, entry))
	/** The thread's open questions, as the Inbox has them */
	const asking = createMemo(() => inboxQuestions.filter((item) => item.thread === props.id), {
		equals: sameItems,
	})
	/** The Matrix rooms this thread's answers go to, with the matrix module on */
	const [matrixRooms, setMatrixRooms] = createSignal(
		/** @type {{ room: string, name: string, server?: string }[]} */ ([]),
	)
	createEffect(
		() => (server().modules.includes('matrix') ? props.id : undefined),
		(id) => {
			setMatrixRooms([])
			if (id)
				api(`/api/threads/${id}/matrix`).then(
					({ rooms }) => setMatrixRooms(rooms),
					() => {},
				)
		},
	)
	/** Scrolls to a message's row, bringing it on screen first if it's above the rows shown; `instant` in a thread just
	 * opened, still laying out, where a smooth scroll would be cut short */
	const showRow = (entry, behavior = /** @type {ScrollBehavior} */ ('smooth')) => {
		const row = rowOf(entry)
		if (row) revealRow(row, row.at < effectiveFrom() && row.at, behavior)
	}
	/** Scrolls to a row already found; `from` is its `at` when it's above the rows shown and they have to start there first */
	const revealRow = (row, from, behavior, result = undefined) => {
		if (from !== false) {
			hold()
			setShownFrom(from)
		}
		let frames = 0
		const look = () => {
			if (result) {
				const turn = resultTurn(row, result)
				if (!turn || !list) return
				if (row.activity) {
					const first = row.activity[0]
					const group = list?.querySelector(
						`[data-activity-turn="${CSS.escape(String(first.turn?.delivery ?? first.key))}"] > details`,
					)
					if (group) group.open = true
				}
				const fold = list?.querySelector(`[data-turn="${turn.delivery}"] > details`)
				if (fold) fold.open = true
				const call = fold?.querySelector(`[data-result="${result}"] > details`)
				if (call) call.open = true
				if (call || fold?.querySelector(':scope > :not(summary, ol)')) {
					unfollow.get(list)?.()
					return reveal((call ?? fold).querySelector('summary'), behavior)
				}
			} else {
				const element = list?.querySelector(`:scope > li[data-entry="${entryOf(row)}"]`)
				if (element) return reveal(element, behavior)
			}
			if (++frames < 60) requestAnimationFrame(look)
			else if (result) report(new Error('Could not open this tool call'))
		}
		requestAnimationFrame(look)
	}
	const titleMenu = () => props.id && threadMenu(props.id, { open: false })
	let list,
		room,
		followed,
		sizes,
		changes,
		/** One scroll mode at a time: following, gliding, holding, anchoring, or detached. */
		scrollMode = { kind: 'following' },
		/** Your last message's row and how much of the view the answer gets under it, decided once when you send */
		answerRoom = null,
		/** Temporary padding added under a closed <details> near the bottom */
		padded = false,
		bottom = (_rows = true) => {},
		hold = () => {},
		startGlide = () => {}
	const setScrollMode = (next) => {
		if (scrollMode.kind === 'gliding') scrollMode.cancel()
		scrollMode = next
	}
	const atBottom = () =>
		Boolean(list && list.scrollTop + list.clientHeight >= list.scrollHeight - 4)
	/** Back from a glide, hold or anchor: following if the view ends at the bottom, else left where the reader is */
	const settle = () => setScrollMode({ kind: atBottom() ? 'following' : 'detached' })
	const settleAfterLayout = (mode) =>
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				if (scrollMode === mode) settle()
			}),
		)
	onSettled(() => () => {
		setScrollMode({ kind: 'detached' })
		sizes?.disconnect()
		changes?.disconnect()
	})
	/** Marks the thread read for me, but only while I'm actually looking: a hidden tab shouldn't clear the dot for an answer nobody saw */
	const readIfVisible = (id) => {
		if (document.visibilityState === 'visible') api(`/api/threads/${id}/read`, {}).catch(report)
	}
	// New messages arriving on the `thread/<id>` feed: stick to bottom on your own send, and mark read for others'
	createEffect(
		() => {
			const id = props.id
			const last = (entries[id] ?? []).findLast((entry) => !entry.sending)
			return id && last ? `${id}:${last.id}:${last.voice}` : null
		},
		(latest, previous) => {
			if (!latest || !previous || latest.split(':')[0] !== previous.split(':')[0]) return
			const [id, , voice] = latest.split(':')
			if (voice === 'mine' && scrollMode.kind === 'detached') setScrollMode({ kind: 'following' })
			readIfVisible(Number(id))
		},
	)
	createEffect(
		() => props.id,
		(id) => {
			if (!id) return
			let asking = null
			const messages = watchThread(id)
			let agents = subscribeView(`agents/${id}`, { heard: heardAgents })
			/** Agents' turns as far back as message `from`: the wider view comes in before the narrower one goes */
			const reachBack = async (from) => {
				const name = `agents/${id}?from=${from}`
				const wider = subscribeView(name, { heard: heardAgents })
				await caughtUp(name, 0)
				agents.release()
				agents = wider
			}
			pagers.set(id, (all) => {
				// Asked for all of it, every row shows, even those already here
				if (all) setShownFrom(-Infinity)
				if (!earlier[id]) return Promise.resolve()
				if (asking) return asking.then(() => all && loadEarlier(id, true))
				const oldest = (entries[id] ?? []).find((entry) => !entry.sending)?.id
				if (oldest === undefined) return Promise.resolve()
				asking = (async () => {
					const found = await api(`/api/threads/${id}?before=${oldest}${all ? '&all' : '&last=50'}`)
					await reachBack(all ? 0 : (found.entries[0]?.id ?? 0))
					hold()
					prependOlder(id, found.entries, all ? false : Boolean(found.earlier))
					// The reader's scroll asked for it, so it comes in now, even with no scrollbar to scroll again
					requestAnimationFrame(nearTop)
				})()
					.catch(report)
					.finally(() => {
						asking = null
					})
				return asking
			})
			setFed({ arrived: messages.arrived })
			setScrollMode({ kind: 'following' })
			setShownFrom(null)
			answerRoom = null
			padded = false
			if (room) room.style.height = '0px'
			readIfVisible(id)
			const onVisible = () => readIfVisible(id)
			document.addEventListener('visibilitychange', onVisible)
			// Its messages stay, so coming back shows them at once while the feed catches up.
			return () => {
				messages.release()
				agents.release()
				pagers.delete(id)
				document.removeEventListener('visibilitychange', onVisible)
				setDoing((work) => {
					delete work[id]
				})
			}
		},
	)
	// After the effect above opens the thread at its end. A message asked for from a link or a search: everything before it loaded, the memory lines that hold it
	// unfolded, then its row, or a notice why there's none
	createEffect(
		() => {
			const target = wanted()[props.id]
			const result = typeof target === 'object' ? target.result : null
			const message = typeof target === 'number' ? target : null
			// Once the feed's first page replaced any kept from before, and the rows on screen have their first window, so
			// a jump above it moves the window, not the other way round
			// Its row and whether there's more above are read too, so unfolding or a page that brought nothing goes on
			if (!((message || result) && fed().arrived() && ready() && initialFrom() !== undefined))
				return null
			const row = result ? rows.find((row) => resultTurn(row, result)) : rowOf(message)
			return {
				message,
				result,
				loaded: result ? !!row : messages().some((entry) => entry.id === message),
				row,
				from: !!row && row.at < effectiveFrom() && row.at,
				folded: cut() && !unfolded(),
				earlier: Boolean(earlier[props.id]),
			}
		},
		(asked) => {
			if (!asked) return
			const { message, loaded, row, from, folded, earlier: more } = asked
			if (asked.result && !row && folded) return void setUnfolded(true)
			if (!loaded && more) return void loadEarlier(props.id, true)
			if (!loaded) {
				shown(props.id)
				if (asked.result) return report(new Error('This tool call is not shown in the thread'))
				api(`/api/messages/${message}?thread=${props.id}`).then(
					({ entry }) =>
						report(
							new Error(
								entry.data.withdrawn
									? `${authorLabel(entry.data.author)} took that message back`
									: "That message isn't shown in this thread",
							),
						),
					report,
				)
				return
			}
			if (!row && folded) return void setUnfolded(true)
			shown(props.id)
			if (!row) return report(new Error('That message has no row of its own here to show'))
			revealRow(row, from, 'instant', asked.result)
		},
	)
	// What you send keeps some of the view free under it, so the answer fills that without moving anything, and what came before stays in sight
	createEffect(
		() => messages().at(-1)?.sending,
		(mine) => {
			if (!mine || !list) return
			padded = false
			const row = [...list.querySelectorAll(':scope > li.mine')].at(-1) ?? null
			answerRoom = row ? { sent: row, reserve: null } : null
			startGlide()
		},
	)
	/** Following the bottom watches the list's real size: a row added or growing, an image loading, the list itself resized */
	const follow = (list) => {
		unfollow.set(list, () => {
			answerRoom = null
			setScrollMode({ kind: 'detached' })
		})
		const fill = () => {
			if (!answerRoom) return
			// Your message comes back from the server as a new row
			if (!answerRoom.sent.isConnected)
				answerRoom.sent = [...list.querySelectorAll(':scope > li.mine')].at(-1) ?? null
			if (!answerRoom.sent) {
				answerRoom = null
				return void (room.style.height = '0px')
			}
			const style = getComputedStyle(list)
			const top = Number.parseFloat(style.paddingTop)
			const seen = list.clientHeight - top - Number.parseFloat(style.paddingBottom)
			const offset = (element, edge) =>
				element.getBoundingClientRect()[edge] - list.getBoundingClientRect().top + list.scrollTop
			const end = offset(room, 'top')
			// Measured from the room by layout, so your message sliding in doesn't move what it's measured against
			const mine = end - (room.offsetTop - answerRoom.sent.offsetTop - answerRoom.sent.offsetHeight)
			// Space already left under your message, from an answer shorter than its room, is enough when it's a good part of the
			// view; otherwise enough that your message rises to the top with the answer's page under it
			if (answerRoom.reserve === null) {
				// Less what your message itself took, so the room gives that back and nothing moves
				const growth = Math.max(0, list.scrollHeight - (followed ?? list.scrollHeight))
				const left = end + room.offsetHeight - mine - growth
				answerRoom.reserve =
					left >= 0.4 * seen
						? left
						: Math.max(0.4 * seen, seen - answerRoom.sent.offsetHeight - 2 * top)
			}
			const under = answerRoom.reserve
			// A short thread already has the room, below the view's own end
			const short = mine + under <= top + seen
			const free = short ? 0 : Math.max(0, mine + under - end)
			room.style.height = `${free}px`
			if (free) return
			// The answer outgrew the room: the view stays where it is, and following picks up again once you scroll to the end
			answerRoom = null
			if (!short) setScrollMode({ kind: 'detached' })
		}
		/** The line you tap holds still: what opens grows downward, and what closes near the end leaves room under it until something new comes */
		list.addEventListener(
			'click',
			(event) => {
				const summary = event.target.closest?.('summary')
				if (!summary || !list.contains(summary)) return
				const details = summary.parentElement
				const was = details.open
				const next = { kind: 'holding', summary, top: summary.getBoundingClientRect().top }
				setScrollMode(next)
				const release = () => settleAfterLayout(next)
				// A line fills in once it hears its own toggle, so the hold lasts until that has been laid out
				details.addEventListener('toggle', release, { once: true })
				// A click that toggled nothing, like a link in the line, lets go at once
				requestAnimationFrame(() => {
					if (details.open === was) {
						details.removeEventListener('toggle', release)
						release()
					}
				})
			},
			true,
		)
		const keep = () => {
			if (!scrollMode.summary.isConnected) return settle()
			const shift = scrollMode.summary.getBoundingClientRect().top - scrollMode.top
			const short = list.scrollTop + shift + list.clientHeight - list.scrollHeight
			if (short > 0) {
				room.style.height = `${room.offsetHeight + short}px`
				padded = true
			}
			if (shift) list.scrollTop += shift
			followed = list.scrollHeight
		}
		/**
		 * The first row in view before an earlier page goes on top, and where its end sat; it stays there until that page is
		 * laid out. Its end, since its author's name goes once the row above it is theirs too.
		 */
		hold = () => {
			// A tall window can fetch older rows on open. Keep following the bottom as new messages catch up.
			if (scrollMode.kind === 'following') return
			const edge = list.getBoundingClientRect().top
			const row = [...list.children].find((row) => row.getBoundingClientRect().bottom > edge)
			if (!row) return
			const next = { kind: 'anchoring', row, bottom: row.getBoundingClientRect().bottom }
			setScrollMode(next)
			settleAfterLayout(next)
		}
		startGlide = () => {
			setScrollMode({ kind: 'following' })
			fill()
			if (scrollMode.kind !== 'following') {
				followed = list.scrollHeight
				return
			}
			const target = list.scrollHeight
			const distance = target - list.clientHeight - list.scrollTop
			if (distance > 1 && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
				const done = () => {
					if (scrollMode.kind !== 'gliding' || scrollMode.done !== done) return
					const landedNearTarget = list.scrollTop + list.clientHeight >= target - 4
					const grown = list.scrollHeight > target
					if (landedNearTarget && grown) list.scrollTop = list.scrollHeight
					settle()
					followed = list.scrollHeight
				}
				const timer = setTimeout(done, 1000)
				list.addEventListener('scrollend', done, { once: true })
				setScrollMode({
					kind: 'gliding',
					done,
					cancel: () => {
						clearTimeout(timer)
						list.removeEventListener('scrollend', done)
					},
				})
				list.scrollTo({ top: target, behavior: 'smooth' })
			} else {
				list.scrollTop = target
			}
			followed = list.scrollHeight
		}
		/** `rows`: whether a row changed size, not just the composer, the header or the list's own height */
		bottom = (rows = true) => {
			if (scrollMode.kind === 'anchoring') {
				if (!scrollMode.row.isConnected) {
					settle()
				} else {
					list.scrollTop += scrollMode.row.getBoundingClientRect().bottom - scrollMode.bottom
					followed = list.scrollHeight
					return rows && nearTop()
				}
			}
			if (scrollMode.kind === 'holding') return keep()
			if (padded && !answerRoom) room.style.height = '0px'
			padded = false
			fill()
			if (scrollMode.kind === 'following') list.scrollTop = list.scrollHeight
			followed = list.scrollHeight
			// The keyboard, its suggestions and a growing draft resize the view, not what's in it: only the reader's scroll
			// or the rows themselves bring the page above in, so typing never moves the list
			if (rows) nearTop()
		}
		sizes = new ResizeObserver((resized) => {
			const column = list.parentElement
			const header = column.querySelector(':scope > header')
			// The composer and a task's thread's foot take turns under the rows
			changes.observe(column, { childList: true })
			const compose = column.querySelector(':scope > :is(form.compose, footer.task-foot)')
			const height = (element) => {
				if (!element) return 0
				sizes.observe(element)
				if (!element.getClientRects().length) return 0
				const style = getComputedStyle(element)
				return (
					element.getBoundingClientRect().height +
					Number.parseFloat(style.marginTop) +
					Number.parseFloat(style.marginBottom)
				)
			}
			column.style.setProperty('--thread-top', `${height(header)}px`)
			column.style.setProperty('--compose-height', `${height(compose)}px`)
			bottom(resized.some(({ target }) => target.parentElement === list && target !== room))
		})
		sizes.observe(list)
		changes = new MutationObserver((records) => {
			for (const change of records)
				for (const row of change.addedNodes) if (row.nodeType === 1) sizes.observe(row)
		})
		changes.observe(list, { childList: true })
	}
	/** One row as the thread shows it */
	const renderRow = (row) => html`
		<${Show} when=${() => row().break}>
			<${Break} kind=${() => row().break} time=${() => row().time} />
		<//>
		<${Switch}
			fallback=${() => html`
				<${Message}
					thread=${() => props.id}
					at=${() => (earlier[props.id] ? undefined : positions().get(row().entry.id))}
					row=${row}
					asking=${() => asking().find((item) => item.question.id === row().entry.id)}
				/>
			`}
		>
			<${Match} when=${() => row().cut}>
				<li class="cut mute">
					<button type="button" onClick=${() => setUnfolded((on) => !on)}>
						${() =>
							(unfolded() ? 'fold again: ' : 'unfold: ') +
							(row().memory
								? 'above here the agent reads the memory lines'
								: 'above here the agent reads a summary')}
					</button>
				</li>
			<//>
			<${Match} when=${() => row().line}>
				<li class="line" title=${() => `messages ${row().at} to ${row().at + row().n - 1}`}>
					<details>
						<summary
							onClick=${() => {
								if (unsummarized(row()))
									api(`/api/threads/${props.id}/memory?zoom=${row().at},${row().n}`).then(
										(opened) =>
											setOpenedGaps((all) => {
												all[row().key] =
													opened.message ?? opened.lines.map((line) => line.text).join('\n')
											}),
									)
							}}
						>
							<small>${() => firstLine(row().text)}</small>
						</summary>
						<div
							class="body markdown"
							innerHTML=${() => markdown(stripSummaryTag(openedGaps[row().key] ?? (unsummarized(row()) ? 'Opening…' : row().text)), links)}
						/>
					</details>
				</li>
			<//>
			<${Match} when=${() => row().noted}>
				<${NotesRow}
					step=${() => row().noted}
					agent=${() => row().agent}
					thread=${() => props.id}
				/>
			<//>
			<${Match} when=${() => row().placement}>
 <li><${PinButton} offer=${() => row().placement.result.details.pin}/></li>
 <//>
 <${Match} when=${() => row().rendered}>
				<${HtmlRow} onThread=${followWidget} step=${() => row().rendered} thread=${() => props.id} />
			<//>
			<${Match} when=${() => row().voice === 'run'}>
				<${ScheduledRun} data=${() => row().entry.data} entry=${() => row().entry.id} />
			<//>
			<${Match} when=${() => row().scheduled}>
				<${ScheduledTaskSet} step=${() => row().scheduled} agent=${() => row().agent} />
			<//>
			<${Match} when=${() => row().activity || row().drew || row().changed}>
				<${Activity}
					thread=${() => props.id}
					rows=${() => row().activity ?? [row()]}
					name=${() => row().name}
					agent=${() => row().agent}
				/>
			<//>
			<${Match} when=${() => row().ask || row().asked || row().group}>
				<li
					class=${() => ({ exchange: true, handed: litIn(props.id, row().answer?.id) })}
					data-entry=${() => entryOf(row())}
				>
					<${Exchange} thread=${() => props.id} row=${() => row()} />
				</li>
			<//>
			<${Match} when=${() => row().turn || row().live}>
				<${Turn}
					thread=${() => props.id}
					agent=${() => row().agent}
					turn=${() => row().turn}
					live=${() => row().live}
					name=${() => row().name}
				/>
			<//>
		<//>
	`
	return html`
		<article
			ref=${(element) => lightboxes.set(element, (image) => setViewing(image))}
			data-thread=${() => props.id}
			class=${() => [
				'thread',
				{
					current: current() === props.id,
					'hands-off': !!(props.id ? thread()?.tools : newThreadTools()),
				},
			]}
		>
			<header>
				<h2 class="title">
					<button
						type="button"
						class="ghost thread-name"
						title="Thread details and tools"
						aria-pressed=${() => String(sideOf(props.id)?.key === 'details')}
						style=${() => tintOf(props.id)}
						onClick=${() =>
							current() !== props.id ? openThread(props.id) : toggleSide(props.id, 'details')}
						ref=${withMenu(titleMenu)}
					>
						<span
							>${() => (props.id ? shownTitle(props.id, titleOf(props.id)) : 'New thread')}</span
						>
						<${Show} when=${() => props.id}><${Dot} state=${() => thread()?.status} /><//>
					</button>
				</h2>
				<div class="thread-tools">
					<${Show} when=${() => widgets().length > 0}>
						<button
							type="button"
							class="ghost widget-toggle"
							title="Widgets"
							aria-label="Widgets"
							onClick=${pickWidget}
						>
							<${Icon} name="widgets" />
						</button>
					<//>
					${noteToggle(() => props.id)}
				</div>
				<${Show} when=${() => columns().length > 1 || inboxBeside()}>
					<button
						type="button"
						class="ghost round close"
						title="Close"
						aria-label="Close"
						onClick=${() => closeColumn(props.id)}
					>
						<${Icon} name="close" />
					</button>
				<//>
				<${Show} when=${() => !sideOf(props.id)}>
					<${SideToggle} id=${() => props.id} />
				<//>
			</header>
			<${Show} when=${() => !props.id && server().modules.includes('pi-sessions')}>
				<${ImportPiSession} />
			<//>
			<${Show} when=${() => props.id}>
				<ul
					ref=${(el) => {
						list = el
						follow(el)
					}}
					onScroll=${() => {
						// Only a scroll at the height we last followed is the reader's; one from content moving under them keeps following
						if (
							list.scrollHeight === followed &&
							(scrollMode.kind === 'following' || scrollMode.kind === 'detached')
						)
							settle()
						nearTop()
					}}
					aria-label="Messages"
				>
					<${Show} when=${() => props.id && !ready()}
						><li class="mute asking">Asking for messages…</li><//
					>
					<${Show}
						when=${() => ready() && !messagesOnly() && homeBot(props.id)?.instructions === ''}
					>
						<li class="mute">
							${() =>
								`${homeBot(props.id).name} has no instructions yet. ` +
								`Talk to ${homeBot(props.id).name} and find out who it is.`}
						</li>
					<//>
					<${Show} when=${() => ready() && !earlier[props.id] && matrixRooms().length}>
						<li class="mute">
							in Matrix:${' '}<${For} each=${matrixRooms}
								>${(/** @type {any} */ room, /** @type {any} */ i) =>
									html`${() => (i() ? ', ' : '')}<a
											href=${`https://matrix.to/#/${encodeURIComponent(room.room)}${room.server ? `?via=${encodeURIComponent(room.server)}` : ''}`}
											target="_blank"
											rel="noopener noreferrer"
											>${room.name}</a
										>`}<//
							>
						</li>
					<//>
					<${Show}
						when=${() => ready() && !messagesOnly() && !earlier[props.id] && forkedFrom(thread())}
					>
						<li class="mute">
							forked from${' '}<${ThreadLink} id=${() => forkedFrom(thread())}
								>${() => titleOf(forkedFrom(thread()))}<//
							>
						</li>
					<//>
					<${Show}
						when=${() => current() === props.id && server().modules.includes('html') && page().widget}
						keyed
					>
						${(name) => html`<${HtmlRow} onThread=${followWidget} thread=${() => props.id} widget=${() => ({ thread: props.id, name })} onDismiss=${closeWidget} />`}
					<//>
					<${For} each=${onScreen} keyed=${(row) => row.key}>${renderRow}<//>
					<${Show}
						when=${() => messagesOnly() && thread()?.agents.some((agent) => agent.status === 'working')}
					>
						<li role="status"><small>Working…</small></li>
					<//>
					<li class="room" aria-hidden="true" ref=${(el) => (room = el)}></li>
				</ul>
			<//>
			<${Show} when=${taskThread} fallback=${() => html`<${Composer} thread=${() => props.id} />`}>
				<footer class="task-foot"><${ThreadTasks} thread=${() => props.id} /></footer>
			<//>
			<${Lightbox}
				images=${images}
				image=${viewing}
				onPick=${setViewing}
				hasRow=${(entry) => !!rowOf(entry)}
				showRow=${showRow}
			/>
		</article>
	`
}

/** A message's or run's author, above it, in the colour of `home`, their bot, or a person's own; with `to`, whom it answers */
export const Name = (props) => html`
	<small title=${() => props.author}
		><span
			style=${() => tintOf(props.home) || (isPerson(props.author) ? colorOf(props.author) : '')}
			>${() => authorLabel(props.author)}</span
		><${Show} when=${() => props.to}
			>${' to '}<span style=${() => colorOf(props.to)}>${() => shortLabel(props.to)}</span><//
		></small
	>
`

/** A pick the director didn't make itself: it failed, or model picks are off, and the thread's agent answers instead */
const PICK_WENT_WRONG = /^(Pick failed|Model picks are off)/

/** One message as the thread's projection describes it: its `row` says whose voice, which name to show and to whom */
function Message(props) {
	const row = () => props.row
	const entry = () => row().entry
	const arriving = untrack(
		() => entry().sentAt != null && performance.now() - entry().sentAt < 1000,
	)
	const data = () => entry().data
	const byPerson = () =>
		(row().voice === 'mine' || row().voice === 'said') && isPerson(row().author)
	const mine = () => byPerson() && row().author === me()
	const person = () => byPerson() && row().author !== me()
	const name = () => (person() ? row().author : row().name)
	const href = () =>
		entry().sending ? undefined : messageHref(props.thread, entry().id, columnAddress())
	const forkHere = busy(() => fork(props.thread, entry().id))
	const withdraw = busy(() => api(`/api/threads/${props.thread}/withdraw`, { entry: entry().id }))
	const retry = busy(() => retrySend(props.thread, data().key))
	/** The director's pick says why only from the menu, unless it went wrong: then it shows by itself */
	const [pickShown, setPickShown] = createSignal(false)
	const pickWentWrong = () => PICK_WENT_WRONG.test(row().picked ?? '')
	/** Its menu: the selection, else the whole message, quoted or copied, and its fork */
	const messageMenu = (element) => {
		const text = selectedIn(element) || data().body || ''
		const { thread } = props
		const link = href()
		return [
			text.trim() ? { label: 'Quote', run: () => appendQuote(thread, text) } : null,
			text.trim() ? { label: 'Copy', run: () => copyText(text) } : null,
			link ? { label: 'Copy link', run: () => copyText(link) } : null,
			null,
			entry().sending || row().waiting ? null : { label: 'Fork from here', run: () => forkHere() },
			row().picked && !pickWentWrong()
				? {
						label: pickShown() ? "Hide the director's pick" : "Show the director's pick",
						run: () => setPickShown((was) => !was),
					}
				: false,
		]
	}
	const embed = createMemo(
		() => server().modules.includes('html') && !data().error && widgetLink(data().body, houseUrl),
	)
	const crossed = () => ['sent', 'received'].includes(row().voice)
	return html`
		<li
			data-message=${() => props.at}
			data-entry=${() => entry().id}
			ref=${withMenu(
				(element, target) => (target.closest('img, a[href]') ? undefined : messageMenu(element)),
				// Hold the padding or footer for the message menu, the words to select them.
				(element, target) => target === element || target.closest('.foot'),
			)}
			class=${() => ({
				sending: arriving,
				handed: litIn(props.thread, entry().id),
				exchange: crossed(),
				failed: row().failed,
				mine: mine(),
				person: person(),
				waiting: row().waiting,
				same: row().voice === 'said' && !name() && !row().asks,
				question: !!row().asks,
				open: row().asks === 'open',
			})}
		>
			<${Switch}
				fallback=${html`
					<${Show}
						when=${() => row().asks}
						fallback=${html`
							<${Show} when=${name}>
								<${Name} author=${name} home=${() => homeOf(data())} to=${() => row().to} />
							<//>
						`}
					>
						<small class="meta" title=${() => data().author}
							><span style=${() => tintOf(homeOf(data()))}>${() => authorLabel(data().author)}</span
							>${() => (row().asks === 'open' ? ' asks you' : ' asked you')}<${Show}
								when=${() => row().answeredBy}
								>${', answered by '}<span
									style=${() => (isPerson(row().answeredBy) ? colorOf(row().answeredBy) : '')}
									>${() => authorLabel(row().answeredBy)}</span
								><//
							><${Show} when=${() => row().asks === 'withdrawn'}
								>${() => `, withdrawn: ${row().withdrawnFor}`}<//
							></small
						>
					<//>
					<${Switch} fallback=${() => html`<${Body} data=${() => data()} />`}>
						<${Match} when=${embed}>
							<a
								href=${() => data().body.trim()}
								onClick=${(event) => {
									if (event.shiftKey || event.altKey || besideKey(event)) return
									event.preventDefault()
									openThread(embed().thread, { widget: embed().name })
								}}
								>${() => `${embed().name} · ${titleOf(embed().thread)}`}</a
							>
						<//>
						<${Match} when=${() => row().clamp}
							><${Clamp}><${Body} data=${() => data()} /><//
						><//>
					<//>
					<${Images} images=${() => data().images} />
					<${Show} when=${() => row().answering?.length}>
						<div class="links mute">
							${() =>
								`answering ${row()
									.answering.map((name) => `“${name}”`)
									.join(', ')}`}
						</div>
					<//>
				`}
			>
				<${Match} when=${crossed}>
					<${Exchange} thread=${() => props.thread} row=${row} />
				<//>
				<${Match} when=${() => props.asking}>
					<${QuestionCard} item=${() => props.asking} />
				<//>
				<${Match} when=${() => row().voice === 'stopped'}>
					<div class="links mute">${() => `stopped by ${shortLabel(data().author)}`}</div>
				<//>
			<//>
			<${Show} when=${() => row().failed}>
				<div class="links">
					<span class="bad">${() => entry().error}</span>
					<button
						class="ghost small"
						title="Send it again"
						disabled=${() => retry.state() === 'busy'}
						onClick=${(_e) => retry()}
					>
						<${Busy} state=${retry.state}>retry<//>
					</button>
				</div>
			<//>
			<${Show} when=${() => pickWentWrong() || (row().picked && pickShown())}>
				<div
					class="links mute"
					title=${() => (data().to?.length ? 'The director chose whom this asks' : 'Nobody was asked, and why')}
				>
					${() => (data().to?.length ? 'director picked ' : 'asked nobody: ')}
					<${For} each=${() => data().to ?? []}
						>${(name) => html`<span style=${() => colorOf(name)}>${() => authorLabel(name)}</span>: `}<//
					>${() => row().picked}
				</div>
			<//>
			<${For} each=${() => row().forks ?? []}
				>${(id) => html`
					<${Show} when=${() => threadOf(id) && !threadOf(id).archived}>
						<div class="links">
							<${ThreadLink} id=${id}>${() => `forked → ${titleOf(id)}`}<//>
						</div>
					<//>
				`}<//
			>
			<${Show} when=${() => row().waiting}>
				<button
					class="ghost small fork withdraw"
					aria-label="Take back this message"
					title="Take it back"
					disabled=${() => withdraw.state() === 'busy'}
					onClick=${(_e) => withdraw()}
				>
					<${Busy} state=${withdraw.state}><${Icon} name="close" /><//>
				</button>
			<//>
			<div class="foot">
				<${Stamp}
					href=${href}
					onClick=${followMessage}
					time=${() => row().time}
					note=${() =>
						row().picked
							? `Director picked ${data().to?.length ? data().to.map(shortLabel).join(', ') : 'nobody'}: ${row().picked}`
							: undefined}
				/>
				<${Show} when=${() => !entry().sending && !row().waiting}>
					<button
						class="ghost small fork"
						title="A new thread from this message"
						disabled=${() => forkHere.state() === 'busy'}
						onClick=${(_e) => forkHere()}
					>
						<${Busy} state=${forkHere.state}>fork<//>
					</button>
				<//>
			</div>
		</li>
		<${Show} when=${embed}>
			<${HtmlRow} onThread=${followWidget} thread=${() => props.thread} widget=${embed} />
		<//>
	`
}

/**
 * A long message folded to its first lines, fading out over a Show more; only when it really runs past them, measured as it
 * lays out. Each starts folded, and stays as you leave it while it's on screen.
 */
function Clamp(props) {
	const [open, setOpen] = createSignal(false)
	const [long, setLong] = createSignal(false)
	let box, sizes, fold
	onSettled(() => {
		sizes = new ResizeObserver(() => {
			// Folded, the box is cut at its max height; open, it's measured against the height it had folded
			if (!open()) fold = box.clientHeight
			setLong(box.scrollHeight > fold + 1)
		})
		sizes.observe(box)
		return () => sizes.disconnect()
	})
	return html`
		<div class=${() => ({ clamp: true, open: open(), long: long() })} ref=${(el) => (box = el)}>
			${() => props.children}
		</div>
		<${Show} when=${long}>
			<button class="ghost small more" onClick=${() => setOpen((was) => !was)}>
				${() => (open() ? 'Show less' : 'Show more')}
			</button>
		<//>
	`
}

/** A thread a message mentions by title, archived ones too; the newest of that title */
const byTitle = createRoot(() =>
	createMemo(() => {
		const titled = new Map()
		const { open, archived } = threadRows()
		for (const row of [...open, ...archived]) if (!titled.has(row.title)) titled.set(row.title, row)
		return titled
	}),
)
const threadLink = (title) => {
	const thread = byTitle().get(title)
	return thread && { href: hrefOf(thread.id), id: thread.id, title }
}

/** A bot or person a message @mentions, in their colour; mentions match names ignoring case, as `mentioned` does */
const botColor = (name) => {
	const lower = name.toLowerCase()
	const bot = bots.find((bot) => bot.name.toLowerCase() === lower)
	if (bot) return tintOf(bot.home)
	if (server().settings?.owner?.toLowerCase() === lower) return colorOf(server().settings.owner)
	const person = Object.values(people)
		.flat()
		.find((one) => one.startsWith('~') && unmarked(one).toLowerCase() === lower)
	return person ? colorOf(person) : ''
}

/** What message markdown links: threads by title, bots by name */
const links = { threadLink, botColor }

/** Each thread's list → what stops it following its bottom */
const unfollow = new WeakMap()
/** Scrolls a message's row into the middle of its thread and lights it a moment, as a link or search result does;
 * the thread stops following its bottom, so rows still landing don't take it away */
function reveal(row, behavior = /** @type {ScrollBehavior} */ ('smooth')) {
	unfollow.get(row.parentElement)?.()
	row.scrollIntoView({ block: 'center', behavior })
	row.classList.add('handed')
	setTimeout(() => row.classList.remove('handed'), 1500)
}

/** The message each thread is asked to show, by thread id, until its column has shown it or said why it can't */
const [wanted, setWanted] = createSignal(/** @type {Record<number, number|{result:number}>} */ ({}))
const resultTurn = (row, result) =>
	(row.activity ?? [row]).find((item) =>
		item.turn?.steps.some((step) => step.result?.at === result),
	)?.turn
export function showResult(thread, result) {
	if (onPhone()) openSide(thread, null)
	if (messagesOnlyIn(thread)) setMessagesOnly(thread, false)
	setWanted((all) => ({ ...all, [thread]: { result } }))
}
/** Shown once: the address lets go of the message too, so a later reload opens the thread at its newest */
const shown = (thread) => {
	setWanted((all) => {
		const { [thread]: _done, ...rest } = all
		return rest
	})
	const here = new URL(location.href)
	if (Number(here.searchParams.get('thread')) !== thread || !here.searchParams.has('message'))
		return
	here.searchParams.delete('message')
	history.replaceState(history.state, '', here)
}

/**
 * Opens a thread on one message, by its entry id, from anywhere: its column loads what it needs, unfolds memory lines
 * that hold it, scrolls there and lights it, or says why it can't. `beside`, in a column beside the ones on screen.
 */
export function showMessage(thread, message, { beside = false } = {}) {
	if (beside) openBeside(thread)
	else {
		openThread(thread, { backTo: untrack(page).kind === 'inbox' ? 'inbox' : null })
		const here = new URL(location.href)
		here.searchParams.set('message', String(message))
		history.replaceState(history.state, '', here)
	}
	setWanted((all) => ({ ...all, [thread]: message }))
}

export function followWidget(thread, message) {
	if (message) showMessage(thread, message)
	else openThread(thread)
}

const plainClick = (event) =>
	!event.button && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey

/** A link in message or Inbox text. Dragging selects words, clicking follows the link. */
export function followTextLink(event) {
	const link = event.target.closest('a[href]')
	if (!link) return
	// Releasing a selection inside one link also fires a click on that link.
	if (event.detail && plainClick(event) && selectedIn(link)) return event.preventDefault()
	if (link.dataset.thread) followThread(event, Number(link.dataset.thread))
	else if (
		link.origin === location.origin &&
		/^\/api\/threads\/\d+\/images\/\d+-\d+$/.test(link.pathname)
	)
		openImage(event, { url: link.pathname })
	else followMessage(event)
}

/** A click on a link to a message, `?thread=12&message=34`, in this house: that message, beside with Ctrl or Cmd */
export function followMessage(event) {
	const link = event.target.closest('a[href]')
	if (!link || event.shiftKey || event.altKey) return false
	const href = new URL(link.href, location.href)
	const address = href.origin === location.origin && addressOf(href.search)
	if (!address?.thread) return false
	event.preventDefault()
	showMessage(address.thread, address.message, { beside: besideKey(event) })
	return true
}

/** A message's link, including the split when copied from a column */
export const messageHref = (thread, message, split = '') => {
	const href = new URL(`${hrefOf(thread)}&message=${message}`, location.href)
	if (split) href.searchParams.set('columns', split)
	return href.href
}

// A link to a message, loaded or come back to with Back or Forward, opens there
const linked = () => {
	const address = addressOf(location.search)
	if (address?.thread) setWanted((all) => ({ ...all, [address.thread]: address.message }))
}
linked()
addEventListener('popstate', linked)

/**
 * An open question, the same card in the Inbox and in its thread: who asks, the question whole, its options and pick
 * quiet, an answer field with Send inside it, and ✕ to dismiss.
 */
export function QuestionCard(props) {
	const data = () => props.item.question.data
	const [text, setText] = createSignal('')
	const from = Symbol('question answer')
	let last
	const respond = busy(
		async (body) => {
			if (body === undefined) return dismissQuestion(props.item).catch(report)
			const { thread, question } = props.item
			const to = askerOf(props.item)
			if (!to || !body.trim()) return
			if (last?.body !== body) last = { body, key: requestKey() }
			// The box empties as the answer shows in the thread; a failed one comes back to it if it's still empty
			setText('')
			try {
				await sendMessage(thread, last, { ...last, to: [to], re: [question.id], steer: true })
			} catch (error) {
				if (!text().trim()) setText(body)
				else keepFailed(thread, last, { ...last, to: [to], re: [question.id], steer: true }, error)
				throw error
			}
		},
		{ onError: (error) => report(error, from) },
	)
	const waiting = () => respond.state() !== ''
	const unavailable = () => waiting() || !askerOf(props.item)
	/** Its first line: the thread's title in the Inbox, who asks, and when */
	const asked = () =>
		[
			props.thread && titleOf(props.thread),
			shortLabel(data().author),
			agoNow(Date.parse(data().createdAt)),
		]
			.filter(Boolean)
			.join(' · ')
	return html`
		<div class="question-card">
			<div class="question-head">
				<${Show}
					when=${() => props.thread}
					fallback=${html`<span class="question-from" title=${() => data().author}>${asked}</span>`}
				>
					<a
						class="question-from"
						draggable="false"
						href=${() => messageHref(props.thread, props.item.question.id)}
						onClick=${followTextLink}
						title=${() => data().author}
						>${asked}</a
					>
				<//>
				<button
					type="button"
					class="ghost small close"
					title="Close this question without answering it"
					aria-label="Dismiss"
					disabled=${waiting}
					onClick=${() => respond()}
				>
					<${Icon} name="close" />
				</button>
			</div>
			<div class="question-name">
				<${MessageMarkdown} text=${() => questionLine(data().body)} />
			</div>
			<${Show} when=${() => questionRest(data().body)}>
				<div class="question-rest">
					<${MessageMarkdown} text=${() => questionRest(data().body)} />
				</div>
			<//>
			<${Images} images=${() => data().images} />
			<${Notice} from=${from} />
			<form
				class="question-answer"
				onSubmit=${(event) => {
					event.preventDefault()
					if (!unavailable() && text().trim()) void respond(text())
				}}
			>
				<div class="box">
					<input
						type="text"
						placeholder="Write an answer"
						aria-label="Reply to question"
						value=${text}
						onInput=${(event) => setText(event.currentTarget.value)}
						readonly=${waiting}
					/>
					<button
						class="primary send"
						title="Send"
						aria-label="Send"
						onMouseDown=${(event) => event.preventDefault()}
						disabled=${() => unavailable() || !text().trim()}
					>
						<${Icon} name="up" />
					</button>
				</div>
			</form>
		</div>
	`
}

/** What a message says: markdown, except an error, which stays as written. A thread it mentions opens here. */
export const Body = (props) => html`
	<${Show}
		when=${() => !props.data.error}
		fallback=${html`<span class="body">${() => props.data.body}</span>`}
	>
		<${MessageMarkdown} text=${() => props.data.body}
	/><//>
`

export function MessageMarkdown(props) {
	const markup = createMemo(() => {
		const text = props.text ?? ''
		const mermaid = server().modules.includes('mermaid')
		if (props.live && !(mermaid && /(?:`{3,}|~{3,})mermaid\b/i.test(text))) return null
		const rendered = markdown(text, { ...links, mermaid, selectableLinks: true })
		return props.live && !rendered.includes('<pre data-mermaid>') ? null : rendered
	})
	return html`<${Show} when=${() => markup() !== null} fallback=${() => props.text}>
		${() => {
			let draw, element
			let copyButtons = []
			const clearCopyButtons = () => {
				for (const dispose of copyButtons) dispose()
				copyButtons = []
			}
			onCleanup(clearCopyButtons)
			const owner = getOwner()
			createEffect(markup, (markup) => {
				clearCopyButtons()
				draw?.(markup)
				if (element) copyButtons = runWithOwner(owner, () => addCopyButtons(element))
			})
			return html`<div
				class="body markdown"
				ref=${(body) => (draw = messageDiagrams((element = body)))}
				onClick=${followTextLink}
			/>`
		}}<//
	> `
}

/** A Copy button pinned to each code block's top right corner, outside its sideways scroll; gives back what disposes them */
function addCopyButtons(element) {
	return [...element.querySelectorAll('pre:not([data-mermaid])')].map((pre) =>
		createRoot((dispose) => {
			const copy = busy(
				() => copyText(pre.querySelector('code')?.textContent.replace(/\n$/, '') ?? ''),
				{ instant: true },
			)
			const block = document.createElement('div')
			block.className = 'code-block'
			pre.replaceWith(block)
			block.append(
				pre,
				/** @type {Node} */ (
					html`<button
						type="button"
						class="ghost copy-code"
						aria-label="Copy"
						title="Copy"
						onClick=${(_e) => copy()}
					>
						<${Busy} state=${copy.state}><${Icon} name="copy" /><//>
					</button>`
				),
			)
			return dispose
		}),
	)
}

/** A plain click on a thumbnail or a link to a picture opens the nearest thread or Inbox lightbox. */
function openImage(event, image, group = [image]) {
	if (!plainClick(event)) return
	const view = lightboxes.get(event.currentTarget.closest('article.thread'))
	if (!view) return
	event.preventDefault()
	view(image, group)
}

export const Images = (props) => html`
	<${Show} when=${() => props.images?.length}>
		<div class="images">
			<${For} each=${() => props.images}
				>${(image) => {
					// A data URL displays inline, but browsers block opening one as a page: its link gets a blob's once it's
					// pressed or focused; an image by address opens as itself
					let url = image.url
					const link = (event) => {
						if (url) return
						const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0))
						event.currentTarget.href = url = URL.createObjectURL(
							new Blob([bytes], { type: image.mimeType }),
						)
					}
					onCleanup(() => url && !image.url && URL.revokeObjectURL(url))
					return html`<a
						href=${url ?? '#'}
						target="_blank"
						rel="noopener noreferrer"
						aria-label="Open image full size"
						onPointerDown=${link}
						onFocus=${link}
						onClick=${(event) => openImage(event, image, props.images)}
					>
						<img
							src=${() => imageUrl(image)}
							width=${() => image.width}
							height=${() => image.height}
							alt=""
							loading="lazy"
							decoding="async"
						/>
					</a>`
				}}<//
			>
		</div>
	<//>
`

/** How far a swipe has to travel, in px, to change images or close */
const SWIPE = 48

/**
 * A thread's images over the page: the open one large, every image in the thread down the side to pick from, along the
 * foot on a phone. Arrow keys, thumbnails or sideways swipes move between them. Swipe down, press Escape or click
 * beside the image to close. An image from another thread, seen in an ask line, opens on its own.
 */
export function Lightbox(props) {
	let dialog, picture
	const list = createMemo(() => {
		const open = props.image
		if (!open) return []
		const all = props.images
		return all.some((one) => imageKey(one.image) === imageKey(open)) ? all : [{ image: open }]
	})
	const at = createMemo(() =>
		list().findIndex((one) => props.image && imageKey(one.image) === imageKey(props.image)),
	)
	const step = (by) => {
		const next = list()[at() + by]
		if (next) props.onPick(next.image)
	}
	/** The image on screen: the open one once it's decoded, so moving never shows a blank frame */
	const [shown, setShown] = createSignal(null)
	/** The open image and its neighbours, decoded ahead, by their data */
	let decoded = new Map()
	const decode = (image) => {
		const found = decoded.get(imageKey(image))
		if (found) return found
		const element = new Image()
		element.src = imageUrl(image)
		return { element, ready: element.decode().catch(() => {}) }
	}
	createEffect(
		() =>
			[list()[at() - 1], list()[at()], list()[at() + 1]].filter(Boolean).map((one) => one.image),
		(near) => {
			decoded = new Map(near.map((image) => [imageKey(image), decode(image)]))
		},
	)
	let showing = null
	createEffect(
		() => props.image,
		(image) => {
			if (!image) {
				showing = null
				if (dialog.open) dialog.close()
				return
			}
			if (!dialog.open) {
				showing = image
				setShown(image)
				dialog.showModal()
				return
			}
			decode(image).ready.then(() => {
				if (props.image !== image || showing === image) return
				showing = image
				setShown(image)
			})
		},
	)
	const entry = () => list()[at()]?.entry
	const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches
	const fingers = new Map()
	let swipe = null
	let pan = null
	let swiped = false
	let scale = 1
	const endGesture = () => {
		fingers.clear()
		swipe = pan = null
		picture.classList.remove('dragging')
		picture.style.removeProperty('--drag')
	}
	const cancelGesture = () => {
		swiped = true
		endGesture()
	}
	// If the page was already enlarged, leave the browser in charge until it fits again.
	const pageZoomed = () => visualViewport?.scale > 1
	createEffect(shown, (image) => {
		if (!image) return
		const reset = () => {
			if (fingers.size) cancelGesture()
			scale = 1
			picture.firstElementChild.style.removeProperty('transform')
		}
		const update = () => dialog.classList.toggle('page-zoomed', pageZoomed())
		reset()
		update()
		window.addEventListener('resize', reset)
		visualViewport?.addEventListener('resize', update)
		return () => {
			endGesture()
			window.removeEventListener('resize', reset)
			visualViewport?.removeEventListener('resize', update)
		}
	})
	const point = () => {
		const [first, second = first] = fingers.values()
		return {
			x: (first.clientX + second.clientX) / 2,
			y: (first.clientY + second.clientY) / 2,
			distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
		}
	}
	// Start from the image as it is each time a finger joins or leaves. The last finger can pan, never swipe.
	const startPan = () => {
		swiped = true
		picture.style.removeProperty('--drag')
		const start = point()
		const image = picture.firstElementChild
		const bounds = image.getBoundingClientRect()
		const frame = picture.getBoundingClientRect()
		const initial = scale
		const anchorX = start.x - bounds.left - bounds.width / 2
		const anchorY = start.y - bounds.top - bounds.height / 2
		const clamp = (offset, extra) =>
			Math.sign(offset) * Math.min(Math.abs(offset), Math.max(0, extra / 2))
		pan = () => {
			const next = point()
			if (start.distance)
				scale = Math.max(1, Math.min(8, (initial * next.distance) / start.distance))
			// Keep the same spot under the fingers until an edge meets the frame.
			const ratio = scale / initial
			const x = next.x - frame.left - frame.width / 2 - anchorX * ratio
			const y = next.y - frame.top - frame.height / 2 - anchorY * ratio
			const left = clamp(x, bounds.width * ratio - frame.width)
			const top = clamp(y, bounds.height * ratio - frame.height)
			image.style.transform = scale === 1 ? '' : `translate(${left}px, ${top}px) scale(${scale})`
		}
	}
	const onPointerDown = (event) => {
		if (event.isPrimary) swiped = false
		if (event.pointerType === 'mouse' || pageZoomed()) return
		if (!picture.contains(event.target)) {
			if (fingers.size) cancelGesture()
			return
		}
		if (!event.isPrimary && !fingers.size) return cancelGesture()
		fingers.set(event.pointerId, event)
		picture.classList.add('dragging')
		if (fingers.size > 1 || scale > 1) return startPan()
		swipe = { x: event.clientX, y: event.clientY }
	}
	const onPointerMove = (event) => {
		if (!fingers.has(event.pointerId)) return
		fingers.set(event.pointerId, event)
		if (pan) return pan()
		const x = event.clientX - swipe.x
		const y = event.clientY - swipe.y
		if (Math.max(Math.abs(x), Math.abs(y)) > 8) swiped = true
		const sideways = Math.abs(x) > Math.abs(y)
		const edge = (x > 0 && at() === 0) || (x < 0 && at() === list().length - 1)
		picture.style.setProperty(
			'--drag',
			sideways ? `${edge ? x / 4 : x}px` : `0 ${Math.max(0, y)}px`,
		)
	}
	const onPointerUp = (event) => {
		if (!fingers.delete(event.pointerId)) return
		if (fingers.size) return startPan()
		if (pan) return endGesture()
		const x = event.clientX - swipe.x
		const y = event.clientY - swipe.y
		endGesture()
		if (Math.abs(x) > Math.abs(y)) {
			if (Math.abs(x) > SWIPE) step(x < 0 ? 1 : -1)
		} else if (y > SWIPE) dialog.close()
	}
	const onKeyDown = (event) => {
		const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key]
		const to = { Home: 0, End: list().length - 1 }[event.key]
		if (by === undefined && to === undefined) return
		event.preventDefault()
		step(by ?? to - at())
	}
	const goToMessage = () => {
		const at = entry()
		dialog.close()
		props.showRow(at)
	}
	return html`<dialog
		class="lightbox"
		closedby="any"
		autofocus
		aria-label="Images"
		ref=${(element) => (dialog = element)}
		onClose=${() => {
			setShown(null)
			props.onPick(null)
		}}
		onKeyDown=${onKeyDown}
		onPointerDown=${onPointerDown}
		onPointerCancel=${cancelGesture}
		onClick=${(event) => {
			if (swiped) return
			if (event.target === dialog || event.target === picture) dialog.close()
		}}
	>
		<${Show} when=${shown}>
			<div
				class="picture"
				ref=${(element) => (picture = element)}
				onPointerMove=${onPointerMove}
				onPointerUp=${onPointerUp}
			>
				<img src=${() => imageUrl(shown())} alt="" draggable="false" />
			</div>
			<${Show} when=${() => list().length > 1}>
				<ol class="thumbs" aria-label="Image thumbnails">
					<${For} each=${list}
						>${(one, index) => {
							let button
							createEffect(
								() => index() === at(),
								(current) => {
									if (current)
										button?.scrollIntoView({
											block: 'nearest',
											inline: 'nearest',
											behavior: calm() ? 'instant' : 'smooth',
										})
								},
							)
							return html`<li>
								<button
									type="button"
									aria-label=${() => `Image ${index() + 1} of ${list().length}`}
									aria-current=${() => (index() === at() ? 'true' : undefined)}
									ref=${(element) => (button = element)}
									onClick=${() => props.onPick(one.image)}
								>
									<img src=${() => imageUrl(one.image)} alt="" loading="lazy" />
								</button>
							</li>`
						}}<//
					>
				</ol>
			<//>
			<div class="bar">
				<${Show} when=${() => list().length > 1}>
					<span class="count">${() => `${at() + 1} of ${list().length}`}</span>
				<//>
				<${Show} when=${() => entry() !== undefined && props.hasRow(entry())}>
					<button type="button" class="ghost" onClick=${goToMessage}>Go to message</button>
				<//>
				<button
					type="button"
					class="ghost close"
					aria-label="Close"
					onClick=${() => dialog.close()}
				>
					<${Icon} name="close" />
				</button>
			</div>
		<//>
	</dialog>`
}

export const ThreadLink = (props) => html`
	<a
		class="thread-link"
		draggable="false"
		data-thread=${() => props.id}
		href=${() => hrefOf(props.id)}
		onClick=${followTextLink}
		>${() => props.children}</a
	>
`
