import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Changeset } from '../journal/changeset.ts';
import { eOrdFor, pOrdFor } from './event-order.ts';

/**
 * Ordering columns of link tables and the columns that group them: within a group Genery
 * never stores two rows with the same position.
 */
const ORDER_COLUMNS: ReadonlyMap<string, readonly { col: string; group: readonly string[] }[]> = new Map([
  [
    'EventDetails',
    [
      { col: 'e_ord', group: ['p_id'] },
      { col: 'p_ord', group: ['e_id'] },
    ],
  ],
  [
    'DocumentDetails',
    [
      { col: 'd_ord', group: ['rec_table', 'rec_id'] },
      { col: 'rec_ord', group: ['d_id'] },
    ],
  ],
  [
    'SourceDetails',
    [
      { col: 's_ord', group: ['rec_table', 'rec_id'] },
      { col: 'rec_ord', group: ['s_id'] },
    ],
  ],
  [
    'TaskDetails',
    [
      { col: 't_ord', group: ['rec_table', 'rec_id'] },
      { col: 'rec_ord', group: ['t_id'] },
    ],
  ],
]);

function tableColumns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as { cid: number; name: string }[])
    .sort((a, b) => a.cid - b.cid)
    .map((c) => c.name);
}

/**
 * Ids of rows whose `col` this changeset wrote: inserted rows and rows whose UPDATE has a
 * new value for `col` (a soft column may have kept a newer value; checking it is harmless).
 * Only these rows can have introduced a duplicate position.
 */
function writtenIds(db: DatabaseSync, cs: Changeset, table: string, col: string): Set<number> {
  const ids = new Set<number>();
  for (const t of cs.tables) {
    if (t.name !== table) continue;
    const cols = tableColumns(db, table);
    const idIdx = cols.indexOf('id');
    const colIdx = cols.indexOf(col);
    if (idIdx < 0 || colIdx < 0) continue;
    for (const ch of t.changes) {
      let v;
      if (ch.op === 'insert') v = ch.new?.[idIdx];
      else if (ch.op === 'update' && ch.new?.[colIdx]?.t !== 'undef') v = ch.old?.[idIdx];
      if (v && v.t === 'int') ids.add(Number(v.v));
    }
  }
  return ids;
}

type Row = Record<string, SQLInputValue>;

/**
 * Undo/redo restore recorded positions, which newer operations may have taken meanwhile
 * (e.g. undoing a removal after another participant filled the slot). In every group touched
 * by a row whose position this changeset wrote (inserted or updated), each duplicate position
 * that involves such a row is resolved by placing the written row again as Genery inserts it:
 * by the rules of event-order.ts. Other link
 * tables keep the written row in place and shift the others from there by one. Duplicates that
 * involve no written row predate the changeset and are left alone. Must run inside the applying
 * transaction while the session records, so the moves are journaled.
 */
export function resolveOrderCollisions(db: DatabaseSync, cs: Changeset): void {
  for (const [table, specs] of ORDER_COLUMNS) {
    for (const { col, group } of specs) {
      const written = writtenIds(db, cs, table, col);
      if (written.size === 0) continue;
      const groupCols = group.join(', ');
      const where = group.map((g) => `${g} IS ?`).join(' AND ');
      // Distinct groups of the written rows, read from their current state.
      const groups = new Map<string, SQLInputValue[]>();
      for (const id of [...written].sort((a, b) => a - b)) {
        const r = db.prepare(`SELECT ${groupCols} FROM ${table} WHERE id = ?`).get(id) as Row | undefined;
        if (!r) continue;
        const vals = group.map((g) => r[g]!);
        groups.set(JSON.stringify(vals.map(String)), vals);
      }
      const genery = table === 'EventDetails';
      for (const vals of groups.values()) {
        // Each pass removes one duplicate that involves a written row, so this ends.
        for (;;) {
          const dups = db
            .prepare(`SELECT ${col} AS pos FROM ${table} WHERE ${where} AND ${col} IS NOT NULL GROUP BY ${col} HAVING COUNT(*) > 1 ORDER BY ${col}`)
            .all(...vals) as { pos: number }[];
          let moved = false;
          for (const { pos } of dups) {
            const clash = db
              .prepare(`SELECT id${genery ? ', p_id, e_id, er_id' : ''} FROM ${table} WHERE ${where} AND ${col} = ? ORDER BY id`)
              .all(...vals, pos) as Row[];
            const mine = clash.filter((r) => written.has(Number(r.id)));
            if (mine.length === 0) continue;
            const keep = mine[0]!;
            if (genery) {
              const [pId, eId, er] = [Number(keep.p_id), Number(keep.e_id), Number(keep.er_id)];
              const to = col === 'e_ord' ? eOrdFor(db, pId, eId, er, true) : pOrdFor(db, eId, er, Number(keep.id));
              db.prepare(`UPDATE EventDetails SET ${col} = ? WHERE id = ?`).run(to, keep.id!);
            } else {
              db.prepare(`UPDATE ${table} SET ${col} = ${col} + 1 WHERE ${where} AND ${col} >= ? AND id <> ?`).run(...vals, pos, keep.id!);
            }
            moved = true;
            break;
          }
          if (!moved) break;
        }
      }
    }
  }
}
