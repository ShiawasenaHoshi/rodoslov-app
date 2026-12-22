# Родослов

Offline macOS app for family trees. It opens «Древо Жизни 6» (Genery) `.atdb` files, edits them and saves back into the
same file, so both programs can work on one tree (not at the same time: they respect each other's `.~lock`).
No network, no accounts.

What is inside: people, events, places, documents with frames on scans, sources, clans, tasks; tree and fan charts with
printing on several sheets; narrative reports (PDF, HTML, CSV); filters, statistics, calendar, checks, duplicates and
merging; GEDCOM import and export; archives; undo that survives a restart. How it is built: [docs/design/app.md](docs/design/app.md).

An optional assistant lets Claude answer questions about the open tree and edit it on request (MCP, off by default):
Settings → Помощник, see [docs/design/assistant.md](docs/design/assistant.md).

## Run

    npm install
    npm run app          # build and start; a file path may follow: npm run app -- tree.atdb
    npm run dist         # release/mac-arm64/Родослов.app and a .dmg (ad hoc signature, for this Mac)
    npm test             # core and model
    npm run test:ui      # drives the real window with Playwright
    npm run typecheck

Needs macOS on Apple silicon and Node 24 or newer. The build is not notarized by Apple: on another Mac the first start has
to be allowed in System Settings → Privacy & Security.

## Tests

Tests on files made by Genery itself look for them in `tests/fixtures/genery/`, which is not in the repo: those files are
not ours to publish. Without the folder these tests are left out and the rest run. `Pushkin.atdb`, the sample tree
that comes with «Древо Жизни 6» (in the app bundle: `Contents/Resources/Assets/sample/`), brings most of them back; `edit*.atdb`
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

## Licence

[MIT](LICENSE).
