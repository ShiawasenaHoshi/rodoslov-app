import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { expect } from 'vitest';
import type { GDate } from '../../../src/core/atdb/dates.ts';
import { createWorkspace, redo, undo } from '../../../src/core/workspace/workspace.ts';
import type { OpRecord, Workspace } from '../../../src/core/workspace/workspace.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

export async function setup(): Promise<Workspace> {
  return createWorkspace(sampleTree(), join(await makeTempDir(), 'p.rodoslov'));
}

export function rows<T>(w: Workspace, sql: string, ...p: SQLInputValue[]): T[] {
  const db = new DatabaseSync(w.workFile, { readOnly: true });
  try {
    return db.prepare(sql).all(...p) as T[];
  } finally {
    db.close();
  }
}

export function idOf(w: Workspace, guid: string): number {
  return rows<{ rec_id: number }>(w, 'SELECT rec_id FROM Recs WHERE guid = ?', Buffer.from(guid, 'hex'))[0]!.rec_id;
}

/** Runs an operation, then checks undo restores the previous dump and redo the forward one. */
export function roundTrip<T extends { op: OpRecord } | OpRecord | null>(w: Workspace, fn: () => T): T {
  const before = dumpDatabase(w.workFile);
  const res = fn();
  const after = dumpDatabase(w.workFile);
  const op = res && 'op' in res ? res.op : (res as OpRecord | null);
  expect(op).not.toBeNull();
  const u = undo(w, op!.id, 'owner');
  expect(dumpDatabase(w.workFile)).toBe(before);
  redo(w, u.id, 'owner');
  expect(dumpDatabase(w.workFile)).toBe(after);
  return res;
}

export const year = (y: number, calendar = 0): GDate => ({
  type: 0,
  first: { d: null, m: null, y },
  second: { d: null, m: null, y: null },
  calendar,
  calendar2: 0,
});
