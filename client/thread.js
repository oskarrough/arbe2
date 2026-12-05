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
import {
	api,
	bots,
	closeColumn,
	colorOf,
	homeOf,
	isPerson,
	people,
	tintOf,
	archivedThreads,
	columns,
	current,
	earlier,
	entries,
	familyOf,
	loadEarlier,
	pagers,
	prependOlder,
	fork,
	followThread,
	forkedFrom,
	forksIn,
	homeBot,
	hrefOf,
	newThreadTools,
	openThread,
	server,
	threadRows,
	titleOf,
	caughtUp,
	subscribeView,
	threadOf,
	inboxQuestions,
	askerOf,
	besideKey,
	openBeside,
} from './server.js'
import { addressOf } from './address.js'
import { authorLabel, doing, setDoing, shortLabel, unmarked } from './agent.js'
import {
	Activity,
	answersIn,
	askedThread,
	conversations,
	cutOf,
	Exchange,
	heardAgents,
	lastingOf,
	litIn,
	newestCut,
	timesOf,
	Turn,
	turnsOf,
} from './run.js'
import { Break, breakOf, Stamp } from './time.js'
import { appendQuote, Composer } from './composer.js'
import { selectedIn } from './desktop.js'
import { copyText } from './copy-text.js'
import { MoreButton, withMenu } from './menu.js'
import { threadMenu } from './thread-list.js'
import { Dot } from './dot.js'
import { isReply } from './reply.js'
import { ImportPiSession } from './pi-sessions.js'
import { report } from './notice.js'
import { Busy, busy } from './busy.js'
import { imageKey, imageUrl } from './images.js'
import { markdown, questionName } from './markdown.js'
import { messageDiagrams } from './mermaid.js'
import { SideToggle, openSide, sideOf, toggleSide } from './side.js'
import { NotesRow, noteToggle } from '../modules/notes/client.js'
import { ScheduledRun, ScheduledTaskSet } from './schedule.js'

/** Same items, same order, by reference: lets a `.filter`/`.map` that recomputes on an unrelated change keep the
 * array it last returned, instead of a fresh-but-equal one that reruns every reader of it. */
const sameItems = (a, b) => a.length === b.length && a.every((item, i) => item === b[i])

/** A plain turn keeps its own disclosure. A stretch of housekeeping gets one above its original rows. */
function activityRow(activity) {
	const first = activity[0]
	if (activity.length === 1 && first.turn) return first
	return {
		key: `activity:${first.key}`,
		at: first.at,
		time: first.time,
		agent: activity.every((row) => row.agent === first.agent) ? first.agent : undefined,
		activity,
	}
}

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

/** Each asked thread's first message, the question, and its answer if it had one yet, for the home of the bot it asks; `null` when it isn't one */
const [questions, setQuestions] = createStore({}, { shallow: true })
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
	const forks = createMemo(() => forksIn(props.id), {
		equals: (before, after) =>
			before.size === after.size &&
			[...after].every(([key, ids]) => before.has(key) && sameItems(before.get(key), ids)),
	})
	/** Each message's position in the thread, from 0, as memory and the recap count them */
	const positions = createMemo(() => new Map(messages().map((entry, at) => [entry.id, at])))
	/** In a bot's home, the threads others asked it in: it's their one agent, and they started outside its family. A room has more than one. */
	let lastAskedHere = []
	// `threadRows` rebuilds its whole array when any thread's row changes, not just these; its own rows keep their
	// identity when untouched, so filtering usually gives back the very set already shown: keep that one array.
	const askedHere = createMemo(() => {
		const bot = homeBot(props.id)
		if (!bot) return []
		const family = new Set(familyOf(props.id).map((member) => member.id))
		const next = threadRows().open.filter(
			(other) =>
				other.parent !== null &&
				!family.has(other.id) &&
				other.agents.length === 1 &&
				other.agents[0].name === bot.name,
		)
		if (sameItems(lastAskedHere, next)) return lastAskedHere
		return (lastAskedHere = next)
	})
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
	/**
	 * The thread's messages with each agent turn after the last message its delivery held, and a live one while it works.
	 * A turn that only answered is its answer; an answer to an ask shows with its ask.
	 */
	let built = new Map()
	/** The newest compaction's cut, once the messages on screen reach it */
	const cut = createMemo(() => {
		const newest = newestCut(
			(thread()?.agents ?? []).map((agent) => perConversation(agent.conversation).cut()),
		)
		return newest && newest.at >= start() ? newest : null
	})
	/** Scrolled near the top, the rows above come, then the page before, unless what's above is folded into memory lines */
	const nearTop = () => {
		if (!list || scrollMode.kind === 'gliding' || list.scrollTop >= list.clientHeight) return
		const top = rows.findIndex((row) => row.at >= effectiveFrom())
		if (top > 0) {
			hold()
			return setShownFrom(rows[Math.max(0, top - SHOWN)].at)
		}
		if (earlier[props.id] && (!cut() || unfolded())) loadEarlier(props.id)
	}
	const rows = createProjection(
		() => {
			const all = messages()
			const agents = thread()?.agents ?? []
			const turns = agents.flatMap((agent) => {
				const live = doing[props.id]?.[agent.conversation]
				const turns = perConversation(agent.conversation)
					.turns()
					.map((turn) => ({
						key: turn.key,
						agent,
						turn,
						at: turn.after + 0.5,
						time: turn.start,
						live: !!live?.run && live.delivery?.id === turn.delivery,
					}))
				// Asked while its runner is offline, before any delivery
				if (agent.status === 'blocked' && !live?.run)
					turns.push({
						key: `${agent.conversation}:waiting`,
						agent,
						at: (all.at(-1)?.id ?? 0) + 0.5,
						live: true,
					})
				// A turn that only answered is its answer
				return turns.filter(
					(row) => row.live || !row.turn || row.turn.steps.some((step) => step.label !== 'handed'),
				)
			})
			const answerOf = answersIn(all)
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
			// An answer to an ask line shows in it; one with no line stays a message
			const answers = new Set(
				turns.flatMap((row) => (row.turn ? row.turn.steps.map((step) => answerOf(step)?.id) : [])),
			)
			const shown = all.filter(
				(entry) =>
					!answers.has(entry.id) && !entry.data.withdrawn && entry.data.withdraws === undefined,
			)
			// Your message sent while an agent works waits for it to pick it up, and until then you can take it back
			const working = agents.some((agent) => doing[props.id]?.[agent.conversation]?.run)
			const handedUpTo = Math.max(
				-1,
				...agents.flatMap((agent) => [
					...(perConversation(agent.conversation).turns().at(-1)?.held ?? []),
					...(doing[props.id]?.[agent.conversation]?.delivery?.held ?? []),
				]),
			)
			const waiting = ({ id, sending, voice, data }) =>
				working && !sending && id > handedUpTo && voice === 'mine'
			// What a turn changed beyond itself, each on its own row after it: an ask, with its answer, or a bot rewriting itself
			const asksAndChanges = turns
				.filter((row) => row.turn)
				.flatMap((row) =>
					lastingOf(row.turn.steps).map((step, index) => {
						const at = row.at + (index + 1) / 1000
						const time = step.result.time
						const otherThread = askedThread(step)
						if (!otherThread)
							return {
								key: `${row.key}:${step.name}:${step.key}`,
								[{ canvas_act: 'drew', notes: 'noted', schedule: 'scheduled' }[step.name] ??
								'changed']: step,
								agent: row.agent,
								at,
								time,
							}
						const answer = answerOf(step) || undefined
						const back =
							answer &&
							perConversation(row.agent.conversation)
								.turns()
								.find((turn) => turn.held.includes(answer.id))?.start
						const otherAuthor =
							answer?.data.author ??
							homeBot(otherThread)?.name ??
							threadOf(otherThread)?.agents?.[0]?.name ??
							step.args.to ??
							''
						const otherHome = answer
							? homeOf(answer.data)
							: (homeBot(otherThread)?.home ?? threadOf(otherThread)?.agents?.[0]?.to?.home)
						// Answered, it sits where the answer came in, so what its agent says next follows it
						return {
							key: `${row.key}:ask:${step.key}`,
							ask: step,
							agent: row.agent,
							answer,
							back,
							at: answer ? answer.id : at,
							time,
							voice: 'sent',
							otherAuthor,
							otherHome,
							otherThread,
							otherLabel: titleOf(otherThread),
						}
					}),
				)
			// Asks to one thread that one answer settled are one row, at the first ask, holding every ask in order
			const settled = new Map()
			const lasting = asksAndChanges.filter((row) => {
				const first = row.ask && row.answer && settled.get(row.answer.id)
				if (!first) {
					if (row.ask && row.answer) settled.set(row.answer.id, row)
					return true
				}
				first.asks = [...(first.asks ?? [first.ask]), row.ask]
				return false
			})
			const forkMap = forks()
			const received = new Map(
				shown.filter((entry) => entry.voice === 'received').map((entry) => [entry.id, entry]),
			)
			const replies = new Map()
			const paired = new Set()
			for (const entry of shown) {
				if (entry.voice !== 'sent') continue
				for (const id of entry.data.re ?? []) {
					const question = received.get(id)
					if (!question || question.otherThread !== entry.otherThread || paired.has(id)) continue
					paired.add(id)
					if (!replies.has(entry.id)) replies.set(entry.id, [])
					replies.get(entry.id).push(question)
				}
			}
			const shapeEntry = (entry, threadId) => ({
				entry,
				home: props.id,
				...(threadId !== props.id && { thread: threadId }),
				at: entry.id,
				time: timeOf(entry),
				voice: entry.voice,
				speaker: entry.speaker,
				name: entry.showName ? entry.speaker : undefined,
				to: entry.to,
				otherAuthor: entry.otherAuthor,
				otherHome:
					entry.otherAuthor === undefined
						? undefined
						: (homeOf((replies.get(entry.id)?.[0] ?? entry).data) ??
							homeBot(entry.otherThread)?.home),
				incoming: replies.get(entry.id),
				otherThread: entry.otherThread,
				otherLabel: entry.otherLabel,
				clamp: entry.clamp,
				failed: entry.failed,
				picked: entry.picked,
				pickedNobody: entry.pickedNobody,
				forks: forkMap.get(`${threadId} ${entry.id}`),
			})
			// A question from another thread and the bot's answer to it, one row: where the question came in, then where the
			// answer went out
			const asked = askedHere().flatMap((other) => {
				const got = questions[other.id]
				if (!got) return []
				const otherAuthor = got.question.speaker ?? got.question.data.author
				const question = {
					key: `asked:${other.id}`,
					asked: other.id,
					question: got.question,
					answer: got.answer,
					at: got.answer?.id ?? got.question.id,
					time: timeOf(got.question),
					voice: 'received',
					otherAuthor,
					otherHome: homeOf(got.question.data),
					otherThread: other.id,
					otherLabel: other.title,
				}
				return [question]
			})
			// An agent's question for a person: open until a person answers it by name or it's dismissed, as the inbox has
			// it; else answered by whoever answered it first, or withdrawn by its asker, whose message says why
			const answeredBy = new Map()
			const withdrawnFor = new Map()
			for (const entry of all)
				if (entry.data.withdraws !== undefined)
					withdrawnFor.set(entry.data.withdraws, entry.data.body)
				else if (isReply(entry.data))
					for (const asked of entry.data.re ?? [])
						if (!answeredBy.has(asked)) answeredBy.set(asked, entry.data.author)
			const dismissed = new Set(thread()?.dismissed ?? [])
			const asks = new Map()
			const named = new Map()
			for (const entry of all) {
				if (entry.data.waitingOnPerson !== true) continue
				named.set(entry.id, questionName(entry.data.body))
				const by = answeredBy.get(entry.id)
				asks.set(
					entry.id,
					withdrawnFor.has(entry.id)
						? { asks: 'withdrawn', withdrawnFor: withdrawnFor.get(entry.id) }
						: by
							? { asks: 'answered', answeredBy: by }
							: { asks: dismissed.has(entry.id) ? 'asked' : 'open' },
				)
			}
			const said = shown
				.filter((entry) => !paired.has(entry.id))
				.map((entry) => ({
					key: entry.sentAt != null ? `local:${entry.sentAt}` : entry.id,
					...shapeEntry(entry, props.id),
					...asks.get(entry.id),
					waiting: waiting(entry),
					// A person's answer names the questions it answers
					answering: isReply(entry.data)
						? (entry.data.re ?? []).map((id) => named.get(id)).filter(Boolean)
						: undefined,
				}))
			// One cut line, the newest compaction's; what the agent reads as lines folds into them, unless opened from it
			const newest = cut()
			const folded = newest && !unfolded() ? newest : null
			// Only what lies among the messages on screen; older rows come with their page
			const shows = (row) => row.at >= start() && !(folded && row.at < folded.at)
			const lines = folded ? folded.lines.map((line) => ({ ...line, line: true })) : []
			const sorted = [
				...said.filter(shows),
				...turns.filter(shows),
				...lasting.filter(shows),
				...asked.filter(shows),
				...lines,
				...(newest ? [newest] : []),
			].sort((one, other) => one.at - other.at)
			// Fold adjacent housekeeping without moving it past a message or hiding a running turn.
			const rows = []
			let activity = []
			for (const row of sorted) {
				if (row.drew || row.changed || (row.turn && !row.live)) activity.push(row)
				else {
					if (activity.length) rows.push(activityRow(activity))
					activity = []
					rows.push(row)
				}
			}
			if (activity.length) rows.push(activityRow(activity))
			// Local day/hour breaks, plus hoisting a message's break/name onto the agent turn right above it
			let before, lastSpeaker
			for (const [index, row] of rows.entries()) {
				if (row.entry) {
					row.break = breakOf(before?.time, row.time)
					before = row
					if (row.break && row.voice === 'said' && row.speaker) row.name = row.speaker
					const prev = rows[index - 1]
					if (
						(prev?.turn || prev?.live || prev?.activity) &&
						prev.agent &&
						prev.agent.name === row.speaker
					) {
						if (row.break) [prev.break, row.break] = [row.break, undefined]
						if (row.name) [prev.name, row.name] = [row.name, undefined]
					}
					lastSpeaker = ['sent', 'received', 'run'].includes(row.voice)
						? undefined
						: row.voice === 'mine'
							? lastSpeaker
							: row.speaker
				} else if (row.turn || row.live || row.activity) {
					const next = rows[index + 1]
					if (!(next?.entry && next.speaker === row.agent?.name)) {
						if (row.agent?.name && row.agent.name !== lastSpeaker) row.name = row.agent.name
						if (row.agent?.name) lastSpeaker = row.agent.name
					}
				}
			}
			// A row that didn't change is handed back as the same object, so the diff skips it and an update costs the rows it touched
			const next = new Map()
			const keep = (row) => {
				const before = built.get(row.key)
				if (row.activity) {
					row.activity = row.activity.map(keep)
					if (before?.activity && sameItems(row.activity, before.activity))
						row.activity = before.activity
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
	/** The list waits for its messages and each agent's conversation, so it shows folded at once instead of shifting */
	const ready = () =>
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
	const initialFrom = createMemo((prev) =>
		prev !== undefined
			? prev
			: ready() && rows.length
				? ((rows.at(-SHOWN) ?? rows[0])?.at ?? -Infinity)
				: ready() && !messages().length
					? -Infinity
					: undefined,
	)
	const effectiveFrom = () => shownFrom() ?? initialFrom() ?? -Infinity
	const onScreen = createMemo(
		() => {
			if (!ready()) return []
			return rows.filter((row) => row.at >= effectiveFrom())
		},
		// `rows` keeps its row objects' identity; `.filter` doesn't, so an unrelated store write that changes none
		// of the rows shown still built a fresh, equal array every time and reran every subscriber on it.
		{ equals: sameItems },
	)
	/** Every image in the messages loaded so far, in order, each with the message it came in */
	const images = createMemo(
		() =>
			messages().flatMap((entry) =>
				entry.data.withdrawn
					? []
					: (entry.data.images ?? []).map((image) => ({ image, entry: entry.id })),
			),
		// A fresh wrapper per image every run, even when `messages()` only grew or changed somewhere that carries
		// no images; the lightbox and its strip of thumbnails both read this, so an unrelated message holds them still.
		{
			equals: (a, b) =>
				a.length === b.length &&
				a.every((row, i) => row.entry === b[i].entry && row.image === b[i].image),
		},
	)
	const [viewing, setViewing] = createSignal(null)
	/** A message's own row, if it has one here rather than inside an ask line or folded into memory */
	const rowOf = (entry) =>
		rows.find(
			(row) =>
				!row.thread &&
				(row.entry?.id === entry ||
					row.answer?.id === entry ||
					row.question?.id === entry ||
					row.incoming?.some((question) => question.id === entry)),
		)
	/** The thread's open questions, as the inbox has them, for the strip above the composer */
	const asking = createMemo(() => inboxQuestions.filter((item) => item.thread === props.id), {
		equals: sameItems,
	})
	/** The question the composer answers, picked from the strip, while it's still open */
	const [answering, setAnswering] = createSignal(null)
	const answer = () => asking().find((item) => item.question.id === answering())
	/** Scrolls to a message's row, bringing it on screen first if it's above the rows shown; `instant` in a thread just
	 * opened, still laying out, where a smooth scroll would be cut short */
	const showRow = (entry, behavior = /** @type {ScrollBehavior} */ ('smooth')) => {
		const row = rowOf(entry)
		if (!row) return
		if (row.at < effectiveFrom()) {
			hold()
			setShownFrom(row.at)
		}
		let frames = 0
		const look = () => {
			// An exchange's row goes by its answer, else its question
			const at = row.entry?.id ?? row.answer?.id ?? row.question?.id
			const element = list?.querySelector(`:scope > li[data-entry="${at}"]`)
			if (element) reveal(element, behavior)
			else if (++frames < 60) requestAnimationFrame(look)
		}
		requestAnimationFrame(look)
	}
	const pillMenu = () => threadMenu(props.id, { open: false })
	const titleClick = () =>
		current() !== props.id ? openThread(props.id) : toggleSide(props.id, 'details')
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
	const markRead = (id) => {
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
			markRead(Number(id))
		},
	)
	createEffect(
		() => props.id,
		(id) => {
			if (!id) return
			let asking = null
			const messages = subscribeView(`thread/${id}`)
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
					const found = await api(`/api/threads/${id}?before=${oldest}${all ? '' : '&last=50'}`)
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
			markRead(id)
			const onVisible = () => markRead(id)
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
	// After the effect above opens the thread at its end. A message asked for from a link, a search or a recap: everything before it loaded, the memory lines that hold it
	// unfolded, then its row, or a notice why there's none
	createEffect(
		() => {
			const message = wanted()[props.id]
			// Once the feed's first page replaced any kept from before, and the rows on screen have their first window, so
			// a jump above it moves the window, not the other way round
			// Its row and whether there's more above are read too, so unfolding or a page that brought nothing goes on
			return message && fed().arrived() && ready() && initialFrom() !== undefined
				? [
						message,
						messages().some((entry) => entry.id === message),
						Boolean(rowOf(message)),
						Boolean(earlier[props.id]),
					]
				: null
		},
		(asked) => {
			if (!asked) return
			const [message, loaded] = asked
			if (!loaded && earlier[props.id]) return void loadEarlier(props.id, true)
			if (!loaded) {
				shown(props.id)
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
			if (!rowOf(message) && cut() && !unfolded()) return void setUnfolded(true)
			shown(props.id)
			if (!rowOf(message))
				return report(new Error('That message has no row of its own here to show'))
			showRow(message, 'instant')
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
			const compose = column.querySelector(':scope > form.compose')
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
	return html`
		<article
			ref=${(element) => lightboxes.set(element, setViewing)}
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
						onClick=${titleClick}
						ref=${withMenu(() => props.id && pillMenu())}
					>
						<span>${() => (props.id ? thread()?.title : 'New thread')}</span>
						<${Show} when=${() => props.id}><${Dot} state=${() => thread()?.status} /><//>
					</button>
					<${Show} when=${() => props.id}>
						<${MoreButton} items=${pillMenu} />
					<//>
				</h2>
				${noteToggle(() => props.id)}
				<${Show} when=${() => props.id && columns().length > 1}>
					<button
						type="button"
						class="close"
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
					<${Show} when=${() => ready() && homeBot(props.id)?.instructions === ''}>
						<li class="mute">
							${() =>
								`${homeBot(props.id).name} has no instructions yet. ` +
								`Talk to ${homeBot(props.id).name} and find out who it is.`}
						</li>
					<//>
					<${Show} when=${() => ready() && !earlier[props.id] && forkedFrom(thread())}>
						<li class="mute">
							forked from${' '}<${ThreadLink} id=${() => forkedFrom(thread())}
								>${() => titleOf(forkedFrom(thread()))}<//
							>
						</li>
					<//>
					<${For} each=${onScreen} keyed=${(row) => row.key}
						>${(row) => html`
							<${Show} when=${() => row().break}>
								<${Break} kind=${() => row().break} time=${() => row().time} />
							<//>
							<${Switch}
								fallback=${() => html`
									<${Message}
										time=${() => row().time}
										thread=${() => row().thread ?? props.id}
										entry=${() => row().entry}
										at=${() =>
											earlier[props.id] || row().thread
												? undefined
												: positions().get(row().entry.id)}
										row=${() => row()}
										waiting=${() => row().waiting}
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
									<li
										class="line"
										title=${() => `messages ${row().at} to ${row().at + row().n - 1}`}
									>
										<details>
											<summary
												onClick=${() => {
													if (row().text.includes('not summarized yet'))
														api(`/api/threads/${props.id}/memory?zoom=${row().at},${row().n}`).then(
															(opened) =>
																setOpenedGaps((all) => {
																	all[row().key] =
																		opened.message ??
																		opened.lines.map((line) => line.text).join('\n')
																}),
														)
												}}
											>
												<small>${() => firstLine(row().text)}</small>
											</summary>
											<div
												class="body markdown"
												innerHTML=${() => markdown(stripSummaryTag(openedGaps[row().key] ?? (row().text.includes('not summarized yet') ? 'Opening…' : row().text)), links)}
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
								<${Match} when=${() => row().voice === 'run'}>
									<${ScheduledRun} data=${() => row().entry.data} entry=${() => row().entry.id} />
								<//>
								<${Match} when=${() => row().scheduled}>
									<${ScheduledTaskSet} step=${() => row().scheduled} agent=${() => row().agent} />
								<//>
								<${Match} when=${() => row().activity}>
									<${Activity}
										thread=${() => props.id}
										rows=${() => row().activity}
										name=${() => row().name}
										agent=${() => row().agent}
									/>
								<//>
								<${Match} when=${() => row().ask || row().asked}>
									<li
										class=${() => ({ exchange: true, handed: litIn(props.id, row().answer?.id) })}
										data-entry=${() => row().answer?.id ?? row().question?.id}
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
						`}<//
					>
					<li class="room" aria-hidden="true" ref=${(el) => (room = el)}></li>
				</ul>
			<//>
			<${Composer}
				thread=${() => props.id}
				re=${() => answer()?.question.id}
				question=${() => answer() && questionName(answer().question.data.body)}
				asks=${() => answer() && askerOf(answer())}
			>
				<${For} each=${asking} keyed=${(item) => item.question.id}>
					${(item) => html`
						<p class="notice asks" role="status">
							<button
								type="button"
								class="ghost"
								title="Show the question"
								onClick=${(_e) => showRow(item().question.id)}
							>
								<span style=${() => tintOf(homeOf(item().question.data))}
									>${() => authorLabel(item().question.data.author)}</span
								>${() => ` asks: ${questionName(item().question.data.body)}`}
							</button>
							<button
								type="button"
								class="ghost small"
								title="Your next message answers this question"
								aria-pressed=${() => String(answering() === item().question.id)}
								onClick=${(_e) =>
									setAnswering((was) => (was === item().question.id ? null : item().question.id))}
							>
								${() => (answering() === item().question.id ? 'Answering' : 'Answer')}
							</button>
						</p>
					`}
				<//>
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

/** One message as the thread's projection describes it: its `row` says whose voice, which name to show and to whom */
function Message(props) {
	const arriving = untrack(
		() => props.entry.sentAt != null && performance.now() - props.entry.sentAt < 1000,
	)
	const data = () => props.entry.data
	const forkHere = busy(() => fork(props.thread, props.entry.id))
	const withdraw = busy(() =>
		api(`/api/threads/${props.thread}/withdraw`, { entry: props.entry.id }),
	)
	/** Its menu: the selection, else the whole message, quoted or copied, its fork, and its story */
	const messageMenu = (element) => {
		const text = selectedIn(element) || data().body || ''
		// Into the composer on screen, the column's, as the Quote button does: a bot's home shows its side questions' answers too
		const column = Number(
			element.closest('article.thread[data-thread]')?.dataset.thread ?? props.thread,
		)
		return [
			text.trim() ? { label: 'Quote', run: () => appendQuote(column, text) } : null,
			text.trim() ? { label: 'Copy', run: () => copyText(text) } : null,
			props.entry.sending
				? null
				: { label: 'Copy link', run: () => copyText(messageHref(props.thread, props.entry.id)) },
			null,
			props.entry.sending || props.waiting
				? null
				: { label: 'Fork from here', run: () => forkHere() },
			props.entry.sending
				? null
				: { label: 'What happened', run: () => openSide(props.thread, 'story', props.entry.id) },
		]
	}
	const row = () => props.row
	const crossed = () => ['sent', 'received'].includes(row().voice)
	return html`
		<li
			data-message=${() => props.at}
			data-entry=${() => props.entry.id}
			ref=${withMenu((element, target) =>
				// An image or a link keeps the browser's own menu: Copy image, Copy link
				target.closest('img, a[href]') ? undefined : messageMenu(element),
			)}
			class=${() => ({
				sending: arriving,
				handed: litIn(props.thread, props.entry.id),
				exchange: crossed(),
				failed: row().failed,
				mine: row().voice === 'mine',
				person: row().voice === 'said' && isPerson(row().speaker),
				waiting: props.waiting,
				same: row().voice === 'said' && !row().name && !row().asks,
				question: !!row().asks,
				open: row().asks === 'open',
			})}
		>
			<${Switch}
				fallback=${html`
					<${Show}
						when=${() => row().asks}
						fallback=${html`
							<${Show} when=${() => row().name}>
								<${Name}
									author=${() => row().name}
									home=${() => homeOf(data())}
									to=${() => row().to}
								/>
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
					<${Show} when=${() => row().clamp} fallback=${html`<${Body} data=${() => data()} />`}>
						<${Clamp}><${Body} data=${() => data()} /><//>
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
				<${Match} when=${() => row().voice === 'stopped'}>
					<div class="links mute">${() => `stopped by ${shortLabel(data().author)}`}</div>
				<//>
			<//>
			<${Show} when=${() => row().picked && !row().pickedNobody}>
				<div
					class="links"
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
			<${Show} when=${() => props.waiting}>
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
					time=${() => props.time}
					note=${() => (row().pickedNobody ? `Director picked nobody: ${row().picked}` : undefined)}
				/>
				<${Show} when=${() => !props.entry.sending && !props.waiting}>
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
	`
}

/**
 * A long message folded to its first lines, fading out over a Show more; only when it really runs past them, measured as it
 * lays out. Each starts folded, and stays as you leave it while it's on screen.
 */
export function Clamp(props) {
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
export const links = { threadLink, botColor }

/** Each thread's list → what stops it following its bottom */
const unfollow = new WeakMap()
/** Scrolls a message's row into the middle of its thread and lights it a moment, as a recap link or search result does;
 * the thread stops following its bottom, so rows still landing don't take it away */
export function reveal(row, behavior = /** @type {ScrollBehavior} */ ('smooth')) {
	unfollow.get(row.parentElement)?.()
	row.scrollIntoView({ block: 'center', behavior })
	row.classList.add('handed')
	setTimeout(() => row.classList.remove('handed'), 1500)
}

/** The message each thread is asked to show, by thread id, until its column has shown it or said why it can't */
const [wanted, setWanted] = createSignal(/** @type {Record<number, number>} */ ({}))
const shown = (thread) =>
	setWanted((all) => {
		const { [thread]: _done, ...rest } = all
		return rest
	})

/**
 * Opens a thread on one message, by its entry id, from anywhere: its column loads what it needs, unfolds memory lines
 * that hold it, scrolls there and lights it, or says why it can't. `beside`, in a column beside the ones on screen. The
 * address keeps the message, so a reload, Back and Forward come back to it.
 */
export function showMessage(thread, message, { beside = false } = {}) {
	;(beside ? openBeside : openThread)(thread)
	if (!beside) {
		const here = new URL(location.href)
		here.searchParams.set('message', String(message))
		history.replaceState(history.state, '', here)
	}
	setWanted((all) => ({ ...all, [thread]: message }))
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

/** A message's link, to open it from anywhere */
export const messageHref = (thread, message) =>
	new URL(`${hrefOf(thread)}&message=${message}`, location.href).href

// A link to a message, loaded or come back to with Back or Forward, opens there
const linked = () => {
	const address = addressOf(location.search)
	if (address?.thread) setWanted((all) => ({ ...all, [address.thread]: address.message }))
}
linked()
addEventListener('popstate', linked)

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
		const markup = markdown(text, { ...links, mermaid })
		return props.live && !markup.includes('<pre data-mermaid>') ? null : markup
	})
	return html`<${Show} when=${() => markup() !== null} fallback=${() => props.text}>
		${() => {
			let draw
			createEffect(markup, (markup) => draw?.(markup))
			return html`<div
				class="body markdown"
				ref=${(element) => (draw = messageDiagrams(element))}
				onClick=${(event) => {
					const link = event.target.closest('a[data-thread]')
					if (link) followThread(event, Number(link.dataset.thread))
					else followMessage(event)
				}}
			/>`
		}}<//
	> `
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
					// A plain click opens its thread's lightbox on it; a modified one still opens a tab.
					const open = (event) => {
						if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
							return
						const view = lightboxes.get(event.currentTarget.closest('article.thread'))
						if (!view) return
						event.preventDefault()
						view(image)
					}
					return html`<a
						href=${url ?? '#'}
						target="_blank"
						rel="noopener noreferrer"
						aria-label="Open image full size"
						onPointerDown=${link}
						onFocus=${link}
						onClick=${open}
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

/** Each thread's article → what opens one of its images in its lightbox */
const lightboxes = new WeakMap()

/** The image a swipe has to travel, in px, to move to the next */
const SWIPE = 48

/**
 * A thread's images over the page: the open one large, every image in the thread down the side to pick from, along the
 * foot on a phone. The arrow keys, a thumbnail or a swipe move between them; Escape or a click beside the image closes.
 * An image from another thread, seen in an ask line, opens on its own.
 */
function Lightbox(props) {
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
	// A swipe drags the image with the finger; far enough, it moves on, else it settles back
	let swipe = null
	let swiped = false
	const drag = (x) => picture?.style.setProperty('--drag', `${x}px`)
	const onPointerDown = (event) => {
		swiped = false
		if (event.pointerType === 'mouse') return
		swipe = { x: event.clientX, y: event.clientY, id: event.pointerId }
		picture.classList.add('dragging')
	}
	const onPointerMove = (event) => {
		if (!swipe || event.pointerId !== swipe.id) return
		const x = event.clientX - swipe.x
		if (Math.abs(x) > 8) swiped = true
		const edge = (x > 0 && at() === 0) || (x < 0 && at() === list().length - 1)
		drag(edge ? x / 4 : x)
	}
	const onPointerUp = (event) => {
		if (!swipe || event.pointerId !== swipe.id) return
		const x = event.clientX - swipe.x
		const y = event.clientY - swipe.y
		swipe = null
		picture.classList.remove('dragging')
		drag(0)
		if (Math.abs(x) > SWIPE && Math.abs(x) > Math.abs(y)) step(x < 0 ? 1 : -1)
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
		onClick=${(event) => {
			if (swiped) return
			if (event.target === dialog || event.target === picture) dialog.close()
		}}
	>
		<${Show} when=${shown}>
			<div
				class="picture"
				ref=${(element) => (picture = element)}
				onPointerDown=${onPointerDown}
				onPointerMove=${onPointerMove}
				onPointerUp=${onPointerUp}
				onPointerCancel=${onPointerUp}
			>
				<img src=${() => imageUrl(shown())} alt="" draggable="false" />
			</div>
			<${Show} when=${() => list().length > 1}>
				<ol class="thumbs" aria-label="Images in this thread">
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
		href=${() => hrefOf(props.id)}
		onClick=${(event) => followThread(event, props.id)}
		>${() => props.children}</a
	>
`
