# Arbe, the app

arbe in its own window: the page an arbe server serves, in the system's webview (WebView2 on Windows, WebKitGTK on Linux, WKWebView on macOS), with its own name and icon. It's a small Go app on [mygo](https://mygo.run); the client stays as it is, with no build step.

- It opens any arbe address, localhost or a Tailscale one, and remembers it, with the window's size and place and the thread you closed it on.
- Links to other sites open in the browser.
- It opens on a quiet "Starting Arbe" page of its own, never the webview's error, and goes into arbe once your threads load, where arbe's own page says "Starting Arbe" too until it has drawn them, so the handover shows nothing. Its words wait a moment, so a quick start shows none, and once they show they stay long enough not to blink. Under it, one line says what it's waiting for: WSL waking, arbe starting, your threads loading. It turns over like a wheel as the steps change, with the step before faintly above and, when it always comes next, the next one below; with reduced motion it just changes, with "Join another house" underneath if you'd rather connect elsewhere. It turns into "Couldn’t start the house" when local startup stops (with "Try again" and "Send feedback", which posts your note as a public GitHub issue, with the startup log and server address only if you tick them), or "Waiting for the house" when a server elsewhere doesn't answer within 2 seconds or local startup times out (5 minutes, 15 while setting up the first time, or 30 seconds for threads to load). Both show the app version and the last house version seen at that address, if known. If an app update is waiting, you can open it there. Both carry arbe's fonts and styles, which ship with the app (`starting/`), and the theme you last pinned in arbe.
- While the window is in the background or closed to the tray, a thread in your list that finishes, fails or starts waiting for you shows a notification; clicking it opens the thread. The arbe page tells the app from the thread list it keeps live over its socket (client/desktop.js), which stays loaded in the hidden window; while the window has the focus, nothing shows. On Windows these are the notification area's toasts.
- Closing the window tucks Arbe into the tray (the notification area on Windows and Linux, the menu bar on macOS), so notifications keep arriving; the house keeps running either way. When the icon can't be seen, closing quits the app as before: on Linux without `libayatana-appindicator3` or without a panel that shows such icons (GNOME needs its AppIndicator extension), on Windows while the taskbar is gone. Clicking the tray icon opens the window (on Linux, as the panel activates it: a double-click on GNOME, a click on KDE; on macOS a click opens the menu, as menu bar items do), and right-clicking shows its menu: Open Arbe; Update and restart, only while an update waits; Restart; Stop the house or Start the house; and Quit Arbe, which leaves the house running, so agents finish their work.
- Restart and Stop the house are there only while the window's server is the house this app started, on that server's port, as `house.pid` records it: never a server elsewhere, an arbe you started yourself, or the app's own house while the window shows another port. Stop asks the house to close its store, then ends the processes it started. Restart restarts it in place, as Settings' Restart does, and Update and restart shows there while an update waits for it. Each asks again whether that house is the app's before it acts, rather than trusting the last look. Start the house shows while nothing listens on the window's localhost port, and starts it even with Start the house automatically off. A house you stopped stays stopped until you start it or Try again, and starts as usual when the app next launches. MyGo tells the app nothing when the tray's menu opens, so to keep them right the app opens a bare connection to the window's localhost port every 10 seconds, with no request, and checks whether it's its own house only when that port starts listening.
- Right-click a thread in the sidebar, or a message, for a real menu: Rename, Fork, Archive; Quote, Copy. The menus are the client's (client/desktop.js), so a browser keeps its own.
- On plain http over Tailscale, where the page gets no clipboard, copying goes through the app.
- It updates itself: 10 seconds after launch, whenever you come back to the window (at most every 5 minutes) and every 10 minutes, it reads the repo's latest release, a `desktop-v*` one, and shows the update window when there's a version it hasn't shown yet. A version you put off with Later comes back an hour on. Neither this nor the look for arbe's releases below uses GitHub's API, which allows 60 requests an hour per address without a login; arbe's asks it once per new release.

Changes to arbe itself need none of this: the window loads the client from the server, and the house has [releases of its own](../RELEASING.md). A new desktop release is only for changes in this folder. The update window is the updater's own: it can't check quietly without installing unasked, so a newer app still opens it, and if you put it off, the page's Update opens it again.

## The house

When the window's address is on this machine (localhost) and nothing answers, Arbe first checks whether the same store is already open on another port. If the running process and port match and arbe answers there, the app opens that address instead. Otherwise it starts the house itself by default. You can turn that off or switch to another server in the House menu.

New houses on Windows run directly on Windows. The first time you start one, Arbe downloads its own Node and Git Bash and installs the house’s packages in your Windows profile. You don’t need administrator access. Joining another house skips that setup.

If you already run your house in Windows Subsystem for Linux (WSL), it stays there, with its threads, files and logins. If WSL won’t start, Arbe shows how to fix it rather than opening a new, empty house.

Prefer WSL on a new PC? Start your house in WSL first, then open Arbe. It opens the house on port 23000 without taking it over. If asked, paste the link your house printed. To have the app start your house in WSL instead, set `"windows": "wsl"` in `%AppData%\arbe\house.json` before starting one. A new Windows house saves `"windows": "native"` there. A house you opened without starting it stays `"manual"`. Changing this setting doesn’t move your data.

If arbe isn't installed there, the app keeps its own: the first start fetches arbe's newest release (a `v*` tag, never main) and its packages into `~/.local/share/arbe-desktop/arbe`, and Node into `~/.local/share/arbe-desktop/node` on Windows or when the login shell has no Node 24 or newer. That takes a minute or so, and the waiting page shows each step. On startup and every 10 minutes, even with the app closed, the house looks for a newer release and readies it in `arbe.next` beside that copy; the page offers Update, and the restart, or the house's next start, swaps it in. When an app update waits, Update brings the house it started up first: it fetches the newest release the new app runs, or for a checkout takes what's on disk, restarts the house with the starting page saying "Updating your house…", and opens the app's update window only once the house answers on it. If the house doesn't come up, the app isn't swapped and says what broke. Putting the app's update off in its window then leaves the house a release ahead of the app, until the next Update. An app installed without that, in the background or on quit (on macOS the new version takes over when you quit; on Windows and Linux once it's installed), does the same on its next launch, before it shows your threads. Nothing needs installing first.

A release goes in only if its files match the signature in its tag, made with the update key below, so neither GitHub nor anyone between can hand the app other code. It also has to fit: a release names the oldest Arbe app it works in, `engines["arbe-desktop"]` in its package.json, and an older app keeps the release it has and says it needs updating, with a button that opens its update window. On Windows, after updating the app, stop and start the house for changes to how the app starts it to take effect. The release it replaced stays in `arbe.old` until the new one is listening; if it stops before that, the house goes back to `arbe.old` and passes that release over until there's a newer one. Settings → General shows the update status above the house and app versions. In a browser it shows only the house version.

Models are pi's: the runner uses the logins pi keeps in `~/.pi/agent/auth.json`. Choose Connect your AI account in the model picker to sign in. The server keeps running when you close the window, so agents finish their work. It starts arbe on the server's own port. If arbe already answers there, it starts nothing; anything else answering there gets the error page, never the window.

The window comes in as the house's owner on this machine, as the CLI does: at launch it reads `owner.key` beside the store (`DB_PATH`'s folder, else `~/.local/share/arbe`) and keeps it as the cookie the server reads, which no script on the page can read and which goes only to localhost, until the app quits. A server elsewhere, on a tailnet, gets no key of the app's: paste its invite link, or the link `arbe invite` prints there, into Join a house, or into the page that server shows a window without a key, and the window opens it as a browser would, keeping the key as that server's cookie. Across the restart the key waits in `invite.key` beside settings.json, readable by you alone, and the new start deletes it as it reads it; it never goes in settings.json, a log or the app's arguments.

On a first launch with nothing answering on localhost, the app asks first: Start one on this computer, or Join with an invite, which takes the invite link a friend sent. Later, Join another house… in Cmd-K, in Settings → General and in the House menu opens the same form.

To update, the page's Update button restarts the server in place when its code changed or a newer release is ready, wherever it was started, and reloads once it's back. The house's controls live in three places that call the same code: the tray's menu, Settings → General, and Cmd-K, where each goes by its name. Settings → General has arbe's version and whether it's up to date, with Update when one waits, What changed, Restart, and in the app Start the house automatically (on by default, and turning it back on starts it at once if nothing answers), Open house log, with startup crashes: `~/.local/state/arbe-desktop/house.log` (in your Windows profile for a Windows house, inside WSL for a WSL house), and Join another house. Cmd-K has all of these, Update and restart, Stop the house and Quit Arbe. Settings' and Cmd-K's Restart restart whatever server the window shows, for its owner, as Settings always did; the tray's Restart and Stop the house, and Cmd-K's Stop the house, which only the owner sees, act only on the house this app started. When automatic start is off or you stopped the house yourself, the app offers Start the house and Join another house. Start automatically saves the same setting for next time without starting the house now. A startup error shows one reason, not the log. You can attach the current attempt’s log to feedback. On Windows the report distinguishes the app from its Linux house in WSL. The House menu (in the menu bar on macOS, beside the usual Edit and View; Alt or F10 on Windows) keeps Start the house automatically, Join another house… and Open house log too. On Linux, macOS and WSL, `house.sh` keeps the house's process group, a token and its port in `~/.local/state/arbe-desktop/house.pid`; to stop it, Stop the house, or `kill -TERM -- -<pid>` with that file's first word.

What it runs lives in `house.json` beside the app's settings (`%AppData%\arbe` on Windows): `start`, `dir` (default `~`) and `command`. Without a command it runs arbe by its path, never whatever `arbe` comes first on the shell's PATH: the arbe checkout in `dir`, if it is one, else its own copy. Or set it once from a terminal:

```
Arbe.exe -house ~/sites/arbe2 -house-command "SERVE_PORT=3001 arbe server run"
Arbe.exe -house off
```

## Its name

It's Arbe: `name` in `mygo.config.ts` names the window, the exe, the installer, the Start menu and Dock entry. Its folders are lowercase `arbe`, as the CLI's are: on Linux the app keeps its settings, house.json, window places, the webview's cookies and its logs in `$XDG_CONFIG_HOME/arbe` (`~/.config/arbe`), beside the CLI's arbe.json, .env and runner keys, in one folder. On macOS (`~/Library/Application Support/arbe`, logs in `~/Library/Logs/arbe`) and Windows (`%AppData%\arbe`) folder names usually ignore case, so the app's folder there is the one it always had, and apart from the CLI's, which is `~/.config/arbe` in the home folder of the user running the house. The webview's own data, local storage and cache, stays where the system's webview keeps it (on Linux by the program's name, `~/.local/share/arbe-desktop` and `~/.cache/arbe-desktop`), and so does the house log.

## Run it from source

You need Go; `go.mod` names the version MyGo needs, and `GOTOOLCHAIN=auto` fetches it if yours is older. On Linux and WSL you also need WebKitGTK 4.1 (`sudo dnf install webkit2gtk4.1`).

```sh
cd desktop
GOTOOLCHAIN=auto go run . -url http://localhost:3000
```

From WSL this opens a Linux window. For the Windows app, build it and run the exe from Windows; Windows reaches WSL's localhost without any setup.

```sh
GOTOOLCHAIN=auto go tool mygo build -platform windows/amd64   # dist/windows-amd64/: the exe and its installer
```

`dist/` is ignored. A build made here calls itself `0.1.8-local` in Settings, so you can tell it from a release; only GitHub's builds drop the `-local`. Windows installers also need NSIS (`sudo dnf install mingw32-nsis`).

## Release a new version

1. Follow the `arbe-changelog` skill to write the notes for the person using the app, one line per change they'll notice. Put them under a new version heading at the top of `CHANGELOG.md`.
2. Hand them to an agent that didn't write them, for a separate pass with the same skill, then push to main. The update window shows those notes, and they're built into the app.
3. Run `pnpm desktop:release`.

That tags main with the new version, prefixed with `desktop-v`, and pushes the tag. GitHub Actions ([desktop-release.yml](../.github/workflows/desktop-release.yml)) checks the tag against `CHANGELOG.md`, builds Windows, Linux and macOS, signs the updates, uploads them and publishes the release as the repo's latest. Installed apps find it within 10 minutes, or as soon as you come back to their window. If a build fails, "Re-run failed jobs" builds it again into the same draft. If publishing fails while replacing the installer or its checksum list, rerun all jobs so the builds upload them again.

Each release also carries copies under names without the version, so these links always get the newest:

- https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-windows.exe
- https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-mac.dmg (one app for Apple silicon and Intel)
- https://github.com/oskarrough/arbe2/releases/latest/download/arbe-desktop-linux.tar.gz, or `curl -fsSL https://github.com/oskarrough/arbe2/releases/latest/download/install.sh | sh`, which installs it in `~/.local`

The Linux one-liner adds `~/.local/bin/arbe`. When the app opens on Linux or macOS, it adds the same launcher if none is there; on macOS it tries a writable `/usr/local/bin` or `/opt/homebrew/bin` first. For a local house, Settings → General shows where it went. Windows and builds from source don’t add it.

The versioned files beside them are what updates use: apps read `update-<platform>.json` from the latest release, and from the newest `desktop-v*` one, so renaming those would strand installs. For the same reason arbe's own releases stay tags, never GitHub releases, which would take over latest.

## The update key

Releases are signed with a key pair, the app's and arbe's (`pnpm release` signs those too). The public half is in `house.sh`, which `mygo.config.ts` reads; the secret half is the repo's Actions secret `MYGO_UPDATER_PRIVATE_KEY`, and at

```
~/.config/mygo/update-keys/mygo-update.key   (WSL, Oskar's machine)
```

and belongs in the password manager too. Installed apps take only updates signed with it: losing it strands every install on its version, and anyone who has it can ship code to them. On another machine, put it back at that path, or point `MYGO_UPDATER_KEY_FILE` at it, or pass its contents in `MYGO_UPDATER_PRIVATE_KEY`. Never commit it.

## Unsigned, for now

The apps aren't code-signed.

- Windows: running a downloaded installer, SmartScreen says "Windows protected your PC" with "Unknown publisher". Click "More info", then "Run anyway". Updates the app installs itself don't ask again.
- macOS: an app from another Mac is signed ad hoc, and Gatekeeper refuses it: "Apple could not verify "Arbe" is free of malware". Open it once from System Settings › Privacy & Security › Open Anyway. Signing and notarizing take an Apple Developer ID.
- Linux asks nothing.
