# Родослов

Offline app for family trees, for macOS, Windows and Linux. It opens `.atdb` files, edits them and saves back into the
same file, so another program for this format can work on the same tree (not at the same time: Rodoslov respects its
`.~lock`).
No accounts, and no network unless you allow one thing: once a day the app may ask GitHub whether a new version is out. It asks you first and
sends nothing about you, your trees or files; GitHub sees your IP address, as any site does. On a Mac the app then installs the new version
when you say so; on Windows and Linux your browser downloads it. Settings → Новые версии, see [docs/design/updates.md](docs/design/updates.md).

Its own format, `.rodo`, keeps the tree and all scans in one file, with scans packed without loss, and remembers who set each
value, a human or an AI, and when: [docs/design/format.md](docs/design/format.md). It exports back to `.atdb` at any time. Two
versions of a tree, in either format, can be merged into a third file.

What is inside: people, events, places, documents with frames on scans, sources, clans, tasks; tree and fan charts with
printing on several sheets; narrative reports (PDF, HTML, CSV); filters, statistics, calendar, checks, duplicates and
merging; GEDCOM import and export; archives; undo that survives a restart. How it is built: [docs/design/app.md](docs/design/app.md).

An optional assistant lets Claude or Gemini answer questions about the open tree and edit it on request (MCP, off by default):
the app itself asks Yes/No before every change, undo and save.
Settings → Помощник, see [docs/design/assistant.md](docs/design/assistant.md).

## Run

    npm install
    npm run app          # build and start; a file path may follow: npm run app -- tree.atdb
    npm run dist         # release/mac-arm64/Родослов.app, a .dmg and a .zip, not notarized
    npm run dist:release # the same, signed with a Developer ID and notarized (needs the notarytool profile `rodoslov`)
    npm run dist:win     # on Windows: release/Rodoslov-Setup-<version>-x64.exe, installs for the current user
    npm run dist:linux   # on Linux: release/Rodoslov-<version>-amd64.deb and -x86_64.AppImage
    npm test             # core and model
    npm run test:ui      # drives the real window with Playwright
    npm run typecheck

Needs Node 24 or newer and macOS on Apple silicon, 64-bit Windows 10/11 or 64-bit (x86-64) Linux. Released Mac builds are signed
with a Developer ID and notarized by Apple. The Windows installer is not signed:
SmartScreen asks once («Подробнее» → «Выполнить в любом случае»). On Linux take the `.deb` for Debian, Ubuntu and
their relatives; the `.AppImage` runs elsewhere without installing (the assistant connects only to the `.deb`).
`.github/workflows/windows.yml` and `linux.yml` run the tests on those systems, build the packages, install them and try
the installed app.

A release `vX.Y.Z` carries five files, and installed apps look for exactly these names:

1. `npm run dist:release`, then make a **draft** release with `Rodoslov-<version>-arm64.dmg` (for people) and `Rodoslov-<version>-arm64-mac.zip`
   (installed Macs replace themselves with it). The names are right as built; the `.blockmap` files are not needed.
2. Push the tag: the two workflows add `Rodoslov-Setup-<version>-x64.exe`, `Rodoslov-<version>-amd64.deb` and `Rodoslov-<version>-x86_64.AppImage`
   once their tests pass.
3. Publish the draft when all five are there: from that moment the app offers it. A system whose file is missing is told nothing.

The app shows the release text in its «Что нового», so write it in plain Russian: a first line that says it all, headings in `**bold**`, lists with `-`.
Everything from the first line that starts with `**Mac**`, `**Windows**`, `**Linux**` or `**Как поставить` is left out there. Versions 0.2.0 and older do not know about
updates and have to be replaced by hand once.

**When a new Electron raises the oldest macOS** (now 13, `LSMinimumSystemVersion` in its Info.plist), name both Mac files
`Rodoslov-<version>-macos<N>-arm64-mac.zip` and `Rodoslov-<version>-macos<N>-arm64.dmg`. Newer apps compare N with the system. 0.3.0 does not: it would install a
version that cannot start, but it does not know such a name and stays as it is. `tests/app/names.test.ts` fails until the names are changed.

## Tests

Tests on files made by Genery itself look for them in `tests/fixtures/genery/`, which is not in the repo: those files are
not ours to publish. Without the folder these tests are left out and the rest run. `Pushkin.atdb`, the sample tree
that comes with their program (in the app bundle: `Contents/Resources/Assets/sample/`), brings most of them back; `edit*.atdb`
and `pushkin-date-display.json` were made by hand in its window.

`RODOSLOV_PRIVATE_TREE=/path/to/tree.atdb` adds checks on a tree of your own (on a copy, only counts are printed);
`RODOSLOV_PRIVATE_GEDCOM=/path/to/export.ged`, Genery's export of the same tree, adds the GEDCOM comparison.

**No real family data in this repo**: not in tests, not in examples, not in commit messages.

## Command line

    node src/cli/main.ts open path/to/name.atdb        # sidecar name.atdb.rodoslov/, lock name.atdb.~lock
    node src/cli/main.ts add-person --sex f --surname S --file path/to/name.atdb --confirm
    node src/cli/main.ts save path/to/name.atdb        # atomic write to the same path, keeps name.atdb.bak
    node src/cli/main.ts close path/to/name.atdb       # removes the lock; the journal stays for undo

## Status

An independent project, not affiliated with Genery; «Древо Жизни» is the name of their program and is used here only to
say which files Rodoslov opens. The first save keeps the previous file as `.bak`, but keep a copy of your own too.
Libraries inside the app: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Reporting a vulnerability: [SECURITY.md](SECURITY.md).

## Code signing policy

Released Mac builds are signed with the developer's own Developer ID. **The Windows installer is not signed.**
SignPath Foundation, which signs open-source projects free of charge, found this one too young in December 2026 and invited it to apply again once it is better known.
Nothing here is signed by them. If they accept it later, these terms will hold:

- Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).
- Committers and reviewers: [ShiawasenaHoshi](https://github.com/ShiawasenaHoshi). Changes proposed by anybody else are reviewed before they are merged.
- Approvers: [ShiawasenaHoshi](https://github.com/ShiawasenaHoshi). Every release is approved for signing by hand.
- Only installers built from this repository by GitHub Actions (`.github/workflows/windows.yml`) are signed.
- [Privacy policy](PRIVACY.md): this program will not transfer any information to other networked systems unless specifically requested by the
  user or the person installing or operating it.

On Windows the installer works for the current user only, makes `.rodo` files open in Rodoslov and adds Rodoslov to «Open with» for `.atdb`.
To remove it: Settings → Apps → Installed apps → «Родослов» → Uninstall. Your trees stay where they are.

## Support

Rodoslov is free. If it helps you, you can [buy me a coffee](https://buymeacoffee.com/shiawasenahoshi).

## Licence

[MIT](LICENSE).
