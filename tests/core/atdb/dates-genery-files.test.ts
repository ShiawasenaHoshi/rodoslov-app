import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { normalizeForStorage, validateDate } from '../../../src/core/atdb/dates.ts';
import type { GDate } from '../../../src/core/atdb/dates.ts';
import { sampleTree, privateTree } from '../../helpers/fixtures.ts';

const PRIVATE = privateTree();
const PARTS = ['d', 'm', 'y', 'd2', 'm2', 'y2', 'calendar', 'calendar2', 'type'] as const;
const KEYS = ['sort', 'sort2', 'sort3', 'sort4'] as const;

/**
 * Every date Genery stored must be accepted by validateDate and written back unchanged by
 * normalizeForStorage. Results are counts only (the private file holds real dates).
 */
function check(path: string): { rows: number; rejected: number; partsChanged: number; keysChanged: number; keysChangedTypes: number[] } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT ${[...PARTS, ...KEYS].join(', ')} FROM ValuesDates`).all() as Record<string, number | null>[];
    let rejected = 0;
    let partsChanged = 0;
    let keysChanged = 0;
    const types = new Set<number>();
    for (const r of rows) {
      const date: GDate = {
        type: r.type ?? 0,
        first: { d: r.d!, m: r.m!, y: r.y! },
        second: { d: r.d2!, m: r.m2!, y: r.y2! },
        calendar: r.calendar ?? 0,
        calendar2: r.calendar2 ?? 0,
      };
      try {
        validateDate(date);
      } catch {
        rejected++;
        continue;
      }
      const { row } = normalizeForStorage(date);
      if (PARTS.some((c) => row[c] !== r[c])) partsChanged++;
      if (KEYS.some((c) => row[c] !== r[c])) {
        keysChanged++;
        types.add(r.type ?? 0);
      }
    }
    return { rows: rows.length, rejected, partsChanged, keysChanged, keysChangedTypes: [...types].sort((a, b) => a - b) };
  } finally {
    db.close();
  }
}

describe('dates Genery wrote', () => {
  it('Pushkin: all 123 accepted and stored back as they are (7 legacy type 8/10 sort keys differ)', () => {
    expect(check(sampleTree())).toEqual({ rows: 123, rejected: 0, partsChanged: 0, keysChanged: 7, keysChangedTypes: [8, 10] });
  });

  it.skipIf(!PRIVATE)('private tree: all accepted and stored back exactly', () => {
    expect(check(PRIVATE as string)).toMatchObject({ rejected: 0, partsChanged: 0, keysChanged: 0 });
  });
});
