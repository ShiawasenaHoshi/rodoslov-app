import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openAtdb } from '../../src/core/atdb/open.ts';
import { readInventory } from '../../src/core/atdb/inventory.ts';
import { LAYER_TABLES, readGeneryLayer } from '../../src/core/atdb/read-layer.ts';
import { sha256File } from '../../src/core/hash.ts';
import { createProjectFromAtdb, exportAtdb } from '../../src/core/project/project.ts';
import { createEvent, addParticipant } from '../../src/core/workspace/ops-event.ts';
import { createPerson } from '../../src/core/workspace/ops-person.ts';
import { createWorkspace, undo } from '../../src/core/workspace/workspace.ts';
import { setFavorite } from '../../src/core/workspace/ops.ts';
import { exportWorkspace } from '../../src/core/workspace/export.ts';
import { computeSortKeys, parseGDate } from '../../src/core/atdb/dates.ts';
import { dumpDatabase } from '../helpers/db-dump.ts';
import { sampleTree, makeTempDir, privateTree } from '../helpers/fixtures.ts';

const PRIVATE = privateTree();

/** Private dumps are compared by hash only, so a failure never prints family data. */
const dumpHash = (path: string): string => createHash('sha256').update(dumpDatabase(path)).digest('hex');

const tempDirs: string[] = [];
afterAll(async () => {
  // Temp project dirs hold copies of real family data: remove them after the run.
  await Promise.all(tempDirs.map((d) => rm(d, { recursive: true, force: true })));
});

describe.skipIf(!PRIVATE)('reading, editing and undoing on the private tree', () => {
  const file = PRIVATE as string;

  it('reads every object and value', () => {
    const h = openAtdb(file);
    try {
      const inv = readInventory(h);
      const layer = readGeneryLayer(h);
      for (const [key, table] of Object.entries(LAYER_TABLES)) {
        expect(layer[key as keyof typeof LAYER_TABLES].length, table).toBe(inv.tableCounts[table]);
      }
      const values =
        (inv.tableCounts.ValuesStr ?? 0) +
        (inv.tableCounts.ValuesDates ?? 0) +
        (inv.tableCounts.ValuesNum ?? 0) +
        (inv.tableCounts.ValuesLinks ?? 0);
      expect(layer.values.length).toBe(values);
    } finally {
      h.close();
    }
  });

  it('round-trips to the identical SHA-256', async () => {
    const tmp = await makeTempDir();
    tempDirs.push(tmp);
    const p = await createProjectFromAtdb(file, join(tmp, 't.rodoslov'));
    const res = await exportAtdb(p, join(tmp, 'out.atdb'));
    expect(res.sha256).toBe(await sha256File(file));
  });

  it('recomputes every ValuesDates sort key', () => {
    const h = openAtdb(file);
    try {
      const rows = h.db
        .prepare('SELECT d,m,y,d2,m2,y2,calendar,calendar2,type,sort,sort2,sort3,sort4 FROM ValuesDates')
        .all() as Record<string, number | null>[];
      let mismatches = 0;
      for (const r of rows) {
        const k = computeSortKeys({
          type: r.type ?? 0,
          first: { d: r.d!, m: r.m!, y: r.y! },
          second: { d: r.d2!, m: r.m2!, y: r.y2! },
          calendar: r.calendar ?? 0,
          calendar2: r.calendar2 ?? 0,
        });
        if (k.sort !== r.sort || k.sort2 !== r.sort2 || k.sort3 !== r.sort3 || k.sort4 !== r.sort4) mismatches++;
      }
      // Counts only: never print private rows.
      expect({ some: rows.length > 0, mismatches }).toEqual({ some: true, mismatches: 0 });
    } finally {
      h.close();
    }
  });

  it('edit, export, undo, export again on the private file', async () => {
    const tmp = await makeTempDir();
    tempDirs.push(tmp);
    const w = await createWorkspace(file, join(tmp, 't.rodoslov'));
    const before = dumpHash(w.workFile);
    const h = openAtdb(w.workFile);
    const layer = readGeneryLayer(h);
    h.close();
    const person = layer.persons[0]!;
    const op = setFavorite(w, { guid: person.meta.guid, favorite: !person.meta.favorite, actor: 'owner' })!;
    const edited = await exportWorkspace(w, join(tmp, 'edited.atdb'));
    expect(edited.unchanged).toBe(false);
    expect(dumpHash(edited.outPath)).not.toBe(before);
    undo(w, op.id, 'owner');
    expect(dumpHash(w.workFile)).toBe(before);
    const again = await exportWorkspace(w, join(tmp, 'undone.atdb'));
    expect(dumpHash(again.outPath)).toBe(dumpHash(w.project.baseFile));
  });

  it('create person and Julian birth, export, check sort keys, undo everything', async () => {
    const tmp = await makeTempDir();
    tempDirs.push(tmp);
    const w = await createWorkspace(file, join(tmp, 't.rodoslov'));
    const before = dumpHash(w.workFile);
    const person = createPerson(w, { sex: 1, surname: 'Тест', actor: 'owner' });
    const birth = createEvent(w, { eventTypeId: 1, date: parseGDate('ju:1877-04-12'), actor: 'owner' });
    const part = addParticipant(w, { eventGuid: birth.guid, personGuid: person.guid, roleId: 1, actor: 'owner' });
    const exported = await exportWorkspace(w, join(tmp, 'edited.atdb'));
    expect(dumpHash(exported.outPath)).not.toBe(before);
    const h = openAtdb(exported.outPath);
    try {
      const rows = h.db
        .prepare('SELECT d,m,y,d2,m2,y2,calendar,calendar2,type,sort,sort2,sort3,sort4 FROM ValuesDates')
        .all() as Record<string, number | null>[];
      let mismatches = 0;
      for (const r of rows) {
        const k = computeSortKeys({
          type: r.type ?? 0,
          first: { d: r.d!, m: r.m!, y: r.y! },
          second: { d: r.d2!, m: r.m2!, y: r.y2! },
          calendar: r.calendar ?? 0,
          calendar2: r.calendar2 ?? 0,
        });
        if (k.sort !== r.sort || k.sort2 !== r.sort2 || k.sort3 !== r.sort3 || k.sort4 !== r.sort4) mismatches++;
      }
      expect({ some: rows.length > 0, mismatches }).toEqual({ some: true, mismatches: 0 });
    } finally {
      h.close();
    }
    for (const op of [part, birth.op, person.op]) undo(w, 'id' in op ? op.id : (op as any).id, 'owner');
    expect(dumpHash(w.workFile)).toBe(before);
  });
});

describe('round trip on the Pushkin sample', () => {
  it('round-trips to the identical SHA-256', async () => {
    const tmp = await makeTempDir();
    tempDirs.push(tmp);
    const p = await createProjectFromAtdb(sampleTree(), join(tmp, 'p.rodoslov'));
    const res = await exportAtdb(p, join(tmp, 'out.atdb'));
    expect(res.sha256).toBe(await sha256File(sampleTree()));
  });
});
