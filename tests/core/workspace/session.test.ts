import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { lockPathFor, ourLockId } from '../../../src/core/atdb/genery-lock.ts';
import { sha256File } from '../../../src/core/hash.ts';
import { setText } from '../../../src/core/workspace/ops.ts';
import { closeFile, openFile, saveFile, sidecarFor, workspaceForFile } from '../../../src/core/workspace/session.ts';
import { undo } from '../../../src/core/workspace/workspace.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

const COMMENT = 64; // person surname, a text field

async function copyOfPushkin(): Promise<string> {
  const path = join(await makeTempDir(), 'Pushkin.atdb');
  await copyFile(sampleTree(), path);
  return path;
}

function personGuid(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare('SELECT lower(hex(guid)) AS g FROM Recs WHERE rec_table = 13 ORDER BY rec_id LIMIT 1').get() as { g: string }).g;
  } finally {
    db.close();
  }
}

function text(path: string, guid: string, field: number): string | null {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const r = db
      .prepare('SELECT vstr FROM ValuesStr v JOIN Recs r ON r.rec_table = v.rec_table AND r.rec_id = v.rec_id WHERE r.guid = ? AND v.f_id = ?')
      .get(Buffer.from(guid, 'hex'), field) as { vstr: string } | undefined;
    return r?.vstr ?? null;
  } finally {
    db.close();
  }
}

function checks(path: string): { integrity: string; fk: number } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      integrity: (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
      fk: db.prepare('PRAGMA foreign_key_check').all().length,
    };
  } finally {
    db.close();
  }
}

const FOREIGN_LOCK = 'CD99FBAB5562C343DCAA54A6E6A5C227/someone';

describe('open – edit – save the same .atdb', () => {
  it('saves the edit to the same path, keeps the original as .bak, passes integrity and fk checks', async () => {
    const file = await copyOfPushkin();
    const original = await sha256File(file);
    const fkBefore = checks(file).fk;
    const { ws, result } = await openFile(file);
    expect(result).toMatchObject({ file, sidecar: sidecarFor(file), resumed: false, unsaved: false, journalOps: 0 });
    // the lock has Genery's format: 32 hex, "/", user name
    expect(await readFile(lockPathFor(file), 'utf8')).toBe(ourLockId());
    expect(ourLockId()).toMatch(/^[0-9A-F]{32}\/.+$/);
    const guid = personGuid(file);
    setText(ws, { guid, fieldId: COMMENT, text: 'first', actor: 'owner' });
    const saved = await saveFile(file);
    expect(saved).toMatchObject({ file, bak: `${file}.bak`, unchanged: false });
    expect(text(file, guid, COMMENT)).toBe('first');
    expect(checks(file)).toEqual({ integrity: 'ok', fk: fkBefore });
    expect(await sha256File(`${file}.bak`)).toBe(original);
    // a second save in the same session leaves .bak alone
    setText(await workspaceForFile(file), { guid, fieldId: COMMENT, text: 'second', actor: 'owner' });
    expect((await saveFile(file)).bak).toBeNull();
    expect(await sha256File(`${file}.bak`)).toBe(original);
    expect(text(file, guid, COMMENT)).toBe('second');
    expect(await saveFile(file)).toMatchObject({ unchanged: true, bak: null });
    expect(await closeFile(file)).toEqual({ file, unsaved: false });
    expect(existsSync(lockPathFor(file))).toBe(false);
  });

  it('refuses to open or save while someone else holds the Genery lock; --force overrides', async () => {
    const file = await copyOfPushkin();
    await writeFile(lockPathFor(file), FOREIGN_LOCK);
    await expect(openFile(file)).rejects.toThrow(/being edited by user "someone"/);
    const { ws } = await openFile(file, { force: true });
    expect(await readFile(lockPathFor(file), 'utf8')).toBe(ourLockId());
    setText(ws, { guid: personGuid(file), fieldId: COMMENT, text: 'x', actor: 'owner' });
    await writeFile(lockPathFor(file), FOREIGN_LOCK);
    const before = await sha256File(file);
    await expect(saveFile(file)).rejects.toThrow(/being edited by user "someone"/);
    expect(await sha256File(file)).toBe(before);
    await saveFile(file, { force: true });
    expect(await sha256File(file)).not.toBe(before);
    // close leaves a lock that is not ours in place
    await closeFile(file);
    expect(await readFile(lockPathFor(file), 'utf8')).toBe(FOREIGN_LOCK);
  });

  it('refuses to save when the file changed on disk since open; --fresh starts over', async () => {
    const file = await copyOfPushkin();
    const { ws } = await openFile(file);
    const guid = personGuid(file);
    setText(ws, { guid, fieldId: COMMENT, text: 'ours', actor: 'owner' });
    // somebody else writes the file
    const other = new DatabaseSync(file);
    other.exec("UPDATE Global SET version = version WHERE id = 1; INSERT INTO Log (rec_table, rec_id, action) VALUES (0, 0, 4)");
    other.close();
    const theirs = await sha256File(file);
    await expect(saveFile(file)).rejects.toThrow(/changed on disk since it was opened/);
    expect(await sha256File(file)).toBe(theirs);
    await closeFile(file);
    await expect(openFile(file)).rejects.toThrow(/changed on disk/);
    const fresh = await openFile(file, { fresh: true });
    expect(fresh.result).toMatchObject({ resumed: false, unsaved: false, journalOps: 0 });
    await closeFile(file);
  });

  it('undo works after closing and reopening; saving the undo restores the original rows', async () => {
    const file = await copyOfPushkin();
    const originalRows = dumpDatabase(file);
    const { ws } = await openFile(file);
    const op = setText(ws, { guid: personGuid(file), fieldId: COMMENT, text: 'to be undone', actor: 'owner' })!;
    await saveFile(file);
    await closeFile(file);
    const again = await openFile(file);
    expect(again.result).toMatchObject({ resumed: true, unsaved: false, journalOps: 1 });
    undo(again.ws, op.id, 'owner');
    expect((await saveFile(file)).bak).toBe(`${file}.bak`);
    expect(dumpDatabase(file)).toBe(originalRows);
    await closeFile(file);
  });

  it('edit commands need an opened file', async () => {
    const file = await copyOfPushkin();
    await expect(workspaceForFile(file)).rejects.toThrow(/not open/);
    await expect(saveFile(file)).rejects.toThrow(/not open/);
  });
});
