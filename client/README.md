# The web client

Solid 2, no build step. [client.html](client.html) is the chat app at `/`; [base.css](base.css) holds the tokens, the controls and the popover, and [app.css](app.css) lays out the chat. [welcome.html](welcome.html) is the welcome page at `/welcome`, plain HTML with [welcome.css](welcome.css) and the screenshots in [welcome/](welcome); it runs no script, so the same files are the public site (see below). Tagged templates from `@solidjs/html` describe the views.

Install at the repository root with `pnpm install --frozen-lockfile` or `npm install`, then run `node bin.js start`. Solid and Pele are root dependencies. The server resolves their installed files and serves them under `/packages/`. Nothing in the browser comes from a CDN but the canvas: with the `canvas` module on, its client half, [modules/canvas/client.js](../modules/canvas/client.js), loads tldraw (and zod, for the starter kit code in [modules/canvas/agent](../modules/canvas/agent)) from esm.sh when a canvas first opens, since React ships no modules a browser can import and tldraw is some 150 packages. The server serves local WOFF, WOFF2 and TrueType collection fonts from the client folder. The import map selects Solid's development builds so reactivity warnings remain visible.

One file per thing, named with client.html's words: `feed.js` keeps the server's views live over /ws, and `lists.js` makes the lists of them; each `thread.js` owns its message subscription while on screen, and `messages.js` keeps the messages it has seen, so coming back to a thread shows them at once while it catches up. `composer.js` keeps the draft as you move between threads, but what you choose in the model picker stays with the thread you chose it in, since asking a thread's agent as another model switches it. You choose one model, plus any bots; in a bot's home, the picker sets the bot's model, and the bot's settings open the same picker. It restores a failed send only if the same thread is still open and the draft is empty. Runner controls change the same choice rather than keeping another picker.

[model-picker.js](model-picker.js) shares the model and thinking controls between the composer and settings; each caller owns its choice. Settings use [panes.js](panes.js) to open a detail inside the same popup. The list stays mounted, keeping its draft and scroll; Back restores focus, and Escape goes back before closing.

`side.js` keeps which page each thread's side column shows; `thread-details.js`, `recap.js` and the canvas module's `client.js` are its tabs, each in `panes.js`'s frame, the popovers' too. `agent-memory.js` scopes reads to the visible thread, so clearing it discards outstanding results.

## The welcome page on a public site

The welcome page needs no house behind it. `npx cf deploy client`, from the repository root and signed in with `cf auth login`, publishes it as the Worker `arbe-welcome`: [cloudflare.config.ts](../cloudflare.config.ts) names the Worker, [.assetsignore](.assetsignore) leaves the app out, so only the page, its stylesheets, fonts, icons and screenshots go up, and [_redirects](_redirects) sends `/` to `/welcome`.

Its screenshots are of a scratch house with real agents, light and dark, wide and phone-width. Retake them when the app's look changes: the page shows the thing itself.
