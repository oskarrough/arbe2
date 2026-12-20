# Releasing

Read the changes since the last house release and follow the `arbe-changelog` skill. Write for the person using arbe: lead with what they'll notice, one plain line per change, with no bullet markers. Then hand the notes to an agent that didn't write them, for a separate pass with the same skill, before `pnpm release`: once tagged, they can't change without re-tagging.

Once main passes its checks, run `pnpm release <notes-file> [version]`. It takes the next patch by default. It commits the version and a fresh `package-lock.json` on top of `origin/main`, signs the release and pushes main and the tag together. Your checkout stays untouched.

Keep using pnpm for dependency changes. Only `pnpm release` writes the npm lock, so installers can skip resolving packages. It stops before signing if npm picks a runtime version outside `pnpm-lock.yaml` and the explicit overrides in `package.json`.

The Worker at arbe.house sends `/arbe.tgz` to the GitHub archive for the newest `v*` release. There's nothing else to upload or deploy for a release.

Append `--dry-run` to check the npm lock and preview the version and notes without committing, signing or pushing.

If the house needs a newer app, [release the app first](desktop/README.md#release-a-new-version) and wait for its builds to publish. A desktop tag alone isn't enough.

The desktop app and the CLI use release tags. The house the app installed checks at startup and every ten minutes, even with the app closed. It gets a newer release ready beside the running one; Update, in the list's foot, restarts into it; What changed, in Settings, says what it brought. It takes only a release signed with its update key, which `pnpm release` signs with, and only one the app is new enough for: `engines["arbe-desktop"]` in package.json names the oldest app a release works in, and raising it is how a release says it needs something new from the app. A release that doesn't come up makes way for the one before it. Main moving between releases changes nothing there. When the app itself updates, Update first brings the house it started up on its newest code, the newest release the new app runs or a checkout's code on disk, and swaps the app only once that house answers; if it doesn't, both stay as they were and the app says what broke. An app the system installed on its own catches its house up on its next launch, while the starting page says so. Settings' House opens that release's notes. From a terminal, the owner's `arbe update` does what Update does, fetching the newest release first if it isn't ready yet, and says which release came up.

A house running from a checkout you work in updates from its own files. `arbe update` there restarts it on the code on disk once that changed, and never pulls. A change to the page reloads open tabs by themselves, once they're hidden or nobody has touched them for a minute; a change to the server shows Update, which restarts it. In the Arbe app, Update also brings a newer app.

## Landing on main

`pnpm land` waits for any other land on this machine to finish before fetching main and rebasing your workspace commits.
It always runs `pnpm check`. It skips the examples only when every commit touches just `.md` files, `client/components/*.js`, `client/*.css` or `client/*.html`. The examples don’t run the UI, but they do use shared code elsewhere in `client/`.

## Packaging

For the desktop app, run Go here as `mise x go@1.27.4 -- go …` from `desktop/`; this machine intentionally has no default Go version. The Windows build produces `Arbe.exe` only: the installer needs NSIS (`makensis`), which isn’t installed here.

Before shipping the first Windows app that runs houses without WSL, publish a signed house release containing `desktop/windows-release.js`. Earlier house releases can’t start a Windows runner or check for native updates.

After packaging changes, rehearse install and update in a scratch home; Chord's optional `ws` peer must fit the root range.
