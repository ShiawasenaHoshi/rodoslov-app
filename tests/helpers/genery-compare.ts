import { DatabaseSync } from 'node:sqlite';

/**
 * Table-by-table picture of an edit, for comparing what Genery wrote with what our ops write
 * from the same starting file. Timestamps are reduced to what they say (kept / new / NULL /
 * de equal to di), new guids to "new", Log ids and moments dropped; all other columns are
 * compared as stored. Log rows that already existed in `before` must stay byte-identical.
 */
export interface EditPicture {
  /** table → sorted row strings (Recs and Log excluded) */
  tables: Record<string, string[]>;
  /** Recs rows: `id|rec_table|rec_id|guid|di|de|lconf|ltrust|fav` with symbolic guid/di/de */
  recs: string[];
  /** new Log rows in id order: `rec_table|rec_id|action|name` */
  newLog: string[];
  /** whether the Log rows of `before` are untouched */
  oldLogKept: boolean;
}

const q = (v: unknown): string => (v === null ? 'NULL' : v instanceof Uint8Array ? Buffer.from(v).toString('hex') : String(v));

export function editPicture(beforePath: string, afterPath: string): EditPicture {
  const before = new DatabaseSync(beforePath, { readOnly: true });
  const after = new DatabaseSync(afterPath, { readOnly: true });
  try {
    const tables = (after.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[])
      .map((t) => t.name)
      .filter((t) => t !== 'Recs' && t !== 'Log');
    const pic: EditPicture = { tables: {}, recs: [], newLog: [], oldLogKept: true };
    for (const t of tables) {
      pic.tables[t] = (after.prepare(`SELECT * FROM "${t}"`).all() as Record<string, unknown>[])
        .map((r) => Object.values(r).map(q).join('|'))
        .sort();
    }
    const old = new Map(
      (before.prepare('SELECT * FROM Recs').all() as Record<string, unknown>[]).map((r) => [`${q(r.rec_table)}/${q(r.rec_id)}`, r]),
    );
    for (const r of after.prepare('SELECT * FROM Recs ORDER BY id').all() as Record<string, unknown>[]) {
      const o = old.get(`${q(r.rec_table)}/${q(r.rec_id)}`);
      const guid = o && q(o.guid) === q(r.guid) ? 'kept' : 'new';
      const di = o && o.di === r.di ? 'kept' : 'new';
      const de =
        r.de === null ? 'NULL' : o && o.de === r.de ? 'kept' : r.de === r.di ? 'di' : 'now';
      pic.recs.push([r.id, r.rec_table, r.rec_id, guid, di, de, r.lconf, r.ltrust, r.fav].map(q).join('|'));
    }
    const oldLog = before.prepare('SELECT * FROM Log ORDER BY id').all() as Record<string, unknown>[];
    const maxId = oldLog.reduce((m, r) => Math.max(m, Number(r.id)), 0);
    const keptLog = after.prepare('SELECT * FROM Log WHERE id <= ? ORDER BY id').all(maxId) as Record<string, unknown>[];
    pic.oldLogKept = JSON.stringify(keptLog) === JSON.stringify(oldLog);
    pic.newLog = (after.prepare('SELECT rec_table, rec_id, action, name FROM Log WHERE id > ? ORDER BY id').all(maxId) as Record<
      string,
      unknown
    >[]).map((r) => Object.values(r).map(q).join('|'));
    return pic;
  } finally {
    before.close();
    after.close();
  }
}

/** Lowercase hex guid of (rec_table, rec_id) in a file. */
export function guidIn(path: string, recTable: number, recId: number): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const r = db.prepare('SELECT lower(hex(guid)) AS g FROM Recs WHERE rec_table = ? AND rec_id = ?').get(recTable, recId) as
      | { g: string }
      | undefined;
    if (!r) throw new Error(`no object ${recTable}/${recId}`);
    return r.g;
  } finally {
    db.close();
  }
}
