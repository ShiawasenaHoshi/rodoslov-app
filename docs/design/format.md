# The `.rodo` file: one file, authorship, merging

Status: approved on 2026-12-24, being built.

`.atdb` stays a first-class format and works exactly as before. `.rodo` is a second one, richer: scans inside, every
edit signed, history that makes merging possible. `.atdb` → `.rodo` loses nothing; `.rodo` → `.atdb` loses what is
listed under Export.

## Container

A ZIP (Zip64 when needed), so in thirty years any unzipper gets the data out without Rodoslov.

| Entry | What | ZIP method |
| --- | --- | --- |
| `READ-ME-FIRST.txt` | first entry: what this is, how to get the data out, rules for programs and AI (below) | stored |
| `manifest.json` | format, versions, file id, list of scans | deflate |
| `tree.sqlite` | the tree: the complete `.atdb` schema 8 plus the `rodoslov_*` tables | deflate |
| `seal.txt` | hashes of all facts at the last save by Rodoslov | deflate |
| `files/<stored path>` | a scan as it is, or `files/<stored path>.jxl` | stored or deflate |

Why ZIP and not one SQLite database with blobs: scans can be taken out with ordinary tools, a half-finished outside
edit leaves no `-wal` next to the file, the undo journal never swallows a scan, and saving copies packed scans over
without unpacking them. What SQLite would give (changing one scan in place) we would not use: a save is always a new
file renamed over the old one.

`manifest.json`: `format: "rodoslov"`, `version`, `minReader`, `app`, `fileId`, and `files[]` with
`path`, `entry`, `codec` (`none` | `jxl`, more later), `size`, `sha256` of the original. Several paths may name one entry: that is
how equal files are kept once.

Versions: a file whose `minReader` is higher than ours is not opened, with a message to update the app. A higher `version`
alone is opened; entries and `rodoslov_*` tables we do not know are written back untouched.
A scan packed by a codec we do not know does not stop the tree from opening: that one scan is not shown, and is kept as it is.
A packed entry whose bytes are damaged does not stop a save either: they go on as they are with the codec `broken`, and the scan is reported as missing on export.
A file may come from anybody: a `path` that leads outside the documents folder, or a `sha256` that is not 64 hex digits, makes the whole file refused.

### While the file is open

As with `.atdb`: `<file>.rodoslov/` holds the working copy and the undo journal, `.~lock` marks the file as busy, saving
is atomic and keeps a `.bak` (a clone where the disk can). The working copy is `tree.sqlite` alone. Scans are read from the container one at a time.
Scans added since the last save wait in the sidecar, so they survive a crash. A scan opened in another program is
first restored to its original bytes in a temporary folder, read-only. If that copy is changed all the same, it is moved to
«<tree> — изменённые документы» beside the tree and the user is told; the scan inside the file stays as it was.

A scan whose document was deleted stays in the file, as it stays in `.files` today: undo works after a save. «Сохранить с
учётом фильтров» takes only the scans still named.

## Compression

Rule: a packed file is unpacked again at once and compared with the original by SHA-256. Any difference or error, and the
file is stored as it is. Restoring checks the hash again.

A file made to fill the memory or the disk is refused on opening: a list of scans over 64 MB, an entry over 512 MB that is a hundred
times smaller inside, or scans that would unpack into over 2 GB and a hundred times the size of the file. Rodoslov stores
such content without compression, so its own files stay within the limits.

Measured on about a thousand scans from real trees, Apple M-series, `cjxl`/`djxl` 0.13:

| Files | Method | Size after | Exact | Speed per file |
| --- | --- | --- | --- | --- |
| JPEG scans | JPEG XL transcoding, effort 3 | −18.4 % | all | 36 ms in, 19 ms out |
| same | effort 7 | −18.4 % | all | 35 ms in, 19 ms out |
| same | effort 9 | −19.8 % | all | 385 ms in, 19 ms out |
| a sample of them | deflate, zstd 19, brotli 11 | −0.5 % | all | 3–150 ms in |
| a few DOCX, WEBP, PNG | the same three | 0 to −12 % | all | |
| the databases | deflate / zstd 19 / brotli 11 | −75 / −81 / −83 % | all | 0.3 / 0.5 / 5.9 s in |
| whole folder | equal files kept once | 1–2 % | | |

A whole tree with its scans comes out about a fifth smaller than the `.atdb` with its folder.

Decisions:
- **JPEG → JPEG XL transcoding.** Effort 9 if a scan then takes about a second or less in the app, otherwise 7. An ISO standard, so other programs open the result too; Chromium 156 inside our
  Electron 45.8 shows it itself (3 ms median), so the restoring step is needed only for export and
  for other programs.
- **Everything else → deflate, or stored when that gains nothing.** Zstd and Brotli would save a fraction of a percent and cost
  every ordinary unzipper. PNG and WEBP as JPEG XL would keep the pixels but not the bytes, which breaks the rule.
- Not taken: Lepton, Brunsli, packJPG and its successor PJA. Not measured here. Published savings on other pictures: Lepton 21–23 %,
  packJPG 23 %, PJA 27 % (its author's own figure, against 20 % for JPEG XL in the same test). Nothing else opens the result and Chromium
  does not show it; for a family archive that costs more than the few percent bring.

### Do similar scans help each other?

No, apart from equal files. Church book pages look alike to a person, but the paper grain and the handwriting never repeat, and that is
what fills a JPEG. All the scans packed together (zstd 19, window of 2 GB) came out 2.0 % smaller than packed one by one, and
1.5 of that is the equal files we already keep once. Among the 200 closest pairs the fine detail correlates 0.26 at the median, and
only about ten pairs hold the same picture. A shared dictionary would tie every scan to the others for half a percent.

### Other kinds of files

Family archives are nearly all JPEG, but other kinds come, so the codec is noted per file and a new one can be added without a new format version:

| Kind | Now | Possible later, bytes kept |
| --- | --- | --- |
| TIFF and BMP without compression | deflate, −28 % on a made-up page | pixels as JPEG XL plus the rest of the file, about −52 % |
| Black-and-white TIFF without compression | deflate, −81 % | |
| PNG, PDF, DOCX | stored, or deflate where it helps | unpacking the deflate inside (preflate, −10 to −20 % expected, not measured) |
| PDF holding JPEG scans | stored | each JPEG inside transcoded, about −18 % |
| HEIC, WEBP, audio, video | stored | nothing worthwhile |

The later column is built when such files turn up in real trees.

### The packer

It has to be a WebAssembly module, one for all three systems. Preferred: built by us from a pinned release of
libjxl (BSD-3-Clause; Brotli MIT, Highway Apache-2.0/BSD-3-Clause), with the build script in the repo. The only ready npm package that restores
JPEG bytes (`jpeg-to-jxl`) is built from somebody's fork and has two stars: not a base for a family archive.
Not known yet: the speed in WebAssembly and exactness on progressive or damaged JPEGs; the hash check covers the latter. If the module
is ever unavailable, new scans are stored as they are and nothing else changes.

## Authorship

### Fact

The unit of authorship and of merging. A fact is (object guid, slot). Slots: one per field value (`f:12`), one per own column (`c:sex`,
`c:parent`), `level` for trust, privacy and the star, `x` for the object being there at all. Participations and links to
sources and documents are objects with a guid already, so a role or a frame on a scan is a fact too. Positions in lists and
`Recs.de` are not facts.

### Tables

`rodoslov_changes`, append-only, one row per changed fact: `id` (random), `guid`, `slot`, `parent` and `parent2` (the
change it replaces; two after a merge), `kind` (`human` | `ai` | `program` | `unknown`), `name`, `author` (random id: two people
may share a name), `at` (UTC), `how` (`card`, `assistant`, `confirm`, `merge`, `import`, `outside`),
`old`, `new`, `note`.

`rodoslov_outside`: who changed the file without Rodoslov, see below. `rodoslov_info`: `key`, `value`; the key `lineage` holds hashes of the
states this file grew from. A plain tree's lineage is the hash of its content, so two people who convert the same `.atdb`
share a beginning, and an unchanged `.atdb` is its own. After a merge the lists are united.

The author of a value is the author of its last change. Clearing a field and deleting a record are changes too. A fact
without a change came with the import: its author is unknown. History with old values stays in the file; saving a filtered part
starts without it, because it may hold what was meant to be left out.

These rows are written in the same transaction as the edit, so undo takes an edit back together with its signature.

### Who signs

- **Human**: only edits made in the app window. Nothing is asked: the name is the computer account's full
  name and can be changed in Settings → «Ваша подпись»; a notice says so once. `author` is a random code made on the first run of
  Rodoslov on a computer. A human with another code is shown as «Пётр, другой компьютер», so namesakes are told apart. The code
  says nothing about the machine itself. It is a label, not a proof: a program that sets out to forge it can.
- **AI**: everything that comes in through MCP, whatever the client calls itself. The name is the client's («claude-ai» is shown as Claude); when it
  gives none, the one it was connected under in Settings. «Да» in the window permits the edit but does
  not make it a human's: the value stays the AI's, with the note who allowed it. «Подтвердить» on a value makes it the human's.
- **Program**: scripts that use our code. `OpenDocument.apply` without an author signs as unknown; today's default is the
  owner, which would sign scripts as a human.
- **Unknown**: everything that came from `.atdb`, a GEDCOM file or an unsigned outside edit. Not guessed. The assistant is told that such
  data may well be a human's work.

### Edits outside Rodoslov

`READ-ME-FIRST.txt` and a comment in the schema of `tree.sqlite` say, in Russian and English:

> Changing this file with a program or an AI? Add a row to `rodoslov_outside`: who you are (`ai` or `program`, a name), when, and why.
> Never sign as a human, even when a human asked for the change. Do not change what a human has set (the last change in
> `rodoslov_changes` has a `human` author): give your reasons to the human and ask. Leave `seal.txt` alone.

On opening, Rodoslov compares all facts and the change log with the seal. Whatever differs is recorded as an outside change:
signed by the declared AI or program when there is such a row, otherwise by «автор неизвестен». A change row put over a value that has not changed
is dropped and reported: it must not lift the protection of what a human has set. A human signature that
appeared outside is never accepted: it is shown as «автор неизвестен, подписано как …». A bar says how many
facts changed outside and lists them.

This catches mistakes and forgetful scripts, not a forger: whoever rewrites the seal as well is not noticed.

### The assistant and human decisions

Enforced in the app, not by the prompt:

1. An edit that would change, clear or delete a fact last set by a human is refused, with who set it and when. Deleting a record counts
   for every fact that would go with it. Putting back a link or a shared event a human has removed counts too, though the new record has a
   guid of its own; so does undoing an edit the human has agreed to.
2. The tool may then be called again with `reasons`. The app shows a separate question: what the human had set, what is
   proposed, the reasons. «Оставить как есть» is the default.
3. If the user agrees, the change is signed by the user, with the reasons and the client's name in the note.

`get_record` prints who set each value, so the assistant can see it beforehand. An open `.atdb` has no authorship, so
there the assistant works as it does now.

### In the window

The side panel has «Кто вносил»: who set each value and when, with «Подтвердить» for what an AI set; such a value also carries
a small mark «ИИ». «Все правки» lists every change of the record with old and new values. A filter «поставлено ИИ, не подтверждено».

## Export to `.atdb`

`tree.sqlite` without the `rodoslov_*` tables, plus `.files` with every scan restored to its original bytes and name. Everything
`.atdb` can hold is kept: guids, dates, levels, frames, order, miniatures, its own log. The app says before exporting what is
lost: authors and dates of single edits, history with old values, reasons and confirmations, the seal, the lineage that makes later
merging easy. Equal scans become separate files again.

## Merging

Two files, any mix of the two formats, into a new third file. The sources are only read. Nothing is written until the
user presses «Создать файл»; cancelling leaves no trace.

### 1. Pairing records

By guid first. That is not enough: a tree rebuilt by a script gets new guids every time (neighbouring versions may have none in common). So the rest is paired by content, only where the match is unique on both sides:
documents by the hash of the scan, then by path; places by full name; sources by title; people by name, dates and relatives; events
by type, participants and date; own event types and fields by name. Records whose whole cards are identical are paired even when there
are several of them. A certain pair is accepted, a likely one is shown for a
yes or no, anything else stays two records. Namesakes with different fathers or mothers are never more than likely.

### 2. Comparing facts

Equal values are no difference, whoever set them. For different ones the common ancestor decides, not the clock:

| Situation | Result |
| --- | --- |
| Only one side changed the fact since the common state | that side, listed under «Изменится само» |
| Both changed it, differently | conflict |
| Deleted on one side, untouched on the other | deleted, listed |
| Deleted on one side, changed on the other, also through a new link to it | conflict |
| Both filled a role that takes one person (two fathers) | conflict |
| A value chosen or kept names a record that is not in the result | the other side's value, when that one is whole; else empty |
| Common state unknown and values differ | conflict |
| An AI's change against a value a human has set in the common state | conflict, even if only the AI's side changed |

The common state comes from, in this order: the parents of changes in `.rodo` files (a side is ahead when its chain contains the other
side's last change); for facts without changes, a shared lineage; else a third file. Rodoslov takes one by itself only when a backup of
one file (`.bak`, the base copy in the sidecar) is exactly the state the other one grew from: a younger backup would pass off
the other side's silence as a deletion. Otherwise the user may point to it. Without any of these,
every difference is a question.

Dates are shown, never decide alone. Clocks may be wrong: a date in the future or before its parent change is marked. For `.atdb` the
record's edit date and the delete log are shown as hints: they speak of a whole record, not of one field.

### 3. The window

Three groups: conflicts, what changes by itself, likely pairs. A conflict shows both values side by side with author and date, and
the common one when known. Choice per fact, per record, or for all that remain («везде слева», «везде справа», «где новее», «где человек»);
for texts also both. A choice for all is a visible, reversible step. «Создать файл» is blocked while a conflict is open. Likely
pairs left without an answer stay two records.

### 4. The result

It starts as a copy of the first file; the settled facts are written into it by `write-facts.ts`, which reads them back and compares,
and then the usual integrity checks run. The ordinary edit code is not used, so the format's own log gets no rows for merged edits. In `.rodo` both histories
are joined; a value taken automatically keeps its author, a chosen one is signed by the person who chose, with both changes as
parents, so merging again asks nothing twice. Scans with one name and different content are both kept, one renamed.

## Marriage and divorce in the person card

Asked for separately, built last. It needs nothing new in either format: `.atdb` has built-in events for all of it, each one
shared by the couple, so what is entered for one spouse is there for the other.

| | Event type | Roles |
| --- | --- | --- |
| Свадьба, Венчание, Неофициальный брак | 3, 37, 31 | husband and wife: 5/6, 40/41, 28/29 |
| Развод, Неофициальный развод | 4, 36 | former husband and wife: 7/8, 38/39 |

Before this men and women got the same too: the form had a «Брак» section only while a new spouse is being added, for either sex, and never
when an existing person is edited. A divorce can be entered only through «Добавить событие». The side panel shows both under the couple.

The form now has a section «Браки и разводы», the same for men and women: one block per spouse with the kind of marriage, date and
place, and a tick «Развод» with its own date and place; «Добавить брак» adds a block. It edits the couple's existing events and creates
one only when there is none.

- Divorce without a date, or without a recorded wedding: a divorce event alone is valid, the check «Развод без свадьбы» stays a hint.
- Unknown spouse: the event has one participant. Blocks are then told apart by event, not by couple.
- The same couple married twice: two blocks, each divorce goes with the last wedding before it; without dates, by their order in the list.
- A marriage event keeps its kind: the type of an event with participants cannot change. To change it, take the marriage away and add another.
- Clearing the tick deletes the divorce event; with sources, documents or a comment on it, it asks first.

Authorship, export and merging treat these as any other event. In merging, an undated divorce is paired by type and couple when there is one on
each side.

## Limits

- No encryption, no signatures, no real-time joint editing.
- A save rewrites the whole file, about 1–2 s for 150 MB.
- A cloud folder sends the whole file after each save.

## Order of work and proof

1. Container, packer, import, export: `.atdb` → `.rodo` → `.atdb` compared table by table, every scan by hash; cut-off saves; newer versions.
2. Authorship: every kind of edit signed, undo and redo, outside edits with and without a declaration.
3. The assistant's rule on human facts, against every editing tool.
4. Merging as a library, then the window: made-up conflicts for each row of the table above, swapped clocks, merging twice, both orders.
5. Marriage and divorce in the card: both sexes, several marriages, the cases listed above, saving and reopening `.atdb`.
6. Existing tests unchanged; independent review; copies of real trees.
