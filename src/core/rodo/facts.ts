import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { RecTable } from '../atdb/rec-tables.ts';
import { FIRST_USER_ID } from '../../model/fields.ts';

/**
 * A tree as facts: object guid → slot → value. Two databases with the same facts say the same, whatever their row ids,
 * list positions and edit dates are. Slots:
 * - `x`: the object is there; the value tells its table and what it can never change (whose participation it is);
 * - `c:<column>`: one own column; `conf`, `trust`, `fav`: levels and the star;
 * - `f:<field>`: a field value; the field is its number when built in, its guid when the user made it.
 * Values are JSON; a reference to another object is {"@": guid}. Empty is no slot at all.
 */
export type Slots = Map<string, string>;
export type Facts = Map<string, Slots>;

type Row = Record<string, unknown>;
export interface TableSpec {
  sql: string;
  /** Columns that make the object what it is, name → table the number leads to (0: a plain value). */
  fixed: Readonly<Record<string, number>>;
  cols: Readonly<Record<string, number>>;
}
/** Order matters: an object comes after those it refers to. */
export const SPECS: ReadonlyMap<number, TableSpec> = new Map<number, TableSpec>([
  [RecTable.EventType, { sql: 'EventTypes', fixed: {}, cols: { ord: 0 } }],
  [RecTable.EventRole, { sql: 'EventRoles', fixed: { et_id: RecTable.EventType }, cols: { maxcount: 0, ord: 0, roletype: 0, ismain: 0 } }],
  [RecTable.Field, { sql: 'Fields', fixed: { tablecode: 0, datatype: 0, et_id: RecTable.EventType }, cols: { area: 0, defval: 0, noautofill: 0, icon: 0, et_ord: 0 } }],
  [RecTable.Place, { sql: 'Places', fixed: {}, cols: { parent_id: RecTable.Place, maskfull: 0, maskshort: 0, global_id: 0 } }],
  [RecTable.Clan, { sql: 'Families', fixed: {}, cols: { color: 0 } }],
  [RecTable.Person, { sql: 'Persons', fixed: {}, cols: { sex: 0 } }],
  [RecTable.Event, { sql: 'Events', fixed: { et_id: RecTable.EventType }, cols: {} }],
  [RecTable.Source, { sql: 'Sources', fixed: {}, cols: { stype: 0 } }],
  [RecTable.Document, { sql: 'Documents', fixed: {}, cols: { path: 0 } }],
  [RecTable.Task, { sql: 'Tasks', fixed: {}, cols: {} }],
  [RecTable.Participation, { sql: 'EventDetails', fixed: { e_id: RecTable.Event, p_id: RecTable.Person }, cols: { er_id: RecTable.EventRole } }],
  [RecTable.Citation, { sql: 'SourceDetails', fixed: { s_id: RecTable.Source, rec_id: -1 }, cols: {} }],
  [RecTable.DocumentLink, { sql: 'DocumentDetails', fixed: { d_id: RecTable.Document, rec_id: -1 }, cols: { ismain: 0, frame: -2 } }],
  [RecTable.TaskLink, { sql: 'TaskDetails', fixed: { t_id: RecTable.Task, rec_id: -1 }, cols: {} }],
]);
const SCHEMA: ReadonlySet<number> = new Set([RecTable.EventType, RecTable.EventRole, RecTable.Field]);
export const isBuiltIn = (table: number, id: number): boolean => SCHEMA.has(table) && id < FIRST_USER_ID;

const hex = (v: unknown): string => Buffer.from(v as Uint8Array).toString('hex');
export const ref = (guid: string): { '@': string } => ({ '@': guid });
export const DATE_COLUMNS = ['d', 'm', 'y', 'd2', 'm2', 'y2', 'calendar', 'calendar2', 'type', 'sort', 'sort2', 'sort3', 'sort4'] as const;

/** guid of every object by «table:id», and back. */
export function guidIndex(db: DatabaseSync): Map<string, string> {
  return new Map((db.prepare('SELECT rec_table AS t, rec_id AS i, guid AS g FROM Recs').all() as Row[]).map((r) => [`${r.t}:${r.i}`, hex(r.g)]));
}

export function readFacts(db: DatabaseSync): Facts {
  const out: Facts = new Map();
  const all = (sql: string): Row[] => db.prepare(sql).all() as Row[];
  const recs = all('SELECT rec_table AS t, rec_id AS i, guid AS g, lconf, ltrust, fav FROM Recs ORDER BY id');
  const guids = new Map<string, string>();
  for (const r of recs) guids.set(`${r.t}:${r.i}`, hex(r.g));
  const lead = (table: number, id: unknown): unknown => {
    if (id === null || id === undefined) return null;
    if (isBuiltIn(table, Number(id))) return Number(id);
    // a damaged file may point nowhere; the number is kept so that the difference shows
    return guids.has(`${table}:${id}`) ? ref(guids.get(`${table}:${id}`)!) : `?${table}:${id}`;
  };
  const cell = (r: Row, col: string, kind: number): unknown => {
    if (kind === -1) return lead(Number(r.rec_table), r.rec_id);
    if (kind === -2) return r.x1 === null ? null : [r.x1, r.y1, r.x2, r.y2];
    if (kind > 0) return lead(kind, r[col]);
    const v = r[col];
    return v instanceof Uint8Array ? hex(v) : v;
  };
  for (const [t, spec] of SPECS) {
    // miniatures are made anew from the scan, they are nobody's statement
    const names = Object.keys({ ...spec.fixed, ...spec.cols }).flatMap((c) => (c === 'frame' ? ['x1', 'y1', 'x2', 'y2'] : c === 'rec_id' ? ['rec_table', 'rec_id'] : [c]));
    for (const r of all(`SELECT ${['id', ...names].join(', ')} FROM ${spec.sql} ORDER BY id`)) {
      const guid = guids.get(`${t}:${r.id}`);
      if (guid === undefined || isBuiltIn(t, Number(r.id))) continue;
      const slots: Slots = new Map([['x', JSON.stringify([t, ...Object.entries(spec.fixed).map(([c, k]) => cell(r, c, k))])]]);
      for (const [c, k] of Object.entries(spec.cols)) { const v = cell(r, c, k); if (v !== null && v !== undefined) slots.set(`c:${c}`, JSON.stringify(v)); }
      out.set(guid, slots);
    }
  }
  for (const r of recs) {
    const slots = out.get(hex(r.g));
    if (!slots) continue;
    for (const [slot, col] of [['conf', 'lconf'], ['trust', 'ltrust'], ['fav', 'fav']] as const) if (r[col] !== null) slots.set(slot, JSON.stringify(r[col]));
  }
  // places «the same as» one another: the number of a group means nothing outside its file
  const groups = new Map<unknown, string[]>();
  for (const r of all('SELECT id, group_id AS g FROM Places WHERE group_id IS NOT NULL')) { const p = guids.get(`${RecTable.Place}:${r.id}`); if (p) groups.set(r.g, [...(groups.get(r.g) ?? []), p]); }
  for (const list of groups.values()) if (list.length > 1) { const first = [...list].sort()[0]!; for (const g of list) out.get(g)?.set('c:group', JSON.stringify(ref(first))); }

  // several rows of one field (languages) make one value
  const values = new Map<string, unknown[]>();
  const put = (r: Row, v: unknown): void => {
    const guid = guids.get(`${r.rec_table}:${r.rec_id}`);
    if (guid === undefined) return;
    const f = lead(RecTable.Field, r.f_id);
    const key = `${guid} f:${typeof f === 'number' ? f : typeof f === 'string' ? f : (f as { '@': string })['@']}`;
    const row = { ...(v as object), ...(r.lang == null ? {} : { l: r.lang }), ...(r.lconf === null ? {} : { c: r.lconf }), ...(r.ltrust === null ? {} : { q: r.ltrust }) };
    const list = values.get(key);
    if (list) list.push(row); else values.set(key, [row]);
  };
  for (const r of all('SELECT * FROM ValuesStr ORDER BY id')) put(r, { s: r.vstr });
  for (const r of all('SELECT * FROM ValuesDates ORDER BY id')) put(r, { d: DATE_COLUMNS.map((c) => r[c]) });
  for (const r of all('SELECT * FROM ValuesNum ORDER BY id')) put(r, { n: r.vnum2 === null ? [r.vnum] : [r.vnum, r.vnum2] });
  for (const r of all('SELECT * FROM ValuesLinks ORDER BY id')) put(r, { r: lead(Number(r.vlink_table), r.vlink_id) });
  for (const [key, rows] of values) { const at = key.indexOf(' '); out.get(key.slice(0, at))?.set(key.slice(at + 1), JSON.stringify(rows)); }
  return out;
}

export interface FactChange { guid: string; slot: string; old: string | null; new: string | null }
/** A deleted object is one change of `x` whose old value is the whole object; a new one is a change of every slot. */
export function diffFacts(before: Facts, after: Facts): FactChange[] {
  const out: FactChange[] = [];
  for (const [guid, was] of before) {
    const now = after.get(guid);
    if (!now) { out.push({ guid, slot: 'x', old: JSON.stringify(Object.fromEntries(was)), new: null }); continue; }
    for (const [slot, old] of was) { const v = now.get(slot) ?? null; if (v !== old) out.push({ guid, slot, old, new: v }); }
    for (const [slot, v] of now) if (!was.has(slot)) out.push({ guid, slot, old: null, new: v });
  }
  for (const [guid, now] of after) if (!before.has(guid)) for (const [slot, v] of now) out.push({ guid, slot, old: null, new: v });
  return out;
}

/** guids a value refers to. */
export const refsIn = (value: string): string[] => [...value.matchAll(/"@":"([0-9a-f]{32})"/g)].map((m) => m[1]!);

/** Names a state of a tree by what it says: two people who convert the same `.atdb` get the same beginning. */
export function stateId(facts: Facts): string {
  const lines = [...facts].map(([guid, slots]) => JSON.stringify([guid, ...[...slots].sort(([a], [b]) => (a < b ? -1 : 1))])).sort();
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 32);
}
