import { describe, expect, it } from 'vitest';
import { copyFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ApplyConflictError, SOFT_COLUMNS, applyChangeset } from '../../../src/core/journal/apply.ts';
import { invertChangeset, parseChangeset } from '../../../src/core/journal/changeset.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

async function workCopy(): Promise<string> {
  const path = join(await makeTempDir(), 'work.atdb');
  await copyFile(sampleTree(), path);
  await chmod(path, 0o644);
  return path;
}

/** Run sql forward with foreign keys ON and capture the changeset. */
function forward(path: string, sql: string): Uint8Array {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA recursive_triggers = ON'); // as in production (runOperation)
    const s = db.createSession();
    db.exec('BEGIN');
    db.exec(sql);
    db.exec('COMMIT');
    const cs = s.changeset();
    s.close();
    return cs;
  } finally {
    db.close();
  }
}

function applyInverse(path: string, bytes: Uint8Array): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    applyChangeset(db, invertChangeset(parseChangeset(bytes)));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

describe('Genery-aware applier', () => {
  const cases: [string, string][] = [
    ['insert person (trigger creates Recs)', 'INSERT INTO Persons (sex) VALUES (1)'],
    ['update a string value', "UPDATE ValuesStr SET vstr = 'Changed' WHERE id = (SELECT MIN(id) FROM ValuesStr)"],
    ['toggle favorite in Recs', 'UPDATE Recs SET fav = 1 WHERE rec_table = 13 AND rec_id = (SELECT MIN(id) FROM Persons)'],
    [
      'delete a person (cascade + trigger)',
      'DELETE FROM Persons WHERE id = (SELECT p_id FROM EventDetails GROUP BY p_id ORDER BY COUNT(*) DESC LIMIT 1)',
    ],
  ];

  for (const [name, sql] of cases) {
    it(`restores the file exactly after: ${name}`, async () => {
      const path = await workCopy();
      const before = dumpDatabase(path);
      const cs = forward(path, sql);
      expect(dumpDatabase(path)).not.toBe(before);
      applyInverse(path, cs);
      expect(dumpDatabase(path)).toBe(before);
    });
  }

  it('redo after undo reproduces the forward state exactly', async () => {
    const path = await workCopy();
    const cs = forward(path, 'DELETE FROM Persons WHERE id = (SELECT MIN(id) FROM Persons)');
    const after = dumpDatabase(path);
    applyInverse(path, cs); // undo
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    applyChangeset(db, parseChangeset(cs)); // redo
    db.exec('COMMIT');
    db.close();
    expect(dumpDatabase(path)).toBe(after);
  });

  it('refuses to undo when a later change touched the same row', async () => {
    const path = await workCopy();
    const first = forward(path, "UPDATE ValuesStr SET vstr = 'A' WHERE id = (SELECT MIN(id) FROM ValuesStr)");
    forward(path, "UPDATE ValuesStr SET vstr = 'B' WHERE id = (SELECT MIN(id) FROM ValuesStr)");
    expect(() => applyInverse(path, first)).toThrow(ApplyConflictError);
  });

  it('undoes the deletion of many inserted persons (Recs id collisions)', async () => {
    const path = await workCopy();
    forward(path, 'INSERT INTO Persons (sex) VALUES (1),(0),(1),(0),(1),(0),(1),(0)');
    const beforeDelete = dumpDatabase(path);
    const del = forward(path, 'DELETE FROM Persons WHERE id IN (SELECT id FROM Persons ORDER BY id DESC LIMIT 8)');
    expect(dumpDatabase(path)).not.toBe(beforeDelete);
    applyInverse(path, del);
    expect(dumpDatabase(path)).toBe(beforeDelete);
  });

  it('undo and redo of deleting a person with an event and EventDetails', async () => {
    const path = await workCopy();
    const create = forward(
      path,
      `INSERT INTO Persons (sex) VALUES (1);
       INSERT INTO Events (et_id) VALUES ((SELECT MIN(id) FROM EventTypes));
       INSERT INTO EventDetails (p_id, e_id, er_id) VALUES
         ((SELECT MAX(id) FROM Persons), (SELECT MAX(id) FROM Events), (SELECT MIN(id) FROM EventRoles));`,
    );
    const created = dumpDatabase(path);
    const del = forward(path, 'DELETE FROM Events WHERE id = (SELECT MAX(id) FROM Events); DELETE FROM Persons WHERE id = (SELECT MAX(id) FROM Persons)');
    const deleted = dumpDatabase(path);
    expect(deleted).not.toBe(created);
    applyInverse(path, del);
    expect(dumpDatabase(path)).toBe(created);
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    applyChangeset(db, parseChangeset(del));
    db.exec('COMMIT');
    db.close();
    expect(dumpDatabase(path)).toBe(deleted);
    expect(create.length).toBeGreaterThan(0);
  });

  it('redo of an inserted person keeps the forward Recs.guid', async () => {
    const path = await workCopy();
    const cs = forward(path, 'INSERT INTO Persons (sex) VALUES (1)');
    const guidOf = (): unknown => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare('SELECT guid FROM Recs WHERE rec_table = 13 AND rec_id = (SELECT MAX(id) FROM Persons)').get();
      } finally {
        db.close();
      }
    };
    const forwardGuid = guidOf();
    applyInverse(path, cs);
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    applyChangeset(db, parseChangeset(cs));
    db.exec('COMMIT');
    db.close();
    expect(guidOf()).toEqual(forwardGuid);
  });

  const recsRow = (path: string) => {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return db.prepare('SELECT de, fav FROM Recs WHERE rec_table = 13 AND rec_id = (SELECT MIN(id) FROM Persons)').get() as {
        de: string | null;
        fav: number | null;
      };
    } finally {
      db.close();
    }
  };
  const P = 'rec_table = 13 AND rec_id = (SELECT MIN(id) FROM Persons)';

  it('declares Recs.de as a soft column', () => {
    expect([...(SOFT_COLUMNS.get('Recs') ?? [])]).toEqual(['de']);
  });

  it('declares the ordering columns as soft', () => {
    const soft = (t: string) => [...(SOFT_COLUMNS.get(t) ?? [])].sort();
    expect(soft('EventDetails')).toEqual(['e_ord', 'p_ord']);
    expect(soft('DocumentDetails')).toEqual(['d_ord', 'rec_ord']);
    expect(soft('SourceDetails')).toEqual(['rec_ord', 's_ord']);
    expect(soft('TaskDetails')).toEqual(['rec_ord', 't_ord']);
  });

  it('soft column: a newer Recs.de neither blocks undo nor is overwritten', async () => {
    const path = await workCopy();
    const original = recsRow(path);
    const first = forward(path, `UPDATE Recs SET de = '2001-01-01 00:00:00', fav = 1 WHERE ${P}`);
    forward(path, `UPDATE Recs SET de = '2002-02-02 00:00:00' WHERE ${P}`);
    applyInverse(path, first);
    expect(recsRow(path)).toEqual({ de: '2002-02-02 00:00:00', fav: original.fav });
  });

  it('soft column: restored when nothing changed it since', async () => {
    const path = await workCopy();
    const before = dumpDatabase(path);
    const cs = forward(path, `UPDATE Recs SET de = '2001-01-01 00:00:00' WHERE ${P}`);
    applyInverse(path, cs);
    expect(dumpDatabase(path)).toBe(before);
  });

  it('soft-only UPDATE of a row deleted since is skipped; a hard UPDATE still conflicts', async () => {
    const path = await workCopy();
    const ed = 'id = (SELECT MIN(id) FROM EventDetails)';
    const softOnly = forward(path, `UPDATE EventDetails SET e_ord = e_ord + 100 WHERE ${ed}`);
    const hard = forward(path, `UPDATE EventDetails SET e_ord = e_ord + 1, er_id = CASE er_id WHEN 27 THEN 26 ELSE 27 END WHERE ${ed}`);
    forward(path, `DELETE FROM EventDetails WHERE ${ed}`);
    const after = dumpDatabase(path);
    applyInverse(path, softOnly);
    expect(dumpDatabase(path)).toBe(after);
    expect(() => applyInverse(path, hard)).toThrow(/EventDetails: row to update is missing/);
  });

  it('soft-only Recs UPDATE (de) of a deleted object is skipped', async () => {
    const path = await workCopy();
    const cs = forward(path, `UPDATE Recs SET de = '2001-01-01 00:00:00' WHERE ${P}`);
    forward(path, 'DELETE FROM Persons WHERE id = (SELECT MIN(id) FROM Persons)');
    const after = dumpDatabase(path);
    applyInverse(path, cs);
    expect(dumpDatabase(path)).toBe(after);
  });

  it('explains an id reused by a newer object', async () => {
    const path = await workCopy();
    const cs = forward(path, 'INSERT INTO Persons (sex) VALUES (1)');
    applyInverse(path, cs);
    forward(path, 'INSERT INTO Persons (sex) VALUES (2)'); // Genery hands out the same id again
    const db = new DatabaseSync(path);
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      expect(() => applyChangeset(db, parseChangeset(cs))).toThrow(
        /Persons: id \d+ is already used by a newer object \(Genery reuses ids\); undo the newer operation first/,
      );
    } finally {
      db.exec('ROLLBACK');
      db.close();
    }
  });
});
