import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseGDate } from '../../../src/core/atdb/dates.ts';
import { createWorkspace, runOperation, undo } from '../../../src/core/workspace/workspace.ts';
import { deleteObject, editObject, guidOf, insertObject, refOf, setDate, setLink, setStr } from '../../../src/core/workspace/genery-write.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

async function setup() {
  return createWorkspace(sampleTree(), join(await makeTempDir(), 'p.rodoslov'));
}
type W = Awaited<ReturnType<typeof setup>>;

function rows<T>(w: W, sql: string, ...p: (string | number)[]): T[] {
  const db = new DatabaseSync(w.workFile, { readOnly: true });
  try {
    return db.prepare(sql).all(...p) as T[];
  } finally {
    db.close();
  }
}
const op = (w: W, fn: Parameters<typeof runOperation>[2]) => runOperation(w, { actor: 'owner', kind: 'test', summary: 't', params: {} }, fn).op!;

describe('genery write helpers', () => {
  it('insertObject: Recs row from trigger, one Log row with NULL action; undoable', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    let made!: { recTable: number; recId: number; guid: string };
    const o = op(w, (db) => {
      made = insertObject(db, 'Persons', { sex: 1 });
    });
    expect(made.recTable).toBe(13);
    expect(made.guid).toMatch(/^[0-9a-f]{32}$/);
    const recs = rows<{ guid: Uint8Array; di: string | null; de: string | null }>(w, 'SELECT guid, di, de FROM Recs WHERE rec_table = 13 AND rec_id = ?', made.recId);
    expect(recs[0]!.guid.length).toBe(16);
    expect(recs[0]!.di).not.toBeNull();
    expect(recs[0]!.de).toBeNull();
    const logs = rows<{ action: number | null; name: string | null }>(w, 'SELECT action, name FROM Log WHERE rec_table = 13 AND rec_id = ?', made.recId);
    expect(logs).toEqual([{ action: null, name: null }]);
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('insertObject rejects unknown tables and bad column names', async () => {
    const w = await setup();
    expect(() => op(w, (db) => void insertObject(db, 'Recs', {}))).toThrow();
    expect(() => op(w, (db) => void insertObject(db, 'Persons', { 'sex) --': 1 }))).toThrow();
  });

  it('editObject sets de and Log action 1; undoable', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    const id = rows<{ rec_id: number }>(w, 'SELECT rec_id FROM Recs WHERE rec_table = 13 LIMIT 1')[0]!.rec_id;
    const n0 = rows(w, 'SELECT 1 FROM Log WHERE rec_table = 13 AND rec_id = ? AND action = 1', id).length;
    const o = op(w, (db) => editObject(db, 13, id));
    expect(rows<{ de: string | null }>(w, 'SELECT de FROM Recs WHERE rec_table = 13 AND rec_id = ?', id)[0]!.de).not.toBeNull();
    expect(rows(w, 'SELECT 1 FROM Log WHERE rec_table = 13 AND rec_id = ? AND action = 1', id)).toHaveLength(n0 + 1);
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('deleteObject logs action 2 with the name and cascades; undoable', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    const id = rows<{ rec_id: number }>(w, 'SELECT DISTINCT rec_id FROM EventDetails d JOIN Persons p ON p.id = d.p_id JOIN ValuesStr v ON v.rec_table = 13 AND v.rec_id = p.id LIMIT 1')[0]?.rec_id;
    expect(id).toBeDefined();
    const o = op(w, (db) => deleteObject(db, 'Persons', 13, id!, 'Test Name'));
    expect(rows(w, 'SELECT 1 FROM Persons WHERE id = ?', id!)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM Recs WHERE rec_table = 13 AND rec_id = ?', id!)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM ValuesStr WHERE rec_table = 13 AND rec_id = ?', id!)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM EventDetails WHERE p_id = ?', id!)).toHaveLength(0);
    expect(rows<{ name: string }>(w, 'SELECT name FROM Log WHERE rec_table = 13 AND rec_id = ? AND action = 2', id!)).toEqual([{ name: 'Test Name' }]);
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('deleteObject checks table/rec_table consistency', async () => {
    const w = await setup();
    expect(() => op(w, (db) => deleteObject(db, 'Persons', 7, 1, 'x'))).toThrow();
  });

  it('setStr upserts, reports changes, deletes; undoable', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    const o = op(w, (db) => {
      const p = insertObject(db, 'Persons', {});
      expect(setStr(db, p, 64, 'Alpha')).toBe(true);
      expect(setStr(db, p, 64, 'Alpha')).toBe(false);
      expect(setStr(db, p, 64, 'Beta')).toBe(true);
      expect(setStr(db, p, 65, null)).toBe(false);
    });
    expect(rows(w, "SELECT 1 FROM ValuesStr WHERE vstr = 'Beta' AND lang IS NULL")).toHaveLength(1);
    const o2 = op(w, (db) => {
      const r = rows<{ rec_id: number }>(w, "SELECT rec_id FROM ValuesStr WHERE vstr = 'Beta'")[0]!;
      expect(setStr(db, { recTable: 13, recId: r.rec_id }, 64, null)).toBe(true);
    });
    undo(w, o2.id, 'owner');
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('setDate stores NULL calendar for Gregorian, explicit type 0, validates, is idempotent', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    let ev!: { recTable: number; recId: number };
    const o = op(w, (db) => {
      ev = insertObject(db, 'Events', { et_id: 1 });
      expect(setDate(db, ev, 29, parseGDate('1799-06-06'))).toBe(true);
      expect(setDate(db, ev, 29, parseGDate('1799-06-06'))).toBe(false);
      expect(() => setDate(db, ev, 29, { ...parseGDate('1799-06-06'), first: { d: 31, m: 2, y: 1799 } })).toThrow(RangeError);
    });
    const r = rows<{ calendar: number | null; type: number; y: number }>(w, 'SELECT calendar, type, y FROM ValuesDates WHERE rec_table = 7 AND rec_id = ?', ev.recId);
    expect(r).toEqual([{ calendar: null, type: 0, y: 1799 }]);
    const o2 = op(w, (db) => {
      expect(setDate(db, ev, 29, parseGDate('1800'))).toBe(true);
      expect(setDate(db, ev, 29, null)).toBe(true);
    });
    expect(rows(w, 'SELECT 1 FROM ValuesDates WHERE rec_table = 7 AND rec_id = ?', ev.recId)).toHaveLength(0);
    undo(w, o2.id, 'owner');
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });

  it('setLink and guid helpers', async () => {
    const w = await setup();
    const before = dumpDatabase(w.workFile);
    const place = rows<{ id: number }>(w, 'SELECT id FROM Places LIMIT 1')[0]!.id;
    const o = op(w, (db) => {
      const ev = insertObject(db, 'Events', { et_id: 1 });
      const target = { recTable: 14, recId: place };
      expect(setLink(db, ev, 28, target)).toBe(true);
      expect(setLink(db, ev, 28, target)).toBe(false);
      expect(refOf(db, guidOf(db, ev))).toEqual({ recTable: 7, recId: ev.recId });
      expect(setLink(db, ev, 28, null)).toBe(true);
      expect(setLink(db, ev, 28, target)).toBe(true);
    });
    expect(rows(w, 'SELECT 1 FROM ValuesLinks WHERE f_id = 28 AND vlink_table = 14 AND vlink_id = ?', place).length).toBeGreaterThan(0);
    undo(w, o.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
  });
});
