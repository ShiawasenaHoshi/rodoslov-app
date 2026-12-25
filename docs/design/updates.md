# Updates: telling about a new version and installing it

Approved by the owner on 2026-12-24. Code: `src/app/main/release.ts` (what a release offers), `updates.ts` (checking and downloading), the end of
`main.ts` (Electron), `src/app/renderer/updates.tsx` (the card).

## Recommendation

One small checker for all systems, installation inside the app only where the download can be proved genuine.

| System | What happens after «Обновить» | Why |
|---|---|---|
| Mac, app in a writable folder | the app downloads a zip, checks it, asks to restart, replaces itself | our builds carry a Developer ID signature, and Squirrel.Mac (part of Electron) refuses anything signed by someone else |
| Mac, app run from the disk image, translocated or in a folder the user cannot write to | the browser downloads the dmg | there is nothing to replace in place |
| Windows | the browser downloads the installer, the window says what to press | the installer is not signed, so the app could not tell ours from a forged one |
| Linux, AppImage and deb | the browser downloads the matching file, the window says what to do | neither file is signed; a deb also needs the administrator's password |
| Mac App Store build (`process.mas`) | the whole feature is absent: no request, menu item or setting | the store updates its apps itself |

### Options compared

1. **Only tell and open the page.** Least code, works everywhere. The user still finds the right file among several, drags the
   app over and confirms the replacement each time: the step our users stumble on.
2. **electron-updater everywhere.** Needs `latest*.yml` in every release and six more libraries. On Mac it hands the file to the same
   Squirrel.Mac. On Windows without a certificate only a checksum from the same release would remain; stable v26 has no signed
   manifests (they are documented for v27, unreleased). For a deb, `dpkg` and `apt` check no signature on a local file.
3. **Chosen: 1 for Windows and Linux, Electron's own `autoUpdater` on Mac.** No new dependency and no metadata files. If the
   Windows installer is ever signed, Windows can move to installing by itself without changing the window.

## Checking

- `GET https://api.github.com/repos/ShiawasenaHoshi/rodoslov-app/releases/latest`. It never returns drafts or prereleases.
- **Asked first.** From the second start on the app asks, until answered: «Сообщать о новых версиях?». Before a «Да» there is no request.
  The app has promised to work without the network, so the first request must not be a surprise. Changed later in Settings.
- With consent: about 30 s after the start, at most once in 24 h. A long-running window looks at the clock hourly.
- «Проверить обновления…» in the menu (Mac: «Родослов», elsewhere: «Справка») and in Settings works even when automatic
  checks are off, and also shows a version that was skipped or put off.
- GitHub allows 60 unauthenticated requests an hour per IP address. After a 403 or 429 automatic checks rest for 24 h, after any
  other failure for an hour.
- An automatic check that fails says nothing. A manual one says in plain words: no connection, GitHub busy, or odd answer.
- Time limit 15 s, answer at most 1 MB. A check never holds the queue that serves the window and the assistant.

An update is offered when all of this holds: the tag is exactly `vX.Y.Z`; it is higher than the running version, compared as
numbers; the file this system needs is attached under the expected name with state `uploaded`. Otherwise there is no news yet:
a release without the Windows file is not offered on Windows. For installing on Mac the file also needs a sha256 `digest`.

A Mac file for a macOS newer than 13 carries it in its name (`-macos15-arm64`). An app on an older system is not offered that version; a
manual check says which macOS it needs. Because a name can be forgotten, `Info.plist` inside the downloaded zip is read as well before the installer
gets it (`mac-zip.ts`). Squirrel itself looks at neither.

## What leaves the computer

A request for a public page, and the file itself after «Обновить». `User-Agent` is the bare word `Rodoslov`, `Accept-Language` is `ru` for everybody; no version, account, identifier,
cookies, or anything about trees and files. GitHub sees the IP address, as any site does. Requests go through a separate
in-memory session that refuses anything but https, redirects included; the window's own session stays blocked from the network as now.

Text for Settings: «Раз в день Родослов спрашивает у GitHub, вышла ли новая версия. О вас, ваших древах и файлах он ничего не сообщает.
GitHub, как любой сайт, видит адрес вашего подключения к интернету.»
README («No network, no accounts») and SECURITY.md («makes no network requests») get the same facts.

## The window

- A quiet card in the corner, not a dialog: the version, one line about it, «Обновить», «Позже», «Что нового». It takes no focus,
  and waits while a dialog or card is open.
- «Что нового» opens a dialog with the notes and «Пропустить эту версию».
- «Позже» hides it for 3 days. Skipping hides that version only; the next one is offered.
- Notes come from the release text, up to the installation instructions for each system. They are untrusted: only headings, list items and
  paragraphs are recognised, everything is rendered as React text, links and HTML are not made live, length is limited.
- Addresses are built from our constant repository and the checked version, never taken from the answer.

## Installing on Mac

1. «Обновить» downloads `Rodoslov-<version>-arm64-mac.zip` with a progress bar and «Отмена». Work goes on meanwhile.
2. Size and sha256 must match GitHub's `digest`; otherwise the file is deleted and the card says so. Nothing is installed.
3. The card says «Версия … готова» with «Перезапустить и обновить». Until this is pressed Squirrel gets nothing,
   because it installs whatever it holds at the next quit.
4. After the press Squirrel.Mac gets the file through a local `file://` feed, unpacks it and checks the signature against the running app.
   Refused as not ours or older: the file is deleted. Failed for another reason (no space, no answer): the file stays and the card offers to try again.
5. Then the usual closing of the document runs: an unfinished card, «Сохранить / Отмена / Не сохранять», the lock and the working copy. On
   «Отмена» the app stays open, and the card says that the update will be installed when Rodoslov is closed.
6. The app is replaced and starts again; the last file opens if that setting is on.

An operation in progress (a save, packing scans) finishes first, since step 5 goes through the same queue.

### What protects from a forged or old file

- HTTPS and fixed addresses: a stranger on the network.
- sha256: a broken or incomplete download. It comes from the same GitHub account, so it does **not** help if that account is stolen.
- Developer ID signature: a stolen GitHub account. A build not signed with our certificate is refused.
- The version comparison and `ElectronSquirrelPreventDowngrades` in Info.plist, which Squirrel checks inside the unpacked app: an old
  signed build passed off as new.

On Windows and Linux only HTTPS and trust in the GitHub account remain, exactly as with a manual download today.

## Assistant (MCP)

The path of the app does not change, so the entry in Claude's settings stays valid. Gemini's copy is renewed on the first start, as now.
A server Claude has already started keeps the old code until Claude restarts, and does not hold the installer up. It must not start the app
while it is being replaced: the installer gives up when it sees the app running. So the app leaves `assistant.sock.updating` before it
quits, by the button or by an ordinary quit with an update waiting, and the server waits up to a minute. After the button the new version starts by itself; after a quit
the server sees that the executable has changed and starts it. The new version removes the mark. If the old version finds the mark, the
replacement did not come off, and it checks for updates again at once.

## Releases

- `electron-builder.yml`: a `zip` target beside `dmg`, Latin file names set there (no renaming by hand), the Info.plist key above.
- The Mac zip is uploaded to the draft with the dmg. The workflows stay as they are; no `latest*.yml`.
- Publish the draft only when all five files are there. Notes: plain Russian, installation instructions last.
- **0.2.0 and older cannot learn about updates.** Their users install the first version with this feature by hand, once.

## Tests

A local fake server, never GitHub. Its address comes from `RODOSLOV_UPDATE_SERVER` when the app runs from sources; a packaged app ignores
that and knows only an address built in with `RODOSLOV_BUILD_UPDATE_SERVER`, which `dist:release` refuses.

- `tests/app/updates.test.ts`: versions, files per system, notes, consent, once a day, put off, skipped, limits, offline, broken answers, wrong checksum, cancelling, the real addresses.
- `tests/ui/updates.test.ts`: the real window; unsaved work before a restart, a save that fails; what the request carries. On a Mac also the way of a release build: the real
  https addresses led to a local server, a redirect followed, a redirect to plain http refused.
- `node scripts/update-smoke.mjs <folder>` (Mac with a Developer ID, by hand before a release that touches this): two signed builds under a
  test id. The older becomes the newer and opens the tree again, also while an assistant keeps asking, and at an ordinary quit after «Отмена»; an older build, one signed by somebody else and one for a later macOS are refused.

Windows and Linux: the choice of the file and the texts are unit-tested; the window with the browser way runs in CI only.

## Signing for Windows and Linux (not done)

- Installing by itself needs only a key of our own: a private Ed25519 key signs the files at a release, the public one is built into the app.
- The SmartScreen warning needs a certificate; where that stands: [signing.md](signing.md). [SignPath Foundation](https://signpath.org/terms) gives one free to open-source projects: it is the named
  publisher, each release is approved by hand, builds come from CI. [Azure Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) takes individuals from the
  USA and Canada only. No certificate [removes the warning at once](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation); reputation builds up.

## Sources (read 2026-12-24)

- Electron: [autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater), [updating applications](https://www.electronjs.org/docs/latest/tutorial/updates)
- [Squirrel.Mac](https://github.com/Squirrel/Squirrel.Mac), `SQRLUpdater.m`: signature, downgrades
- electron-builder: [auto update v26](https://www.electron.build/v26/docs/features/auto-update), [signed manifests v27](https://www.electron.build/docs/features/signed-update-manifests), `DebUpdater.ts`
- GitHub: [rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api), [User-Agent](https://docs.github.com/en/rest/using-the-rest-api/getting-started-with-the-rest-api), [releases](https://docs.github.com/en/rest/releases/releases)
- Mobbin: [beehiiv](https://mobbin.com/screens/67b4162b-dbc1-440b-83bc-01ca0e98f145) (corner card with «Remind Me Later»), [Vanta](https://mobbin.com/screens/419ae77a-b455-4ddb-a3cb-e347bda59345) (short list of news with two buttons)
