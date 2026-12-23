import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { normalizeForStorage, validateDate } from '../atdb/dates.ts';
import type { GDate } from '../atdb/dates.ts';
import { RecTable } from '../atdb/rec-tables.ts';
import { WorkspaceError } from './errors.ts';

/** Reference to any object by its (rec_table, rec_id) pair. */
export interface RecRef {
  recTable: number;
  recId: number;
}

/** Main object tables and their Recs.rec_table codes (EventTypes and Fields are logged too). */
export const MAIN_TABLES: ReadonlyMap<string, number> = new Map([
  ['Persons', RecTable.Person],
  ['Events', RecTable.Event],
  ['Places', RecTable.Place],
  ['Sources', RecTable.Source],
  ['Documents', RecTable.Document],
  ['Families', RecTable.Clan],
  ['Tasks', RecTable.Task],
  ['EventTypes', RecTable.EventType],
  ['Fields', RecTable.Field],
]);

/**
 * Recs.rec_table codes Genery writes Log rows for: the main object tables (documents, events,
 * clans, persons, places, sources, tasks) plus event types and fields.
 */
export const LOGGED_TABLES: ReadonlySet<number> = new Set(MAIN_TABLES.values());

export function guidBlob(guid: string): Uint8Array {
  if (!/^[0-9a-fA-F]{32}$/.test(guid)) throw new WorkspaceError(`bad guid ${guid}`);
  return Buffer.from(guid, 'hex');
}

export function owner(db: DatabaseSync, guid: string): { recTable: number; recId: number } {
  const r = db.prepare('SELECT rec_table, rec_id FROM Recs WHERE guid = ?').get(guidBlob(guid)) as
    | { rec_table: number; rec_id: number }
    | undefined;
  if (!r) throw new WorkspaceError(`no object with guid ${guid}`);
  return { recTable: r.rec_table, recId: r.rec_id };
}

/** Lowercase hex guid of an object. */
export function guidOf(db: DatabaseSync, ref: RecRef): string {
  const r = db.prepare('SELECT guid FROM Recs WHERE rec_table = ? AND rec_id = ?').get(ref.recTable, ref.recId) as
    | { guid: Uint8Array }
    | undefined;
  if (!r) throw new WorkspaceError(`no object ${ref.recTable}/${ref.recId}`);
  return Buffer.from(r.guid).toString('hex');
}

export function refOf(db: DatabaseSync, guid: string): RecRef {
  return owner(db, guid);
}

/** Genery edit bookkeeping: Recs.de = now (UTC) and, for logged tables, one Log row (action 1). */
export function editObject(db: DatabaseSync, recTable: number, recId: number): void {
  db.prepare('UPDATE Recs SET de = CURRENT_TIMESTAMP WHERE rec_table = ? AND rec_id = ?').run(recTable, recId);
  if (LOGGED_TABLES.has(recTable)) {
    db.prepare('INSERT INTO Log (rec_table, rec_id, action, name) VALUES (?, ?, 1, NULL)').run(recTable, recId);
  }
}

/**
 * Recs.de of an object created through its own card (new person, new event, ...): de = di, and
 * no Log edit row. So it is with every person, place, source and clan entered in Genery and not edited since;
 * events entered on their own card too. Events Genery makes on its own (a parent or a birth set on a person
 * card) keep de NULL.
 */
export function cardInsertDe(db: DatabaseSync, recTable: number, recId: number): void {
  db.prepare('UPDATE Recs SET de = di WHERE rec_table = ? AND rec_id = ?').run(recTable, recId);
}

function mainTable(table: string): number {
  const code = MAIN_TABLES.get(table);
  if (code === undefined) throw new WorkspaceError(`not a main object table: ${table}`);
  return code;
}

/** Insert a row; the Recs row comes from Genery's trigger. Logged tables get Log(action NULL). */
export function insertObject(
  db: DatabaseSync,
  table: string,
  columns: Record<string, SQLInputValue>,
): { recTable: number; recId: number; guid: string } {
  const recTable = mainTable(table);
  const names = Object.keys(columns);
  for (const n of names) if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(n)) throw new WorkspaceError(`bad column name ${n}`);
  const sql =
    names.length === 0
      ? `INSERT INTO ${table} DEFAULT VALUES`
      : `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`;
  const res = db.prepare(sql).run(...names.map((n) => columns[n]!));
  const recId = Number(res.lastInsertRowid);
  const guid = guidOf(db, { recTable, recId });
  if (LOGGED_TABLES.has(recTable)) {
    db.prepare('INSERT INTO Log (rec_table, rec_id, action, name) VALUES (?, ?, NULL, NULL)').run(recTable, recId);
  }
  return { recTable, recId, guid };
}

/** Log(action 2, display name or NULL) first, then delete; cascades and triggers remove the rest. */
export function deleteObject(
  db: DatabaseSync,
  table: string,
  recTable: number,
  recId: number,
  displayName: string | null,
): void {
  if (mainTable(table) !== recTable) throw new WorkspaceError(`table ${table} does not match rec_table ${recTable}`);
  if (LOGGED_TABLES.has(recTable)) {
    db.prepare('INSERT INTO Log (rec_table, rec_id, action, name) VALUES (?, ?, 2, ?)').run(recTable, recId, displayName);
  }
  const res = db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(recId);
  if (Number(res.changes) !== 1) throw new WorkspaceError(`no ${table} row ${recId}`);
}

function singleValueRow(db: DatabaseSync, valuesTable: string, ownerRef: RecRef, fieldId: number, extraWhere = '', extra: SQLInputValue[] = []): { id: number } | undefined {
  const rows = db
    .prepare(`SELECT id FROM ${valuesTable} WHERE rec_table = ? AND rec_id = ? AND f_id = ?${extraWhere}`)
    .all(ownerRef.recTable, ownerRef.recId, fieldId, ...extra) as { id: number }[];
  if (rows.length > 1) throw new WorkspaceError(`object has ${rows.length} values for field ${fieldId}`);
  return rows[0];
}

/** Line ends as Genery writes them. */
export const crlf = (text: string): string => text.replace(/\r\n|\r|\n/g, '\r\n');

/**
 * Single-valued string: upsert, or delete for null. Returns whether anything changed. New rows have no language; when
 * all there is has one, that text is changed, or the old one would go on showing. Lines end with CR LF, as Genery writes them.
 */
export function setStr(db: DatabaseSync, ownerRef: RecRef, fieldId: number, text: string | null): boolean {
  const existing = singleValueRow(db, 'ValuesStr', ownerRef, fieldId, ' AND lang IS NULL')
    ?? (db.prepare('SELECT id FROM ValuesStr WHERE rec_table = ? AND rec_id = ? AND f_id = ? ORDER BY id LIMIT 1').get(ownerRef.recTable, ownerRef.recId, fieldId) as { id: number } | undefined);
  if (text === null) {
    return existing ? Number(db.prepare('DELETE FROM ValuesStr WHERE id = ?').run(existing.id).changes) > 0 : false;
  }
  text = crlf(text);
  if (existing) {
    return Number(db.prepare('UPDATE ValuesStr SET vstr = ? WHERE id = ? AND vstr IS NOT ?').run(text, existing.id, text).changes) > 0;
  }
  db.prepare('INSERT INTO ValuesStr (f_id, rec_table, rec_id, lang, vstr) VALUES (?, ?, ?, NULL, ?)').run(
    fieldId,
    ownerRef.recTable,
    ownerRef.recId,
    text,
  );
  return true;
}

const DATE_COLS = ['d', 'm', 'y', 'd2', 'm2', 'y2', 'calendar', 'calendar2', 'type', 'sort', 'sort2', 'sort3', 'sort4'] as const;

/** Single-valued date field via Genery normalisation (validated first). Returns whether anything changed. */
export function setDate(db: DatabaseSync, ownerRef: RecRef, fieldId: number, date: GDate | null): boolean {
  const existing = singleValueRow(db, 'ValuesDates', ownerRef, fieldId);
  if (date === null) {
    return existing ? Number(db.prepare('DELETE FROM ValuesDates WHERE id = ?').run(existing.id).changes) > 0 : false;
  }
  validateDate(date);
  const { row } = normalizeForStorage(date);
  const vals = DATE_COLS.map((c) => row[c]);
  if (existing) {
    const diff = DATE_COLS.map((c) => `${c} IS NOT ?`).join(' OR ');
    const sets = DATE_COLS.map((c) => `${c} = ?`).join(', ');
    return Number(db.prepare(`UPDATE ValuesDates SET ${sets} WHERE id = ? AND (${diff})`).run(...vals, existing.id, ...vals).changes) > 0;
  }
  db.prepare(
    `INSERT INTO ValuesDates (f_id, rec_table, rec_id, ${DATE_COLS.join(', ')}) VALUES (?, ?, ?, ${DATE_COLS.map(() => '?').join(', ')})`,
  ).run(fieldId, ownerRef.recTable, ownerRef.recId, ...vals);
  return true;
}

/** Single-valued link field: upsert, or delete for null. Returns whether anything changed. */
export function setLink(db: DatabaseSync, ownerRef: RecRef, fieldId: number, target: RecRef | null): boolean {
  const existing = singleValueRow(db, 'ValuesLinks', ownerRef, fieldId);
  if (target === null) {
    return existing ? Number(db.prepare('DELETE FROM ValuesLinks WHERE id = ?').run(existing.id).changes) > 0 : false;
  }
  if (existing) {
    return (
      Number(
        db
          .prepare('UPDATE ValuesLinks SET vlink_table = ?, vlink_id = ? WHERE id = ? AND (vlink_table IS NOT ? OR vlink_id IS NOT ?)')
          .run(target.recTable, target.recId, existing.id, target.recTable, target.recId).changes,
      ) > 0
    );
  }
  db.prepare('INSERT INTO ValuesLinks (f_id, rec_table, rec_id, vlink_table, vlink_id) VALUES (?, ?, ?, ?, ?)').run(
    fieldId,
    ownerRef.recTable,
    ownerRef.recId,
    target.recTable,
    target.recId,
  );
  return true;
}
