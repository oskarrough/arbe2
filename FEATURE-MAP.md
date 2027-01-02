# Feature map

Where things live, so you open the right file first. The README says what each thing is; this says where it is.

```
bin.js                   the `arbe` executable: help when bare, `SHORT` command names (`takeShort`), `server run` in the foreground, CLI commands or runner, each after `installed` when the lockfile moved
server/
  server.js              the server: Pi Durable store, tasks, the route table and `core`; it builds the files below and wires them together
    Thread, Runners, Keys, Receipts   its docs (defineDoc); sessionDoc, shared session defaults
    Anchor, Admit, Deliver            tasks: own an agent, take a message in, hand it over
    person                            whether a person wrote a message
    ownAnswer, agentKey, writerKey, toNames   which agent wrote a message, by its conversation; a bot's key (its home) and name
    memberKey                         a bot an older message names, by the thread's `aliases`
    send, append                      write a message and hand it to each agent it asks
    ask, route, ROUTE, fresh          whom a message asks; the director's saved pick
    TRAIL, trailed, nameIn, ranAs     a thread's trail, in a conversation of its own: each step written in its commit, `trail/<id>`
    messages                          a thread's messages, or only the newest, the ones since one or a time, or those that match, read back from its end
    routed, noteRoute, withRoute      reading messages as their director's pick or withdrawal leaves them
    Draft                             a person's unsent draft per thread, and for a new one; `draft/<id>` feed view
    afterCommit                       best-effort work after a commit
    isWork, busy, workIn              whether a thread has work
    workingThreads, workingIn, archivedThreadOf   which threads use a checkout, counting quiet scripts too
    families, familyField             open families of threads
    core.*                            what modules call: trailed, conversations, feed, presence and serverSources, snapshot, spent, task, tasks, signal, threadRows, threadMatch, houseAddress
    entryStored, documentStored, endedHooks, runnerHooks, withdrawn   modules' hooks of the same names (`ended` for endedHooks, `runner` for runnerHooks, `uninvited` for uninvitedHooks)
    committed                         modules' hook of that name: each commit Pi stored, whole, with its seq
    reconfigure, addAgent, newAgent, setUp  an agent starting, or switching model/thinking/runner/folder in place; modules get only addAgent
    botTool                           the `bot` tool, offered only to a bot in its home or its dreams (rewritesItselfIn)
    scriptTools                       Code Mode's prompt section: each tool scripts can call, named once
    outcome, tell, endRun, faulted    an answer or failure posted back; the answered, stopped or failed step in the trail
    Admit, hand, restore              messages held for a run: Admit steers or queues a follow-up (visitors get the invitation’s pictures and up to ten earlier messages as text); hand advances the agent's position, restore gives unplaced input back
    stopRun, noteStop                 stop a worker by its latest run; show who stopped work, agent or person
    reachable                         a message waits for its agent's runner
    work, busiest, agentsIn           working / offline / idle for agents, threads, runners
    threadIds                         newest-first thread ids
    conversationRecord                each conversation's record as commits change it
    anyRunner                         `bash` with a `runner`; selectRunners and runnerCatalogs for `runners` and GET /api/runners by name or model (runnerCatalogs gives send-ready addresses with model, full rows otherwise; modelLines formats them; availableModels also serves the picker)
    harnessSettings, provide          Pi's settings; a runner's models as Pi's provider
    httpRoutes, moduleHttpRoutes      the HTTP route table and the house-wide and per-thread routes each module's `serve` adds
    threadMatch, place, movedFamilies   which rows a commit updates on the `threads`, `archived` and `thread/<id>` feeds, including open families split or joined by archiving
  convert.js             convertStore: startup Pi schema check (PI_SCHEMA_CONVERTED) and one-time SQLite conversions before the store opens; applyStoreConversion makes the backup and owns the transaction; convertCheckoutRunners proves local JJ checkout ownership before repairing old runner names or retiring missing workspaces
                         for convertEventScripts, convertMentionsOnly, convertThinking and convertCheckoutSaves (sends a removal stopped mid-save back to check again); convertSharedInstructions backs up and converts arbe.json separately
  auth.js                createAuth, sha256, origin, loopback, loopbackHost: owner.key, cookies and bearer keys, invite key index (indexInviteKeys), whoSent, senderForKey, answersTo, fromAgent/agentPeer, ownerOnly, newKey
  invites.js             createInvites: GET/POST/DELETE /api/invites (listInvites, invite, uninvite), inviteMessage/inviteSharing/saveShare; GET /api/link, modules and the startup banner use houseAddress, POST /api/link uses reachableAt; servedAt, serveFix and tailscaleMachine query Tailscale through tailscaleJson
  runners.js             createHouseRunners, runnerScript: runner keys (mintKey, revoke), renameRunner (POST /api/runners/:name/rename), runnerList, connectRunner (socket handshake, heartbeat and model catalog), /connect-runner shell installer, and connectSelf (the house's own runner)
  shared-instructions.js DEFAULT_SHARED_INSTRUCTIONS and DEFAULT_SHARED_BOT_INSTRUCTIONS: the wording of Arbe's two defaults, nothing else
  settings.js            createHouseSettings: houseName, inConfigTurn, saveSettings (POST /api/settings: LIVE_SETTINGS applies the house name, shared instructions, memory, director and models settings live; settingsSaved refreshes the server view), backup (POST /api/backup, VACUUM INTO in a worker), restartSoon and restart (POST /api/restart)
  http.js                createHttp, createSockets, startHookListener, readJson, respond, IMAGE_BYTES: static client files, /packages/*, ETag sendFile, handleRequest, POST /api/me, owner/Serve HTTP listeners, the separate POST /hooks/:id webhook listener, WebSocket upgrades (upgrade) for /ws browser feeds, runner connections and module `connect` sockets, plus closeGuestSockets
  entry-cache.js         createEntryCache: back searches newest first, heardEntry keeps up with commits; loadEntries shares reads of recent entries and older ones by kind
  conversations.js       createConversations: `agents/<id>` feed (agentRows, agentRow, liveOf, followLive, cutOf, cutRow, covers, shortened, visible), wholeEntry (GET /api/conversations/:id?entry=), conversationView and promptOf (GET /api/conversations/:id/prompt)
  thread-views.js        createThreadViews, answerStatus: threadList, threadRows, threadRow, unreadOf, listFacts/factsOf, status, threadStates, latestRun, authors, opening, shapeMessages, windowOf, threadPage, readThreads, mostRecent, agentWork, messageAt, messageEntry (also for opening a picture), trail and newest
  addressing.js          createAddressing, offered, cwdOf, placedTo: resolveTo (a `to` on its runner), resolveIn (a `to` in a thread: `12`, `12/ada`, a bot, a member, or a switch), resolveEach, resolveModel, nearestModels, agentOf, whoIs, askable and agentsHere (resolving whom a message asks on which runner, model, thinking and folder); module hooks reach it through server.js `hooks`
  commands.js            createCommands: receipt/once, recipients (opening @s, the director, then `to`)/seat, sendEntry, removeBot (keeps the conversation for history), moveAgent/askAgain, withdraw, createThread/startThread/checkoutOf, forkThread/positionInFork/dismissedAt, setTitle/setTitleIn, setTools, setMentionsOnly, compact/compactingAt, archiveIn/unarchiveIn/archiveThread and markRead
  drafts.js              createDrafts, draftOf, NEW, shownDraft, emptySent, sendScope: draftIn/saveDraft, a person's draft per thread
  tools.js               createTools: a thread's tools; toolList (checks a list), toolsOf (what Pi takes), toolsFor (narrowed by a bot's home), withheld (what instructions say is missing), botTool and retool (a thread's tools reaching its agents)
  sql-tables.js          the `arbe_` tables, the house as SQL in arbe's database: SCHEMA, INDEXES and SEARCH_TRIGGERS (after fill), projector (one function per kind of
                         Pi record, withdrawal and restoreInFork for search, call, usage and compactions for arbe_spend, apply, know), snapshot (Pi's records at one commit), catchUp (only records created or changed since seq/last_id), recordsOf (one commit's; both keep KEPT_OF_MODEL of a model call or tool result), fill; keep, the worker
                         that writes them (resume, make, apply on a beat, closed, settle, fail), compare in a child process
                         with againstRebuild and FACTS; createSqlTables: told of every commit from when Pi opens, exact for rows once the worker has applied every commit the read started with, stop, serve (GET /api/read, ?check, POST {rebuild})
  feed.js                createFeed: versioned /ws views, subscriptions, row deltas, replay and eviction; `source` and `sourceMap`, state no commit carries, whose writes reread the views that list them in `sources` (a map's entry, just its row)
  images.js              addressed, serveImage, imageList (a post's images, checked): image URLs and dimensions in thread pages, cached bytes at GET /api/threads/:id/images/:entry-:n
                         createShown: shown, picturePaths (pictures and recordings an answer, `send` or `ask_person` shows as `![](path)`, read through its runner and attached)
  audio.js               createAudio: save a runner's WAV or MP3 once in the picture store, serve byte ranges at GET /api/audio/:name
  image-store.js         openImageStorage: one payload per identical image in Pi entries; imageBytes keeps canonical base64 as bytes, convertImageStorage moves saved images, withImages restores their exact spelling for Pi's reads and replay, on first access for thread pictures
  version.js             watchVersion: the client version and whether server code changed since startup
  update.js              gitHead, fetchRelease and activateRelease (also for the CLI), createUpdate: self-update, release staging and releaseFailure, global install polling, checkout checks (POST /api/checkout/check, POST /api/update) and commit history (GET /api/changes and GET /api/changes/coming)
                         stageRelease prepares a desktop release; settings.js restart calls activateStagedRelease, and server.js drops the rollback copy only when the next release listens
  install.js             a global install (bun, npm, pnpm): findInstall from `.commit` (export-subst) and the package manager's
                         global package.json, newestOf/newestIn (GitHub's refs, every minute), fetchNewest (POST /api/update);
                         installed: a checkout's pnpm install when its lockfile moved, from bin.js and restart
                         copyAt, versionOf: the arbe a terminal runs (install, release, packed copy or checkout), its version and update
                         line, for bin.js `--version`, cli.js's unknown-command line and `update`
  modules.js             builtIn, dataDir, arbe.json, MODULES; loads each module's server and runner half;
                         localServer: CLI and runner check whether the server URL is local before reading the owner key
                         leftovers: an off module's `off(core)` settles the tasks it left; configureModule: a module's own `configure` for its section of POST /api/settings
                         convertModuleList: on house and runner startup, rewrites old module names in arbe.json (RENAMED) and drops ones now core (CORE), moves usage settings to insights, after a backup
                         selectHouse, houseDir, configDir, housesDir, houseStore, housePorts, whereHouse, withHouseFolder, lockHolder, processAlive, houseUrl, serverFor, insteadOfHouse: which house ARBE_HOUSE (bin.js `--house`) means,
                         its folder, its store lock (ignoring pre-boot locks), and where it listens (ports.json beside the store, which server.js writes as it listens)
runner/
  login.js               loginOps: `login-providers`, `login-start`, `login-step`, pi's login flows driven from the page, one per provider at a time; the server's `/api/runners/:name/login` passes steps through
  runner.js              a runner: offers models and folders, refreshModels picks up Pi providers when the picker opens, openAntigravity binds a Pi session per conversation, `model-auth` tells modelError whether a provider has a login and which others offer the model, runs agents on its machine; writeKey/remembered, the key file with how it started (server, folders, --docker) so `--name` alone starts it again, a key saved for another server never tried
                         ready and mint, a free name and a key before it dials; again, the `arbe runner` line its errors print, ownName when a name clashes; resolve, what `--model` runs; offers and billing, the `models` op
  box.js                 `--docker`: the box's image, its firewall, its home at the host's path as the host's user (`settle` hands the volume over as root with a no-follow chown, then `settle-home.cjs`, as the user, moves an old `/home/node` volume over and writes the box-home marker last), logins and the runner started inside it; piSettings, packageSources and carryDefaults bring over pi packages and defaults; boxLogin, `--login`'s shell; a house on the same Linux machine is dialled at its Serve port on Docker's bridge (dockerBridge in server/modules.js, which the server's Serve also listens on)
  runner-updater.js      what `curl <server>/connect-runner | sh` starts; keeps the runner up to date
  protocol.js            the runner protocol: createRunners (server; a phase change or rename tells `changed`, the feed's `presence`; its `calls` are the feed's `runnerCalls`), serveRunner (runner, scriptFetch for scheduled scripts, keeps Claude Code prompt updates in place after tool redefinitions, keeps Antigravity tool turns alive, retires idle sessions, isolates summaries and starts a fresh conversation after compaction), antigravityMessages (places updates before the input they apply to, never moving a compactionSummary), runnerProvider, textOnlyErrors (omit pictures from tool errors for Claude Code), prepareStream (fit the full history to the model and runner limits before matching the cached prefix by messageKey; omit oldest pictures first, never the newest post’s), packet (RUNNER_BYTES on both ends), piSessionBatches (fit whole entries to each packet), MAX_IMAGES per post, remoteEnv, closest (models most like an asked name)
    FILE_METHODS                      Pi's remote file methods (including flushDir), read-only restrictions, and reader handles
cli/
  house.js               `arbe house ls|remove`: the houses on this machine, each a folder under houses/ (`arbe house new` makes one, `houseRow` the JSON for new and ls, checking `answering` against `GET /api/server`; housePorts in server/modules.js reserves its ports); `arbe server start`, which prints the startup lines from the log and adds the owner key from ownerKeyHere, and `arbe server stop` (`POST /api/stop`)
  help.js                `arbe --help` and every command's own (`helpFor`, `commandOf`), for bin.js, house.js and the runner
  cli.js                 the API from a terminal (bin.js hands it every command but server, house and a bare `runner`); `parse` the flags, `api` and `withExit` the exit codes (3 missing, 4 unreachable or refused, 124 `wait --for`), `subscribe` a feed view; `runnerRef` and `unique` take a runner, invite or pi session by the start of its name or id; `codeOf`, `idOfCode` and `threadRef` a thread's code and a thread by its number or the start of its code, `shownCode` its unique start in bold; `list` a list's --json and -q; `new` (`startThread`, also `thread new`) and `send THREAD`, both printing the link (`sentLine`, or the JSON receipt) then the answers (`printAnswers`), `show` for `read` and `wait` JSON lines, `nextFrame` for `waitThread` (one thread) and `waitUnder` (`wait THREAD --under` on the `threads` feed); `thread` new, ls (the default), read, stop, archive, unarchive, rename and fork (at a message's address or the newest entry; `threadLink` its link); `search`, `inbox` and `schedule` (ls by default, cancel, pause, resume, run) over their modules' routes, `moduleApi` saying when one is off; `insights` over GET /api/insights?sql; `startThread` defaults to a runner on this machine and this shell's folder, `shortModel` matches a model without @runner and lets you pick a model and runner, `listThreads` the newest open ones; `invite`, the owner's browser link (POST /api/link) without a name, --qr as a QR code (qr), with a name that person's invite (inviteNamed), with ls and rm; `update` (alias `upgrade`): this copy through install.js newestOf and fetchNewest, then the house, a release or install by POST /api/update, a checkout whose code changed (`stale`) by POST /api/restart, both through restartInto; `runner` ls, key, revoke and rename; `moved`, the old names' pointers
lib/
  messages.js            firstLine, authorConversation, written, said, pictureAddress, mentions and mentions-only routing
  agent-work.js          workLine for the entries of an agent’s work
  events.js              eventText, runnerEvent, inScope and stepText for the trail
  durable.js             copyDoc, finished, background, collect and firstIn for Pi documents, tasks and scans
  people.js              authorLine, personName and ownerName
  sharing.js             serveLine and unreachable for tailnet sharing
  side-models.js         smallModel/smallModels, configuredModel, addressOnline and complete for side work
  model-errors.js        modelError: login, credit and other model failures
  director-times.js      directorTimes: validate director settings and convert seconds to milliseconds
  util.js                requiredText, errorLine and scopedKey (a request key namespaced by its scope)
modules/                 one file each, or a folder with its server.js and client.js; a client half is served at /modules/<name>/; modules/README.md says how to build one
  send.js                `send`, `stop` and `threads` tools: resolveThread by id or title; answeredQuestions and reply for
                         cross-thread answers; checkoutOf (the folder a new agent starts in), openMessage by address, readThreads in thread-views.js for entries, agent work, steps and lists
  auto-title.js          AutoTitle, sanitizeThreadTitle, TITLE_RULES, fits, agentTitled (a new thread an agent titled); serve
  memory.js              memory lines (Line task), `zoom`, writerOf, demand, catchUp (summary and messages kept in full), beforeCompact, inTurn, writeLines,
                         indexOf, messagesAt, checked, remembers, setMemory, view, opened, views, layOut, render, rendered,
                         progress and its `backlog/` feed (what's left to write, the pace in `paces`)
  bots.js                bots: their doc, `bot` tool, /api/bots (serve, change, remove, botKey, write; `?names` for botNames; `?asked` reads core.opening;
                         `?versions=<name>&doc=` versionsOf), answeredAt, posted, homesOf, prepareBot, botAgent, botAt, names, botOf, botInstructions,
                         botLearned, botThreads, volatility, withoutProject; dreamsThread, botRecord, rewritesItselfIn
                         Learned: learnedParts, loadedOf (what loads on every turn), fill, checkLearned; numbered in dreams.js labels lessons in the gate
                         Versions: changedDocuments (edited or restore), requireCutsOnly (dream edits), saveVersion, versionHistory (what the bot tool shows)
  dreams.js              dreams: /api/dreams and the dreams tool (setDreams, scheduleDream); GATE (stored task script), dream_gate (readWindow and messagePage keep the original window for messages held over, failedRuns,
                         screenMessage classifies with questionsFor and SCREEN/REPEATS/KEEP, fitGatePost sizes the gate post); dreamPrompt tells the bot how to keep its diary and edit its learned
  context.js             AGENTS.md, skills and cwd from the runner; expand, skillCommand
  director.js            the `direct` hook and Pick task: directing, picks, typing, beatOf, typingIn, sent, Nudge,
                         agentsOf (members and visitors), pick, classify (Jev), firstBots (new thread invitations from prose), judge (Jev picks), decide (chooser model), covers, turns, botTurns, section; off, settle: leftover picks once it's off
  feedback.js            Send feedback in Settings and Cmd-K
  mermaid.js             nudges agents toward Mermaid diagrams
  html/                  interactive HTML pages rendered inline in threads
    server.js            Html doc, `html_render` tool (inline `html` or runner `path`, optional `audio` path), `widgets`, `widget_state`, `widget_change`, `place` offers, personal pins (`/api/html?pin` and `?pin=inbox`, html-pin and html-inbox-pin feeds), `afterTool` collects previews from scripts, prompt section, serve (`GET/POST /api/threads/:id/html`, `name` for widgets)
    widgets.js           Widgets index, immutable Version and shared State docs, widgets (find across the house via GET /api/html?query=, list, read, write, change), html-widgets/ list and html-widget/ feed; applied adapts Chord Delta ops to Pi drafts
    state-bridge.generated.js   Roam’s stateBridge and Chord Delta, loaded only for widgets. From [pi 6549fef](https://github.com/earendil-works/pi/tree/6549fef836a13f6e9e8a073761c809616e5dd19a/apps/roam/plugins/html-widgets), copy state-bridge.generated.ts as JS below the MIT notice
    document.js          widgetBridge (window.arbe.state, reply and dismiss), MAX_HTML_BYTES, findViewportHeight, isHtmlDocument, imageBridge (SVG or canvas to PNG), audioBridge (one recording by reply port), wrapHtml (CSP, theme vars, auto-height and `window.arbe.draft` prelude)
    client.js            connectWidget (one port per frame), WidgetAction (the viewer confirms a reply or dismissal), PinButton and WidgetPin beside Search, HtmlRow for original widgets and linked embeds (followWidget in thread.js), widgetPath/widgetLink/widgetAddress in client/address.js, frameDocument carries thread styles into both sandboxed frames, frameLoaded sends the font files, remembered heights, live theme sync, audio and composer draft bridges, CopyImage, Source toggle and fullscreen dialog
  canvas/                a tldraw canvas per thread
    server.js            Canvas doc, rooms, `canvas_look` (look, seen, report, present), `canvas_act` (act, apply, created,
                         updated); canvasShape (API), shapeForAgent (tool output); meta.by (authorizeRecord, onCommittedChanges, grew); serve, connect
    client.js            Canvas: load, board, fitLabels, reportSeen; CanvasRow, showOnCanvas
    agent/               canvas_act's action schema from tldraw's agent starter kit
    tldraw.js            the one place tldraw's version is named
  notes/                 a thread's notes, one scratchpad people and agents share
    server.js            Notes doc, pad (read), notesIn (text inside a commit), write, edited (the tool's add/tick/edit/remove), the `notes/` feed, the section, the
                         `notes` tool; serve, mentionsOf (server.js titledThreads, threadStates)
    merge.js             merge: two edits of one text, line by line, both kept where they clash; lineEdits keeps current provenance
    mentions.js          stateLabel, the words on a thread mention in the pad and prompt
    lines.js             lineOf, the text and tickbox of a line
    float.js             the note out of the column: floatNote, closeNote, pinNote, placeOf (kept whole in the window), track
                         (drag and resize); per thread in localStorage `notes-float`, the pin in `notes-pinned`
    client.js            Notes page (edit, save, replace, toggle, clear), last seen revision and change tint; Line, addNotes, NotesRow; noteToggle in both thread headers
  inbox-bot/
    server.js            serve (/api/inbox-bot), Window and its feed, inboxHome, snapshot (live questions, failures and dated leads in the home prompt; `inbox` adds the current window and timestamped history, or replaces or clears the window), handsOffAdvice, mentionAdvice (replaces the director’s handoff advice for this bot); discover schedules the script on creation or start, changes reads new message addresses; posted, tracks and firstReply gather questions, failures, open waits and first answers in News
                         gather sets one 30-second Batch on news or restart; mergeScheduled folds the bot's due checks into it; clearNews releases the window hidden on question close; off and stopChecks retire the bot's tasks
    client.js            InboxBot, Start and Window (HtmlRow and the latest exchange in the bot’s home)
  inbox.js               `ask_person` and withdrawQuestion; questions (answers, dismissals and withdrawals check in the commit that closes the question), THREAD_QUESTIONS and OPEN_QUESTIONS (shared with insights/queries.js), openQuestions and unanswered, questionItems and listQuestions (the `inbox` feed and GET /api/inbox); serve (dismissals and their Inbox messages); posted (the trail's question-answered)
  schedule.js            scheduled tasks: `schedule` tool, create, makeIn (also sets discovery in the Inbox bot’s own commit), edit, placed, recipientsOf, current, ScheduledTask (sleepOn, sleepUntil, endOf,
                         onward, Control, Hooked, Happened, triggerOf), run (mergeScheduled before an automatic agent post), whomToAsk, scheduleOf, startOf, firstRun, signalHappened, already, runIfAlready,
                         runner, uninvited, committed and listen (tasks waiting for events), entryStored, live (tasks by Pi status), taskList (the API's list), taskForChange, cancel, control, scriptAgentKey, tellPaused, scriptOf, stillGoing (the overlap skip), steps (end, next, onward, post), the `scripted` phase; serve, ranUnder (`?ran`, a task's runs in new threads: children whose first message has a schedule_id, read by core.opening)
  script.js              a scheduled task's script: ScriptRun, Said doc, the `scheduled_script` tool (Code Mode with post, done
                         and keep as globals, scriptGlobal; fetch via the runner’s scriptFetch), scriptRunIdOf (a call id's ScriptRun id), outcomeOf, the hook that keeps it from `schedule`
  hooks.js               outside events for scheduled tasks: Hook doc, issue, webhook (auth, admission, receipt, signal),
                         githubEvent and SHAPES (typed facts), liveHookTask and requireCurrentHook; serve (read, rotate, raw)
  web-search.js          `web_search`
  terminal-status.js     Program Status Protocol (OSC 7501) on the runner's terminal: tell and touched (the threads a commit changed), heard
  matrix.js              the Matrix bot: configure (Settings → Matrix signs it in), MatrixBridge (which Matrix thread is which arbe thread) and forgetOld (drops those unused for 30 days), sync (whoami, then the long poll), answerInvites, readBatch and messageOf (what a sync brought), mentionsOf (what counts as a mention), relay (a mention asks a bot or a named thread; replies continue it), posted and MatrixSend (answers back to the room), status (what Settings shows), section and serve (a thread's rooms, for its agent and its header); client/components/settings.js matrixPage, client/components/thread.js matrixRooms ("in Matrix: …" at a thread's top)
  search/                search over the read model's FTS5 index of messages (sql-tables.js)
    server.js            search, matchOf (what's typed as an FTS5 query), find (the SQL; a question's withdrawal is left out), toolLine; serve, the `search` tool
    client.js            searchFor, markMatches and nearMatch, for Jump's Messages
  sentry/                errors to Sentry, with the DSN from Settings → Sentry
    server.js            configure, start (@sentry/node; no request, user or breadcrumbs), server (`error`, a request
                         that answered 500, from http.js handleRequest), runner (its own arbe.json's DSN)
    client.js            whenShown and moments (the page's spans, timed as scripts/perf.js does), startSentry (Sentry's pinned CDN script, from client.js once settings carry a DSN), caught (client.js's
                         Errored boundary); client settings.js sentryPage (the switch, the DSN with its Client Keys a tap away,
                         and what leaves the house)
  insights/              server.js: one module for spending, limits and SQL
    queries.js           the house asked about itself in SQL: VIEWS (arbe_steps, insights_run_calls, insights_threads, insights_runs, insights_questions,
                         insights_tool_calls, insights_days; RUN_SPANS, each run's entries up to the next), CHILD (the process a query runs
                         in, read-only, its authorizer), query, SCHEMA; serve, the `insights` tool
    ledger.js            spent (hourly module calls), priceRows (list price vs billed), house and thread (usage totals and feeds from arbe_spend)
                         limits.js: snapshot, limitsLine, limitsOut (send.js `send` says a model's subscription shows 0% left) and reserveStatus (per-subscription reserve check); sources.js: limitsProof and runner for consent, providers and windowOf for CLI limits; client.js: Limits
  checkouts.js           a thread's own checkout: Checkout doc, DETECT, PACKAGES, MAKE, REMOVE, ownCheckout (before the thread), addWorkspace (one at a time per jj repo), checkoutHolding and beforeRun (before agent runs and scheduled scripts, waits out removal, recreates a missing checkout from main and tells the agent); PRUNE (judge, each workspace inside it too; `$DISCARD` lets a day-idle or archived thread's work go), notPrunable, discards, pruneScope, prune and pruneDaily (start), archiving, committed (resumes archiving after a script), ended (prunes as a run ends) for POST /api/checkouts `{prune}` and `arbe checkouts prune` (cli.js)
                         (in Admit, before its agent runs), Remove task (archiving; workingIn keeps one a fork uses), the
                         `checkout/` feed; serve. `checkout: "own"` on a new thread is commands.js checkoutOf
  pi-sessions.js         threads as pi session files (follow, sync, push, scanSession, writePiSession on the runner) and back (bring,
                         for Import a pi session and `arbe import`); serve, folderOf, listPiSessions, readPiSession
desktop/                 the Arbe app, a Go app on mygo (main.go, tray.go, preload.js, starting/ with its fonts, release.sh; README.md there); .github/workflows/desktop-release.yml builds its releases
  house.go, house.sh     runHouse sends the embedded script to a login shell; ARBE_DESKTOP_HOUSE identifies the process it started and tells a bare bin.js to start the house. main.go probeHouse checks the address before loading it in the window
  install-command.go     adds the terminal command at app start on Linux and macOS; install-command.sh calls the same installer from the Linux one-liner, and arbe-command.sh runs the house’s active release
site/                    the public website at arbe.house (`pnpm build` outputs `site/dist/` for `pnpm deploy`; cloudflare.config.ts, wrangler.config.ts); 404.html is what worker.js sends a browser for an unknown address
  build.js               assembles static files, shared client/ assets (base.css, fonts, icons) and all docs/*.md into site/dist/ (with .md twins, llms.txt and llms-full.txt)
  index.html, welcome.css, welcome/   the homepage and its interactive examples; og.png is the picture a shared link shows
  docs.css               layout and typography for arbe.house/docs
  changelog.html         arbe.house/changelog, one hand-edited entry per day with releases
  install                arbe.house/install installs a signed house release (with standalone Node 24 on Linux or 26 on macOS if needed), the `arbe` command and, with a screen, the app (--cli, --dry-run, --uninstall). worker.js redirects /arbe.tgz to GitHub for npm installs (lib/releases.js githubRefs and latestTag, shared with server/install.js) and negotiates Accept: text/markdown on /docs/*
client/                  the web client, Solid 2, no build (README.md there)
  browser-modules.d.ts   type declarations for CDN imports (tldraw, diff)
  client.html            the app's page; starts the client and offers Reload if its modules fail to load
  client.js              root: the app's bar (on a phone, its title pill and titleMenu), the system under it, and what opens over them
  feed.js                api, write (retry ServerUnreachable on reconnect), connectSocket (resume /ws views; stop reconnecting on 401), restart and restarting (reload once it’s back); in-memory views: applyFrame, subscribeView (with heard), requestView, viewStore, feedView, feedItem, caughtUp
  server.js              the `server` view: server, clientVersion, behind, changes, me, isOwner, isPerson
  messages.js            each thread's messages as one store per thread, derived from the feed's window, older pages and an optimistic store of sends on their way: entries, earlier, people, loadEarlier, prependOlder, watchThread, sendMessage (an action)
  inbox.js               unreadGroups, recent SQL, activityGroups and recentRows shared by Inbox and the Inbox bot
  lists.js               the lists and their actions: threads, archivedThreads, threadRows, bots, inboxBotPage and inboxHome (the Inbox composer replaces that home in Bots and Activity), runners, inboxQuestions (`inbox` feed), inboxUnread (`threads` feed, split into replies, failures and Finished), inboxWaits (badge count),
                         `archiveRow`, `renameThread`, `setMentionsOnly`, `dismissQuestion`, `markRead`, `saveBot`, `forgetBotRow`, `revokeRunner`; threadOf, homeOf, homeBot, familyOf, forksIn, titleOf
  hues.js                hues, paint, hueOf, colorOf, tintOf
  thread-insights.js     runSQL, callsSQL, contextSQL, stepsSQL (one run’s entries for the Steps pane): one thread’s runs with what each was asked and spend outside runs, one run’s calls in order, what each agent’s latest calls read
  insights.js            selection, period, insightsSQL: the filters in the address and the two periods in one grouped read of the house
  router.js              router and columns: current, page, openThread, followThread, hrefOf, Back and Forward, family, columns, columnAddress, openBeside, openInbox, closeInbox and openInsights; archiveThread and forgetBot (leave the thread first), createThread, fork
  request-key.js         requestKey, a random UUID for writes and draft pages, including over plain HTTP
  copy-text.js           copyText, the copy buttons and menus, including over plain HTTP
  rows.js                storedRows, then STAGES in order via runStages: taken-back, lasting calls, merged asks, replies, askedHere, inbox questions, cut and memory lines, housekeeping folded, `breaks` (day and hour dividers, time.js breakOf), `names` (who wrote it, once per run); MESSAGE_STAGES keeps just the conversation and previews
  full-entry.js          askEntry, askWhole, resultText, thoughtText, argsOf: an agent's long parts (output, thought, arguments, a summary above the page), sent cut on first open, fetched whole when opened
  time.js                Stamp, Break, breakOf, resetAt
  folder.js              homeShort shows the runner’s home as ~ in paths
  matches.js             matches: word search for the model picker, `runners`, Jump and @mentions
  to.js                  writtenTo, exactTo, storedTo, storedAgentKey and agentKeyFor; agentTo: reads a typed agent (a word alone is a runner), for the house, CLI and page alike
  message-text.js        messageText: a pi message's text ('' for Claude Code's `(no content)`), for the runner, house and page alike
  agent.js               agent labels and live work: doing, shownTo, formatAgent, modelWord, lastToolCall, liveOf, modelsOf
  version-lines.js       sided, linesChanged: what changed between two versions of a bot's document, shared by modules/bots.js versionHistory and components/bot.js; loadOrder: which learned lines a bot is handed in every thread and which wait, for loadedOf and Learned
  clock.js               when a scheduled task runs, shared with the server: nextRun, runsAfter, lastRun, wall, instant, dayNumbers, daysText, listed; duration for schedules and CLI wait deadlines
  events.js              house events (EVENTS) and outside events (OUTSIDE) with their words, and happening, shared with the server
  theme.js               Appearance and Cmd-K share Auto/Light/Dark (theme, chooseTheme, THEMES) and Floating panels (floating, toggleFloating, `data-panes` on the root)
  reply.js               byAgent: whether an agent wrote it; isReply: whether it's a person's own message, the only kind whose `re` answers a question
  side.js                inboxBeside and the side column: pagesOf, sideOf, openSide, sideSection, toggleSide, toggleShown (last page used), PageTabs (its tabs, scrolling sideways when cramped), SideToggle (opens it from the thread's header and shuts it from the column's, at the same spot)
  title.js               defaultTitle
  keys.js                Keybindings: KEYED (the actions with a key and their defaults), keysOf and keyHint (this browser's binding, kept in localStorage), onKey (what a key does; components/panel-toggle.js, side.js and components/jump.js register), the one keydown listener that skips plain keys while you type, and Keybindings/keyFinds, Settings → Keybindings
  desktop.js             desktopMenu, the Arbe app's native menus; clearOfControls, pane headers clear of the window buttons
  busy.js                busy, Busy
  list-selection.js      listSelection: click to anchor, Shift-click to select a range by id, Escape to clear
  list-keys.js           listKeys: one keyboard for the lists you type above (Cmd-K, @ and /, the model picker)
  audio.js               audioUrl, audioInText: house recordings in HTML pages, messages and previews
  images.js, markdown.js image shrinking; markdown, threadMention (by title), threadLinkText (a picked thread by id), threadLabel (a numbered link's state on notes)
  mermaid.js             messageDiagrams
  base.css               tokens, reset, every control's look, popover, rows, panes, dot
  app.css                layout by component: Thread list and family rows includes the sidebar Inbox toggle and foot; Thread and transcript includes question rows (`.question`), turns and the composer; Inbox and thread share one question card (`.question-card`)
                         Popovers, sections and Settings covers the Settings frame and lists; House, Runners, People, Matrix and What changed follow it; Phone layout and Desktop window hold the app-wide overrides
  components/            Solid components, served at /components/
    shut-out.js            ShutOut: the page a browser or window the house doesn't let in gets, why, a field for the invite link, and where one comes from
    thread.js              one thread on screen
      Thread               `thread/<id>` (shaped messages, people, earlier) and `agents/<id>` (turns, cuts, live work, `?from=` for earlier pages) feeds; follow, onScreen, shownFrom, nearTop, hold; renderRow picks each row's component; readIfVisible; the header's title pill, its titleMenu (thread-list.js threadMenu) and MoreButton
      rows                 the projection of rows.js's stages; `built` keeps unchanged rows the same object
      Message              one message: author (your bubble right, other people’s bubbles left with names), pick, fork link, waiting, an agent's question (QuestionCard: one muted line of who asks and when with ✕ to dismiss, the question, a reply field with ↑ inside; else who answered), Body, Clamp (Show more), Images; `Exchange` for one that crossed threads
      showMessage, reveal, wanted   open a thread on one message, unfolding memory lines and loading earlier pages until its row shows, then light it
      Body, MessageMarkdown, threadLink   a message's markdown; addCopyButtons, Copy pinned to each code block; thread titles as links; followTextLink and markdown.js `dragAttribute` leave drags on links in messages and the Inbox to text selection
      Images               a message's images; plainClick and openImage open the thread or Inbox Lightbox from a thumbnail or a link in the text
      Lightbox             every image in the thread over the page, thumbnails, pinch and pan the image (`startPan`), arrows or sideways swipes between images, swipe down to close, go to message (`images`, `showRow`)
    run.js                 an agent's turns
      heardAgents, conversations   each agent's entries, cut and live work from `agents/<id>`
      turnsOf, cutOf       turns, and the newest compaction cut
      timesOf              when deliveries went out and entries were written
      summary, Activity    a closed turn's one line; consecutive closed turns, canvas edits and bot changes folded together
      Exchange             one row per conversation with another thread: an ask and its answer, or in a bot's home a question another thread asked it (thread.js askedHere) and its reply, or in a task's thread a run it started in a new thread (thread.js runs, `ran`, run.js sidesOf); placed where the answer landed
      answersIn            a send's first reply from the thread it asked; thread.js uses it for the exchange row and omits the standalone answer
      LASTING, lastingOf   tool calls shown as their own rows
      Changed, Fold, wordDiff   a bot rewriting itself, as a word diff
      Turn, Call, StepDetails   a turn’s summary, each step’s disclosure, and its open input and result
      handedStep, light, litIn   the messages a turn was handed
    composer.js            the box you type in
      pick, unpickBot (when removed), explicitPick (chosen for this draft, not carried over), agent, askedBots, recipients   whom the next message asks
      mentionedBots, overruled   opening @s, when they beat the pick, and a new thread's fallback if no one was chosen
      findMention, pickMention, mentionsFor, MentionRow   @ lists bots and threads
      skills, loadSkills, skillsFor   `/` lists skills
      appendQuote, textareas   quotes from the quote button
      choose, configure, toFor   model picker and runner controls
      changeDraftFor, saveLater, save, flying, wasSent, tookDraft, heardDraft, sendingNow   drafts, heard on `draft/<id>`
      Composer             showAround (Try the welcome prompt drops an editable first draft into the composer), submit, saveNote (Alt+Enter), addImages (paste, drop or file picker), pickRecipients, folderOf
      ContextSheet         contextUsage (the Context button), compactNow, Memory and Compaction from agent-memory.js
      piKey                pi's keys: Shift+Tab cycleThinking, Ctrl/Cmd+P cycleModel (shortList), Ctrl/Cmd+L opens the picker
      PickerBot            bots in the picker
    login.js               FirstLogin: subscription shortcuts in a new house's model picker. LogIn: a runner's Log in to a model dialog, Providers then Flow (sign-in link, device code, Copy, prompts, retry), shared with Settings. `providerLogo` and `oauthName` match the shortcuts; `loginProviders` supplies the picker and RunnerProviders; `providerName` reuses those names on runner cards; `logins` makes pickers ask again
    model-picker.js        model search, thinking and folder: ModelPicker, ModelButton (Inbox bot and scheduled tasks), fromRunner, metered, Metered; hides nobody models and notes models past reserve; LogIn under a runner with no model login
    models-settings.js     ModelsSettings (Settings → Models): model rules (anyone, people only, nobody) and per-subscription reserves
    model-rules.js         modelRule, reserveHit, subscriptionOf, covers, validation and reason text, shared by server and client
    runner.js              Runners (Settings’ cards, offeredProviders from the runner list, and Add a runner), RunnerPage (RunnerProviders for logins, Connection for status, folder, rename, a new command and revoke), ConnectRunner and mintRunner (Commands on the runner’s page or in the model picker, with the house’s reachable address and optional --docker); Stranded, runnersWith
    bot.js                 BotSettings, Versions, changeOf and lineDiff (each save against the one before, line by line, as version-lines.js counts it, its button beside the section's Edit), Learned and lessonOf (the lessons sent, then the ones kept; Edit for the raw text), Prompt (See what the bot or agent gets), ForgetBot (archiveThreads on idle openDescendants before forgetting), NewBot, botThreads, BotItem (its menu is thread-list.js threadMenu), BotCard
    thread-list.js         ThreadList, Inbox toggle, SectionToggle (Bots and Threads), ThreadListLink (Archived and All threads), startNewBot, threadMenu, archiveThreads (a sidebar selection or a parent with its openDescendants),
                           sidebarThreads (open threads with no open parent, excluding bot homes), archivedTitles (parent labels), ArchivedPage; previewThreads, stateOf and urgency for Details and BotCard; ThreadItem is shared with thread-details.js PieceItem,
                           ThreadCard (a row's hover card: full title, last message, live tool or error, agent and folder)
    get-app.js             GetApp (the sidebar's Download desktop app button, or on iPhone, iPad and Android Add arbe to your Home Screen, its popover above it, until Don’t show again), AppOffer (the picture and download, also Settings' Download desktop app page with Other platforms under This browser), appOffered (never inside the app); HomeScreenOffer (Chrome's install held from beforeinstallprompt, else the browser's steps, also Settings' Add to Home Screen page), homeScreenOffered (never once installed)
    version.js             updateStatus (the same check result and updateLabel in FootUpdate, HouseVersion and WhatChanged), checkCheckout (on page load and opening Settings), FootUpdate (the foot’s Update, which restarts straight away), WhatChanged (Settings' page), HouseVersion (House’s status, Restart and Update; a checkout’s fresh check from Settings), houseRestartShown (the Restart search entry); updateShown, restartUpdate, updateFromDesktop for the tray's Update and restart
    feedback.js            Feedback (Settings' Send feedback pane, also opened from Cmd-K; posts to inkast)
    hover-card.js          HoverCard, HoverFrame, cards: one card frame that glides beside the hovered row, fine pointers only
    schedule.js            ScheduledTasks (Settings' Scheduled tasks page, grouped by day of next run, then waiting and paused; ScheduledButton, the foot's clock, opens it), NewTaskButton, TaskLine, ThreadTasks, OfflineRunner, TaskForm (its timeline), openTaskForm,
                           Ring, LastRun, Controls, ScheduledTaskSet, ScheduledRun
    jump.js                Jump (Cmd-K, and the sidebar's Search; a full-screen sheet on phones), openJump, go; fit, fitAction and fittingActions rank rows, found the threads, TIE the sections; the thread in view's section is thread-list.js threadMenu, ALSO its synonyms; Settings pages come from settings.js `shownSettingsSections`; Settings and its pages, Scheduled tasks among them, open through settings.js `openSettings`; schedule.js `openTaskForm` opens its form page
    usage.js               Usage, Mix, Days, ThreadUsage and the shared Range picker
    insights.js            Insights, comparison, findings, breakdowns, ask: exploring runs, Inbox questions and spend, and drafting a question about them
    inbox.js               Inbox (optional personal widget above or instead of the usual list), brief, Activity (with insights: animateActivity follows threads between sections, ActivityRow shows a WorkingThread or the latest message, active children keep their parent out of RecentThreads, time.js withinHours divides Last hour from Earlier), InboxQuestion (the QuestionCard from thread.js, its line starting with the thread's title), FailedRun (a failure, with up to three linked lines and Dismiss), FinishedThread (one line per thread under the folded Finished), InboxRow, InboxWhen
    checkouts.js           CheckoutChoice (the picker's main or its own), CheckoutDetails (a thread's details); newThreadCheckout is in router.js
    thread-insights.js     ThreadInsights, Active, Context, Run and Calls: live work, context per model call, runs compared by time and cost, child threads, questions, schedules and the calls behind a run; thread.js showResult opens a tool result in the conversation
    steps.js               Steps, the side column’s page beside Details: RecentSteps (every agent’s turns on the page, following the newest) or RunSteps (one run from Insights, side section `run/<id>`), StepTurn, Step, Nested (a script’s calls, from its result’s details.calls)
    thread-details.js      DetailsPage: a Sections list of pages (Threads, Scheduled tasks, Widgets (html-widgets/), Settings with What the agent gets under it, Insights), each row with its count or total (schedule.js threadTasks, usage.js threadSpent); above it up to five live threads (thread-list.js previewThreads); All threads opens the Threads page with status and notes (memberOf) on the pieces (pieces, PieceItem); Settings has Messages only and removable lists bots you can remove; a phone's bar ‹ steps back a page through side.js sideBack
    pi-sessions.js         PiSessionList, ImportPiSession (a new thread's Import a pi session), PiSource
    agent-memory.js        memory popover and compaction view, Backlog (memory catching up, its bar)
    icons.js               Icon, the stroke icons; providerLogos for the first sign-in
    settings.js            Settings (the gear beside Search, its × over the gear while open): `shownSettingsSections` is the page list shared with Jump; section search entries (`moduleFinds` skips hidden module rows), grouped under This house (General first, with HouseName, renameHouse and HouseVersion in version.js for checkoutCheck), Modules (enabled modules with settings, then Manage modules with searchable descriptions by purpose in `moduleGroups`) and This browser, Memory and Director model pages (modelPickerPage), Matrix (matrixPage: sign-in fields, what a mention asks, rooms and threads), and pendingSettings for the unsaved bar and Save or Save and restart
    appearance.js          Appearance and appearanceFinds: Settings → Appearance and its search entries; theme, Floating panels, and the message switches with Defaults and Raw
    thread-view.js         stageOn and PIPELINE build a thread's rows from the stages enabled in this browser; setStages saves the switches in localStorage, including messagesOnly per thread (setMessagesOnly)
    people.js              Settings → People: loadInvites on open, otherInvites for guest rows and Settings search, forgetLinks on close; houseAddress also supplies General
                           DeviceLink is Open on another device (POST /api/link); CopyWithQR shows that link or Copy message for a new invite; Unreachable shows invites.js's serveFix
    sections.js            Sections: a search over a list of sections and the open one's page, side by side with a link to the parent page when wide, list then page on a phone (Settings, and Details, drilling down in the column with `wide` false; `note` a row's count, `above` what sits over the list)
    menu.js                Menu, withMenu, MoreButton, showMenu, placeMenu: a thing's menu on right-click, long press or Shift-F10, the title pill's …
    house-layout.js        the server's box: the thread list beside the threads and their side pages
    panel-toggle.js        PanelToggle, the two panels' mirrored icon; sidebarFold (per browser), the thread list's ListToggle, listShut (this device's), toggleList, its key through keys.js
    panes.js, popover.js, sure.js, notice.js, dot.js   Panes, Popover, placePopover, Sure, Notice, Dot, Switch (track and knob)
    edit-in-place.js       EditInPlace, every field that renames or sets a value where it's shown
    quote.js               QuoteButton, placeByHand when the browser misses the selection anchor
scripts/
  land.sh               `pnpm land`: check and push your finished workspace commits (or one of Oskar’s via `--from-checkout`), then bring the main checkout onto main@origin. check_working_copy stops on edits after `pnpm check` and after examples
  rebase-checkout-onto-main.sh `pnpm rebase-checkout-onto-main`: bring the main checkout onto main@origin, recovering stale edits and listing conflicts
  echo.js                echo/try scripted model responses
  site.js                `pnpm site`: preview the public site and docs on loopback or `--tailscale`, rebuild on refresh after edits; `--detach` prints the checked URLs and stop command
  try.js                 scratch server with a real runner using echo/try; `exec --` runs one check in an isolated environment and stops the house; `--detach` prints its own log and stop command
  fuzz.js, fuzz-spec.js  `pnpm fuzz`: Bombadil against a fresh try.js, its one-screen failure story, replay, repeat and per-machine lock, and the properties it holds the client to
  fuzz-crash.js          `pnpm fuzz --crash`: kills a busy scratch server 100 times and checks a crash loses nothing
  shell-settings.js      takeShellSettings keeps the calling house out of examples and benchmarks
  perf.js                `pnpm perf`: five client moments, a separate Solid replay (`--solid`), and API and socket load probes (skipped by `--client`)
  page-spy.js            browser init script: fetches, socket frames, stalls
  solid-attribution.js   browser init script: Solid's cost warnings and costs()
  vendor-canvas-agent.js refreshes canvas_act's schema
  replay-pi.js           replays pi sessions into a thread
examples/all.js          `pnpm examples`: runs the full suite, or just the numbers or exact filenames given
examples/lib.js          shared: start, command, kill, server, runner, scriptedRunner, api, createThread, sendEntry,
                         view, until, quiet, settled, online, executing, check; killTree stops a Windows example's children too
examples/NN-*.js         one user promise each
  13-a-steer-shares-the-answer.js   steering and withdrawal; holdReply holds the scripted answer, admitted waits for the thread's trail
  148-local-files.js     the house's own runner writes, reads, edits and runs Bash in a folder with spaces, then returns after a restart
  150-stop-a-worker.js   only the agent that requested a run can stop it, never a shared turn or a later run
  152-a-thread-plays-audio.js   a recording shared by an answer and a page, access, original bytes and seeking after restart
examples/*-real-model.js the bench, REAL=1 only (real-model-bench.js: evidence, toolCalls, steps; real-model-bench.md)
examples/compare-agent-probes.js  compare runs the same probes on two checkouts and reports scores and log paths
examples/agent-probes.js  behaviour probes of what arbe tells agents, REAL=1 only; scriptedRunner keeps every scripted runner read-only; stop checks interrupting and reading a worker’s last step; askBot checks asking separately versus inviting a bot in a home and an ordinary thread; correction, confirmation and scolded check that a bot saves feedback and confirms only when asked; verdict checks that a worker answers its parent once; looks checks a decision links directly to the picture and preview, playlink checks which link a worker passes on; reopen checks an agent opens a picture by message address; botrecall checks a visiting bot looks up past work but not a greeting; reviewer checks a filtered model lookup, version checks a current pick and an explicit older one; naming checks a settled rename; messages checks filtering posts before waking a model; brainstorm, fact and prompt distinguish conversation from a needed fact or an explicit Inbox request; movebot and digest check Inbox requests and choices; workaround checks that a lead reports independent work without announcing its own question; install, advice and playtest distinguish a required step from optional advice or a test; projectaccess and orgaccess check the permissions before asking for the narrowest role that works; inboxbot and inboxmention check that observing never commissions work, inboxfact that the bot can ask an existing thread for a fact, inboxlead that a verified next step survives an unrelated question and clears on resolution, inboxnews that a shared window sheds old announcements, inboxfresh that chat verifies outstanding work after an earlier read; revision and reapprove check when to ask again after edits; turnEnded waits past an Inbox question for the final words
```

Where a feature lives:

- Talk between threads: modules/send.js, server.js append and Admit, addressing.js resolveIn (tells the receiving agent how to reply), client/components/thread.js `Message`, client/components/run.js `Exchange`.
- Models: client/components/composer.js pick/choose, client/components/model-picker.js, addressing.js resolveIn, server.js reconfigure.
- Live work: server.js work, conversations.js liveOf and `agents/`, agent.js doing, client/components/run.js heardAgents and Turn.
- Message addresses: client/address.js addressOf; thread-views.js messageAt and GET /api/messages/:id; send.js `threads({message})` and `threads({message, picture})`; cli.js read; client/components/thread.js showMessage, followMessage, messageHref (timestamp links and Copy link) and the `?message=` link on load. The send section tells agents how to write links; markdown.js marks `/?thread=N` links so client/components/thread.js `MessageMarkdown` opens them in place.
- Canvas: modules/canvas/, http.js upgrade, side.js.
- Notes: modules/notes/ (the note only floats; float.js floatNote, closeNote), client/components/composer.js saveNote (Alt+Enter), client/components/house-layout.js `floating` (notes floating over the threads), client/components/thread.js and client/components/run.js LASTING for its row.
- Memory and compaction: modules/memory.js (newestSeenBy: the newest message delivered before a cut, including in a fork), commands.js compact, client/components/agent-memory.js, client/components/thread.js rows, client/components/run.js cutOf.
- Agent instructions: `server/convert.js` (`convertSharedInstructions`) moves an old text override to the house’s own instructions on startup, with the default off. `server/server.js` installs the `shared-instructions` prompt section in order: `DEFAULT_SHARED_INSTRUCTIONS` (worded in `server/shared-instructions.js`, with the bots' default) when `useDefault` is on, then `own`. `client/components/settings.js` edits those fields via `pendingSettings` and `POST /api/settings` (`saveSettings`); `client/components/bot.js` Prompt links there with `openSettings('shared-instructions')`. `modules/bots.js` adds `shared-bot-instructions` for bots only, before a bot's own: `DEFAULT_SHARED_BOT_INSTRUCTIONS` and the house's `sharedBotInstructions.own`, saved the same way and edited on its own Settings page, Bot instructions. Pi's global `AGENTS.md` is separate.
- What an agent was told: `server/conversations.js` `promptOf` reads the last answer's saved prompt, not today's settings; `client/components/bot.js` `Prompt` and `shownSections` label and split that text for display.
- Bots: modules/bots.js, client/components/bot.js, client/components/composer.js PickerBot, client lists.js homeBot/botAgent and hues.js colorOf, an author's colour by its bot's home lists.js homeOf and hues.js tintOf, client/components/settings.js. A person's colour and bubble: client server.js isPerson and hues.js hueOf, client/components/thread.js Message.
- Runners and keys: runner/protocol.js, runner/runner.js, runner/box.js, runners.js mintKey/revoke/connectRunner, http.js upgrade, client/components/runner.js.
- Forks: commands.js forkThread, client router.js fork, client/components/thread.js Message (forked →) and Thread (forked from).
- Status dots and questions: thread-views.js status/answerStatus, server.js busiest (a failure is red and an answer blue only to who wrote in the thread, as the inbox lists it), client/components/dot.js, modules/inbox.js openQuestions, client reply.js isReply; a person's answer: commands.js sendEntry/answering (`re`), questionsAnswered and lib/messages.js said (what the agent reads); in its thread, client/components/thread.js rows `asks` and Message (QuestionCard sends with `re`, ✕ calls `dismissQuestion`).
- Thread status: modules/thread-status/server.js `threadStatusList` (`GET /api/threads?under=` and feed), modules/thread-status/lines.js `statusReason`/`statusLine`; send.js `threads({under})`, cli.js `thread ls THREAD --under`, client/components/thread-details.js `pieces`. thread-views.js `latestRun` (trail) and schedule.js `waitsAfter` give reasons that don't belong to the unread dot.
- Inbox: modules/inbox.js serves shared questions. In server/thread-views.js, threadRow/unreadOf put a reader's unread answer and failure openings on the `threads` feed, and commands.js markRead clears it. modules/send.js `threads({unread: "owner"})` reads the owner’s openings from threadList. client/lists.js combines the feeds for client/components/inbox.js, the badge in client/components/thread-list.js and Jump, and the actions on a thread's open questions.
- Pi session files: modules/pi-sessions.js, protocol.js serveRunner and RUNNER_FILES, cli.js `import`.
- Scheduled tasks: modules/schedule.js, modules/hooks.js, modules/script.js, messages.js said, client/components/schedule.js and clock.js, time.js `ahead`, `dayOf`, `dayLabel` and `clockOf`.
- Hook path and secret above the composer: client/components/schedule.js `TaskLine` (`hookLine`), GET `/api/threads/:id/hooks` in modules/hooks.js `serve`. Outside deliveries take the separate listener, server/http.js startHookListener.
- A schedule in words: schedule.js `scheduleText` (what the `schedule` tool answers an agent), client/components/schedule.js `whenOf`/`repeatOf`/`nextOf` (the task list), `calledWhen` (the chat row a schedule call leaves, read back from the tool's answer by `resolvedOf`); the words they share are client/events.js and clock.js `daysText`.
- Settings and modules: modules.js, server/settings.js saveSettings/restart, client/components/settings.js, client/components/sections.js (the section list, search and phone list-then-page).
- Threads side by side: client router.js followThread/besideKey/openBeside, `columns`. Ctrl or Cmd on Inbox or a thread from Inbox keeps Inbox on the left (`columns=inbox,7`). A fork opens with its original; otherwise a plain click focuses a thread already on screen or opens it alone.
- Menus on rows, the title pill and messages: client/components/menu.js withMenu (the popover, or desktop.js desktopMenu in the Arbe app), client/components/thread-list.js threadMenu (a bot's home's too, the same on its row, title and Cmd-K; Rename edits a thread row in place or opens its Settings with the name selected), client/components/thread.js messageMenu.
- What happened in a thread: server.js trailed (writes, in each step's commit) and thread-views.js trail (reads), lib/events.js stepText, cli.js `steps`. What changes about a thread, a bot or a scheduled task is a step written where it changes: startThread, setTitleIn, archiveIn, setMentionsOnly, setTools, setUp, reconfigure, forkThread, bots.js write and remove, schedule.js make, fire and abort.
- The house as SQL: sql-tables.js, server.js `sqlTables` (made right after Pi opens) and `close`, which has sqlTables.stop tell the tables of every commit, thread-views.js listFacts, modules/README.md.
- A page behind its arbe: version.js watchVersion, update.js GET /api/changes, client server.js `behind` (reloads by itself when hidden or idle)/`changes`, client/components/version.js `FootUpdate` in client/components/thread-list.js; client/components/settings.js `openSettings('changes')` opens What changed, `openSettings('runners')` (the foot's `RunnersButton` and Jump) its Runners. What changed (client/components/version.js `WhatChanged`) says whether the house is up to date, lists GET /api/changes/coming (update.js comingChanges) with Update beside it, and folds what it already runs under Earlier changes; version numbers sit on House.
- Releases: scripts/release.sh (`pnpm release <notes-file> [version]`) commits the version in package.json and package-lock.json (scripts/release-lock.js seeds npm from pnpm-lock.yaml and checks the result), then tags main `v*` with hand-written notes, signed with the desktop update key (house.sh digest), only once the app it needs is published (check-app), then pushes main and the tag together; update.js readRelease/checkRelease/stageRelease/fetchRelease/activateStagedRelease (the house checks at startup and every 10 minutes, `.release`, `<folder>.next` swapped in on restart); a global install's findInstall and newestOf (install.js) and `stagedCommit` (update.js), client feed.js `update`; desktop.js shellUpdate, main.go ShellUpdate/InstallUpdate.
- The desktop app's house: desktop house.go (house.json, startHouse by default when localhost doesn't answer, on its port, openRunningHouse checks the live store lock and ports.json through house.sh serving, identifyHouse verifies the listener before relaunchAt, Desktop.Boot shows setup steps from attemptLog.lines, startupFailed keeps the log details for the error page; the page calls Desktop.StartHouse for one start with automatic start off; wsl.go windowsUsesWSL keeps existing WSL houses in WSL, wakeWSL boots it first for those houses, explainWSL and enableWSL for the reason and PowerShell command shown in starting/starting.html when it can't, leaveHouse, the House menu with Join another house…), house.sh (start, cancel-setup, status, verify, digest of only the house it started, on Linux, macOS or WSL; the log; without arbe installed, its own arbe and Node, the newest release, fetched on first start, and newer ones staged in arbe.next by the house through house.sh update, found by newest_release from git's tag list, only when signed (verify) and new enough for this app (app_version asks the installed app for --version; too_old; house.go tooOld tells the app); a release that doesn't come up goes back to arbe.old (run); login, pi in a terminal for Desktop.Login, which only older houses' pages call now that client/components/login.js logs in from the page; key, the owner key ownerKey puts in the window's cookie).
- Native Windows houses: desktop/house_windows.go windowsHouse (house actions, private `house.exe`), runWindowsHouse (Stop, the Windows job, provision checks Node and Git Bash, takeWindowsRelease on start or restart after settings.js exits 75, rollback until server.js listens), desktop/windows-release.js fetchArbe (the signed release on first start, stage and server/update.js fetchRelease), needs-shell. The choice lives in house.json (`windows`); rememberManual keeps an existing listener separate.
- Desktop update checks: desktop updates.go watchUpdates (10 seconds after launch, every 10 minutes, on window focus at most every 5), lookForApp (the latest release's manifest, then the updater plugin's window), checkAppVersion (house.sh needs-shell reads only the house’s cached result); houseUpTo brings the house this app started up on its newest code for an app version (house.sh stage with HOUSE_NEXT, the owner's POST /api/restart through tray.go askHouse, cameUp waits for it); main.go Desktop.InstallUpdate runs it before the update window, and catchUpHouse, from waitForServer, on the first launch of a new version. The page calls client/components/version.js restartUpdate.
- The desktop tray and the house's controls: desktop tray.go (makeTray; HouseState, setHouse and the `house` event the page hears; Desktop.RestartHouse/StopHouse/StartHouse/UpdateWaiting/SetStartWhenDown/OpenHouseLog/Quit; restartHouse, the owner's POST /api/restart; closeToTray hides the window instead of quitting while tray_windows.go/tray_other.go trayShows says the icon can be seen; watchHouse/trayState/listening; stopHouse through house.sh stop and here; startFromTray; stoppedByHand, read by house.go startHouse), house.go houseItem/setStartWhenDown/Desktop.SetStartOnNextLaunch (the waiting page saves the same preference without starting)/openHouseLog (the House menu); client desktop.js house and houseControls, which client/components/settings.js House and client/components/jump.js call. Desktop notifications: client/desktop.js notifyChanges, from the thread list, called in client.js; Desktop.Notify in main.go.
- The desktop window: desktop main.go (`Desktop.Menu`, `Desktop.RememberHouseVersion` in house.go (preload.js reads the connected house; the error page shows its last version at that address, the app version and a waiting app update), `Desktop.SendFeedback`, `Desktop.CancelSwitch`, `openSwitchServer`; `Desktop.SetServer` takes an invite link, inviteKey, and handKey/takeKey carry its key across the relaunch in invite.key; `Desktop.JoinHouse` for Cmd-K and Settings; firstLaunch and `Desktop.StartOwn`, the starting page's Start my own or Join a friend's), preload.js; releases: release.sh tags, .github/workflows/desktop-release.yml builds and publishes.

## UI parts

Build from these; a new panel, row or button takes its sibling's markup and class and adds no CSS of its own. A control gets its look only in base.css; a rule for a place sets layout only. Quoted names are the CSS files' section comments.

- Buttons ("Three buttons"): plain `button` (bordered), `button.ghost`, `button.primary`; `data-danger`, `.small`; `.send` and `.row` look their own. Fields: `input`, `textarea`, `select`, `.bare`, `.draft`.
- Popover: `Popover` (client/components/popover.js) takes a button and opens `div.popover[popover]` from it, placed by `placePopover` and again as it resizes, a sheet on phones; `Sheet` (Settings, with Scheduled tasks and a runner's login as its pages, and a pi session's import) is the one modal frame: centred at Settings' fixed width and height, the whole screen on phones, its Panes taking `sheet` for the one header; client/components/jump.js and the @mentions place theirs by hand; client/components/panes.js `Panes` (`.panes .pane`, "A detail covers") gives header, back and actions, or with `beside` both pages side by side (`.panes.beside`); client/components/sections.js `Sections` builds on it. Used by settings, context; the model picker and @mentions are the frame without panes.
- Popover rows: `ul.rows > li` ("One row across"); a row you press holds one `button.row`.
- Model controls: client/components/model-picker.js `PickerRunner` folds, searches and expands each runner’s catalog; `PickerFoot` holds thinking, folder and checkout. app.css styles `.model-controls` and `.model-picker`; base.css styles the runner headings. Cmd-K, the @ and / list and the picker share list-keys.js `listKeys`.
- Left aside: client/components/thread-list.js `ThreadList`, `.thread-list`, client/components/panel-toggle.js `ListToggle` (`button.list-toggle`, `body.list-shut`), the top row `menu:first-of-type`, the inbox `menu + menu`, `li > .row` (the open one `[aria-current]`), `.thread-family`, the foot `footer > button`.
- Side column: `aside.side`, side.js `PageTabs`, `SideToggle` (a client/components/panel-toggle.js `PanelToggle`); header icon buttons (‹, ×, gear, panel toggles) share base.css `button.round`; `.thread-details`, `.canvas`, `.director`; client/components/bot.js `BotSettings`, `.bot`.
- Thread head: `h2.title > button.ghost.thread-name`, `.close`, the phone's `.app-bar` (router.js `backToList` and browser Back both return to the thread list or Inbox when opened from there); `.page-head` on list pages.
- Message list: client/components/thread.js `Message` in `.thread > ul > li`, `.markdown`, `div.images`, `dialog.lightbox`, `li.cut`, `li.line`.
- Quoting: client/components/quote.js, client/components/composer.js `appendQuote`, app.css `.quote-anchor`/`.quote`.
- Tool calls: client/components/run.js `Turn`, `Exchange`, `Call`, `StepDetails`; `li.turn`, `.steps`, `.tool`, `.said`, `.exchange`.
- Composer: client/components/composer.js `Composer`, `.thread form`, `.bar`, `.icon`, `.pick`, `.stop`, `ul.images`.
- Small parts: client/components/sure.js `Sure`, busy.js `Busy`, client/components/notice.js `Notice`, client/components/dot.js `Dot`, client/components/edit-in-place.js `EditInPlace`.
- House events: client/events.js EVENTS (kinds, whose, words); lib/events.js eventText, runnerEvent (built once in server.js tellRunner, for the `events` view and the modules' `runner` hook) and inScope (`thread`/`under`, shared by tasks and the view); server.js core.heldNow reads the turn’s placed inputs including steers; append marks new posts (newPost) with postOrigins (core.postOrigin for schedule.js), core.messageEvent turns each into one `message` with messageRef; other thread events are trail steps, written where they happen (startThread `created`, archiveIn `archived`, endRun `answered`/`failed`, inbox.js `asked`, `question-answered`, `question-dismissed` and `question-withdrawn`), each message one names read in as `{id, author, opening}` by server.js core.houseEvent, once for the view and once for tasks (schedule.js entryStored, in order through heardSteps); convert.js convertEventScripts, at startup, the stored tasks and scripts from when they were ids. schedule.js `when` (startOf, signalHappened, ownRun, houseWide, happenedKey; renamedRunner moves `when.runner`); server.js `events` feed view (heardRunner, inEvents); cli.js events.
