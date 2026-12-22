import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyEdits } from '../../../src/core/edit/apply-edits.ts';
import { createEmptyFile, filesDirFor, makeRoomFor, readSnapshot, restoreArchive, saveCopyAs } from '../../../src/core/edit/files.ts';
import { pack } from '../../../src/core/edit/zip.ts';
import { addFromFile, saveFiltered } from '../../../src/core/edit/transfer.ts';
import { verify } from '../../../src/core/workspace/export.ts';
import { closeFile, openFile, saveFile } from '../../../src/core/workspace/session.ts';
import type { Workspace } from '../../../src/core/workspace/workspace.ts';
import { OpenDocument } from '../../../src/app/main/document.ts';
import { parseRuDate, partsText } from '../../../src/model/date-parse.ts';
import { F } from '../../../src/model/fields.ts';
import { exportGedcom } from '../../../src/model/gedcom-export.ts';
import { gedcomToEdits, parseGedcom } from '../../../src/model/gedcom-import.ts';
import { Model } from '../../../src/model/model.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';
import { rows } from '../workspace/ops-helpers.ts';

/** What the independent review of the app found; each test failed before its fix. */
const EMPTY = join(import.meta.dirname, '../../../assets/empty.atdb');
const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });
const count = (ws: Workspace, table: string): number => (rows(ws, `SELECT COUNT(*) AS n FROM ${table}`) as { n: number }[])[0]!.n;
const model = (file: string, ws: Workspace): Model => new Model(readSnapshot(file, ws.workFile).layer);

async function fresh(name = 'new.atdb'): Promise<{ ws: Workspace; file: string }> {
  const file = join(await makeTempDir(), name);
  await createEmptyFile(EMPTY, file);
  return { ws: (await openFile(file)).ws, file };
}
async function pushkin(): Promise<{ ws: Workspace; file: string }> {
  const file = join(await makeTempDir(), 'p.atdb');
  copyFileSync(sampleTree(), file);
  return { ws: (await openFile(file)).ws, file };
}
const put = (atdb: string, path: string, text: string): void => { const p = join(filesDirFor(atdb), path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };

describe('saving under another name', () => {
  it('never replaces the open file, whatever way its name is written', async () => {
    const { ws, file } = await pushkin();
    const link = join(await makeTempDir(), 'way');
    symlinkSync(dirname(file), link);
    const one = readSnapshot(file, ws.workFile).layer.persons.slice(0, 1).map((p) => p.meta.guid);
    for (const same of [join(link, 'p.atdb'), ...(existsSync(join(dirname(file), 'P.ATDB')) ? [join(dirname(file), 'P.ATDB')] : [])]) {
      await expect(saveFiltered(ws, file, same, one, { replace: true })).rejects.toThrow(/open file/);
      await expect(saveCopyAs(ws, file, same, { replace: true })).rejects.toThrow(/open file/);
    }
    expect(count(ws, 'Persons')).toBe(53);
  });

  it('does not mix the scans of the replaced tree into the new one', async () => {
    const { ws, file } = await fresh();
    put(file, 'photo.jpg', 'ours');
    const target = join(await makeTempDir(), 'old.atdb');
    copyFileSync(sampleTree(), target);
    put(target, 'photo.jpg', 'theirs');
    await saveCopyAs(ws, file, target, { replace: true });
    expect(readFileSync(join(filesDirFor(target), 'photo.jpg'), 'utf8')).toBe('ours');
    expect(readdirSync(dirname(target)).filter((f) => f.startsWith('old.files.old-'))).toHaveLength(1);
  });

  it('a filtered copy holds nothing of the people left out: no sources, no files', async () => {
    const { ws, file } = await fresh();
    const r = applyEdits(ws, { summary: 'x', edits: [
      { op: 'create', ref: 'a', table: 'person' }, { op: 'create', ref: 'b', table: 'person' },
      ...(['a', 'b'] as const).flatMap((p): Edit[] => [
        { op: 'create', ref: `d${p}`, table: 'document', cols: { path: `${p}.jpg` } }, { op: 'link', kind: 'document', from: `$d${p}`, to: `$${p}` },
        { op: 'create', ref: `s${p}`, table: 'source' }, str(`$s${p}`, F.SourceTitle, `secret of ${p}`), { op: 'link', kind: 'source', from: `$s${p}`, to: `$d${p}` },
      ]),
    ] }).refs;
    put(file, 'a.jpg', 'a'); put(file, 'b.jpg', 'b');
    const out = join(await makeTempDir(), 'part.atdb');
    expect((await saveFiltered(ws, file, out, [r.a!])).persons).toBe(1);
    expect(readdirSync(filesDirFor(out))).toEqual(['a.jpg']);
    expect(readFileSync(out).includes('secret of b')).toBe(false);
    expect(readFileSync(out).includes('secret of a')).toBe(true);
    expect(readdirSync(dirname(out)).sort()).toEqual(['part.atdb', 'part.files']);
  });

  it('a new tree over an old one sets the old file, scans and history aside', async () => {
    const { file } = await pushkin();
    await closeFile(file);
    put(file, 'photo.jpg', 'old');
    await makeRoomFor(file);
    const d = await OpenDocument.create(EMPTY, file);
    expect(d.state().layer.persons).toHaveLength(0);
    expect(existsSync(filesDirFor(file))).toBe(false);
    expect(readdirSync(dirname(file)).filter((f) => f.includes('.old-'))).toHaveLength(3);
  });
});

describe('edits', () => {
  it('nested places outlive the deleted one and keep readable names', async () => {
    const { ws, file } = await fresh();
    const place = (ref: string, name: string, parent?: string): Edit[] => [{ op: 'create', ref, table: 'place', cols: parent ? { parent } : {} }, str(`$${ref}`, F.PlaceName, name)];
    const r = applyEdits(ws, { summary: 'p', edits: [...place('gub', 'Губерния'), ...place('uezd', 'Уезд', '$gub'), ...place('selo', 'Село', '$uezd'), ...place('dvor', 'Двор', '$selo')] }).refs;
    const names = (): string[] => { const m = model(file, ws); return ['selo', 'dvor'].map((k) => m.placeName(m.meta(r[k]!)!.recId)); };
    expect(names()).toEqual(['Губерния, Уезд, Село', 'Губерния, Уезд, Село, Двор']);
    applyEdits(ws, { summary: 'd', edits: [{ op: 'delete', target: r.uezd! }] });
    expect(names()).toEqual(['Губерния, Село', 'Губерния, Село, Двор']);
    expect(rows(ws, "SELECT maskfull FROM Places ORDER BY id")).toEqual([{ maskfull: 1 }, { maskfull: 3 }, { maskfull: 7 }]);
  });

  /** Father and child, each with an own birth event. */
  const pair = (ws: Workspace) => applyEdits(ws, { summary: 'f', edits: [
    { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, { op: 'create', ref: 'kid', table: 'person', cols: { sex: 1 } },
    { op: 'create', ref: 'b1', table: 'event', cols: { eventType: 1 } }, { op: 'join', event: '$b1', person: '$dad', role: 1 },
    { op: 'create', ref: 'b2', table: 'event', cols: { eventType: 1 } }, { op: 'join', event: '$b2', person: '$kid', role: 1 }, { op: 'join', event: '$b2', person: '$dad', role: 2 },
  ] }).refs;
  it('refuses to merge a parent with their child in either direction', async () => {
    const { ws } = await fresh();
    const r = pair(ws);
    for (const [keep, drop] of [[r.dad!, r.kid!], [r.kid!, r.dad!]]) expect(() => applyEdits(ws, { summary: 'm', edits: [{ op: 'mergePersons', keep: keep!, drop: drop!, take: [] }] })).toThrow();
    expect(count(ws, 'Persons')).toBe(2);
  });

  it('merging keeps a shared scan once and every comment', async () => {
    const { ws, file } = await fresh();
    const twin = (n: string): Edit[] => [
      { op: 'create', ref: `p${n}`, table: 'person' }, { op: 'create', ref: `b${n}`, table: 'event', cols: { eventType: 1 } }, { op: 'join', ref: `j${n}`, event: `$b${n}`, person: `$p${n}`, role: 1 },
      str(`$b${n}`, F.EventComment, `birth ${n}`), str(`$j${n}`, F.PartText, `part ${n}`),
      { op: 'link', kind: 'document', from: '$scan', to: `$p${n}`, ...(n === '2' ? { frame: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 }, main: true } : {}) },
      { op: 'link', kind: 'document', from: '$scan', to: `$b${n}` },
    ];
    const r = applyEdits(ws, { summary: 'x', edits: [{ op: 'create', ref: 'scan', table: 'document', cols: { path: 'a.jpg' } }, ...twin('1'), ...twin('2')] }).refs;
    applyEdits(ws, { summary: 'm', edits: [{ op: 'mergePersons', keep: r.p1!, drop: r.p2!, take: [] }] });
    const m = model(file, ws);
    const p = m.meta(r.p1!)!.recId, b = m.birthEvent(p)!;
    expect(m.str(7, b, F.EventComment)).toBe('birth 1\nbirth 2');
    expect(m.str(5, m.participants(b)[0]!.meta.recId, F.PartText)).toBe('part 1\npart 2');
    expect(rows(ws, 'SELECT rec_table, ismain, x1 FROM DocumentDetails ORDER BY rec_table')).toEqual([{ rec_table: 7, ismain: null, x1: null }, { rec_table: 13, ismain: 1, x1: 0.1 }]);
    verify(ws.workFile, 0);
  });

  it('undo and redo are titled by the edit they concern', async () => {
    const { file } = await fresh();
    await closeFile(file);
    const d = await OpenDocument.open(file);
    await d.apply({ summary: 'Новый человек', edits: [{ op: 'create', ref: 'a', table: 'person' }] });
    expect((await d.undo()).redo).toBe('Новый человек');
    expect((await d.redo()).undo).toBe('Новый человек');
    expect(d.history().map((h) => h.summary)).toEqual(['Новый человек', 'Новый человек', 'Новый человек']);
  });
});

describe('adding from a diverged copy', () => {
  it('keeps one father, one document link, clean orders, and renames a different file', async () => {
    const a = await fresh('a.atdb');
    const base = applyEdits(a.ws, { summary: 'base', edits: [
      { op: 'create', ref: 'kid', table: 'person', cols: { sex: 1 } }, { op: 'create', ref: 'b', table: 'event', cols: { eventType: 1 } }, { op: 'join', event: '$b', person: '$kid', role: 1 },
      { op: 'create', ref: 'doc', table: 'document', cols: { path: 'scan.jpg' } },
    ] }).refs;
    await saveFile(a.file);
    const bFile = join(await makeTempDir(), 'b.atdb');
    copyFileSync(a.file, bFile);
    const b = { file: bFile, ws: (await openFile(bFile)).ws };
    for (const [t, name] of [[a, 'first'], [b, 'second']] as const) {
      applyEdits(t.ws, { summary: 'grow', edits: [
        { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, str('$dad', F.Name, name), { op: 'join', event: base.b!, person: '$dad', role: 2 },
        { op: 'link', kind: 'document', from: base.doc!, to: base.kid! },
        { op: 'create', ref: 'own', table: 'document', cols: { path: 'photo.jpg' } }, { op: 'link', kind: 'document', from: '$own', to: '$dad' },
        { op: 'create', ref: 'mum', table: 'person', cols: { sex: 2 } },
        ...(name === 'second' ? [{ op: 'join', event: base.b!, person: '$mum', role: 3 } as Edit] : []),
      ] });
      put(t.file, 'photo.jpg', name);
      await saveFile(t.file);
    }
    const r = await addFromFile(a.ws, a.file, b.file);
    expect(r.conflicts).toBe(1);
    expect(r.missingFiles).toEqual([]);
    expect(rows(a.ws, 'SELECT er_id, p_ord FROM EventDetails ORDER BY p_ord')).toEqual([{ er_id: 1, p_ord: 1 }, { er_id: 2, p_ord: 2 }, { er_id: 3, p_ord: 3 }]);
    expect(rows(a.ws, "SELECT path FROM Documents ORDER BY path")).toEqual([{ path: 'photo (2).jpg' }, { path: 'photo.jpg' }, { path: 'scan.jpg' }]);
    expect(readFileSync(join(filesDirFor(a.file), 'photo.jpg'), 'utf8')).toBe('first');
    expect(readFileSync(join(filesDirFor(a.file), 'photo (2).jpg'), 'utf8')).toBe('second');
    verify(a.ws.workFile, 0);
  });
});

describe('second review', () => {
  /** Two files with a document each per [path, content]; null content is a record without its file. */
  const withDocs = async (docs: [string, string | null][]) => {
    const t = await fresh();
    applyEdits(t.ws, { summary: 'd', edits: docs.flatMap(([path], i): Edit[] => [{ op: 'create', ref: `p${i}`, table: 'person' }, { op: 'create', ref: `d${i}`, table: 'document', cols: { path } }, { op: 'link', kind: 'document', from: `$d${i}`, to: `$p${i}` }]) });
    for (const [path, text] of docs) if (text !== null) put(t.file, path, text);
    await saveFile(t.file);
    return t;
  };
  const shown = (t: { ws: Workspace; file: string }) => (rows(t.ws, 'SELECT path FROM Documents ORDER BY id') as { path: string }[]).map((d) => { const p = join(filesDirFor(t.file), d.path); return existsSync(p) ? readFileSync(p, 'utf8') : null; });

  it('every scan keeps its own picture, whatever names are taken and whatever files are lost', async () => {
    const cases: [[string, string | null][], [string, string | null][], (string | null)[]][] = [
      [[['photo.jpg', 'ours']], [['photo.jpg', 'T1'], ['photo (2).jpg', 'T2']], ['ours', 'T1', 'T2']],
      [[['photo.jpg', 'ours']], [['photo.jpg', null]], ['ours', null]],
      [[['photo.jpg', null]], [['photo.jpg', 'theirs']], [null, 'theirs']],
      [[['photo.jpg', 'same']], [['photo.jpg', 'same']], ['same', 'same']],
      [[['Андрей.jpg'.normalize('NFD'), 'ours']], [['Андрей.jpg'.normalize('NFC'), 'theirs']], ['ours', 'theirs']],
    ];
    for (const [a, b, want] of cases) {
      const [ours, theirs] = [await withDocs(a), await withDocs(b)];
      const r = await addFromFile(ours.ws, ours.file, theirs.file);
      expect(shown(ours)).toEqual(want);
      expect(r.missingFiles).toHaveLength(b.filter(([, t]) => t === null).length);
    }
  });

  it('a GEDCOM file name is taken in either spelling of «й»', async () => {
    const t = await fresh();
    const ged = '0 HEAD\n1 CHAR UTF-8\n0 @I1@ INDI\n1 NAME A /B/\n1 OBJE\n2 FILE Андрей.jpg\n0 TRLR\n'.normalize('NFC');
    expect(gedcomToEdits(parseGedcom(ged), model(t.file, t.ws), ['Андрей.jpg'.normalize('NFD')]).files[0]!.stored).toBe('Андрей (2).jpg'.normalize('NFC'));
  });

  it('a merge keeps a guess a guess and private private', async () => {
    const { ws, file } = await fresh();
    const r = applyEdits(ws, { summary: 'x', edits: [
      { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, { op: 'create', ref: 'mum', table: 'person', cols: { sex: 2 } },
      ...['1', '2'].flatMap((n): Edit[] => [{ op: 'create', ref: `p${n}`, table: 'person' }, { op: 'create', ref: `b${n}`, table: 'event', cols: { eventType: 1 } }, { op: 'join', event: `$b${n}`, person: `$p${n}`, role: 1 }]),
      { op: 'join', ref: 'jd', event: '$b2', person: '$dad', role: 2 }, { op: 'meta', target: '$jd', conf: 7, trust: 2 }, str('$jd', F.PartText, 'guess'),
      { op: 'join', event: '$b2', person: '$mum', role: 3 }, { op: 'meta', target: '$b2', conf: 9, trust: 3 }, { op: 'meta', target: '$p2', conf: 4 },
    ] }).refs;
    applyEdits(ws, { summary: 'm', edits: [{ op: 'mergePersons', keep: r.p1!, drop: r.p2!, take: [] }] });
    const m = model(file, ws);
    const p = m.meta(r.p1!)!, b = m.birthEvent(p.recId)!;
    expect(p.conf).toBe(4);
    expect([m.metaOf(7, b)!.conf, m.metaOf(7, b)!.trust]).toEqual([9, null]);
    expect(m.participants(b).map((x) => [x.roleId, x.meta.conf ?? 0, x.meta.trust, m.str(5, x.meta.recId, F.PartText)])).toEqual([[1, 0, null, ''], [2, 7, 2, 'guess'], [3, 0, 3, '']]);
    verify(ws.workFile, 0);
  });

  it('a filtered copy drops a scan and a source that hold only each other', async () => {
    const { ws, file } = await fresh();
    const loop = (p: string): Edit[] => [
      { op: 'create', ref: p, table: 'person' }, { op: 'create', ref: `d${p}`, table: 'document', cols: { path: `${p}.jpg` } }, { op: 'create', ref: `s${p}`, table: 'source' }, str(`$s${p}`, F.SourceTitle, `secret of ${p}`),
      { op: 'link', kind: 'document', from: `$d${p}`, to: `$${p}` }, { op: 'link', kind: 'source', from: `$s${p}`, to: `$d${p}` }, { op: 'link', kind: 'document', from: `$d${p}`, to: `$s${p}` },
    ];
    const r = applyEdits(ws, { summary: 'x', edits: [...loop('a'), ...loop('b')] }).refs;
    put(file, 'a.jpg', 'a'); put(file, 'b.jpg', 'b');
    const out = join(await makeTempDir(), 'part.atdb');
    await saveFiltered(ws, file, out, [r.a!]);
    expect(readdirSync(filesDirFor(out))).toEqual(['a.jpg']);
    expect([readFileSync(out).includes('secret of a'), readFileSync(out).includes('secret of b')]).toEqual([true, false]);
  });

  it('an archive opens the outermost tree', async () => {
    const root = join(await makeTempDir(), 'x');
    mkdirSync(join(root, 'old'), { recursive: true });
    for (const f of ['old/a.atdb', 'tree.atdb']) copyFileSync(sampleTree(), join(root, f));
    await pack(`${root}.zip`, [{ path: root, name: 'x' }]);
    const into = await makeTempDir();
    expect(await restoreArchive(`${root}.zip`, into)).toBe(join(into, 'x', 'x/tree.atdb'));
  });

  it('short years: refused, except before Christ and with zeros', () => {
    for (const t of ['12 марта 80', '03.80', 'март 80', '80', 'около 80']) expect(parseRuDate(t)?.first.y ?? null, t).toBeNull();
    expect(parseRuDate('15.03.44 до н.э.')).toMatchObject({ calendar: 2, first: { d: 15, m: 3, y: 44 } });
    for (const p of [{ d: null, m: 3, y: 12 }, { d: null, m: null, y: 80 }, { d: 1, m: 2, y: 5 }]) expect(parseRuDate(partsText(p))?.first).toEqual(p);
  });
});

describe('files on disk', () => {
  it.runIf(process.platform === 'darwin')('an archive cannot lead outside its folder and a loop of links does not hang', async () => {
    const dir = await makeTempDir();
    const root = join(dir, 'tree');
    mkdirSync(join(root, 't.files'), { recursive: true });
    copyFileSync(sampleTree(), join(root, 't.atdb'));
    symlinkSync('/etc/hosts', join(root, 't.files', 'photo.txt'));
    symlinkSync('.', join(root, 't.files', 'loop'));
    symlinkSync('..', join(root, 't.files', 'up'));
    execFileSync('/usr/bin/ditto', ['-c', '-k', root, join(dir, 'x.zip')]);
    const into = await makeTempDir();
    const atdb = await restoreArchive(join(dir, 'x.zip'), into);
    expect(readdirSync(filesDirFor(atdb))).toEqual([]);
  }, 10_000);

  it('saves through a link into the real file and ignores a mere change of time', async () => {
    const { ws, file } = await fresh();
    await closeFile(file);
    const link = join(await makeTempDir(), 'link.atdb');
    symlinkSync(file, link);
    utimesSync(file, new Date(), new Date(Date.now() + 60_000));
    const o = await openFile(link);
    expect(o.result.file).toBe(realpathSync.native(file));
    applyEdits(o.ws, { summary: 'x', edits: [{ op: 'create', ref: 'a', table: 'person' }] });
    const was = statSync(file).size;
    await saveFile(link);
    expect(readSnapshot(file, file).layer.persons).toHaveLength(1);
    expect(realpathSync(link)).toBe(realpathSync(file));
    expect(was).toBeGreaterThan(0);
    expect(ws.workFile).toBeTruthy();
  });
});

describe('text', () => {
  it('June and July are months, «юл.» alone is a calendar', () => {
    expect(parseRuDate('12 июл')).toMatchObject({ calendar: 0, first: { d: 12, m: 7, y: null } });
    expect(parseRuDate('12.03.1880 юл.')).toMatchObject({ calendar: 1, first: { d: 12, m: 3, y: 1880 } });
    expect(parseRuDate('12.03.1880 (ст. ст.)')).toMatchObject({ calendar: 1 });
  });
  it('asks for four digits of a year, and a year 80 stored before can still be edited', () => {
    expect(parseRuDate('12.03.80')).toBeNull();
    expect(parseRuDate(partsText({ d: 12, m: 3, y: 80 }))).toMatchObject({ first: { d: 12, m: 3, y: 80 } });
  });
  it('GEDCOM without the living keeps their witness notes out', async () => {
    const { ws, file } = await fresh();
    applyEdits(ws, { summary: 'x', edits: [
      { op: 'create', ref: 'old', table: 'person' }, { op: 'create', ref: 'd', table: 'event', cols: { eventType: 2 } }, { op: 'join', event: '$d', person: '$old', role: 4 },
      { op: 'create', ref: 'now', table: 'person' }, str('$now', F.Name, 'Живой'), { op: 'create', ref: 'b', table: 'event', cols: { eventType: 1 } }, { op: 'join', event: '$b', person: '$now', role: 1 },
      { op: 'set', target: '$b', field: F.EventDate, value: { kind: 'date', date: { type: 0, first: { d: null, m: null, y: 1990 }, second: { d: null, m: null, y: null }, calendar: 0, calendar2: 0 } } },
      { op: 'join', ref: 'w', event: '$d', person: '$now', role: 27 }, str('$w', F.PartText, 'phone 555'),
    ] });
    expect(exportGedcom(model(file, ws), { includeLiving: true, mainPhotosOnly: false, julianToGregorian: false })).toContain('phone 555');
    expect(exportGedcom(model(file, ws), { includeLiving: false, mainPhotosOnly: false, julianToGregorian: false })).not.toContain('phone 555');
  });
});
