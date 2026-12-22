import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readVarint, writeVarint } from '../../../src/core/journal/varint.ts';
import {
  invertChangeset,
  isEmptyChangeset,
  parseChangeset,
  serializeChangeset,
} from '../../../src/core/journal/changeset.ts';

function capture(db: DatabaseSync, sql: string): Uint8Array {
  const s = db.createSession();
  db.exec(sql);
  const cs = s.changeset();
  s.close();
  return cs;
}

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, a TEXT, b REAL, c BLOB, d INTEGER);
           INSERT INTO t VALUES (1, 'x', 1.5, x'00ff', 7), (2, NULL, -2.25, NULL, -9000000000);`);
  return db;
}

describe('varint', () => {
  it('round-trips boundary values', () => {
    for (const v of [0, 1, 127, 128, 240, 2287, 16383, 16384, 2 ** 31, Number.MAX_SAFE_INTEGER]) {
      const bytes = writeVarint(v);
      expect(readVarint(bytes, 0)).toEqual({ value: v, next: bytes.length });
    }
  });
});

describe('changeset codec', () => {
  it('parses an UPDATE exactly as SQLite encodes it', () => {
    const db = freshDb();
    const cs = parseChangeset(capture(db, "UPDATE t SET a = 'y' WHERE id = 1"));
    expect(cs.tables).toHaveLength(1);
    const t = cs.tables[0]!;
    expect(t.name).toBe('t');
    expect(t.pk).toEqual([1, 0, 0, 0, 0]);
    expect(t.changes).toHaveLength(1);
    const ch = t.changes[0]!;
    expect(ch.op).toBe('update');
    expect(ch.indirect).toBe(false);
    expect(ch.old![0]).toEqual({ t: 'int', v: 1n });
    expect(ch.old![1]).toEqual({ t: 'text', v: 'x' });
    expect(ch.old![2]).toEqual({ t: 'undef' });
    expect(ch.new![0]).toEqual({ t: 'undef' });
    expect(ch.new![1]).toEqual({ t: 'text', v: 'y' });
  });

  it('serializes back to the identical bytes', () => {
    const db = freshDb();
    for (const sql of [
      "INSERT INTO t VALUES (3, 'z', 0.0, x'', 0)",
      'DELETE FROM t WHERE id = 2',
      "UPDATE t SET b = 3.75, c = NULL, d = d + 1 WHERE id = 1",
    ]) {
      const bytes = capture(db, sql);
      expect(serializeChangeset(parseChangeset(bytes))).toEqual(bytes);
    }
  });

  it('invert(insert) is a delete with the same record, and vice versa', () => {
    const db = freshDb();
    const ins = parseChangeset(capture(db, "INSERT INTO t VALUES (3, 'z', 0.0, NULL, 1)"));
    const inv = invertChangeset(ins);
    expect(inv.tables[0]!.changes[0]!.op).toBe('delete');
    expect(inv.tables[0]!.changes[0]!.old).toEqual(ins.tables[0]!.changes[0]!.new);
    expect(invertChangeset(inv)).toEqual(ins);
  });

  it('invert(update) swaps changed values and keeps the PK in old', () => {
    const db = freshDb();
    const up = parseChangeset(capture(db, "UPDATE t SET a = 'y' WHERE id = 1"));
    const ch = invertChangeset(up).tables[0]!.changes[0]!;
    expect(ch.op).toBe('update');
    expect(ch.old![0]).toEqual({ t: 'int', v: 1n });
    expect(ch.old![1]).toEqual({ t: 'text', v: 'y' });
    expect(ch.new![0]).toEqual({ t: 'undef' });
    expect(ch.new![1]).toEqual({ t: 'text', v: 'x' });
  });

  it('node applyChangeset(invert(cs)) restores the table (pure SQLite, no triggers)', () => {
    const db = freshDb();
    const before = db.prepare('SELECT * FROM t ORDER BY id').all();
    const bytes = capture(db, "UPDATE t SET a = 'q', d = 1 WHERE id = 2; DELETE FROM t WHERE id = 1; INSERT INTO t VALUES (5, 'n', 9.0, NULL, NULL)");
    expect(db.applyChangeset(serializeChangeset(invertChangeset(parseChangeset(bytes))))).toBe(true);
    expect(db.prepare('SELECT * FROM t ORDER BY id').all()).toEqual(before);
  });

  it('detects an empty changeset', () => {
    const db = freshDb();
    expect(isEmptyChangeset(parseChangeset(capture(db, 'UPDATE t SET a = a WHERE id = 999')))).toBe(true);
  });

  it('round-trips very large blobs and text byte-exactly', () => {
    const db = freshDb();
    db.exec('CREATE TABLE big (id INTEGER PRIMARY KEY, b BLOB, s TEXT)');
    const blob = new Uint8Array(2_000_000).map((_, i) => i % 251);
    db.prepare('INSERT INTO big VALUES (1, ?, ?)').run(blob, 'ж'.repeat(100_000));
    const s = db.createSession();
    db.prepare('UPDATE big SET b = ?, s = ? WHERE id = 1').run(new Uint8Array(300_000).fill(7), 'q'.repeat(70_000));
    const bytes = s.changeset();
    s.close();
    expect(serializeChangeset(parseChangeset(bytes))).toEqual(bytes);
  });

  it('keeps composite PK ordinals and inverts to identity', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE c(a, b, v, PRIMARY KEY(b, a)); INSERT INTO c VALUES (1, 2, 3), (4, 5, 6)');
    for (const sql of [
      'INSERT INTO c VALUES (7, 8, 9)',
      'UPDATE c SET v = 100 WHERE a = 1 AND b = 2',
      'DELETE FROM c WHERE a = 4 AND b = 5',
    ]) {
      const bytes = capture(db, sql);
      const cs = parseChangeset(bytes);
      expect(cs.tables[0]!.pk).toEqual([2, 1, 0]);
      expect(serializeChangeset(cs)).toEqual(bytes);
      expect(invertChangeset(invertChangeset(cs))).toEqual(cs);
    }
  });

  it('rejects malformed input with descriptive errors', () => {
    const db = freshDb();
    const good = capture(db, "UPDATE t SET a = 'y' WHERE id = 1");
    expect(() => parseChangeset(Uint8Array.of(0x54, 0x85))).toThrow(/truncated varint/);
    expect(() => parseChangeset(good.slice(0, 4))).toThrow(/truncated changeset/);
    expect(() => parseChangeset(good.slice(0, 8))).toThrow(/truncated changeset/);
    expect(() => parseChangeset(good.slice(0, good.length - 1))).toThrow(/truncated changeset/);
    expect(() => parseChangeset(Uint8Array.of(0x54, 0x01, 0x01, 0x74, 0x00, 0x7f, 0x00))).toThrow(/bad change record/);
    const s = db.createSession();
    db.exec("UPDATE t SET a = 'p' WHERE id = 1");
    const patch = s.patchset();
    s.close();
    expect(() => parseChangeset(patch)).toThrow(/patchsets are not supported/);
  });
});
