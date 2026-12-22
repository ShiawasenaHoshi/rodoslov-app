import { copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, it } from 'vitest';
import { eventHasYear, pOrdFor, positionStillValid } from '../../../src/core/workspace/event-order.ts';
import { sampleTree, makeTempDir, privateTree } from '../../helpers/fixtures.ts';

const PRIVATE = privateTree();

interface Row {
  id: number;
  p_id: number;
  e_id: number;
  er_id: number;
  e_ord: number | null;
  p_ord: number | null;
}

const tempDirs: string[] = [];
afterAll(async () => {
  // copies of real family data: remove after the run
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

async function scratchCopy(src: string): Promise<DatabaseSync> {
  const dir = await makeTempDir();
  tempDirs.push(dir);
  const path = join(dir, 'copy.atdb');
  await copyFile(src, path);
  return new DatabaseSync(path);
}

/**
 * Every event's participants are removed and added again in insertion (id) order with our
 * p_ord rule; the result must equal what Genery stored. Counts only in messages.
 */
async function pOrdReplay(src: string): Promise<{ events: number; mismatched: number }> {
  const db = await scratchCopy(src);
  try {
    const all = db.prepare('SELECT id, p_id, e_id, er_id, e_ord, p_ord FROM EventDetails ORDER BY id').all() as unknown as Row[];
    const byEvent = new Map<number, Row[]>();
    for (const r of all) byEvent.set(r.e_id, [...(byEvent.get(r.e_id) ?? []), r]);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    let mismatched = 0;
    for (const [eId, rows] of byEvent) {
      db.prepare('DELETE FROM EventDetails WHERE e_id = ?').run(eId);
      for (const r of rows) {
        const p = pOrdFor(db, eId, r.er_id);
        db.prepare('INSERT INTO EventDetails (id, p_id, e_id, er_id, e_ord, p_ord) VALUES (?, ?, ?, ?, ?, ?)').run(
          r.id, r.p_id, r.e_id, r.er_id, r.e_ord, p,
        );
      }
      const got = db.prepare('SELECT id, p_ord FROM EventDetails WHERE e_id = ? ORDER BY id').all(eId) as { id: number; p_ord: number }[];
      if (got.some((g, i) => g.p_ord !== rows[i]!.p_ord)) mismatched++;
    }
    db.exec('ROLLBACK');
    return { events: byEvent.size, mismatched };
  } finally {
    db.close();
  }
}

/**
 * Genery re-places an event after every date change until it sits correctly against its dated
 * neighbours, and inserts by the same comparison; so in its files every dated
 * participation must pass that check. Undated events are free (the rule leaves them anywhere).
 */
function eOrdViolations(src: string): { dated: number; violations: number } {
  const db = new DatabaseSync(src, { readOnly: true });
  try {
    const rows = db.prepare('SELECT p_id, e_id FROM EventDetails').all() as { p_id: number; e_id: number }[];
    let dated = 0;
    let violations = 0;
    for (const r of rows) {
      if (!eventHasYear(db, r.e_id)) continue;
      dated++;
      if (!positionStillValid(db, r.e_id, r.p_id)) violations++;
    }
    return { dated, violations };
  } finally {
    db.close();
  }
}

describe('Genery ordering rules against Genery-written files', () => {
  it('Pushkin: rebuilding every event in id order reproduces every stored p_ord', async () => {
    expect(await pOrdReplay(sampleTree())).toEqual({ events: 135, mismatched: 0 });
  });

  it('Pushkin: every dated participation sits where the e_ord rule keeps it', () => {
    expect(eOrdViolations(sampleTree())).toEqual({ dated: 197, violations: 0 });
  });

  it.skipIf(!PRIVATE)('private tree: p_ord replay', async () => {
    expect(await pOrdReplay(PRIVATE as string)).toMatchObject({ mismatched: 0 });
  });

  it.skipIf(!PRIVATE)('private tree: e_ord rule', () => {
    expect(eOrdViolations(PRIVATE as string)).toMatchObject({ violations: 0 });
  });
});
