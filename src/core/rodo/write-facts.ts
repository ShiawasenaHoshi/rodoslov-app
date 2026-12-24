import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { RecTable } from '../atdb/rec-tables.ts';
import { ProjectError } from '../project/errors.ts';
import { eOrdFor, pOrdFor, repositionEvent } from '../workspace/event-order.ts';
import { DATE_COLUMNS, readFacts, SPECS } from './facts.ts';
import type { Facts, Slots } from './facts.ts';
import { tableOf } from './pair.ts';

/** What facts do not say about an object another tree brings: its dates, miniature, place in lists. */
export interface Extra { row: Record<string, SQLInputValue>; di: SQLInputValue; de: SQLInputValue }
type Json = null | string | number | { '@': string } | (null | number)[];
const LINKS: Readonly<Record<number, readonly [table: string, owner: string, inOwner: string, inTarget: string]>> = {
  [RecTable.Citation]: ['SourceDetails', 's_id', 'rec_ord', 's_ord'], [RecTable.DocumentLink]: ['DocumentDetails', 'd_id', 'rec_ord', 'd_ord'], [RecTable.TaskLink]: ['TaskDetails', 't_id', 'rec_ord', 't_ord'],
};
const SCHEMA: ReadonlySet<number> = new Set([RecTable.EventType, RecTable.EventRole, RecTable.Field]);
const BLOBS: ReadonlySet<string> = new Set(['icon', 'global_id']);
const VALUES = ['ValuesStr', 'ValuesDates', 'ValuesNum', 'ValuesLinks'] as const;

/** Turns the tree in `db`, which says `from`, into one that says `to`. Checks that it does; runs in the caller's transaction. */
export function writeFacts(db: DatabaseSync, from: Facts, to: Facts, extra: (guid: string) => Extra | null): void {
  const ids = new Map<string, { t: number; id: number }>();
  for (const r of db.prepare('SELECT rec_table AS t, rec_id AS id, lower(hex(guid)) AS g FROM Recs').all() as { t: number; id: number; g: string }[]) ids.set(r.g, { t: r.t, id: r.id });
  const order = [...SPECS.keys()];
  const byTable = (guids: Iterable<string>, facts: Facts): string[] => [...guids].sort((x, y) => order.indexOf(tableOf(facts.get(x)!.get('x'))) - order.indexOf(tableOf(facts.get(y)!.get('x'))));
  const id = (v: Json): { t: number; id: number } => {
    const x = typeof v === 'object' && v !== null && !Array.isArray(v) ? ids.get(v['@']) : undefined;
    if (!x) throw new ProjectError(`merge: a link leads nowhere (${JSON.stringify(v)})`);
    return x;
  };
  /** Column values of a fact; a frame and a link to any record take several columns. */
  const cells = (col: string, kind: number, v: Json): [string, SQLInputValue][] => {
    if (col === 'frame') { const f = (v ?? [null, null, null, null]) as (number | null)[]; return ['x1', 'y1', 'x2', 'y2'].map((c, i) => [c, f[i] ?? null]); }
    if (kind === -1) { const x = id(v); return [['rec_table', x.t], ['rec_id', x.id]]; }
    if (v !== null && typeof v === 'object') return [[col, id(v).id]];
    return [[col, BLOBS.has(col) && typeof v === 'string' ? Buffer.from(v, 'hex') : v]];
  };
  const fixedOf = (t: number, x: string): [string, SQLInputValue][] => {
    const v = JSON.parse(x) as Json[];
    return Object.entries(SPECS.get(t)!.fixed).flatMap(([c, k], i) => cells(c, k, v[i + 1] ?? null));
  };
  const update = (t: number, rowId: number, set: [string, SQLInputValue][]): void => { if (set.length) db.prepare(`UPDATE ${SPECS.get(t)!.sql} SET ${set.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...set.map(([, v]) => v), rowId); };
  const redated = new Set<number>();
  const moved: number[] = [];

  // a deleted place takes the places in it along: those that stay let go of it first
  for (const [guid, slots] of to) if (from.has(guid) && tableOf(slots.get('x')) === RecTable.Place && from.get(guid)!.get('c:parent_id') !== slots.get('c:parent_id')) db.prepare('UPDATE Places SET parent_id = NULL WHERE id = ?').run(ids.get(guid)!.id);
  const drop = (guid: string): void => {
    const o = ids.get(guid)!;
    db.prepare(`DELETE FROM ${SPECS.get(o.t)!.sql} WHERE id = ?`).run(o.id);
    ids.delete(guid);
  };
  // links first: a record they hang on may go too, and takes them along
  const leaving = byTable([...from.keys()].filter((g) => !to.has(g)), from).reverse();
  const schema = leaving.filter((g) => SCHEMA.has(tableOf(from.get(g)!.get('x'))));
  for (const guid of leaving) if (!schema.includes(guid)) drop(guid);
  const fresh = byTable([...to.keys()].filter((g) => !from.has(g)), to);
  const isNew = new Set(fresh);
  for (const guid of fresh) {
    const slots = to.get(guid)!;
    const t = tableOf(slots.get('x'));
    const e = extra(guid);
    const row = new Map<string, SQLInputValue>([...Object.entries(e?.row ?? {}), ...fixedOf(t, slots.get('x')!)]);
    if (t === RecTable.Participation) {
      // the role is needed at once, everything else comes with the other facts
      const [, ev, person] = JSON.parse(slots.get('x')!) as [number, { '@': string }, { '@': string }];
      const role = Number(cells('er_id', RecTable.EventRole, JSON.parse(slots.get('c:er_id')!) as Json)[0]![1]);
      const [eId, pId] = [id(ev).id, id(person).id];
      row.set('er_id', role);
      if (!(isNew.has(ev['@']) && isNew.has(person['@']))) {
        if (!isNew.has(person['@'])) row.set('e_ord', eOrdFor(db, pId, eId, role, true));
        if (!isNew.has(ev['@'])) row.set('p_ord', pOrdFor(db, eId, role));
        redated.add(eId);
      }
    }
    if (t === RecTable.EventType) row.set('ord', Number(JSON.parse(slots.get('c:ord') ?? '0')));
    if (t === RecTable.Document) row.set('path', JSON.parse(slots.get('c:path') ?? '""') as string);
    const link = LINKS[t];
    if (link) {
      const [table, owner, inOwner, inTarget] = link;
      // after what is there already, on both ends
      row.set(inOwner, Number(db.prepare(`SELECT COALESCE(MAX(${inOwner}), 0) + 1 AS n FROM ${table} WHERE ${owner} = ?`).get(row.get(owner)!)!.n));
      row.set(inTarget, Number(db.prepare(`SELECT COALESCE(MAX(${inTarget}), 0) + 1 AS n FROM ${table} WHERE rec_table = ? AND rec_id = ?`).get(row.get('rec_table')!, row.get('rec_id')!)!.n));
    }
    const names = [...row.keys()];
    const rowId = Number(db.prepare(names.length ? `INSERT INTO ${SPECS.get(t)!.sql} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})` : `INSERT INTO ${SPECS.get(t)!.sql} DEFAULT VALUES`).run(...row.values()).lastInsertRowid);
    db.prepare('UPDATE Recs SET guid = ? WHERE rec_table = ? AND rec_id = ?').run(Buffer.from(guid, 'hex'), t, rowId);
    if (e) db.prepare('UPDATE Recs SET di = ?, de = ? WHERE rec_table = ? AND rec_id = ?').run(e.di, e.de, t, rowId);
    ids.set(guid, { t, id: rowId });
  }

  const groups = new Set<string>();
  const empty: Slots = new Map();
  for (const [guid, slots] of to) {
    const was = from.get(guid) ?? empty;
    const { t, id: rowId } = ids.get(guid)!;
    const spec = SPECS.get(t)!;
    let changed = false;
    for (const slot of new Set([...was.keys(), ...slots.keys()])) {
      const v = slots.get(slot) ?? null;
      if (v === (was.get(slot) ?? null)) continue;
      changed = true;
      const json = v === null ? null : (JSON.parse(v) as Json);
      if (slot === 'x') { if (was.size > 0) update(t, rowId, fixedOf(t, v!)); } else if (slot === 'c:group') groups.add(guid);
      else if (slot.startsWith('c:')) { const col = slot.slice(2); update(t, rowId, cells(col, spec.cols[col]!, json)); if (col === 'er_id') moved.push(rowId); } else if (slot === 'conf' || slot === 'trust' || slot === 'fav') db.prepare(`UPDATE Recs SET ${slot === 'fav' ? 'fav' : `l${slot}`} = ? WHERE rec_table = ? AND rec_id = ?`).run(json as number | null, t, rowId);
      else setField(slot.slice(2), t, rowId, v);
    }
    if (changed && from.has(guid)) db.prepare('UPDATE Recs SET de = CURRENT_TIMESTAMP WHERE rec_table = ? AND rec_id = ?').run(t, rowId);
  }
  function setField(name: string, t: number, rowId: number, v: string | null): void {
    const f = /^\d{1,9}$/.test(name) ? Number(name) : id({ '@': name }).id;
    for (const table of VALUES) db.prepare(`DELETE FROM ${table} WHERE rec_table = ? AND rec_id = ? AND f_id = ?`).run(t, rowId, f);
    if (t === RecTable.Event && f === 29) redated.add(rowId);
    for (const x of v === null ? [] : (JSON.parse(v) as { s?: string | null; d?: (number | null)[]; n?: (number | null)[]; r?: Json; l?: string; c?: number; q?: number }[])) {
      const base = [f, t, rowId, x.c ?? null, x.q ?? null] as const;
      const head = 'f_id, rec_table, rec_id, lconf, ltrust';
      if (x.d) db.prepare(`INSERT INTO ValuesDates (${head}, ${DATE_COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?${', ?'.repeat(DATE_COLUMNS.length)})`).run(...base, ...x.d);
      else if (x.n) db.prepare(`INSERT INTO ValuesNum (${head}, vnum, vnum2) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...base, x.n[0] ?? null, x.n[1] ?? null);
      else if ('r' in x) { const to_ = typeof x.r === 'object' && x.r !== null ? id(x.r) : null; if (!to_) throw new ProjectError('merge: a link leads nowhere'); db.prepare(`INSERT INTO ValuesLinks (${head}, vlink_table, vlink_id) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...base, to_.t, to_.id); } else db.prepare(`INSERT INTO ValuesStr (${head}, lang, vstr) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(...base, x.l ?? null, x.s ?? null);
    }
  }
  // only now: what stays has let go of its role and of the values of its fields
  for (const guid of schema) drop(guid);
  // places «the same as» one another: every place names the first of its group
  if (groups.size > 0) {
    db.exec('UPDATE Places SET group_id = NULL');
    const number = new Map<string, number>();
    for (const [guid, slots] of to) { const v = slots.get('c:group'); if (!v) continue; if (!number.has(v)) number.set(v, number.size + 1); db.prepare('UPDATE Places SET group_id = ? WHERE id = ?').run(number.get(v)!, ids.get(guid)!.id); }
  }
  for (const rowId of moved) { const r = db.prepare('SELECT e_id, er_id FROM EventDetails WHERE id = ?').get(rowId) as { e_id: number; er_id: number }; db.prepare('UPDATE EventDetails SET p_ord = ? WHERE id = ?').run(pOrdFor(db, r.e_id, r.er_id, rowId), rowId); }
  // the dates came after the rows
  for (const e of redated) repositionEvent(db, e);

  const now = readFacts(db);
  const wrong = [...to].find(([g, slots]) => { const have = now.get(g); return !have || have.size !== slots.size || [...slots].some(([s, v]) => have.get(s) !== v); });
  if (wrong || now.size !== to.size) throw new ProjectError(`merge: the written tree differs from the agreed one (${wrong ? `${tableOf(wrong[1].get('x'))} ${[...wrong[1]].find(([s, v]) => now.get(wrong[0])?.get(s) !== v)?.[0] ?? 'extra'}` : 'records'})`);
}
