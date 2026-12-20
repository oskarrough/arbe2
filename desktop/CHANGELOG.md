# Changelog

## 0.1.29

- Start a house on Windows without WSL, or join one without setting anything up. A house already in WSL stays there, and if WSL breaks, Arbe tells you how to fix it.
- As Arbe starts, you see each setup step instead of the log.

## 0.1.28

- Arbe sets up your house on a fresh Ubuntu, including WSL, without installing anything first.
- New houses start on port 23000 instead of 3000; a house you already have keeps its address.
- On Linux and macOS, programs started by a newly installed `arbe` command find the app's Node and npm without a separate install.

## 0.1.27

- Opening Arbe while your house is already running opens that house instead of failing.
- When your house can't start, Arbe says why in one line.
- The app names your platform correctly.

## 0.1.26

- A successful house update or restart no longer shows an error.
- On Linux without WebKitGTK, Arbe prints what to install in the terminal and quits instead of crashing.

## 0.1.25

- One Update brings both the app and your house, so the new window opens on a house that's ready.
- If your house doesn't come up on its new code, the app stays as it was and tells you what broke.
- An app that updated by itself brings your house up to date the next time you open it.
- Downloading a house release gives up after 30 seconds without a connection, instead of hanging.

## 0.1.24

- The tray menu keeps responding while your house restarts.
- Logging in to a model opens its terminal even when a folder name has an apostrophe in it.
- If the app crashes, it writes the reason to crash.log next to its other logs.
- Ctrl+scroll still zooms the page on Windows.

## 0.1.23

- Nothing changes in the app itself; your house's v0.5.13 brings the new Inbox and thread view.

## 0.1.22

- A house update checks against the app you're running now, even if an older app started your house.
- When a house update needs a newer app, Arbe says whether to update the app or wait for it to come out.

## 0.1.21

- Arbe starts newer house releases with `arbe start`, since plain `arbe` now prints its help.
- If you set your own house command, add `start` after `arbe` once your house runs that release.

## 0.1.20

- Opening or updating Arbe on Linux and macOS gives you the `arbe` command, without replacing one you already have.
- The Linux one-liner adds the `arbe` command straight away.
- Nobody has tried the macOS part on a Mac yet, so tell us if `arbe` isn't found.

## 0.1.19

- When your house isn't running, Arbe offers to start it or join another one, instead of showing an error.
- Tick Start automatically and Arbe starts your house whenever you open the app.

## 0.1.18

- On Linux, Arbe keeps its settings in ~/.config/arbe, the folder the command line uses, and moves over what it had in ~/.config/Arbe.
- The move never overwrites a file already in ~/.config/arbe, and leaves the old folder as Arbe.before-move for you to look through and delete.
- The first screen makes it clearer how to start a house or join one.
- When the app can't reach your house, the waiting page shows the app's version and can start the house even with automatic start off.

## 0.1.17

- The app is called Arbe now, in its window, installer, Start menu, Dock and notifications, and your settings come along.
- An install of arbe desktop won't update into Arbe by itself, so uninstall it and install Arbe once.
- Messages say "the Arbe app" and "the house" to tell the two apart.

## 0.1.16

- Closing the window tucks Arbe into the tray, so notifications keep arriving; click the icon to open it again.
- Right-click the tray icon to restart, stop or start the house, and Quit Arbe leaves the house running so agents can finish.
- Notifications for threads that finish, fail or wait for you arrive again.
- The house's controls are in the tray, in Settings → House and in Cmd-K by name.

## 0.1.15

- On Windows, Update opens the update window with its notes and buttons, instead of a black window that never installed anything.

## 0.1.14

- Join a friend's house by pasting the invite link they sent, and you come in under the name they invited you as.
- On first launch the app asks whether to start your own house or join one, and Join another house… is in Cmd-K and Settings → Devices.
- New versions of the app and the house show up within moments, at launch, when you come back to the window and every 10 minutes, instead of once an hour.

## 0.1.13

- A new app icon, the rooster, in the dock, the taskbar and the installer.
- Ready for ade's new name, arbe: the app finds your house under either name and moves its copy over the next time it starts the house.

## 0.1.12

- The app starts your house by itself on first launch, with nothing to set up.
- Switch server…, in the House menu, points the window at another house.
- Send feedback, on the error screen, says plainly that it becomes a public GitHub issue, and sends your log and server address only if you tick them.
- On Windows, the app wakes a sleeping WSL before starting your house, and says what to run when WSL won't start.
- The app opens only a server that really is your house, starts it on the port you chose, and tells you when something else holds that port.

## 0.1.11

- The app opens on a calm starting page instead of a browser error, says what it's waiting for, and goes in once your threads have loaded.
- A warm start skips that page and goes straight in.
- The starting page and Can't reach your house match the house's look and your theme.
- When your house won't start, the window scrolls, and its log sits in a small box of its own.

## 0.1.10

- The app takes only house releases signed with its own update key, and only ones it's new enough for.
- When a house release needs a newer app, the app says so and offers its own update.
- A house release that won't start rolls back to the one before by itself.
- Settings shows your house's version beside the app's, for bug reports.

## 0.1.9

- With invites on, the app comes in as the owner of a house on the same machine, as the command line does, instead of asking "Who are you?".

## 0.1.8

- While only the echo model answers, the model picker offers Log in to a model, which opens a terminal where `/login` signs you in.
- On macOS, Cmd+A, C, V, X and Z work again.
- On macOS, the window buttons sit level with the top row.

## 0.1.7

- The app works with nothing installed, or on Windows nothing but WSL: its first start downloads your house, and Node if needed, and shows how far it got.
- The app keeps that house up to date, checking every hour and offering Update.
- If the house stops while you wait, the page shows the last lines of its log, and Try now starts it again.

## 0.1.6

- The House menu is down to Start house when it's down and Open house log, and ticking the first starts a house that's down.
- Download links always point at the newest version, now that releases are built on GitHub.

## 0.1.5

- The app starts your house when nothing answers on localhost, inside WSL on Windows, and leaves it running when you close the window.
- It asks first, and the House menu (Alt) turns that off, starts or stops the house, and opens its log.

## 0.1.4

- Settings shows which version of the app you're running, at the bottom.

## 0.1.3

- The grey title bar is gone, so the top row reaches the window's edge, with the window buttons inline and empty space to drag.

## 0.1.2

- Right-click a thread in the sidebar to open, rename, fork, copy its link or archive it.
- Right-click a message to quote, copy or fork from it, using the selected text if there is any.

## 0.1.1

- The offline page has a Try now button to reconnect straight away.

## 0.1.0

- Your house opens in its own window, with its own name and icon, from any server on localhost or Tailscale.
- The app remembers the window's size and position and the last open thread.
- Links open in your default browser.
- Desktop notifications tell you when a background thread finishes or needs you, and clicking one opens the thread.
- When the server can't be reached, an offline page reconnects by itself and lets you switch servers.
- The app checks for updates and installs them by itself.
