# Rodoslov desktop app: design

Goal: a standalone macOS app that opens a Genery `.atdb`, edits it and saves it to the same file.
Works offline, no LLM; the one optional request is in [updates.md](updates.md). Behaviour follows Genery; additions on top: undo, Cmd+K, "+" on the tree,
always-on checks, duplicate merging.

## Layers
- `src/core` (node): Genery file reading/writing, journal, session (open/save/close), exports. No Electron.
- `src/core/edit/apply-edits.ts`: ONE write entry point. The UI sends a list of `Edit`s
  (`src/model/edits.ts`); they run as one journal operation, so undo is always "one card save".
- `src/model` (pure TS, no node/DOM imports): `buildModel(layer)` indexes a `GeneryLayer`
  (`src/core/atdb/genery-layer.ts`) into a `Model`; names, kinship, tree layout, reports, checks,
  filters, statistics work on `Model`. Used by the renderer, CLI and tests alike.
- `src/app/main` (Electron main), `src/app/preload`, `src/app/renderer` (React). After each
  operation the renderer gets a fresh layer snapshot (hundreds to a few thousand people: fine).

`.rodo` files, authorship and merging live in `src/core/rodo/`, see [format.md](format.md).

## Rules
- UI text is Russian; code and comments are English.
- Object identity in the UI and in edits is `Recs.guid` (hex) — ids can be reused by Genery.
- Relations come from event roles only; nothing stores "parent" separately.
- Real family data never enters this repo; private tests read it through env variables.

## Files
- "Save as", "new", "save filtered" and "restore" never overwrite in place: a new file is prepared next
  to the target and renamed; a replaced tree, its `.files` folder and its sidecar are set aside as `*.old-<time>`.
- The open file is recognised by inode, not by its path. A document takes the window only once it is open.
- Files that share a name but not their content are renamed on "add from file" and on GEDCOM import.
- Symlinks inside an unpacked archive are deleted; links the user made in `.files` are respected.

## Tree folding
The default view is "all relatives", folded to the direct line: ancestors, descendants and their spouses.
Everything else waits behind handles that say who is there ("+3 ребёнка", "+ родители").
- `TreeOptions.fold` gives the default state of a branch, `collapsed` holds the exceptions. The renderer
  stores both per file and per root, because one person's direct line is another's side branch.
- `Walker.closed()` turns that into the plain set of closed branches the layout works with.
- A pressed card stays where it was; the others glide (WAAPI on `g[data-node]`, none with reduced motion).
- Choosing a person who is folded away opens the way to them (`revealPerson`).
- Lines and borders off the direct line use `asideColor`; a parentage with trust 3 or less is dotted.
