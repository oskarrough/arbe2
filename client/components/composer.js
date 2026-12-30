/**
 * A draft belongs to a person and thread (`new` before the first send). Sending under its key
 * posts the message once and clears the draft across devices.
 * Picking another model for the thread's agent switches it. Opening @mentions ask only the named
 * bots. They start a new thread together unless you picked a model for that draft.
 * In a group a pick is for one message; without one, Send omits `to` and the director decides.
 */
import { requestKey } from '../request-key.js'
import { defaultTitle } from '../title.js'
import { threadLinkText } from '../markdown.js'
import html from '@solidjs/html'
import { Icon } from './icons.js'
import {
	createEffect,
	createMemo,
	createSignal,
	createStore,
	For,
	onFlush,
	onSettled,
	Show,
	snapshot,
	untrack,
} from 'solid-js'
import { widgetLink, widgetPath } from '../address.js'
import { api, subscribeView, url } from '../feed.js'
import { colorOf } from '../hues.js'
import {
	archivedArrived,
	botAgent,
	bots,
	homeBot,
	runners,
	saveBot,
	sidebarReady,
	threadOf,
	threadRows,
} from '../lists.js'
import { entries, keepFailed, loadEarlier, people, sendMessage } from '../messages.js'
import { createThread, current, drawer, newThreadCheckout, openThread } from '../router.js'
import { isOwner, me, server } from '../server.js'
import { agentTo, THINKING_LEVELS } from '../to.js'
import { clampLevel, formatAgent, levelsOf, modelWord, shortLabel } from '../agent.js'
import { placePopover, Popover } from './popover.js'
import { matches } from '../matches.js'
import { metered, Metered, ModelPicker } from './model-picker.js'
import { listKeys } from '../list-keys.js'
import { conversations } from './run.js'
import { Compaction, Memory } from './agent-memory.js'
import { Panes } from './panes.js'
import { Notice, report } from './notice.js'
import { Busy, busy } from '../busy.js'
import { Stranded } from './runner.js'
import { imageContent, imageUrl, lightboxes } from '../images.js'
import { addNotes } from '../../modules/notes/client.js'
import { floatNote, isOut } from '../../modules/notes/float.js'

const growsWithText = CSS.supports('field-sizing', 'content')

export function Composer(props) {
	let input, box, picker, imageChooser, anchor, mentionList, mentionRows
	// So appendQuote can reach this thread's box from outside, even when it isn't the active one
	onSettled(() => {
		const key = untrack(() => props.thread ?? 'new')
		textareas.set(key, input)
		return () => {
			if (textareas.get(key) === input) textareas.delete(key)
		}
	})
	const [mention, setMention] = createSignal(null)
	const mentionOptions = createMemo(() => {
		const match = mention()
		if (!match) return []
		return match.slash
			? skillsFor(match.query, props.thread)
			: mentionsFor(match.query, props.thread)
	})
	const listing = createMemo(() => mentionOptions().length > 0)
	/** `@` anywhere lists bots and threads; `/` opening the message lists the skills of the runner it asks */
	const findMention = () => {
		const before = input.value.slice(0, input.selectionStart)
		const caret = input.selectionStart === input.selectionEnd
		const found = caret && before.match(/(?:^|[\s(])@([\w.-]*)$/)
		const slash = caret && before.match(/^\/(?:skill:)?([\w.-]*)$/)
		const next = found
			? { start: before.length - found[1].length - 1, query: found[1] }
			: slash
				? { start: 0, query: slash[1], slash: true }
				: null
		if (slash) loadSkills(props.thread)
		setMention(next)
	}
	/** A bot goes in as `@name` and asks it; a thread as a link to the one picked */
	const pickMention = (option) => {
		const { start } = mention()
		const text = `${input.value.slice(0, start)}${option.written} `
		const value = text + input.value.slice(input.selectionStart).replace(/^\s/, '')
		changeDraft((draft) => {
			draft.text = value
		})
		input.value = value
		input.setSelectionRange(text.length, text.length)
		setMention(null)
		input.focus()
	}
	const mentionKeys = listKeys({
		field: () => input,
		list: () => mentionRows,
		fresh: () => JSON.stringify(mention()),
		tab: true,
		escape: () => setMention(null),
	})
	createEffect(listing, (open) => {
		if (!mentionList) return
		mentionList.togglePopover(open)
		if (open)
			onSettled(() => {
				mentionList.style.setProperty('--composer-width', `${box.offsetWidth}px`)
				placePopover(mentionList, box, false)
			})
	})
	/** The bots the text @mentions, which it asks as the server will */
	const named = () => mentionedBots(props.thread)
	const asking = () =>
		members().group && !pick(props.thread) && !named().length
			? ''
			: whom()
					.map((to) => recipientWords(to, props.thread).filter(Boolean).join(':'))
					.join(' + ')
	const stop = busy(() => api(`/api/threads/${props.thread}/stop`, {}))
	const draft = () => compose.drafts[props.thread ?? 'new'] ?? emptyDraft
	const changeDraft = (change, key = props.thread ?? 'new', fields = ['text']) =>
		changeDraftFor(key, change, fields)
	const touch = () => matchMedia('(pointer: coarse)').matches
	const active = () => current() === props.thread
	const enter = () => openThread(props.thread)
	const whom = () => recipients(props.thread)
	const firstThread = createMemo(
		() =>
			!props.thread &&
			isOwner() &&
			sidebarReady() &&
			archivedArrived() &&
			!threadRows().open.length &&
			!threadRows().archived.length &&
			runners.length === 1 &&
			runners[0].own &&
			runners[0].online &&
			!runners[0].readOnly,
	)
	// On a phone the empty list would cover the first thread and its draft.
	createEffect(firstThread, (empty) => {
		if (empty) drawer(null)
	})
	const pickLabel = () =>
		firstThread() &&
		!whom().length &&
		(runners[0].hasModelLogin === false ? 'Connect your AI account' : 'Pick a model')
	const submitLabel = () => (pickLabel() ? `${pickLabel()} to send` : 'Send')
	const canTour = () =>
		firstThread() && draft().key && !draft().sending && !draft().text && !draft().images.length
	const [dropping, setDropping] = createSignal(false)
	const showAround = () => {
		if (!canTour() || input.value || dropping()) return
		const height = box.offsetHeight
		changeDraft((draft) => {
			draft.text =
				'Welcome me to arbe. Give me a quick, playful tour by doing something together. Surprise me.'
		})
		input.focus()
		if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
		// The draft is already editable. Let the arrow reach the field before it springs to its new height.
		setDropping(true)
		requestAnimationFrame(() => {
			const filled = box.offsetHeight
			const drop = box.animate(
				[
					{ height: `${height}px` },
					{ height: `${filled + 4}px`, borderColor: 'var(--lavender-ink)', offset: 0.55 },
					{ height: `${filled}px` },
				],
				{ delay: 200, duration: 260, fill: 'backwards', easing: 'ease-out' },
			)
			drop.onfinish = drop.oncancel = () => setDropping(false)
		})
	}
	/**
	 * Who's in the thread, as the placeholder names them: its agents and bots, or whom it asks before any is here, then the
	 * other people who wrote or read. A group is more than one agent, or anyone besides you.
	 */
	const members = createMemo(() => {
		const agents = here(props.thread)
			.filter((agent) => !agent.visiting)
			.map((agent) => shortLabel(agent.name))
		const others = (people[props.thread] ?? [])
			.filter((name) => name !== me())
			.map((name) => shortLabel(name))
		return {
			names: [
				...new Set([
					...(agents.length ? agents : whom().map((to) => recipientWords(to, props.thread)[0])),
					...others,
				]),
			],
			group: !homeBot(props.thread) && (agents.length > 1 || others.length > 0),
		}
	})
	/** The thread it goes to, when its title isn't just whom it's to, so two threads with one agent read apart: " in Skipper site…" */
	const inTitle = createMemo(() => {
		const title = threadOf(props.thread)?.title
		if (!title || members().names.includes(title)) return ''
		return ` in ${clipped(title)}`
	})
	// A memo, so a keystroke that leaves the words as they were doesn't rerun the textarea's other bindings
	const placeholder = createMemo(() =>
		homeBot(props.thread)
			? `Write to ${homeBot(props.thread).name}`
			: members().names.length
				? `Write to ${listed(members().names)}${inTitle()}`
				: firstThread()
					? 'Write a message'
					: 'Pick a model below, then write',
	)
	const free = () => directing(props.thread) && !pick(props.thread) && !named().length
	// Coming to a thread takes up its draft as saved, which another device may have changed meanwhile, then each change
	createEffect(
		() => active() && (props.thread ?? 'new'),
		(thread) => {
			if (!thread) return
			const draft = subscribeView(`draft/${thread}`, { heard: heardDraft })
			loadDraft(thread)
			return () => draft.release()
		},
	)
	// Written only when the draft changes from outside the box: iOS scrolls to the caret on every write, even of the same text
	createEffect(
		() => draft().text,
		(text) => {
			if (input.value !== text) input.value = text
		},
	)
	createEffect(active, (on) => {
		if (!on) return
		// Not while a phone's list lies over it: the focus would scroll the hidden thread into view. Not on a touch
		// screen either: the keyboard would rise from below while the thread slides in from the side
		if (!touch() && !document.body.classList.contains('list')) input.focus()
		openComposerPicker = (from) => {
			if (picker.matches(':popover-open')) return picker.hidePopover()
			anchor = from
			picker.showPopover()
		}
	})
	const addImages = async (files) => {
		const key = props.thread ?? 'new'
		if (draft().sending) return
		for (const file of files)
			try {
				const image = await imageContent(file)
				changeDraft(
					(draft) => {
						draft.images.push(image)
					},
					key,
					['images'],
				)
			} catch (error) {
				report(error)
			}
		input.focus()
	}
	const imagesIn = (list) =>
		[...(list ?? [])]
			.filter((file) => file.kind !== 'string')
			.map((file) => file.getAsFile?.() ?? file)
			.filter((file) => file?.type.startsWith('image/'))
	// Alt+Enter saves notes without asking anyone.
	const saveNote = (event) => {
		const id = props.thread
		if (!id || !server().modules.includes('notes')) return
		event.preventDefault()
		const body = draft().text
		if (!body.trim() || draft().sending) return
		addNotes(id, body)
			.then(() => {
				if (draft().text === body)
					changeDraft((draft) => {
						draft.text = ''
					}, id)
				if (!isOut(id) && !touch()) floatNote(id)
			})
			.catch(report)
	}
	const submit = async (event) => {
		event.preventDefault()
		if (draft().sending) return
		if (pickLabel()) return picker.showPopover()
		// A thread you didn't choose for asks whom the server decides, so its rules (one agent, Answer only when mentioned) hold
		const toDirector = Boolean(
			props.thread &&
			!homeBot(props.thread) &&
			!named().length &&
			(!pick(props.thread) || pick(props.thread).held) &&
			here(props.thread).length,
		)
		if (!toDirector && !whom().length) return
		if (!draft().text.trim() && !draft().images.length) return
		// A shared link belongs to the house, not the device's hostname.
		const widget = server().modules.includes('html') && widgetLink(draft().text, url)
		const body = widget ? widgetPath(widget.thread, widget.name) : draft().text,
			images = snapshot(draft().images),
			// Only a model chosen for this draft (or needed for its own checkout) goes along with opening @s.
			model =
				!props.thread &&
				named().length &&
				(newThreadCheckout() ? agent(null) : explicitPick(null)?.agent),
			asked = model ? [model, ...whom()] : whom()
		// Ask a bot by home, not with settings saved in a draft. A typed name=model@runner has no home and overrides them.
		const to = snapshot(asked).map((recipient) =>
			recipient.home ? { home: recipient.home } : recipient,
		)
		// It sends under its draft's key, so it lands once and empties that draft wherever it's open
		const sent = draft().key || requestKey()
		const message = { body, key: sent, ...(images.length && { images }) }
		// A default is not a choice: let Jev hear greetings and introductions on the first message.
		const fallback =
			!props.thread && !explicitPick(null) && !newThreadCheckout() && body.includes('@')
		const outgoing = {
			...message,
			steer: true,
			...(toDirector ? {} : fallback ? { fallback: to } : { to }),
		}
		let id = props.thread
		const key = id ?? 'new'
		// What was waiting to save goes with the send, and comes back with it if it fails
		const waiting = [...(saving.get(key)?.fields ?? [])]
		cancelSave(key)
		spent.add(sent)
		// Sending ends your typing: the server ends it with the message too, and this stop outranks any beat still on its way
		if (beat.thread) typed(beat.thread, '')
		/** What's on its way, so a page closing before it lands saves it back under its key */
		const going = { thread: key, key: sent, text: body }
		sendingNow.add(going)
		if (id) return sendInThread(id, { message, outgoing, waiting, going })
		// A new thread's message shows only once the thread opens, so its box keeps the text, locked, until then.
		// The box shows it's sending now, not once the send settles: writes beside an action land with it
		onFlush(() =>
			changeDraft(
				(draft) => {
					draft.sending = true
					draft.key = sent
					delete draft.failed
				},
				key,
				[],
			),
		)
		try {
			// A new thread and its first message are made in one step, under the draft's key
			id = going.thread = await createThread(defaultTitle(body), outgoing)
			setCompose((store) => {
				Object.assign(store.drafts[key], { text: '', images: [], key: requestKey() })
				delete store.drafts[key].restored
			})
			// A new thread's model stays for the next one, its bots don't
			const kept = snapshot(pick(null))
			if (kept) putPick(null, kept.agent ? { ...kept, bots: [] } : null)
		} catch (error) {
			spent.delete(sent)
			// Back in the box under its own key: if it landed after all, saving it says so and Send finds the first
			changeDraft(
				(draft) =>
					Object.assign(draft, { restored: body, failed: error?.message ?? String(error) }),
				key,
				waiting,
			)
		} finally {
			sendingNow.delete(going)
			changeDraft((draft) => void (draft.sending = false), key, [])
		}
	}
	/**
	 * In a thread, the box empties and takes a new key in the frame your message shows, so you can write the next one
	 * while this one is on its way. A failed send comes back into the box if it's still empty, else stays on its row to retry.
	 */
	const sendInThread = async (id, { message, outgoing, waiting, going }) => {
		const chosen = snapshot(pick(id))
		onFlush(() => {
			setCompose((store) => {
				Object.assign(store.drafts[id], { text: '', images: [], key: requestKey() })
				delete store.drafts[id].restored
				delete store.drafts[id].failed
				// A choice holds for one message, including the invitation that turns a solo thread into a group
				delete store.picks[id]
			})
			// The saved draft empties under the new key; a page closing before the send lands saves it back under its own
			saveLater(id, ['text', 'images', 'pick'])
		})
		try {
			await sendMessage(id, message, outgoing)
		} catch (error) {
			spent.delete(message.key)
			const box = untrack(() => compose.drafts[id])
			if (box && !box.text.trim() && !box.images.length) {
				// Back in the box under its own key: if it landed after all, saving it says so and Send finds the first
				setCompose((store) => {
					Object.assign(store.drafts[id], {
						text: message.body,
						images: message.images ?? [],
						key: message.key,
						restored: message.body,
						failed: error?.message ?? String(error),
					})
					if (chosen) store.picks[id] = chosen
				})
				saveLater(id, [...new Set([...waiting, 'text', 'images', 'pick'])])
			} else {
				keepFailed(id, message, outgoing, error)
				report(error)
			}
		} finally {
			sendingNow.delete(going)
		}
	}
	/** The bots the search matches, under the models */
	const pickerBots = (search) => {
		const matching = () => bots.filter((bot) => matches(search, bot.name))
		return html`
			<${Show} when=${() => matching().length}
				><li role="presentation"><h3>Bots</h3></li><//
			>
			<${For} each=${matching}>
				${(bot) =>
					PickerBot(
						bot,
						() => picker.hidePopover(),
						() => props.thread,
					)}
			<//>
		`
	}
	/** A line of `model:thinking@runner` and bots' names, comma between them, as the pick */
	const pickRecipients = (text) => {
		const next = text
			.split(',')
			.map((text) => text.trim())
			.filter(Boolean)
			.map((text) => {
				const bot = bots.find((bot) => bot.name === text)
				return (
					here(props.thread).find((agent) => agent.name === text)?.to ??
					(bot ? botAgent(bot) : placedTo(text))
				)
			})
		setPick(
			next.find((to) => !to.name) ?? null,
			next.filter((to) => to.name),
			props.thread,
		)
	}
	return html`
		<form
			class=${() => ({ compose: true, elsewhere: !active() })}
			onSubmit=${submit}
			onDragOver=${(event) => {
				if ([...event.dataTransfer.types].includes('Files')) event.preventDefault()
			}}
			onDrop=${(event) => {
				const files = imagesIn(event.dataTransfer.files)
				if (!files.length) return
				event.preventDefault()
				enter()
				addImages(files)
			}}
		>
			<${Show} when=${() => props.thread} keyed>
				${(thread) => html`<${Stranded} thread=${thread} />`}
			<//>
			${() => props.children}
			<${Show} when=${active}>
				<${Notice}
					held=${() => draft().failed}
					onDismiss=${(_e) => changeDraft((draft) => void delete draft.failed, undefined, [])}
				/>
			<//>
			<${Show} when=${() => draft().images.length}>
				<ul class="images" aria-label="Images to send">
					<${For} each=${() => draft().images}
						>${(image, index) => html`
							<li>
								<button
									type="button"
									class="view"
									aria-label="See this image full size"
									onClick=${(event) =>
										lightboxes.get(event.currentTarget.closest('article'))?.(image)}
								>
									<img src=${() => imageUrl(image)} alt="" />
								</button>
								<button
									type="button"
									class="small"
									aria-label="Take this image off"
									onClick=${(_e) =>
										changeDraft(
											(draft) => {
												draft.images.splice(index(), 1)
											},
											undefined,
											['images'],
										)}
								>
									<${Icon} name="close" />
								</button>
							</li>
						`}<//
					>
				</ul>
			<//>
			<${Show} when=${() => canTour() || dropping()}>
				<button
					type="button"
					class=${() => ['tour', { dropping: dropping() }]}
					onClick=${showAround}
					disabled=${dropping}
				>
					<img src="/icons/hane.jpg" width="52" height="52" alt="" />
					<span>Try the <strong>welcome prompt</strong></span>
					<svg
						width="40"
						height="48"
						viewBox="0 0 40 48"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
					>
						<path d="M2 5H14Q32 5 32 23V42M26 36L32 42L38 36" />
						<path d="M2 5H14Q32 5 32 23V42" pathLength="100" />
					</svg>
				</button>
			<//>
			<div
				class="box"
				data-draft=${() => (growsWithText ? undefined : draft().text || placeholder())}
				ref=${(el) => (box = el)}
			>
				<textarea
					class=${() => ({ draft: true, elsewhere: !active() })}
					ref=${(el) => (input = el)}
					rows="1"
					autocomplete="off"
					enterkeyhint=${() => (touch() ? 'enter' : 'send')}
					role="combobox"
					aria-autocomplete="list"
					aria-expanded=${() => String(listing())}
					readonly=${() => draft().sending}
					onBlur=${() => setMention(null)}
					onClick=${findMention}
					onKeyUp=${(event) => {
						if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) findMention()
					}}
					onKeyDown=${(event) => {
						// Pi's keys come before the @ list's, whose Tab takes a mention but whose Shift+Tab is pi's
						const key = piKey(event)
						if (key) {
							if (key === 'thinking') {
								if (!cycleThinking(props.thread)) return // let Shift+Tab move focus
							} else if (key === 'picker') picker.showPopover()
							else cycleModel(props.thread, key === 'next' ? 1 : -1)
							return event.preventDefault()
						}
						if (listing() && mentionKeys.keydown(event)) return
						// Out of the field, keys like [ and ] reach their actions instead of the message
						if (event.key === 'Escape' && !event.isComposing) return event.currentTarget.blur()
						if (event.key === 'Enter' && event.altKey && !event.isComposing) return saveNote(event)
						if (event.key !== 'Enter' || event.isComposing || event.shiftKey || touch()) return
						submit(event)
					}}
					aria-label="Message"
					placeholder=${placeholder}
					onFocus=${() => {
						if (!active()) enter()
					}}
					onPaste=${(event) => {
						const files = imagesIn(event.clipboardData?.items)
						if (!files.length) return
						event.preventDefault()
						addImages(files)
					}}
					onInput=${(event) => {
						// What it asks stays as it was when the typing started
						if (!pick(props.thread) && !homeBot(props.thread) && !directing(props.thread))
							setPick(
								snapshot(agent(props.thread)),
								snapshot(askedBots(props.thread)),
								props.thread,
								true,
							)
						changeDraft((draft) => {
							draft.text = event.currentTarget.value
						})
						typed(props.thread, event.currentTarget.value)
						findMention()
					}}
				></textarea>
				<${Show} when=${() => active()}>
					<button
						class="primary send"
						title=${submitLabel}
						aria-label=${submitLabel}
						// The draft keeps focus, so the keyboard stays and the composer doesn't drop from under the finger before the click
						onMouseDown=${(event) => event.preventDefault()}
						disabled=${() => draft().sending || (!free() && !whom().length && !pickLabel())}
					>
						<${Icon} name="up" />
					</button>
				<//>
			</div>
			<div class="bar">
				<button
					type="button"
					class="ghost small add"
					title="Add images; you can also paste or drop them"
					aria-label="Add images"
					onClick=${(_e) => {
						enter()
						imageChooser.click()
					}}
				>
					<${Icon} name="plus" />
				</button>
				<input
					type="file"
					accept="image/*"
					multiple
					hidden
					ref=${(el) => (imageChooser = el)}
					onChange=${(event) => {
						addImages(imagesIn(event.currentTarget.files))
						event.currentTarget.value = ''
					}}
				/>
				<${Show} when=${() => active() && threadOf(props.thread)?.busy}>
					<button
						type="button"
						class="ghost small stop"
						aria-label="Stop"
						title="Stop this thread"
						disabled=${() => stop.state() === 'busy'}
						onClick=${(_event) => stop()}
					>
						<${Busy} state=${stop.state}>Stop<//>
					</button>
				<//>
				<${ContextSheet}
					thread=${() => props.thread}
					active=${active}
					onEnter=${(_event) => enter()}
				/>
				<${Popover}
					class="model-picker"
					button=${() =>
						html`<button
							type="button"
							class="ghost small pick"
							aria-label=${() =>
								pickLabel() ||
								`${asking() ? `Asks ${asking()}` : members().group ? 'Pick someone for one message' : 'Asks no one yet; pick a model'}${folderOf(props.thread) ? ` in ${folderOf(props.thread)}` : ''}`}
							title=${() =>
								pickLabel() ||
								(overruled(props.thread)
									? `Your @mention asks ${listed(named().map((to) => to.name))}; take it out to ask whom you picked`
									: homeBot(props.thread)
										? `The model ${homeBot(props.thread).name} runs as`
										: free()
											? 'The director picks the agent, bots, or nobody; pick one here to choose'
											: whom().map(formatAgent).join(', ')) +
									(folderOf(props.thread) ? `, in ${folderOf(props.thread)}` : '') +
									`. In the box, Shift+Tab cycles thinking, ${mod}+P and Shift+${mod}+P cycle models, ${mod}+L opens this`}
							onClick=${(_event) => enter()}
						>
							<span
								><${Show}
									when=${() => asking() && !free() && whom().length}
									fallback=${() =>
										members().group
											? `pick someone ${placeLabel(props.thread)}`
											: pickLabel() || asking() || 'Pick a model'}
									><${For} each=${() => whom()}
										>${(to, index) => [
											() => (index() ? ' + ' : ''),
											() => recipientWords(to, props.thread)[0],
											html`<${Show} when=${() => recipientWords(to, props.thread)[1]}
												><span class="thinking-word"
													>:${() => recipientWords(to, props.thread)[1]}</span
												><//
											>`,
											html`<${Show} when=${() => !to.name && metered(to.runner, to.model)}
												>${' '}<${Metered}
											/><//>`,
										]}<//
									><span class="thinking-word"
										>${() => (agent(props.thread) ? placeLabel(props.thread) : '')}</span
									><//
								></span
							>
						</button>`}
					ref=${(el) => (picker = el)}
					anchor=${() => anchor ?? box}
					end=${() => !anchor}
					onToggle=${(event) => {
						if (event.newState === 'closed') anchor = undefined
					}}
				>
					<${ModelPicker}
						getTo=${(runner) => toFor(runner, props.thread)}
						selectedRunner=${() => agent(props.thread)?.runner}
						foot=${() => Boolean(agent(props.thread))}
						fromRunner=${() => ownAgent(props.thread)?.runner}
						onChoose=${(to) => {
							choose(to, true, props.thread)
							picker.hidePopover()
						}}
						onConfigure=${(to) => configure(to, props.thread)}
						onRecipients=${() =>
							homeBot(props.thread)
								? undefined
								: (text) => {
										pickRecipients(text)
										picker.hidePopover()
									}}
						folders=${true}
						checkout=${() => !props.thread}
						onClose=${(_e) => picker.hidePopover()}
						after=${(search) => (homeBot(props.thread) ? null : pickerBots(search))}
					/>
				<//>
			</div>
			<div class="popover model-picker mentions" popover="manual" ref=${(el) => (mentionList = el)}>
				<div class="model-controls">
					<ul
						role="listbox"
						ref=${(el) => (mentionRows = el)}
						aria-label=${() => (mention()?.slash ? 'Skills' : 'Bots and threads to mention')}
					>
						<${For} each=${mentionOptions} keyed=${(option) => option.key}>
							${(option) => MentionRow(option, () => props.thread, pickMention)}
						<//>
					</ul>
				</div>
			</div>
		</form>
	`
}

/** A token count in a few characters: 101k, 1M, 1.5M */
const tokens = (count) =>
	count >= 1e6 ? `${+(count / 1e6).toFixed(1)}M` : `${Math.round(count / 1000)}k`

function ContextSheet(props) {
	let contextSheet
	const [memoryOpen, setMemoryOpen] = createSignal(false)
	const contextUsage = createMemo(() => {
		const agent = here(props.thread).find((agent) => agent.contextWindow)
		const latest = conversations[agent?.conversation]?.findLast(
			(entry) =>
				entry.kind === 'pi.compaction' ||
				(entry.kind === 'pi.assistant' && entry.model?.[0]?.usage?.totalTokens),
		)
		if (!latest) return
		if (latest.kind === 'pi.compaction') return { label: 'Compacted' }
		const used = latest.model[0].usage.totalTokens
		// Past about 400k a model answers worse, whatever its window; warmer from halfway there
		const fill =
			used >= 400_000 ? 'past' : used >= 300_000 ? 'due' : used >= 200_000 ? 'near' : undefined
		return { label: `${tokens(used)} of ${tokens(agent.contextWindow)}`, fill }
	})
	const compactNow = busy(() => api(`/api/threads/${props.thread}/compact`, {}))
	return html`
		<${Show} when=${contextUsage}>
			<${Popover}
				class="recall"
				button=${() =>
					html`<button
						type="button"
						class="ghost small pick context"
						data-fill=${() => contextUsage().fill}
						aria-label="Context"
						title="How much of the agent's context window is used"
						onClick=${(event) => props.onEnter(event)}
					>
						<span>${() => contextUsage().label}</span>
					</button>`}
				ref=${(el) => (contextSheet = el)}
				onToggle=${(event) => {
					// The tape counts the thread's messages from its first, so opening it brings them all
					if (event.newState === 'open') loadEarlier(props.thread, true)
					else setMemoryOpen(false)
				}}
			>
				<${Show} when=${() => props.active}>
					<${Panes}
						title="Context"
						onClose=${(_event) => contextSheet.hidePopover()}
						detailTitle="Memory’s lines"
						open=${memoryOpen}
						onBack=${(_event) => setMemoryOpen(false)}
						detail=${html`<${Show} when=${memoryOpen}><${Memory} thread=${() => props.thread} /><//>`}
					>
						<${Compaction} thread=${() => props.thread} />
						<${Show} when=${() => server().modules?.includes('memory')}>
							<ul class="rows">
								<li>
									<button type="button" class="row" onClick=${(_event) => setMemoryOpen(true)}>
										<div>
											<span>Inspect memory</span>
											<small>The lines the agent reads instead of its old messages.</small>
										</div>
										<${Icon} name="next" />
									</button>
								</li>
							</ul>
						<//>
						<button
							type="button"
							class="save"
							disabled=${() => compactNow.state() === 'busy'}
							title=${() =>
								server().modules?.includes('memory')
									? undefined
									: 'Pi summarises the old messages, which costs a model call'}
							onClick=${(_event) => compactNow()}
						>
							<${Show}
								when=${() => compactNow.state() === 'busy'}
								fallback=${html`<${Busy} state=${compactNow.state}>Compact now<//>`}
								>Compacting…<//
							>
						</button>
					<//>
				<//>
			<//>
		<//>
	`
}

/** A click asks only the bot, shift-click adds it beside the agent; either takes a bot already asked off */
function PickerBot(bot, close, thread) {
	const selected = () => askedBots(thread()).some((to) => to.name === bot.name)
	return html`
		<li role="presentation">
			<button
				type="button"
				role="option"
				class="ghost model"
				aria-pressed=${() => String(selected())}
				onClick=${(event) => {
					const others = snapshot(askedBots(thread())).filter((to) => to.name !== bot.name)
					const to = snapshot(agent(thread()))
					if (selected())
						return to || others.length ? setPick(to, others, thread()) : putPick(thread(), null)
					if (!event.shiftKey) return (setPick(null, [botAgent(bot)], thread()), close())
					setPick(to, [...others, botAgent(bot)], thread())
				}}
			>
				<span style=${() => colorOf(bot.name)}>${() => bot.name}</span>
				<${Show} when=${selected}><${Icon} name="check" /><//>
			</button>
		</li>
	`
}

function MentionRow(option, thread, pickMention) {
	const note = () => {
		const { bot, kind } = option()
		return !bot ? kind : isHere(bot, thread()) ? formatAgent(bot.to) : 'not in this thread'
	}
	return html`
		<li role="presentation">
			<button
				type="button"
				role="option"
				tabindex="-1"
				class="ghost model"
				onMouseDown=${(event) => event.preventDefault()}
				onClick=${() => pickMention(option())}
				title=${() => option().description}
			>
				<span style=${() => (option().bot ? colorOf(option().bot.name) : '')}
					>${() => option().label}</span
				>
				<small>${note}</small>
			</button>
		</li>
	`
}

const [compose, setCompose] = createStore({
	drafts: {},
	picks: {},
	settings: {},
})
/**
 * A draft as this page holds it: `key` is what its message posts under; `restored`, a failed send's text left in the
 * box, and `failed`, why, shown until you edit, send or dismiss it
 */
const emptyDraft = { text: '', images: [], key: '', sending: false }
/**
 * A typing beat every 2 s delays the director's pick. Sending ends the beat on the server.
 */
let beat = { thread: null, at: 0 }
/** Each beat and stop carries a number that only grows, so a late beat never outlives the stop sent after it */
let seq = Date.now()
function typed(thread, text) {
	if (!thread) return
	const typing = Boolean(text.trim())
	if (typing && beat.thread === thread && Date.now() - beat.at < 2000) return
	if (!typing && beat.thread !== thread) return
	beat = typing ? { thread, at: Date.now() } : { thread: null, at: 0 }
	api(`/api/threads/${thread}/typing`, { typing, seq: ++seq }).catch(() => {})
}

/** Each mounted composer's textarea, by thread id ('new' for one with none yet), so a quote from its message list can reach it */
const textareas = new Map()
/** Save only the changed fields, so edits elsewhere survive. */
const changeDraftFor = (key, change, fields = ['text']) => {
	setCompose((store) => {
		store.drafts[key] ??= { ...emptyDraft, images: [] }
		// An edit answers a failed send's error
		if (fields.some((field) => field === 'text' || field === 'images'))
			delete store.drafts[key].failed
		change(store.drafts[key])
		store.drafts[key].key ||= requestKey()
	})
	if (fields.length) saveLater(key, fields)
}
/** This page, so it tells its own saves from another device's */
const page = requestKey()
/** Each thread's save waiting out the typing: the fields it carries and its timer; what's waiting here wins over the server's */
const saving = new Map()
/** Text goes half a second after the typing pauses; images and a pick at once, being a deliberate act */
function saveLater(thread, fields) {
	const waiting = saving.get(thread) ?? { fields: new Set(), timer: 0 }
	for (const name of fields) waiting.fields.add(name)
	clearTimeout(waiting.timer)
	waiting.timer = setTimeout(() => save(thread), fields.includes('text') ? 500 : 0)
	saving.set(thread, waiting)
}
/** `keepalive` lets a closing page's save go out; it takes small bodies only, so images, saved at once anyway, stay behind */
function save(thread, keepalive = false) {
	const waiting = saving.get(thread)
	const draft = untrack(() => compose.drafts[thread])
	if (!waiting || !draft) return
	cancelSave(thread)
	const chosen = untrack(() => pick(thread))
	const body = {
		key: draft.key,
		page,
		...(waiting.fields.has('text') && { text: draft.text }),
		...(waiting.fields.has('images') && !keepalive && { images: snapshot(draft.images) }),
		...(waiting.fields.has('pick') && {
			pick: chosen && !chosen.held ? snapshot(chosen) : null,
		}),
	}
	if (keepalive) return saveOnClose(thread, body)
	const flight = flying.get(thread) ?? { saves: 0, missed: false }
	flight.saves++
	flying.set(thread, flight)
	api(draftPath(thread), body)
		.then((answer) => answer.sent && wasSent(thread, body.key, true))
		.catch(() => {})
		.finally(() => {
			if (--flight.saves) return
			flying.delete(thread)
			// Another page saved while this one's save was on its way: what the server holds now is what both show
			if (flight.missed) loadDraft(thread)
		})
}
/** Each thread's saves on their way, and whether another page's save was heard meanwhile */
const flying = new Map()
function cancelSave(thread) {
	clearTimeout(saving.get(thread)?.timer)
	saving.delete(thread)
}
/** Sends on their way: `{thread, key, text}` */
const sendingNow = new Set()
const saveOnClose = (thread, body) => {
	void fetch(`${url}${draftPath(thread)}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
		keepalive: true,
	}).catch(() => {})
}
/**
 * A closing page sends what waits to be saved, and puts each send still on its way back as a draft under its key: if
 * it landed, that save does nothing; if not, the reload finds the message back in the box.
 */
addEventListener('pagehide', () => {
	// Unless something new was written in its box meanwhile, which is saved instead
	const back = [...sendingNow].filter(({ thread }) => {
		const draft = compose.drafts[thread]
		return draft?.sending || !(draft?.text.trim() || draft?.images.length)
	})
	for (const thread of saving.keys())
		if (!back.some((going) => going.thread === thread)) save(thread, true)
	for (const { thread, key, text } of back) saveOnClose(thread, { key, text, page })
})
/**
 * A message went under this draft's key, from here or another device: what was sent leaves the box. Text typed here
 * since, which a save found already sent, stays under a new key and saves again; a failed-looking send put back never does.
 */
function wasSent(thread, key, typedHere = false) {
	let kept = false
	setCompose((store) => {
		const draft = store.drafts[thread]
		if (!draft || draft.key !== key || draft.sending) return
		kept =
			(typedHere || saving.has(thread)) &&
			draft.text !== draft.restored &&
			Boolean(draft.text.trim() || draft.images.length)
		if (!kept) Object.assign(draft, { text: '', images: [] })
		draft.key = requestKey()
		delete draft.restored
		delete draft.failed
		// A new thread's model stays for the next one; Send has already taken its bots off
		if (!kept && thread !== 'new' && store.picks[thread] && !store.picks[thread].held)
			delete store.picks[thread]
	})
	if (kept) saveLater(thread, ['text', 'images'])
}
/** Keys this page sent its messages under: a draft read back under one, as a new thread's on its way, is already gone */
const spent = new Set()
/** The draft as the server has it, unless this page has a save waiting or on its way, which wins until it lands */
function tookDraft(thread, saved) {
	const flight = flying.get(thread)
	if (flight) flight.missed = true
	if (saving.has(thread) || flight) return
	// Its text is gone; a new-thread draft's pick stays for the next one
	if (saved && spent.has(saved.key))
		saved = saved.pick ? { key: '', text: '', images: [], pick: saved.pick } : null
	setCompose((store) => {
		const draft = (store.drafts[thread] ??= { ...emptyDraft, images: [] })
		if (draft.sending) return
		// A failed send's error stays while the box still holds that send as it failed
		if (saved?.key !== draft.key || saved?.text !== draft.text) delete draft.failed
		Object.assign(draft, {
			text: saved?.text ?? '',
			images: saved?.images ?? [],
			// None saved, or one under no key yet like a new thread's pick left behind, gets a key of its own here: the
			// one this page had may be spent already
			key: saved?.key || requestKey(),
		})
		delete draft.restored
		if (saved?.pick) store.picks[thread] = saved.pick
		else if (store.picks[thread] && !store.picks[thread].held) delete store.picks[thread]
	})
}
/** Read, not taken from the feed's first frame, which can predate the save a page closing just before sent */
const loadDraft = (thread) =>
	api(draftPath(thread))
		.then(({ draft }) => tookDraft(thread, draft))
		.catch(() => {})
/** Where a thread's draft is kept; `new`, the one for a thread not started yet */
const draftPath = (thread) => (thread === 'new' ? '/api/draft' : `/api/threads/${thread}/draft`)
/** Each save another page of yours makes to a draft on screen, or its send */
function heardDraft(rows, frame, reset) {
	if (reset) return
	const name = frame.view.slice('draft/'.length)
	const thread = name === 'new' ? name : Number(name)
	const { draft, page: saver, sent } = rows.get('draft')
	if (sent) wasSent(thread, sent)
	else if (saver !== page) tookDraft(thread, draft)
}
/** What you chose in a thread's composer, or the new thread's for `null`; none until you choose */
export const pick = (thread = current()) => compose.picks[thread ?? 'new'] ?? null
const here = (thread = current()) => threadOf(thread)?.agents ?? []
const ownAgent = (thread) => here(thread).find((agent) => agent.to && !agent.to.name)?.to
const runningTo = (thread, to) =>
	here(thread).find((agent) => agent.to?.runner === to.runner && agent.to?.name === to.name)?.to
const lastTo = (thread = current()) => {
	const last = (entries[thread] ?? []).findLast((event) => event.data.to?.length)?.data.to
	if (
		!last ||
		last.some((name) => name.includes('@') || here(thread).some((agent) => agent.name === name))
	)
		return last
	// The last bot asked has since been removed.
	const members = here(thread).filter((agent) => !agent.visiting)
	return members.length ? members.map((agent) => agent.name) : undefined
}
const fallback = (runner) =>
	compose.settings[runner.name] ?? {
		runner: runner.name,
		model: runner.model,
		...(runner.thinking && { thinking: runner.thinking }),
	}
/** Whom the next message asks as the agent: in a bot's home the bot, else the pick, else the thread's agent as it runs */
export const agent = (thread = current()) => {
	const bot = homeBot(thread)
	if (bot) return botAgent(bot)
	const chosen = pick(thread)
	if (chosen) return chosen.agent
	const last = lastTo(thread)
	if (last && !last.some((name) => name.includes('@'))) return null
	const own = ownAgent(thread)
	const first = runners.find((runner) => runner.online) ?? runners[0]
	return own ?? (first?.model ? fallback(first) : null)
}
/** The bots it asks beside it: those picked, or those the thread asked last, as they run */
const askedBots = (thread) => {
	if (homeBot(thread)) return []
	let asked = pick(thread)?.bots
	if (!asked) {
		const last = lastTo(thread)
		asked = here(thread)
			.map((agent) => agent.to)
			.filter((to) => to?.name && last?.includes(to.name))
	}
	// A bot may have moved or been renamed since its last answer or the draft.
	return asked.map((to) => {
		const bot = to.home && homeBot(to.home)
		return bot ? botAgent(bot) : to
	})
}
const isHere = (bot, thread) =>
	here(thread).some((agent) => agent.to?.name === bot.name) ||
	askedBots(thread).some((to) => to.name === bot.name)
/** Bots in this thread come first; a bot's home suggests only threads. */
const mentionsFor = (query, thread) => {
	const typed = query.toLowerCase()
	const starts = (words) => words.toLowerCase().startsWith(typed)
	const hereFirst = [],
		otherBots = []
	if (!homeBot(thread)) {
		for (const bot of bots) {
			if (!starts(bot.name)) continue
			const options = isHere(bot, thread) ? hereFirst : otherBots
			options.push({ key: bot.name, label: bot.name, written: `@${bot.name}`, bot })
		}
	}
	const titled = typed
		? threadRows()
				.open.filter(
					(row) => row.id !== thread && row.title && row.title.split(/[^\w.-]+/).some(starts),
				)
				.slice(0, 8)
		: []
	return [
		...hereFirst,
		...otherBots,
		...titled.map((row) => ({
			key: `thread-${row.id}`,
			label: row.title,
			written: threadLinkText(row),
			kind: 'thread',
		})),
	]
}
/** Each runner folder's skills, `runner:dir` → [{name, description}], fetched once per page */
const [skills, setSkills] = createStore({})
/** Where the message's agent works: the runner and folder its skills come from */
const workplace = (thread) => {
	const to = recipients(thread)[0]
	return to?.runner && { runner: to.runner, dir: to.dir ?? '' }
}
const loadSkills = (thread) => {
	const at = workplace(thread)
	if (!at || !server().modules?.includes('context')) return
	const key = `${at.runner}:${at.dir}`
	if (key in skills) return
	setSkills((store) => void (store[key] = []))
	api(`/api/context?runner=${encodeURIComponent(at.runner)}&dir=${encodeURIComponent(at.dir)}`)
		.then(({ skills: found }) => setSkills((store) => void (store[key] = found ?? [])))
		.catch(() => setSkills((store) => void delete store[key]))
}
/** The skills a `/` could pick, by the start of their name, for the runner and folder the message goes to */
const skillsFor = (query, thread) => {
	const at = workplace(thread)
	const typed = query.toLowerCase()
	return (skills[at ? `${at.runner}:${at.dir}` : ''] ?? [])
		.filter((skill) => skill.name.toLowerCase().startsWith(typed))
		.map((skill) => ({
			key: `skill-${skill.name}`,
			label: skill.name,
			written: `/skill:${skill.name}`,
			kind: 'skill',
			description: skill.description,
		}))
}
/** A thread with at least two members, agent or bots: a message whose sender chose no one goes without `to` */
const directing = (thread) =>
	Boolean(thread && here(thread).filter((agent) => agent.to && !agent.visiting).length > 1)
/** The bots a thread's draft asks by its opening @s; none in a bot's home, which is hers alone */
const mentionedBots = (thread) => {
	const text = compose.drafts[thread ?? 'new']?.text
	if (!text || homeBot(thread)) return []
	const opening = text.match(/^\s*(?:@[\w.-]+[\s,:;]*)*/)[0]
	const names = new Set(
		[...opening.matchAll(/@([\w.-]+)/g)].map(([, word]) => word.replace(/\.+$/, '').toLowerCase()),
	)
	return bots.filter((bot) => names.has(bot.name.toLowerCase())).map(botAgent)
}
/** A new-thread pick survives its send as the next default, not a choice for the next draft. */
const explicitPick = (thread) => {
	const chosen = pick(thread)
	if (!chosen || chosen.held) return null
	return thread || chosen.forDraft === compose.drafts.new?.key ? chosen : null
}
const overruled = (thread) => Boolean(explicitPick(thread) && mentionedBots(thread).length)
/** `model:thinking@runner/folder`, as the picker's label writes it: the folder after a runner's name, `~` its home, relative to its own folder */
const placedTo = (text) => {
	const to = agentTo(text)
	const runner = runners.find(
		(runner) => to.runner !== runner.name && to.runner.startsWith(`${runner.name}/`),
	)
	if (!runner) return to
	const dir = to.runner.slice(runner.name.length + 1)
	return {
		...to,
		runner: runner.name,
		...(dir && { dir: dir.replace(/^~(?=\/|$)/, runner.home ?? '~') }),
	}
}
/** Whom the message asks: the bots its opening @s name, and only them, else the pick or the thread's */
export const recipients = (thread = current()) => {
	const named = mentionedBots(thread)
	if (named.length) return named
	return [agent(thread), ...askedBots(thread)].filter(Boolean)
}
/** A bot by its name, an agent by its model, then its thinking, as `pi --model model:thinking` takes them; the provider only when it bills per use, since that's who charges; the runner is the picker's to show. Without thinking asked, it keeps the running level, or the runner's known pi default. */
const recipientWords = (to, thread) => {
	const running = here(thread).find(
		(agent) =>
			agent.to?.name === to.name && agent.to?.model === to.model && agent.to?.runner === to.runner,
	)?.to
	const runner = runners.find((runner) => runner.name === to.runner)
	const thinking = to.thinking ?? (running ? running.thinking : runner?.thinking)
	if (to.name) return [to.name]
	const model = metered(to.runner, to.model) ? to.model : modelWord(to.runner, to.model)
	return [model, thinking]
}
/** The folder the next message's agent works in: as picked, else where it runs now, else its runner's own */
export const folderOf = (thread) => {
	// In a group whose last message asked no agent, the thread's own agent still works where it did
	const to = agent(thread) ?? ownAgent(thread)
	const runner = to && runners.find((runner) => runner.name === to.runner)
	if (!runner?.dir) return
	const running = runningTo(thread, to)
	const dir = to.dir ?? running?.dir
	if (!dir) return runner.dir
	return /^([/\\]|[A-Za-z]:)/.test(dir) ? dir : `${runner.dir}/${dir}`
}
/** A title short enough to leave the box's placeholder on one line, cut at a word */
const clipped = (title, most = 28) => {
	const chars = [...title]
	if (chars.length <= most) return title
	const cut = chars.slice(0, most).join('')
	const space = cut.lastIndexOf(' ')
	return `${(space > most / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '')}…`
}
/** Names as a sentence lists them: "a", "a and b", "a, b and c", or past three "a, b and 2 others" */
const listed = (names) => {
	if (names.length < 2) return names[0]
	if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
	return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
/** Prefix a folder with its runner only when there is more than one online. */
/** Where the agent works, written after it like a URL's host and path: `@runner/folder` */
const placeLabel = (thread) => {
	const folder = folderOf(thread)?.split(/[\\/]/).filter(Boolean).pop()
	const runner = (agent(thread) ?? ownAgent(thread))?.runner
	return runner ? `@${runner}${folder ? `/${folder}` : ''}` : ''
}
/** What a runner's controls show: the agent asked, if it runs there, else what was last chosen there */
const toFor = (runner, thread = current()) => {
	const selected = agent(thread)
	return selected?.runner === runner.name ? selected : fallback(runner)
}
/** A pick as it is, `null` for none, saved with the draft */
const putPick = (thread, next) => {
	setCompose((store) => {
		if (next) store.picks[thread ?? 'new'] = next
		else delete store.picks[thread ?? 'new']
	})
	changeDraftFor(thread ?? 'new', () => {}, ['pick'])
}
/** A draft aimed at a bot must not invite it straight back after removal. */
export function unpickBot(thread, home) {
	const chosen = snapshot(pick(thread))
	if (!chosen?.bots.some((bot) => bot.home === home)) return
	const bots = chosen.bots.filter((bot) => bot.home !== home)
	putPick(thread, chosen.agent || bots.length ? { ...chosen, bots } : null)
}
/** `held` marks a pick made only to keep the label still while you type, not one you chose */
const setPick = (to, bots, thread = current(), held = false) => {
	// Start the draft before tying the choice to its key. A held pick isn't saved.
	if (!held) changeDraftFor(thread ?? 'new', () => {}, ['pick'])
	setCompose((store) => {
		store.picks[thread ?? 'new'] = {
			agent: to,
			bots,
			...(held && { held }),
			...(!thread && !held && { forDraft: store.drafts.new.key }),
		}
		if (to && !to.name) store.settings[to.runner] = to
	})
}
/** Choosing a model replaces the agent's pick and keeps the bots; in a bot's home, it is the bot's own model */
export function choose(asked, always = true, thread = current()) {
	const runner = runners.find((runner) => runner.name === asked.runner)
	const thinking = clampLevel(runner, asked.model, asked.thinking)
	const to = { ...asked, ...(thinking && { thinking }) }
	const bot = homeBot(thread)
	if (bot) return saveBot(bot.name, { to: { ...to, name: undefined } }).catch(report)
	if (always || agent(thread)?.runner === to.runner)
		setPick(to, snapshot(askedBots(thread)), thread)
	else setCompose((store) => void (store.settings[to.runner] = to))
}
/** A runner's settings change the agent's pick only when the agent is on that runner */
export const configure = (to, thread = current()) => choose(to, false, thread)

const mac = /Mac|iPhone|iPad/.test(navigator.platform)
const mod = mac ? 'Cmd' : 'Ctrl'
/** Pi's own keys from its terminal: Shift+Tab cycles thinking, Ctrl+P cycles models and Shift+Ctrl+P back, Ctrl+L opens the picker; Cmd on a Mac */
const piKey = (event) => {
	if (event.isComposing || event.altKey) return
	const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
	if (event.key === 'Tab' && event.shiftKey && !event.ctrlKey && !event.metaKey) return 'thinking'
	if (held && event.key.toLowerCase() === 'p') return event.shiftKey ? 'previous' : 'next'
	if (held && !event.shiftKey && event.key.toLowerCase() === 'l') return 'picker'
}
/** The runner the keys change, as the picker's foot picks it: the asked agent's, else the first online */
const keyRunner = (thread) =>
	runners.find((runner) => runner.name === agent(thread)?.runner && runner.dir) ??
	runners.find((runner) => runner.online)
/** Thinking one level up among those the model can use, wrapping to the first, from the level the label shows, as the picker's thinking row sets it */
const cycleThinking = (thread) => {
	const runner = keyRunner(thread)
	// A pick of bots alone has no agent whose thinking the label shows
	if (!runner || !agent(thread)) return false
	const to = toFor(runner, thread)
	const running = runningTo(thread, to)
	const now = to.thinking ?? running?.thinking ?? runner.thinking ?? 'off'
	const levels = levelsOf(runner, to.model)
	const next =
		levels.find((level) => THINKING_LEVELS.indexOf(level) > THINKING_LEVELS.indexOf(now)) ??
		levels[0]
	if (next === now) return false
	configure({ ...to, thinking: next }, thread)
	return true
}
/** The runner's default model, then those its newest threads run, five in all, and the one asked now */
const shortList = (runner, to) => {
	const recent = threadRows()
		.open.flatMap((row) => row.agents ?? [])
		.map((agent) => agent.to)
		.filter((each) => each && !each.name && each.runner === runner.name)
		.map((each) => each.model)
	const list = [...new Set([runner.model, ...recent].filter(Boolean))].slice(0, 5)
	return to.model && !list.includes(to.model) ? [...list, to.model] : list
}
/** The next model on the short list, or the one before, chosen as a tap in the picker chooses it */
const cycleModel = (thread, step) => {
	const runner = keyRunner(thread)
	if (!runner?.online) return false
	const to = toFor(runner, thread)
	const list = shortList(runner, to)
	if (list.length < 2) return false
	const at = list.indexOf(to.model)
	// From none on the list, forward starts at the first and back at the last
	const model = at < 0 ? list.at(step > 0 ? 0 : -1) : list[(at + step + list.length) % list.length]
	choose({ ...to, name: undefined, model }, true, thread)
	return true
}

/** A bot's settings open the current composer's picker, which already edits that bot's agent. */
let openComposerPicker
export const openPicker = (anchor) => openComposerPicker?.(anchor)

/** Append a separate blockquote and leave the caret on a blank line below it. */
export const appendQuote = (thread, text) => {
	const key = thread ?? 'new'
	const block = text
		.replace(/^\s*\n+|\n+\s*$/g, '')
		.split('\n')
		.map((line) => `> ${line}`)
		.join('\n')
	let full
	changeDraftFor(key, (draft) => {
		const before = draft.text.replace(/\s+$/, '')
		full = `${before ? `${before}\n\n` : ''}${block}\n\n`
		draft.text = full
	})
	const input = textareas.get(key)
	if (!input) return
	input.focus()
	input.value = full
	input.setSelectionRange(full.length, full.length)
}

/** Put text into a thread's draft composer (append or replace) and focus it. */
export const draftText = (thread, text, { replace = false } = {}) => {
	const key = thread ?? 'new'
	const piece = String(text ?? '').trim()
	if (!piece) return
	let full
	changeDraftFor(key, (draft) => {
		if (replace) {
			full = piece
		} else {
			const before = draft.text.replace(/\s+$/, '')
			full = before ? `${before}\n${piece}` : piece
		}
		draft.text = full
	})
	const input = textareas.get(key)
	if (!input) return
	input.focus()
	input.value = full
	input.setSelectionRange(full.length, full.length)
}
