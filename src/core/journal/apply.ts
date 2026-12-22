import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { Change, Changeset, SqlValue, TableChanges } from './changeset.ts';

/**
 * Applies a recorded changeset to a Genery working copy.
 *
 * Genery's triggers insert/delete a Recs row whenever an object row is inserted/deleted,
 * with a fresh random guid. To restore exact identity we apply all non-Recs tables first
 * (letting triggers run), then reconcile Recs to the recorded images. Must run inside the
 * caller's transaction with PRAGMA foreign_keys = OFF (the changeset already holds cascades).
 *
 * Rules:
 * 1. Every table except Recs is processed first, in changeset order; then Recs.
 * 2. Non-Recs: INSERT fails if the PK exists; DELETE/UPDATE require the current row to match
 *    the recorded old values (undefined and soft columns are ignored), otherwise ApplyConflictError.
 *    An UPDATE that writes only soft columns of a row that no longer exists is skipped.
 * 3. Recs: INSERT first removes the trigger-created row for (rec_table, rec_id), then inserts
 *    the recorded row; DELETE of an absent row is fine (a trigger removed it).
 * 4. Column count from PRAGMA table_info must equal the changeset's column count.
 */
export class ApplyConflictError extends Error {
  override name = 'ApplyConflictError';
}

/**
 * Soft columns hold bookkeeping that later operations overwrite freely (e.g. Recs.de, the
 * "last edited" timestamp every edit of an object sets). They are never part of the conflict
 * check, so they cannot block undo chains. When an UPDATE is applied, a soft column takes the
 * recorded new value only if its current value still equals the recorded old value; otherwise
 * the current (newer) value is kept.
 */
export const SOFT_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['Recs', new Set(['de'])],
  // Ordering columns: inserting a row shifts its neighbours' positions.
  ['EventDetails', new Set(['e_ord', 'p_ord'])],
  ['DocumentDetails', new Set(['d_ord', 'rec_ord'])],
  ['SourceDetails', new Set(['s_ord', 'rec_ord'])],
  ['TaskDetails', new Set(['t_ord', 'rec_ord'])],
]);

const NO_SOFT: ReadonlySet<string> = new Set();
const softOf = (table: string): ReadonlySet<string> => SOFT_COLUMNS.get(table) ?? NO_SOFT;

const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

function toSql(v: SqlValue): SQLInputValue {
  switch (v.t) {
    case 'null':
      return null;
    case 'int':
      return v.v;
    case 'real':
      return v.v;
    case 'text':
      return v.v;
    case 'blob':
      return v.v;
    case 'undef':
      throw new ApplyConflictError('undefined value cannot be written');
  }
}

function columns(db: DatabaseSync, table: TableChanges): string[] {
  const cols = (db.prepare(`PRAGMA table_info(${quote(table.name)})`).all() as { cid: number; name: string }[])
    .sort((a, b) => a.cid - b.cid)
    .map((c) => c.name);
  if (cols.length !== table.pk.length) {
    throw new ApplyConflictError(`table ${table.name}: ${cols.length} columns, changeset has ${table.pk.length}`);
  }
  return cols;
}

function pkWhere(cols: string[], pk: number[], rec: SqlValue[]): { sql: string; args: SQLInputValue[] } {
  const parts: string[] = [];
  const args: SQLInputValue[] = [];
  cols.forEach((c, i) => {
    if (pk[i]) {
      parts.push(`${quote(c)} = ?`);
      args.push(toSql(rec[i]!));
    }
  });
  return { sql: parts.join(' AND '), args };
}

function currentRow(db: DatabaseSync, t: TableChanges, cols: string[], rec: SqlValue[]): Record<string, unknown> | undefined {
  const w = pkWhere(cols, t.pk, rec);
  return db.prepare(`SELECT * FROM ${quote(t.name)} WHERE ${w.sql}`).get(...w.args) as Record<string, unknown> | undefined;
}

function sameValue(current: unknown, recorded: SqlValue): boolean {
  if (recorded.t === 'undef') return true;
  if (recorded.t === 'null') return current === null;
  if (recorded.t === 'blob') {
    return current instanceof Uint8Array && Buffer.from(current).equals(Buffer.from(recorded.v));
  }
  if (recorded.t === 'int') {
    return typeof current === 'number'
      ? Number.isInteger(current) && BigInt(current) === recorded.v
      : typeof current === 'bigint' && current === recorded.v;
  }
  return current === recorded.v;
}

/** Compares the current row with recorded values, ignoring the table's soft columns. */
function matches(table: string, row: Record<string, unknown>, cols: string[], rec: SqlValue[]): boolean {
  const soft = softOf(table);
  return cols.every((c, i) => soft.has(c) || sameValue(row[c], rec[i]!));
}

/**
 * Whether an UPDATE writes only soft columns (besides the PK). Such an update is bookkeeping
 * (a shifted position, a "last edited" stamp): if its row was deleted later, there is nothing
 * left to restore, so the change is skipped instead of blocking the undo/redo.
 */
function softOnlyUpdate(t: TableChanges, cols: string[], ch: Change): boolean {
  const soft = softOf(t.name);
  if (soft.size === 0) return false;
  let any = false;
  for (let i = 0; i < cols.length; i++) {
    if (t.pk[i] || ch.new![i]!.t === 'undef') continue;
    if (!soft.has(cols[i]!)) return false;
    any = true;
  }
  return any;
}

function insertRow(db: DatabaseSync, t: TableChanges, cols: string[], rec: SqlValue[]): void {
  db.prepare(`INSERT INTO ${quote(t.name)} (${cols.map(quote).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(
    ...rec.map(toSql),
  );
}

function applyOne(db: DatabaseSync, t: TableChanges, cols: string[], ch: Change, objectTables: ReadonlySet<string>): void {
  if (ch.op === 'insert') {
    const rec = ch.new!;
    if (currentRow(db, t, cols, rec)) {
      const idIdx = cols.indexOf('id');
      if (objectTables.has(t.name) && idIdx >= 0) {
        throw new ApplyConflictError(
          `${t.name}: id ${String(toSql(rec[idIdx]!))} is already used by a newer object (Genery reuses ids); undo the newer operation first`,
        );
      }
      throw new ApplyConflictError(`${t.name}: row already exists`);
    }
    insertRow(db, t, cols, rec);
    return;
  }
  const old = ch.old!;
  const row = currentRow(db, t, cols, old);
  if (ch.op === 'delete') {
    if (!row) {
      if (t.name === 'Recs') return; // removed by a delete trigger; validated in the pre-pass
      throw new ApplyConflictError(`${t.name}: row to delete is missing`);
    }
    if (!matches(t.name, row, cols, old)) throw new ApplyConflictError(`${t.name}: row changed since it was recorded`);
    const w = pkWhere(cols, t.pk, old);
    db.prepare(`DELETE FROM ${quote(t.name)} WHERE ${w.sql}`).run(...w.args);
    return;
  }
  if (!row) {
    if (softOnlyUpdate(t, cols, ch)) return;
    throw new ApplyConflictError(`${t.name}: row to update is missing`);
  }
  if (!matches(t.name, row, cols, old)) throw new ApplyConflictError(`${t.name}: row changed since it was recorded`);
  const soft = softOf(t.name);
  const sets: string[] = [];
  const args: SQLInputValue[] = [];
  ch.new!.forEach((v, i) => {
    if (v.t !== 'undef') {
      if (soft.has(cols[i]!) && !sameValue(row[cols[i]!], old[i]!)) return; // a newer value wins
      sets.push(`${quote(cols[i]!)} = ?`);
      args.push(toSql(v));
    }
  });
  if (sets.length === 0) return;
  const w = pkWhere(cols, t.pk, old);
  db.prepare(`UPDATE ${quote(t.name)} SET ${sets.join(', ')} WHERE ${w.sql}`).run(...args, ...w.args);
}

/** Maps Recs.rec_table codes to object table names by reading the AFTER INSERT triggers. */
function recTableMap(db: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  const trigs = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND sql IS NOT NULL").all() as {
    sql: string;
  }[];
  for (const { sql } of trigs) {
    const on = /AFTER\s+INSERT\s+ON\s+\[?"?(\w+)/i.exec(sql);
    const code = /INSERT\s+INTO\s+\[?"?Recs[\s\S]*?VALUES\s*\(\s*(\d+)\s*,/i.exec(sql);
    if (on && code) map.set(code[1]!, on[1]!);
  }
  return map;
}

export function applyChangeset(db: DatabaseSync, cs: Changeset): void {
  const recs = cs.tables.filter((t) => t.name === 'Recs');
  const others = cs.tables.filter((t) => t.name !== 'Recs');
  const tables = recTableMap(db);
  const objectTables = new Set(tables.values());

  // Pass 0: validate Recs deletes/updates against current rows (a trigger may remove them later).
  for (const t of recs) {
    const cols = columns(db, t);
    for (const ch of t.changes) {
      if (ch.op === 'insert') continue;
      const row = currentRow(db, t, cols, ch.old!);
      if (!row) {
        if (ch.op === 'update' && !softOnlyUpdate(t, cols, ch)) throw new ApplyConflictError('Recs: row to update is missing');
        continue;
      }
      if (!matches(t.name, row, cols, ch.old!)) throw new ApplyConflictError('Recs: row changed since it was recorded');
    }
  }

  // Pass 1: object tables; triggers create/delete Recs rows.
  const inserted = new Set<string>();
  for (const t of others) {
    const cols = columns(db, t);
    const idIdx = cols.indexOf('id');
    for (const ch of t.changes) {
      applyOne(db, t, cols, ch, objectTables);
      if (ch.op === 'insert' && idIdx >= 0) inserted.add(`${t.name}:${String(toSql(ch.new![idIdx]!))}`);
    }
  }

  // Pass 2: drop trigger-made Recs rows that the recorded Recs inserts will replace.
  for (const t of recs) {
    const cols = columns(db, t);
    const tIdx = cols.indexOf('rec_table');
    const iIdx = cols.indexOf('rec_id');
    for (const ch of t.changes) {
      if (ch.op !== 'insert') continue;
      const rt = toSql(ch.new![tIdx]!);
      const ri = toSql(ch.new![iIdx]!);
      const exists = db.prepare('SELECT 1 FROM Recs WHERE rec_table = ? AND rec_id = ?').get(rt, ri);
      if (!exists) continue;
      const owner = tables.get(String(rt));
      if (!owner || !inserted.has(`${owner}:${String(ri)}`)) {
        throw new ApplyConflictError(`Recs: row for ${String(rt)}/${String(ri)} already exists`);
      }
      db.prepare('DELETE FROM Recs WHERE rec_table = ? AND rec_id = ?').run(rt, ri);
    }
  }

  // Pass 3: apply recorded Recs changes.
  for (const t of recs) {
    const cols = columns(db, t);
    for (const ch of t.changes) applyOne(db, t, cols, ch, objectTables);
  }
}
