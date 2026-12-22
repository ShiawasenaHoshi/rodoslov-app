import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openAtdb } from '../../../src/core/atdb/open.ts';
import { readGeneryLayer } from '../../../src/core/atdb/read-layer.ts';
import { copyFile, chmod } from 'node:fs/promises';
import { parseChangeset } from '../../../src/core/journal/changeset.ts';
import { LOGGED_TABLES, setFavorite, setText, touchEdited } from '../../../src/core/workspace/ops.ts';
import { createWorkspace, redo, runOperation, undo } from '../../../src/core/workspace/workspace.ts';
import { WorkspaceError } from '../../../src/core/workspace/errors.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

// Person text field "name prefix": allowed, but no ValuesStr rows in the fixture.
const UNUSED_FIELD = 69;

async function setup() {
  const w = await createWorkspace(sampleTree(), join(await makeTempDir(), 'p.rodoslov'));
  const h = openAtdb(w.workFile);
  const layer = readGeneryLayer(h);
  h.close();
  const surname = layer.values.find((v) => v.kind === 'str' && v.fieldId === 64 && v.owner.recTable === 13)!;
  const person = layer.persons.find((p) => p.meta.recId === surname.owner.recId)!;
  return { w, guid: person.meta.guid, valueId: surname.id, recId: person.meta.recId };
}

function query<T>(path: string, sql: string, ...params: (string | number)[]): T[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all(...params) as T[];
  } finally {
    db.close();
  }
}
const text = (path: string, id: number) => query<{ vstr: string }>(path, 'SELECT vstr FROM ValuesStr WHERE id = ?', id)[0]?.vstr;

describe('domain ops', () => {
  it('setText updates one value and is exactly undoable', async () => {
    const { w, guid, valueId } = await setup();
    const before = dumpDatabase(w.workFile);
    const op = setText(w, { guid, fieldId: 64, text: 'Новая', actor: 'owner' })!;
    expect(text(w.workFile, valueId)).toBe('Новая');
    undo(w, op.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('setText null deletes the value; undo restores the same row id', async () => {
    const { w, guid, valueId } = await setup();
    const op = setText(w, { guid, fieldId: 64, text: null, actor: 'owner' })!;
    expect(text(w.workFile, valueId)).toBeUndefined();
    undo(w, op.id, 'owner');
    expect(text(w.workFile, valueId)).toBeDefined();
  });

  it('setText inserts a value for a field the object does not have yet', async () => {
    const { w, guid } = await setup();
    setText(w, { guid, fieldId: UNUSED_FIELD, text: 'Prefix', actor: 'owner' });
    const rows = query<{ vstr: string }>(
      w.workFile,
      'SELECT v.vstr FROM ValuesStr v JOIN Recs r ON r.rec_table = v.rec_table AND r.rec_id = v.rec_id WHERE v.f_id = ? AND hex(r.guid) = upper(?)',
      UNUSED_FIELD,
      guid,
    );
    expect(rows).toEqual([{ vstr: 'Prefix' }]);
  });

  it('rejects an unknown guid', async () => {
    const { w } = await setup();
    expect(() => setText(w, { guid: '0'.repeat(32), fieldId: 64, text: 'x', actor: 'owner' })).toThrow(WorkspaceError);
    expect(() => setFavorite(w, { guid: '0'.repeat(32), favorite: true, actor: 'owner' })).toThrow(WorkspaceError);
  });

  it('rejects invalid fields and leaves the database untouched', async () => {
    const { w, guid } = await setup();
    const before = dumpDatabase(w.workFile);
    for (const fieldId of [58, 93, 9999]) {
      expect(() => setText(w, { guid, fieldId, text: 'x', actor: 'owner' })).toThrow(WorkspaceError);
      expect(dumpDatabase(w.workFile)).toBe(before);
    }
  });

  it('setFavorite toggles Recs.fav and returns null for a no-op', async () => {
    const { w, guid } = await setup();
    const fav = () => query<{ fav: number | null }>(w.workFile, 'SELECT fav FROM Recs WHERE hex(guid) = upper(?)', guid)[0]!.fav;
    expect(setFavorite(w, { guid, favorite: true, actor: 'owner' })).not.toBeNull();
    expect(fav()).toBe(1);
    expect(setFavorite(w, { guid, favorite: true, actor: 'owner' })).toBeNull();
    expect(setFavorite(w, { guid, favorite: false, actor: 'owner' })).not.toBeNull();
    expect(fav()).toBeNull();
  });

  it('records Genery edit bookkeeping only for real changes, and undo reverts it', async () => {
    const { w, guid, recId } = await setup();
    const logCount = () => query<{ n: number }>(w.workFile, 'SELECT count(*) n FROM Log WHERE rec_table = 13 AND rec_id = ?', recId)[0]!.n;
    const de = () => query<{ de: string | null }>(w.workFile, 'SELECT de FROM Recs WHERE rec_table = 13 AND rec_id = ?', recId)[0]!.de;
    const before = dumpDatabase(w.workFile);
    const logBefore = logCount();

    const op = setText(w, { guid, fieldId: 64, text: 'Новая', actor: 'owner' })!;
    expect(de()).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    expect(logCount()).toBe(logBefore + 1);
    const row = query<{ action: number; name: string | null }>(
      w.workFile,
      'SELECT action, name FROM Log WHERE rec_table = 13 AND rec_id = ? ORDER BY id DESC LIMIT 1',
      recId,
    )[0]!;
    expect(row).toEqual({ action: 1, name: null });

    // same text again: no-op, no extra Log row, no journal op
    expect(setText(w, { guid, fieldId: 64, text: 'Новая', actor: 'owner' })).toBeNull();
    expect(logCount()).toBe(logBefore + 1);

    undo(w, op.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  const deOf = (path: string, recId: number) =>
    query<{ de: string | null }>(path, 'SELECT de FROM Recs WHERE rec_table = 13 AND rec_id = ?', recId)[0]!.de;
  const LATER_DE = '2099-01-02 03:04:05';

  /** set-text f64, then a later op on the same person that edits another field and sets a different de. */
  async function softScenario() {
    const s = await setup();
    const first = setText(s.w, { guid: s.guid, fieldId: 64, text: 'Новая', actor: 'owner' })!;
    const later = runOperation(s.w, { actor: 'owner', kind: 'test', summary: 'later edit' }, (db) => {
      db.prepare('INSERT INTO ValuesStr (f_id, rec_table, rec_id, lang, vstr) VALUES (?, 13, ?, NULL, ?)').run(
        UNUSED_FIELD,
        s.recId,
        'Later',
      );
      db.prepare('UPDATE Recs SET de = ? WHERE rec_table = 13 AND rec_id = ?').run(LATER_DE, s.recId);
    }).op!;
    return { ...s, first, later };
  }
  const laterValue = (path: string, recId: number) =>
    query<{ vstr: string }>(path, 'SELECT vstr FROM ValuesStr WHERE rec_table = 13 AND rec_id = ? AND f_id = ?', recId, UNUSED_FIELD);

  it('a later edit of the same object (newer Recs.de) does not block undo, and keeps its de', async () => {
    const { w, valueId, recId, first } = await softScenario();
    const surnameBefore = text(w.project.baseFile, valueId);
    undo(w, first.id, 'owner');
    expect(text(w.workFile, valueId)).toBe(surnameBefore);
    expect(laterValue(w.workFile, recId)).toEqual([{ vstr: 'Later' }]);
    expect(deOf(w.workFile, recId)).toBe(LATER_DE);
  });

  it('journals what undo actually changed, so redo restores the pre-undo state', async () => {
    const { w, recId, first } = await softScenario();
    const preUndo = dumpDatabase(w.workFile);
    const u = undo(w, first.id, 'owner');
    const j = new DatabaseSync(w.journalFile, { readOnly: true });
    const bytes = (j.prepare('SELECT changeset FROM ops WHERE id = ?').get(u.id) as { changeset: Uint8Array }).changeset;
    j.close();
    // de kept the later value, so the stored changeset has no Recs update
    const recs = parseChangeset(bytes).tables.find((t) => t.name === 'Recs');
    expect(recs?.changes.filter((c) => c.op === 'update') ?? []).toEqual([]);
    redo(w, u.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(preUndo);
    expect(deOf(w.workFile, recId)).toBe(LATER_DE);
  });

  it('stores structured params without user text', async () => {
    const { w, guid } = await setup();
    const op = setText(w, { guid, fieldId: 64, text: 'Секрет', actor: 'owner' })!;
    expect(op.params).toEqual({ guid, fieldId: 64 });
    expect(JSON.stringify(op)).not.toContain('Секрет');
    const fav = setFavorite(w, { guid, favorite: true, actor: 'owner' })!;
    expect(fav.params).toEqual({ guid, favorite: true });
  });

  it('touchEdited writes Log rows only for tables Genery logs', async () => {
    expect([...LOGGED_TABLES].sort((a, b) => a - b)).toEqual([4, 7, 8, 9, 10, 13, 14, 16, 18]);
    const path = join(await makeTempDir(), 'w.atdb');
    await copyFile(sampleTree(), path);
    await chmod(path, 0o644);
    const db = new DatabaseSync(path);
    try {
      const pick = (t: number) => (db.prepare('SELECT rec_id FROM Recs WHERE rec_table = ? LIMIT 1').get(t) as { rec_id: number }).rec_id;
      const logs = () => (db.prepare('SELECT count(*) n FROM Log').get() as { n: number }).n;
      const de = (t: number, id: number) =>
        (db.prepare('SELECT de FROM Recs WHERE rec_table = ? AND rec_id = ?').get(t, id) as { de: string | null }).de;
      const n0 = logs();
      const detail = pick(5); // EventDetails: not logged
      touchEdited(db, 5, detail);
      expect(logs()).toBe(n0);
      expect(de(5, detail)).toMatch(/^\d{4}-/);
      const person = pick(13);
      touchEdited(db, 13, person);
      expect(logs()).toBe(n0 + 1);
    } finally {
      db.close();
    }
  });
});
