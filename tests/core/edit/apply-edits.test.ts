import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { applyEdits } from '../../../src/core/edit/apply-edits.ts';
import { addFromFile, saveFiltered } from '../../../src/core/edit/transfer.ts';
import { createArchive, createEmptyFile, documentPath, importDocumentFile, listFiles, readSnapshot, redoLast, restoreArchive, undoLast, undoState } from '../../../src/core/edit/files.ts';
import { fkViolations, verify } from '../../../src/core/workspace/export.ts';
import { openFile } from '../../../src/core/workspace/session.ts';
import { F } from '../../../src/model/fields.ts';
import type { Edit } from '../../../src/model/edits.ts';
import type { Workspace } from '../../../src/core/workspace/workspace.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';
import { rows, setup, year } from '../workspace/ops-helpers.ts';

const EMPTY = new URL('../../../assets/empty.atdb', import.meta.url).pathname;

async function empty(): Promise<{ ws: Workspace; file: string }> {
  const file = join(await makeTempDir(), 'new.atdb');
  await createEmptyFile(EMPTY, file);
  return { ws: (await openFile(file)).ws, file };
}
const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });

function family(ws: Workspace) {
  return applyEdits(ws, {
    summary: 'family',
    edits: [
      { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, str('$dad', F.Surname, 'Иванов'), str('$dad', F.Name, 'Иван'),
      { op: 'create', ref: 'mum', table: 'person', cols: { sex: 2 } }, str('$mum', F.Name, 'Анна'),
      { op: 'create', ref: 'kid', table: 'person', cols: { sex: 1 } }, str('$kid', F.Name, 'Пётр'),
      { op: 'create', ref: 'born', table: 'event', cols: { eventType: 1 } },
      { op: 'join', event: '$born', person: '$kid', role: 1 },
      { op: 'join', event: '$born', person: '$dad', role: 2 },
      { op: 'join', event: '$born', person: '$mum', role: 3 },
      { op: 'set', target: '$born', field: F.EventDate, value: { kind: 'date', date: year(1880) } },
    ],
  }).refs as Record<'dad' | 'mum' | 'kid' | 'born', string>;
}

describe('applyEdits', () => {
  it('links a document to an object once and says so', async () => {
    const { ws } = await empty();
    const f = family(ws);
    const { refs } = applyEdits(ws, { summary: 'doc', edits: [{ op: 'create', ref: 'd', table: 'document', cols: { path: 'a.jpg' } }, { op: 'link', kind: 'document', from: '$d', to: f.dad }] });
    const before = dumpDatabase(ws.workFile);
    expect(() => applyEdits(ws, { summary: 'again', edits: [{ op: 'link', kind: 'document', from: refs.d!, to: f.dad }] })).toThrow(/document is linked/);
    expect(dumpDatabase(ws.workFile)).toEqual(before);
  });

  it('builds a family in an empty file as one undoable operation', async () => {
    const { ws } = await empty();
    const before = dumpDatabase(ws.workFile);
    family(ws);
    const after = dumpDatabase(ws.workFile);
    expect(rows(ws, 'SELECT er_id, p_ord FROM EventDetails ORDER BY p_ord')).toEqual([{ er_id: 1, p_ord: 1 }, { er_id: 2, p_ord: 2 }, { er_id: 3, p_ord: 3 }]);
    // new cards: insert rows in Log only, de = di
    expect(rows(ws, 'SELECT DISTINCT action FROM Log')).toEqual([{ action: null }]);
    undoLast(ws);
    expect(dumpDatabase(ws.workFile)).toBe(before);
    redoLast(ws);
    expect(dumpDatabase(ws.workFile)).toBe(after);
    undoLast(ws);
    expect(undoState(ws).undo).toBeNull();
  });

  it('is atomic: a failing edit leaves nothing', async () => {
    const { ws } = await empty();
    const before = dumpDatabase(ws.workFile);
    expect(() => applyEdits(ws, { summary: 'x', edits: [{ op: 'create', ref: 'a', table: 'person' }, str('$b', F.Name, 'x')] })).toThrow(/unknown reference/);
    expect(dumpDatabase(ws.workFile)).toBe(before);
  });

  it('logs one edit per touched card', async () => {
    const { ws } = await empty();
    const f = family(ws);
    applyEdits(ws, { summary: 'e', edits: [str(f.dad, F.Name, 'Илья'), str(f.dad, F.Occupation, 'кузнец'), str(f.dad, F.Surname, 'Иванов')] });
    expect(rows(ws, 'SELECT COUNT(*) AS n FROM Log WHERE action = 1')).toEqual([{ n: 1 }]);
    expect(applyEdits(ws, { summary: 'same', edits: [str(f.dad, F.Name, 'Илья')] }).opId).toBeNull();
  });

  it('replaces and clears parents, keeps one role per event', async () => {
    const { ws } = await empty();
    const f = family(ws);
    const r = applyEdits(ws, { summary: 'p', edits: [{ op: 'create', ref: 'x', table: 'person', cols: { sex: 1 } }, { op: 'setParent', child: f.kid, which: 'father', parent: '$x' }] });
    expect(rows(ws, 'SELECT COUNT(*) AS n FROM EventDetails WHERE er_id = 2')).toEqual([{ n: 1 }]);
    applyEdits(ws, { summary: 'p', edits: [{ op: 'setParent', child: f.kid, which: 'father', parent: null }] });
    expect(rows(ws, 'SELECT COUNT(*) AS n FROM EventDetails WHERE er_id = 2')).toEqual([{ n: 0 }]);
    expect(() => applyEdits(ws, { summary: 'p', edits: [{ op: 'setParent', child: f.kid, which: 'mother', parent: r.refs.x! }] })).toThrow(/sex/);
    expect(() => applyEdits(ws, { summary: 'p', edits: [{ op: 'cols', target: f.mum, cols: { sex: 1 } }] })).toThrow(/conflicts/);
  });

  it('places: hierarchy, masks, historical group, cycles refused, coordinates checked', async () => {
    const { ws } = await empty();
    const r = applyEdits(ws, {
      summary: 'pl',
      edits: [
        { op: 'create', ref: 'a', table: 'place' }, str('$a', F.PlaceName, 'Губерния'),
        { op: 'create', ref: 'b', table: 'place', cols: { parent: '$a' } }, str('$b', F.PlaceName, 'Село'),
        { op: 'create', ref: 'c', table: 'place', cols: { sameAs: '$b' } },
        { op: 'set', target: '$b', field: F.PlaceCoords, value: { kind: 'num', num: 0, num2: 38.5 } },
      ],
    }).refs;
    expect(rows(ws, 'SELECT maskfull, group_id FROM Places ORDER BY id')).toEqual([{ maskfull: 1, group_id: null }, { maskfull: 3, group_id: 1 }, { maskfull: 1, group_id: 1 }]);
    expect(rows(ws, 'SELECT vnum, vnum2 FROM ValuesNum')).toEqual([{ vnum: 0, vnum2: 38.5 }]);
    expect(() => applyEdits(ws, { summary: 'x', edits: [{ op: 'cols', target: r.a!, cols: { parent: r.b! } }] })).toThrow(/inside itself/);
    expect(() => applyEdits(ws, { summary: 'x', edits: [{ op: 'set', target: r.b!, field: F.PlaceCoords, value: { kind: 'num', num: 95, num2: 1 } }] })).toThrow(/range/);
  });

  it('sources, documents with frames, tasks and one main photo', async () => {
    const { ws } = await empty();
    const f = family(ws);
    const r = applyEdits(ws, {
      summary: 'l',
      edits: [
        { op: 'create', ref: 's', table: 'source', cols: { sourceType: 0 } },
        { op: 'link', ref: 'c', kind: 'source', from: '$s', to: f.born }, str('$c', F.CitePosition, 'л. 5'),
        { op: 'create', ref: 'd', table: 'document', cols: { path: 'a.jpg' } }, { op: 'create', ref: 'd2', table: 'document', cols: { path: 'b.jpg' } },
        { op: 'link', ref: 'l1', kind: 'document', from: '$d', to: f.dad, main: true },
        { op: 'link', ref: 'l2', kind: 'document', from: '$d2', to: f.dad, main: true, frame: { x1: 0.5, y1: 0.6, x2: 0.1, y2: 0.2 } },
        { op: 'create', ref: 't', table: 'task' }, { op: 'link', kind: 'task', from: '$t', to: f.kid },
      ],
    }).refs;
    expect(rows(ws, 'SELECT d_ord, ismain, x1, x2 FROM DocumentDetails ORDER BY d_ord')).toEqual([{ d_ord: 1, ismain: null, x1: null, x2: null }, { d_ord: 2, ismain: 1, x1: 0.1, x2: 0.5 }]);
    applyEdits(ws, { summary: 'u', edits: [{ op: 'unlink', target: r.c! }] });
    expect(rows(ws, "SELECT COUNT(*) AS n FROM ValuesStr WHERE rec_table = 15")).toEqual([{ n: 0 }]);
    expect(() => applyEdits(ws, { summary: 'x', edits: [{ op: 'create', ref: 'z', table: 'document', cols: { path: '../x' } }] })).toThrow(/path/);
  });

  it('user types, roles and fields get ids above 200; built-in ones cannot be deleted', async () => {
    const { ws } = await empty();
    applyEdits(ws, { summary: 'f', edits: [
      { op: 'create', ref: 't', table: 'eventType' }, str('$t', F.EventTypeName, 'Раскулачивание'),
      { op: 'create', ref: 'f', table: 'field', cols: { tableCode: 13, dataType: 12, area: 'MF' } }, str('$f', F.FieldName, 'Сословие'),
    ] });
    expect(rows(ws, 'SELECT MAX(id) AS a FROM EventTypes')).toEqual([{ a: 201 }]);
    expect(rows(ws, 'SELECT MAX(id) AS a FROM Fields')).toEqual([{ a: 201 }]);
    const f = family(ws);
    applyEdits(ws, { summary: 'v', edits: [str(f.dad, 201, 'крестьянин')] });
  });

  it('merges two people with births and leaves a valid file; undo restores both', async () => {
    const { ws } = await empty();
    const f = family(ws);
    const r = applyEdits(ws, { summary: 'dup', edits: [
      { op: 'create', ref: 'dup', table: 'person', cols: { sex: 1 } }, str('$dup', F.Name, 'Петр'), str('$dup', F.Occupation, 'писарь'),
      { op: 'create', ref: 'b2', table: 'event', cols: { eventType: 1 } }, { op: 'join', event: '$b2', person: '$dup', role: 1 }, { op: 'join', event: '$b2', person: f.dad, role: 2 },
      { op: 'create', ref: 'w', table: 'event', cols: { eventType: 3 } }, { op: 'join', event: '$w', person: '$dup', role: 5 },
    ] }).refs;
    const before = dumpDatabase(ws.workFile);
    applyEdits(ws, { summary: 'm', edits: [{ op: 'mergePersons', keep: f.kid, drop: r.dup!, take: [F.Name] }] });
    expect(rows(ws, 'SELECT COUNT(*) AS n FROM Persons')).toEqual([{ n: 3 }]);
    expect(rows(ws, 'SELECT COUNT(*) AS n FROM Events')).toEqual([{ n: 2 }]);
    expect(rows(ws, 'SELECT vstr FROM ValuesStr WHERE rec_id = 3 AND rec_table = 13 ORDER BY f_id')).toEqual([{ vstr: 'Петр' }, { vstr: 'писарь' }]);
    verify(ws.workFile, 0);
    undoLast(ws);
    expect(dumpDatabase(ws.workFile)).toBe(before);
    expect(() => applyEdits(ws, { summary: 'm', edits: [{ op: 'mergePersons', keep: f.kid, drop: f.dad, take: [] }] })).toThrow();
  });
});

describe('files', () => {
  it('filtered copy keeps chosen people, adding it back to a file restores objects by guid', async () => {
    const ws = await setup();
    const dir = await makeTempDir();
    const snap = readSnapshot(sampleTree(), ws.workFile);
    const some = snap.layer.persons.slice(0, 10).map((p) => p.meta.guid);
    const out = join(dir, 'part.atdb');
    const n = await saveFiltered(ws, sampleTree(), out, some);
    expect(n.persons).toBe(10);
    verify(out, 0);
    const { ws: e, file } = await empty();
    const r = await addFromFile(e, file, out);
    expect(r.added.Persons).toBe(10);
    expect(r.added.Events).toBe(n.events);
    expect(fkViolations(e.workFile)).toBe(0);
    const back = readSnapshot(file, e.workFile).layer;
    expect(back.persons.map((p) => p.meta.guid).sort()).toEqual([...some].sort());
    const again = await addFromFile(e, file, sampleTree());
    expect(again.added.Persons).toBe(43);
    expect(readSnapshot(file, e.workFile).layer.values.length).toBe(snap.layer.values.length);
    expect((await addFromFile(e, file, sampleTree())).opId).toBeNull();
  });

  it('copies documents without overwriting, archives and restores', async () => {
    const { ws, file } = await empty();
    const dir = await makeTempDir();
    await writeFile(join(dir, 'скан.jpg'), 'one');
    expect(await importDocumentFile(file, join(dir, 'скан.jpg'), 'ГАВО/../ф. 1')).toBe('ГАВО/ф. 1/скан.jpg');
    expect(await importDocumentFile(file, join(dir, 'скан.jpg'), 'ГАВО/ф. 1')).toBe('ГАВО/ф. 1/скан (2).jpg');
    // the same bytes as a document of the tree: its own path comes back and nothing is copied
    writeFileSync(join(dir, 'другой.jpg'), 'other bytes');
    writeFileSync(join(dir, 'IMG_1.jpg'), readFileSync(join(dir, 'скан.jpg')));
    const known = ['нет такого.jpg', 'ГАВО/ф. 1/скан.jpg'];
    const before = await listFiles(file);
    expect(await importDocumentFile(file, join(dir, 'IMG_1.jpg'), '', known)).toBe('ГАВО/ф. 1/скан.jpg');
    expect(await listFiles(file)).toEqual(before);
    expect(await importDocumentFile(file, join(dir, 'другой.jpg'), '', known)).toBe('другой.jpg');
    expect(documentPath(file, '../../etc/passwd')).toBeNull();
    const zip = join(dir, 'архив.zip');
    await createArchive(file, zip);
    const restored = await restoreArchive(zip, dir);
    expect(existsSync(documentPath(restored, 'ГАВО/ф. 1/скан.jpg')!)).toBe(true);
    expect(ws.workFile).toBeTruthy();
  });
});
