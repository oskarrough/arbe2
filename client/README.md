# The web client

Solid 2, no build step. [client.html](client.html) is the chat app at `/`; [base.css](base.css) holds the tokens, the controls and the popover, and [app.css](app.css) lays out the chat. [welcome.html](welcome.html) is the welcome page at `/welcome`, plain HTML with [welcome.css](welcome.css) and [welcome/page.js](welcome/page.js). Solid components live in [components/](components/); they use tagged templates from `@solidjs/html`.

Install at the repository root with `pnpm install --frozen-lockfile` or `npm install`, then run `node bin.js start`. Solid and Pele are root dependencies. The server resolves their installed files and serves them under `/packages/`. Nothing in the browser comes from a CDN but the canvas: with the `canvas` module on, its client half, [modules/canvas/client.js](../modules/canvas/client.js), loads tldraw (and zod, for the starter kit code in [modules/canvas/agent](../modules/canvas/agent)) from esm.sh when a canvas first opens, since React ships no modules a browser can import and tldraw is some 150 packages. The server serves local WOFF, WOFF2 and TrueType collection fonts from the client folder. The import map selects Solid's development builds so reactivity warnings remain visible.

One file per thing, named with client.html's words: `feed.js` keeps the server's views live over /ws, and `lists.js` makes the lists of them; each `components/thread.js` owns its message subscription while on screen, and `messages.js` keeps the messages it has seen, so coming back to a thread shows them at once while it catches up. `components/composer.js` keeps the draft as you move between threads, but what you choose in the model picker stays with the thread you chose it in, since asking a thread's agent as another model switches it. You choose one model, plus any bots; in a bot's home, the picker sets the bot's model, and the bot's settings open the same picker. It restores a failed send only if the same thread is still open and the draft is empty. Runner controls change the same choice rather than keeping another picker.

[model-picker.js](components/model-picker.js) shares the model and thinking controls between the composer and settings; each caller owns its choice. Settings use [panes.js](components/panes.js) to open a detail inside the same popup. The list stays mounted, keeping its draft and scroll; Back restores focus, and Escape goes back before closing.

`side.js` keeps which page each thread's side column shows; `components/thread-details.js` and the canvas module's `client.js` are its tabs, each in `components/panes.js`'s frame, the popovers' too. `components/agent-memory.js` scopes reads to the visible thread, so clearing it discards outstanding results.

## The welcome page on a public site

The welcome page needs no house behind it. Sign in with `cf auth login`, then from the repository root run:

```sh
npx wrangler build --experimental-new-config --experimental-cf-build-output
cf deploy --prebuilt
```

[The asset list](.assetsignore) leaves the app and editor out. [The routes](_redirects) serve the page at `https://arbe.house/`. The [installer](install) downloads a signed house release (and Node.js 26 if needed) into `~/.local/share/arbe-desktop`, shared with the desktop app; the [Worker](../worker.js) redirects `/arbe.tgz` to GitHub's newest house release for npm installs.

In a house, open `/welcome?edit` to edit the text in place. The browser keeps a draft as you type. Save to `client/welcome.html` or download a copy.
