# Changelog

## 0.1.25

- One Update brings both the app and your house: your house comes up on its newest code first, so the new window opens on a house that's ready.
- If your house doesn't come up, the app stays as it was and says what broke.
- An app that updated on its own brings your house up to date on its next launch.
- Fetching a house release gives up after 30 seconds without a connection, instead of hanging.

## 0.1.24

- The tray menu keeps answering while your house restarts.
- Logging in to a model opens its terminal even when your folders have an apostrophe in their name.
- If the app crashes, the reason lands in crash.log beside its other logs.
- Ctrl+wheel still zooms the page on Windows.

## 0.1.23

- The app works as before; update your house to v0.5.13 for the Inbox, thread view and other changes.

## 0.1.22

- House updates check the Arbe app you have now, even if an older app started your house.
- If a house update needs a newer app, Arbe says whether to update the app or wait for it to come out.

## 0.1.21

- Arbe starts a newer house release with `arbe start`, as plain `arbe` now prints its help. A house command you set yourself needs `start` after `arbe` once your house runs that release.

## 0.1.20

- Opening or updating Arbe on Linux and macOS gives you the `arbe` command, without replacing one you already have. The Linux one-liner adds it right away.
- The macOS part hasn't been run on a Mac yet; tell us if `arbe` isn't found.

## 0.1.19

- When your house isn't running, start it or join another one, with no error screen.
- Tick Start automatically and Arbe starts your house whenever you open the app.

## 0.1.18

- On Linux, Arbe keeps its settings in ~/.config/arbe, the folder the CLI uses, and brings over what it kept in ~/.config/Arbe. A file already in arbe is never overwritten, and arbe.json, .env and your keys stay as they are. A folder named Arbe.before-move is yours to look through and delete.
- It's clearer how to start a house or join one.
- The waiting page shows the app's version when it can't reach the house, and can start the house even with automatic start off.

## 0.1.17

- The app is called Arbe: its window, installer, Start menu and Dock entry, and the sender of its notifications. Your settings come along. An install of arbe desktop doesn't update into it by itself: uninstall it and install Arbe once.
- Messages that tell the app from the server call them the Arbe app and the house.

## 0.1.16

- Closing the window tucks Arbe into the tray, so notifications keep arriving. Click the icon to open it again; right-click for Restart, Stop the house or Start the house, and Quit Arbe, which leaves the house running so agents finish their work.
- Notifications for threads that finish, fail or wait for you arrive again.
- The house's controls are in the tray, in Settings → House and in Cmd-K by name; the window is called Arbe.
- The app icon file is 60 KB instead of 1.2 MB, so the installer and the update window carry less.

## 0.1.15

- On Windows, Update opens the update window with the release notes and its buttons, instead of a black window that never installed anything.

## 0.1.14

- Join a friend's house by pasting the invite link they sent: the window comes in under the name they invited you as. On first launch the app asks whether to start your own house or join one, and Join another house… sits in Cmd-K and Settings → Devices.
- Notices a new arbe desktop, or a new release of arbe, within moments: it looks at launch, whenever you come back to the window, and every 10 minutes, instead of once an hour.

## 0.1.13

- A new app icon: the rooster, in the dock, the taskbar and the installer.
- Ready for ade's new name, arbe: starts the arbe checkout in its folder, or its own copy, by path, never another `arbe` that comes first on the shell's PATH, comes in as the owner of a house under either name, and moves the copy of ade it keeps over to arbe's folder the next time it starts the house.

## 0.1.12

- Starts ade by itself on first launch, with nothing to set up first.
- Switch server… in the House menu points the window at another ade; switching stops a first-time setup still under way.
- Send feedback on the error screen: it says plainly that feedback becomes a public GitHub issue, and the startup log and server address go only if you tick them.
- On Windows, wakes a cold WSL before starting ade, and when WSL can't start, says what to run to fix it.
- Opens only a server that is ade, starts ade on the port you chose, and says so when something else holds it.

## 0.1.11

- Opens on a calm Starting ade page instead of a browser error, saying what it's waiting for (WSL, the server, your threads), and goes in once your threads have drawn. A warm start goes straight in.
- The starting page and Can't reach ade look like ade, in the theme you picked.
- When ade won't start, the window scrolls, and what its log says sits in a small box of its own instead of pushing the page out of sight.

## 0.1.10

- Takes only releases of ade signed with its own update key, and only those it's new enough for; for a release that needs a newer arbe desktop, it says so and offers its own update.
- A release of ade that won't start goes back to the one before it by itself, and waits for the next.
- Settings shows ade's version beside arbe desktop's, for bug reports.

## 0.1.9

- Comes in as the owner of a house on this machine when its invites are on, with the owner key from beside its store, as the CLI does; before, the window got "Who are you?".

## 0.1.8

- "Log in to a model" in the model picker, while only echo answers: it opens pi in a terminal, where `/login` logs you in, and the picker lists the models when you're back.
- On macOS, Cmd+A, C, V, X and Z work again: the menu bar has its Edit menu back, beside House.
- On macOS, the window buttons sit level with the top row's Search, Thread and Bot.

## 0.1.7

- Works with nothing installed (on Windows, nothing but WSL): without ade, the first start fetches it, and Node when there's none, and the waiting page shows how far it got.
- Keeps that ade up to date: every hour it fetches main, and the page offers Update.
- When the house stops while you wait, the page shows the log's last lines, and Try now starts it again.

## 0.1.6

- The House menu holds just "Start house when it's down" and "Open house log": ticking the switch starts a house that's down.
- The first release built on GitHub, with download links that always point at the newest version.

## 0.1.5

- Starts your house: when nothing answers at a localhost address, arbe desktop starts the ade server and its runner (inside WSL on Windows) and leaves them running when you close the window. It asks once; the House menu (Alt) turns it off, starts or stops the house it started, and opens its log.

## 0.1.4

- Settings shows which arbe desktop you're running, at the bottom.

## 0.1.3

- Dropped the grey title bar so ade's top row reaches the window edge, with native window buttons inline and drag-to-move on empty space.

## 0.1.2

- Added native right-click menus on sidebar threads (Open, Rename, Fork, Copy link, Archive) and messages (Quote, Copy, Fork from here — using selected text when highlighted).

## 0.1.1

- Added a Try now button on the offline page to reconnect immediately instead of waiting for the next retry.

## 0.1.0

- Runs ade in its own desktop window with its own name and icon, connected to any localhost or Tailscale server.
- Remembers window size, position, and the last open thread across restarts.
- Opens external links in your default browser.
- Sends desktop notifications when a background thread finishes or needs input; clicking opens the thread.
- Shows a self-reconnecting offline page when the server is unreachable, with an option to switch servers.
- Checks for and installs app updates automatically.
