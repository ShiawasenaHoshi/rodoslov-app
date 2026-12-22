import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { parseChangeset } from '../../../src/core/journal/changeset.ts';
import { openAtdb } from '../../../src/core/atdb/open.ts';
import { sha256File } from '../../../src/core/hash.ts';
import { createProjectFromAtdb } from '../../../src/core/project/project.ts';
import {
  WORK_FILE,
  createWorkspace,
  history,
  openWorkspace,
  redo,
  runOperation,
  undo,
} from '../../../src/core/workspace/workspace.ts';
import { WorkspaceError } from '../../../src/core/workspace/errors.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

const PUSHKIN_SHA = 'c39736c6bcea7119152659c1d39846b7ec3c0a50a8ee82db5ac71829a890bb4a';
const owner = { actor: 'owner' as const, kind: 'test', summary: 'test op' };

async function ws() {
  return createWorkspace(sampleTree(), join(await makeTempDir(), 'p.rodoslov'));
}

describe('workspace', () => {
  it('starts with a working copy identical to the base and an empty journal', async () => {
    const w = await ws();
    expect(await sha256File(w.workFile)).toBe(PUSHKIN_SHA);
    expect(history(w)).toEqual([]);
  });

  it('records an operation and undoes it exactly, also after reopening', async () => {
    const w = await ws();
    const before = dumpDatabase(w.workFile);
    const { op } = runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'X' WHERE id = 1"));
    expect(op).not.toBeNull();
    const reopened = await openWorkspace(w.project.dir);
    expect(history(reopened).map((o) => o.id)).toEqual([op!.id]);
    const u = undo(reopened, op!.id, 'owner');
    expect(u.kind).toBe('undo');
    expect(u.undoes).toBe(op!.id);
    expect(dumpDatabase(reopened.workFile)).toBe(before);
    expect(history(reopened).find((o) => o.id === op!.id)!.undoneBy).toBe(u.id);
  });

  it('redo re-applies the original change', async () => {
    const w = await ws();
    const { op } = runOperation(w, owner, (db) => db.exec('INSERT INTO Persons (sex) VALUES (2)'));
    const after = dumpDatabase(w.workFile);
    const u = undo(w, op!.id, 'owner');
    const r = redo(w, u.id, 'owner');
    expect(r.kind).toBe('redo');
    expect(dumpDatabase(w.workFile)).toBe(after);
  });

  it('does not journal a no-op and rolls back a failing operation', async () => {
    const w = await ws();
    expect(runOperation(w, owner, (db) => db.exec('UPDATE Persons SET sex = sex WHERE id = -1')).op).toBeNull();
    const before = dumpDatabase(w.workFile);
    expect(() =>
      runOperation(w, owner, (db) => {
        db.exec("UPDATE ValuesStr SET vstr = 'Y' WHERE id = 1");
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(dumpDatabase(w.workFile)).toBe(before);
    expect(history(w)).toEqual([]);
  });

  it('refuses to undo an op that a later op depends on, and refuses double undo', async () => {
    const w = await ws();
    const a = runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'A' WHERE id = 1")).op!;
    runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'B' WHERE id = 1"));
    expect(() => undo(w, a.id, 'owner')).toThrow(WorkspaceError);
    const c = runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'C' WHERE id = 2")).op!;
    undo(w, c.id, 'owner');
    expect(() => undo(w, c.id, 'owner')).toThrow(/superseded/);
  });

  it('upgrades a project without a working copy by creating the working copy', async () => {
    const dir = join(await makeTempDir(), 'old.rodoslov');
    await createProjectFromAtdb(sampleTree(), dir);
    expect(existsSync(join(dir, WORK_FILE))).toBe(false);
    const w = await openWorkspace(dir);
    expect(await sha256File(w.workFile)).toBe(PUSHKIN_SHA);
  });

  it('fails clearly when the working copy is missing but the journal has ops', async () => {
    const w = await ws();
    runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'Z' WHERE id = 1"));
    await rm(w.workFile);
    await expect(openWorkspace(w.project.dir)).rejects.toThrow(WorkspaceError);
  });

  const rec = (w: Awaited<ReturnType<typeof ws>>, id: number) => history(w).find((o) => o.id === id)!;
  const edit = (w: Awaited<ReturnType<typeof ws>>, v: string) =>
    runOperation(w, owner, (db) => db.exec(`UPDATE ValuesStr SET vstr = '${v}' WHERE id = 1`)).op!;

  it('stores only work-copy tables in the changeset, never journal tables', async () => {
    const w = await ws();
    edit(w, 'Q');
    const j = new DatabaseSync(w.journalFile);
    const row = j.prepare('SELECT changeset FROM ops').get() as { changeset: Uint8Array };
    j.close();
    const cs = parseChangeset(row.changeset);
    expect(JSON.stringify(cs, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain('"ops"');
  });

  it('is atomic: a failing journal insert leaves the working copy untouched', async () => {
    const w = await ws();
    const j = new DatabaseSync(w.journalFile);
    j.exec('DROP TABLE ops');
    j.exec(`CREATE TABLE ops (id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind <> 'boom'), summary TEXT NOT NULL, changeset BLOB NOT NULL,
      undoes INTEGER, undone_by INTEGER, params TEXT)`);
    j.close();
    const before = dumpDatabase(w.workFile);
    expect(() =>
      runOperation(w, { ...owner, kind: 'boom' }, (db) => db.exec("UPDATE ValuesStr SET vstr = 'B' WHERE id = 1")),
    ).toThrow();
    expect(dumpDatabase(w.workFile)).toBe(before);
    expect(history(w)).toEqual([]);
  });

  it('rejects async and transaction-ending operations', async () => {
    const w = await ws();
    const before = dumpDatabase(w.workFile);
    expect(() => runOperation(w, owner, () => Promise.resolve(1))).toThrow(/synchronous/);
    expect(() => runOperation(w, owner, (db) => db.exec('COMMIT'))).toThrow(/must not end/);
    expect(dumpDatabase(w.workFile)).toBe(before);
    expect(history(w)).toEqual([]);
  });

  const marks = (w: Awaited<ReturnType<typeof ws>>) => history(w).map((o) => o.undoneBy);

  it('tracks effect chains: only the last op of a chain is live', async () => {
    const w = await ws();
    const before = dumpDatabase(w.workFile);
    const o = edit(w, 'O');
    const afterO = dumpDatabase(w.workFile);
    expect(marks(w)).toEqual([null]);
    const u = undo(w, o.id, 'owner');
    expect(marks(w)).toEqual([u.id, null]);
    const r = redo(w, u.id, 'owner');
    expect(r.summary).toBe(`redo #${o.id}: test op`);
    expect(marks(w)).toEqual([u.id, r.id, null]);
    expect(dumpDatabase(w.workFile)).toBe(afterO);
    // the error names the chain's live (last) op, not the next one
    expect(() => undo(w, o.id, 'owner')).toThrow(`operation ${o.id} is superseded by #${r.id}; act on #${r.id} instead`);
    expect(() => redo(w, u.id, 'owner')).toThrow(`operation ${u.id} is superseded by #${r.id}; act on #${r.id} instead`);
    expect(() => redo(w, o.id, 'owner')).toThrow(/not an undo/);
    expect(() => redo(w, r.id, 'owner')).toThrow(/not an undo/);
    const u2 = undo(w, r.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(before);
    expect(marks(w)).toEqual([u.id, r.id, u2.id, null]);
    // undo of an undo restores the effect
    const u3 = undo(w, u2.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(afterO);
    expect(marks(w)).toEqual([u.id, r.id, u2.id, u3.id, null]);
  });

  it('undo of an undo in a fresh chain, and repeated undo/redo cycles', async () => {
    const w = await ws();
    const o = edit(w, 'O');
    const afterO = dumpDatabase(w.workFile);
    const u = undo(w, o.id, 'owner');
    const u1 = undo(w, u.id, 'owner');
    expect(dumpDatabase(w.workFile)).toBe(afterO);
    expect(marks(w)).toEqual([u.id, u1.id, null]);

    const w2 = await ws();
    const before2 = dumpDatabase(w2.workFile);
    let live = edit(w2, 'O').id;
    const after2 = dumpDatabase(w2.workFile);
    for (let i = 0; i < 3; i++) {
      const un = undo(w2, live, 'owner');
      expect(dumpDatabase(w2.workFile)).toBe(before2);
      live = redo(w2, un.id, 'owner').id;
      expect(dumpDatabase(w2.workFile)).toBe(after2);
    }
    expect(marks(w2)).toEqual([2, 3, 4, 5, 6, 7, null]);
  });

  it('reports an fn that commits by itself', async () => {
    const w = await ws();
    expect(() =>
      runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'C' WHERE id = 1; COMMIT")),
    ).toThrow(WorkspaceError);
  });

  it('refuses a missing or empty journal when the working copy has changes', async () => {
    const w = await ws();
    edit(w, 'J');
    await rm(w.journalFile);
    await expect(openWorkspace(w.project.dir)).rejects.toThrow(
      'journal is missing but the working copy has changes; restore journal.sqlite from backup',
    );
    await writeFile(w.journalFile, '');
    await expect(openWorkspace(w.project.dir)).rejects.toThrow(/journal is missing/);
  });

  it('creates journals at schema version 1 with params', async () => {
    const w = await ws();
    const { op } = runOperation(w, { ...owner, params: { a: 1 } }, (db) => db.exec("UPDATE ValuesStr SET vstr = 'P' WHERE id = 1"));
    expect(op!.params).toEqual({ a: 1 });
    expect(edit(w, 'Q').params).toBeNull();
    const j = new DatabaseSync(w.journalFile);
    expect((j.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1);
    j.close();
  });

  it('upgrades a version 0 journal (no params column)', async () => {
    const w = await ws();
    await rm(w.journalFile);
    const j = new DatabaseSync(w.journalFile);
    j.exec(`CREATE TABLE ops (id INTEGER PRIMARY KEY, at TEXT NOT NULL,
      actor TEXT NOT NULL CHECK (actor IN ('owner', 'agent')), kind TEXT NOT NULL, summary TEXT NOT NULL,
      changeset BLOB NOT NULL, undoes INTEGER REFERENCES ops(id), undone_by INTEGER REFERENCES ops(id))`);
    j.close();
    const reopened = await openWorkspace(w.project.dir);
    expect(history(reopened)).toEqual([]);
    const op = edit(reopened, 'V');
    expect(op.params).toBeNull();
    const k = new DatabaseSync(w.journalFile);
    expect((k.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(1);
    expect((k.prepare('PRAGMA table_info(ops)').all() as { name: string }[]).map((c) => c.name)).toContain('params');
    k.close();
  });

  it('recovers a hot journal left by a crashed writer before reading', async () => {
    const w = await ws();
    const before = dumpDatabase(w.workFile);
    // A child process writes enough to spill pages to the file, then dies mid-transaction.
    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('PRAGMA cache_size = 1');
      db.exec('BEGIN IMMEDIATE');
      db.exec("UPDATE ValuesStr SET vstr = vstr || 'crash'");
      process.exit(0);`;
    const res = spawnSync(process.execPath, ['-e', script, w.workFile]);
    expect(res.status).toBe(0);
    expect(existsSync(`${w.workFile}-journal`)).toBe(true);
    const reopened = await openWorkspace(w.project.dir);
    expect(existsSync(`${w.workFile}-journal`)).toBe(false);
    openAtdb(reopened.workFile).close();
    expect(dumpDatabase(reopened.workFile)).toBe(before);
  });
});
