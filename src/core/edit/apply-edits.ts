import { HumanFactError, signed, UNKNOWN } from '../rodo/sign.ts';
import type { HumanFact, Signature } from '../rodo/sign.ts';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { RecTable } from '../atdb/rec-tables.ts';
import { WorkspaceError } from '../workspace/errors.ts';
import { eventDisplayName } from '../workspace/display-names.ts';
import { eOrdFor, mayStayInRole, pOrdFor, positionStillValid, rankOf, repositionEvent } from '../workspace/event-order.ts';
import { crlf, cardInsertDe, deleteObject, editObject, guidOf, insertObject, refOf, setDate, setLink, setStr } from '../workspace/genery-write.ts';
import type { RecRef } from '../workspace/genery-write.ts';
import { birthEventOf, checkParticipation, checkRole, insertParticipation, setParentTx } from '../workspace/ops-event.ts';
import { checkSexAgainstRoles, deletePersonTx } from '../workspace/ops-person.ts';
import { runOperation } from '../workspace/workspace.ts';
import type { Workspace } from '../workspace/workspace.ts';
import type { Edit, EditBatch, EditCols, EditResult, EditTable, EditValue, LinkKind, Target } from '../../model/edits.ts';
import { F, FIRST_USER_ID, STORAGE, fieldTypeOf } from '../../model/fields.ts';

const TABLES: Record<EditTable, { sql: string; code: number }> = {
  person: { sql: 'Persons', code: RecTable.Person },
  event: { sql: 'Events', code: RecTable.Event },
  place: { sql: 'Places', code: RecTable.Place },
  source: { sql: 'Sources', code: RecTable.Source },
  document: { sql: 'Documents', code: RecTable.Document },
  clan: { sql: 'Families', code: RecTable.Clan },
  task: { sql: 'Tasks', code: RecTable.Task },
  eventType: { sql: 'EventTypes', code: RecTable.EventType },
  eventRole: { sql: 'EventRoles', code: RecTable.EventRole },
  field: { sql: 'Fields', code: RecTable.Field },
};
const BY_CODE = new Map(Object.values(TABLES).map((t) => [t.code, t.sql]));

/** Link tables: owner column, order inside the object, order inside the source/document/task. */
const LINKS: Record<LinkKind, { sql: string; code: number; main: string; mainCode: number; inObject: string; dateField: number }> = {
  source: { sql: 'SourceDetails', code: RecTable.Citation, main: 's_id', mainCode: RecTable.Source, inObject: 's_ord', dateField: F.DocDate },
  document: { sql: 'DocumentDetails', code: RecTable.DocumentLink, main: 'd_id', mainCode: RecTable.Document, inObject: 'd_ord', dateField: F.DocDate },
  task: { sql: 'TaskDetails', code: RecTable.TaskLink, main: 't_id', mainCode: RecTable.Task, inObject: 't_ord', dateField: F.TaskDue },
};
const LINK_BY_CODE = new Map(Object.values(LINKS).map((l) => [l.code, l]));

const refKey = (r: RecRef): string => `${r.recTable}:${r.recId}`;

class Batch {
  readonly refs: Record<string, string> = {};
  /** Objects whose card is "saved" by this batch: one Log/de update each, at the end. */
  private readonly touched = new Map<string, RecRef>();
  private readonly created = new Set<string>();
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Recs has no index on guid, and an import resolves tens of thousands of them. */
  private readonly byGuid = new Map<string, RecRef>();

  resolve(t: Target): RecRef {
    const guid = t.startsWith('$') ? this.refs[t.slice(1)] : t;
    if (!guid) throw new WorkspaceError(`unknown reference ${t}`);
    const known = this.byGuid.get(guid);
    // the row may have been deleted by an earlier edit of the batch
    if (known && this.db.prepare('SELECT 1 AS ok FROM Recs WHERE rec_table = ? AND rec_id = ? AND guid = ?').get(known.recTable, known.recId, Buffer.from(guid, 'hex'))) return known;
    const found = refOf(this.db, guid);
    this.byGuid.set(guid, found);
    return found;
  }

  expect(t: Target, code: number, what: string): number {
    const r = this.resolve(t);
    if (r.recTable !== code) throw new WorkspaceError(`object ${t} is not ${what}`);
    return r.recId;
  }

  /** Values of a link row belong to the card of the object it hangs on. */
  touch(r: RecRef): void {
    const link = LINK_BY_CODE.get(r.recTable);
    if (link) {
      const o = this.db.prepare(`SELECT rec_table, rec_id FROM ${link.sql} WHERE id = ?`).get(r.recId) as { rec_table: number; rec_id: number };
      return this.touch({ recTable: o.rec_table, recId: o.rec_id });
    }
    if (r.recTable === RecTable.Participation) {
      const o = this.db.prepare('SELECT e_id FROM EventDetails WHERE id = ?').get(r.recId) as { e_id: number };
      return this.touch({ recTable: RecTable.Event, recId: o.e_id });
    }
    if (!this.created.has(refKey(r))) this.touched.set(refKey(r), r);
  }

  finish(): void {
    for (const r of this.touched.values()) {
      const alive = this.db.prepare('SELECT 1 AS ok FROM Recs WHERE rec_table = ? AND rec_id = ?').get(r.recTable, r.recId);
      if (alive) editObject(this.db, r.recTable, r.recId);
    }
  }

  columns(cols: EditCols, self: RecRef | null): Record<string, SQLInputValue> {
    const db = this.db;
    const out: Record<string, SQLInputValue> = {};
    for (const [k, v] of Object.entries(cols)) {
      if (v === undefined) continue;
      switch (k as keyof EditCols) {
        case 'sex':
          if (self) checkSexAgainstRoles(db, self.recId, cols.sex ?? null);
          out.sex = cols.sex ?? null;
          break;
        case 'eventType': {
          if (!db.prepare('SELECT 1 AS ok FROM EventTypes WHERE id = ?').get(cols.eventType!)) throw new WorkspaceError(`unknown event type ${cols.eventType}`);
          if (self && self.recTable === RecTable.Event && db.prepare('SELECT 1 AS ok FROM EventDetails WHERE e_id = ?').get(self.recId)) {
            throw new WorkspaceError('the type of an event with participants cannot be changed');
          }
          out.et_id = cols.eventType!;
          break;
        }
        case 'parent': {
          const id = cols.parent ? this.expect(cols.parent, RecTable.Place, 'a place') : null;
          // a damaged file may hold a ring of places
          const seen = new Set<number>();
          for (let p = id; p !== null && !seen.has(p); ) {
            seen.add(p);
            if (self && p === self.recId) throw new WorkspaceError('a place cannot be inside itself');
            p = (db.prepare('SELECT parent_id FROM Places WHERE id = ?').get(p) as { parent_id: number | null }).parent_id;
          }
          out.parent_id = id;
          break;
        }
        case 'sameAs': {
          if (!cols.sameAs) { out.group_id = null; break; }
          const id = this.expect(cols.sameAs, RecTable.Place, 'a place');
          let g = (db.prepare('SELECT group_id FROM Places WHERE id = ?').get(id) as { group_id: number | null }).group_id;
          if (g === null) {
            g = Number((db.prepare('SELECT COALESCE(MAX(group_id), 0) + 1 AS n FROM Places').get() as { n: number }).n);
            db.prepare('UPDATE Places SET group_id = ? WHERE id = ?').run(g, id);
            this.touch({ recTable: RecTable.Place, recId: id });
          }
          out.group_id = g;
          break;
        }
        case 'maskFull': out.maskfull = cols.maskFull ?? null; break;
        case 'maskShort': out.maskshort = cols.maskShort ?? null; break;
        case 'color': out.color = cols.color ?? null; break;
        case 'sourceType': out.stype = cols.sourceType || null; break;
        case 'path': {
          const path = cols.path!;
          if (path === '' || path.startsWith('/') || path.split(/[\\/]/).includes('..')) throw new WorkspaceError('bad document path');
          out.path = path;
          break;
        }
        case 'order': out.ord = cols.order!; break;
        case 'tableCode': out.tablecode = cols.tableCode!; break;
        case 'dataType': out.datatype = cols.dataType!; break;
        case 'area': out.area = cols.area ?? null; break;
        case 'noAutofill': out.noautofill = cols.noAutofill ? 1 : null; break;
        case 'maxOne': out.maxcount = cols.maxOne ? 1 : null; break;
        case 'roleType': out.roletype = cols.roleType!; break;
        case 'isMain': out.ismain = cols.isMain ? 1 : 0; break;
        default: throw new WorkspaceError(`unknown column ${k}`);
      }
    }
    return out;
  }

  create(e: Extract<Edit, { op: 'create' }>): void {
    const db = this.db;
    const t = TABLES[e.table];
    const cols = this.columns(e.cols ?? {}, null);
    if (e.table === 'eventRole') {
      cols.ord = Number((db.prepare('SELECT COALESCE(MAX(ord), 0) + 1 AS n FROM EventRoles WHERE et_id IS ?').get(cols.et_id ?? null) as { n: number }).n);
      const names = Object.keys(cols);
      const id = Number(db.prepare(`INSERT INTO EventRoles (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => cols[n]!)).lastInsertRowid);
      const ref = { recTable: t.code, recId: id };
      this.refs[e.ref] = guidOf(db, ref);
      this.created.add(refKey(ref));
      return;
    }
    if (e.table === 'eventType') cols.ord ??= 300;
    if (e.table === 'place') { cols.maskfull ??= this.defaultMask(cols.parent_id as number | null | undefined); cols.maskshort ??= 1; }
    if (e.table === 'field') {
      cols.et_ord ??= Number((db.prepare('SELECT COALESCE(MAX(et_ord), 0) + 1 AS n FROM Fields WHERE tablecode = ?').get(cols.tablecode ?? 0) as { n: number }).n);
    }
    const made = insertObject(db, t.sql, cols);
    if (e.table !== 'eventType' && e.table !== 'field') cardInsertDe(db, made.recTable, made.recId);
    this.refs[e.ref] = made.guid;
    this.byGuid.set(made.guid, { recTable: made.recTable, recId: made.recId });
    this.created.add(refKey(made));
  }

  /** All levels up to the root, as Genery's own import does. */
  private defaultMask(parentId: number | null | undefined): number {
    let mask = 1;
    const seen = new Set<number>();
    for (let p = parentId ?? null; p !== null && !seen.has(p); ) {
      seen.add(p);
      mask = (mask << 1) + 1;
      p = (this.db.prepare('SELECT parent_id FROM Places WHERE id = ?').get(p) as { parent_id: number | null }).parent_id;
    }
    return mask;
  }

  delete(t: Target): void {
    const db = this.db;
    const r = this.resolve(t);
    if (r.recTable === RecTable.Person) return deletePersonTx(db, r.recId);
    if (r.recTable === RecTable.Event) return deleteObject(db, 'Events', r.recTable, r.recId, eventDisplayName(db, r.recId));
    const schema = r.recTable === RecTable.EventType || r.recTable === RecTable.EventRole || r.recTable === RecTable.Field;
    if (schema && r.recId < FIRST_USER_ID) throw new WorkspaceError('built-in types, roles and fields cannot be deleted');
    if (r.recTable === RecTable.EventRole) { db.prepare('DELETE FROM EventRoles WHERE id = ?').run(r.recId); return; }
    const sql = BY_CODE.get(r.recTable);
    if (!sql) throw new WorkspaceError(`object ${t} cannot be deleted this way`);
    if (r.recTable === RecTable.Place) this.liftPlaces(r.recId);
    const nameField = new Map<number, number>([[RecTable.Place, F.PlaceName], [RecTable.Source, F.SourceTitle], [RecTable.Document, F.DocTitle], [RecTable.Clan, F.ClanName], [RecTable.Task, F.TaskTitle], [RecTable.EventType, F.EventTypeName], [RecTable.Field, F.FieldName]]).get(r.recTable);
    const name = nameField === undefined ? undefined : (db.prepare('SELECT vstr FROM ValuesStr WHERE rec_table = ? AND rec_id = ? AND f_id = ? ORDER BY id LIMIT 1').get(r.recTable, r.recId, nameField) as { vstr: string } | undefined);
    deleteObject(db, sql, r.recTable, r.recId, name?.vstr ?? null);
  }

  /** The table would delete nested places along with a deleted one; they move one level up instead. */
  private liftPlaces(id: number): void {
    const db = this.db;
    const kids = db.prepare('SELECT id, maskfull, maskshort FROM Places WHERE parent_id = ?');
    // bit k of a mask shows the k-th ancestor; the deleted level leaves every mask below it
    const drop = (mask: number | null, k: number): number | null => (mask === null ? null : (mask & ((1 << k) - 1)) | ((mask >> (k + 1)) << k));
    const walk = (p: number, k: number): void => {
      if (k > 20) return;
      for (const c of kids.all(p) as { id: number; maskfull: number | null; maskshort: number | null }[]) {
        db.prepare('UPDATE Places SET maskfull = ?, maskshort = ? WHERE id = ?').run(drop(c.maskfull, k), drop(c.maskshort, k), c.id);
        walk(c.id, k + 1);
      }
    };
    walk(id, 1);
    db.prepare('UPDATE Places SET parent_id = (SELECT parent_id FROM Places WHERE id = ?1) WHERE parent_id = ?1').run(id);
  }

  set(t: Target, field: number, value: EditValue | null): void {
    const db = this.db;
    const o = this.resolve(t);
    const f = db.prepare('SELECT tablecode, datatype FROM Fields WHERE id = ?').get(field) as { tablecode: number; datatype: number | null } | undefined;
    const type = f ? fieldTypeOf(field, f.datatype) : null;
    if (!f || !type) throw new WorkspaceError(`field ${field} cannot be set`);
    if (f.tablecode !== o.recTable) throw new WorkspaceError(`field ${field} belongs to table ${f.tablecode}, not ${o.recTable}`);
    if (value && value.kind !== STORAGE[type]) throw new WorkspaceError(`field ${field} stores ${STORAGE[type]}, not ${value.kind}`);
    let changed: boolean;
    switch (STORAGE[type]) {
      case 'str': {
        const text = value ? (value as { text: string }).text.trim() : '';
        const old = field === F.PlaceName ? this.placeNames(o) : null;
        changed = setStr(db, o, field, text === '' ? null : text);
        // Genery builds the short name from its own field and fills it with the name; one written by hand stays
        if (changed && old && (old.short === null || old.short === old.name)) setStr(db, o, F.PlaceShort, text === '' ? null : text);
        break;
      }
      case 'date':
        changed = setDate(db, o, field, value ? (value as { date: Parameters<typeof setDate>[3] }).date : null);
        if (changed && o.recTable === RecTable.Event && field === F.EventDate) repositionEvent(db, o.recId);
        break;
      case 'link': {
        const to = value ? this.resolve((value as { to: Target }).to) : null;
        const need = type === 'place' ? RecTable.Place : type === 'clan' ? RecTable.Clan : RecTable.Person;
        if (to && to.recTable !== need) throw new WorkspaceError(`field ${field} cannot point to table ${to.recTable}`);
        changed = setLink(db, o, field, to);
        break;
      }
      case 'num':
        changed = this.setNum(o, field, type === 'coords', value as { num: number; num2?: number | null } | null);
    }
    if (changed) this.touch(o);
  }

  private placeNames(o: RecRef): { name: string | null; short: string | null } {
    const get = this.db.prepare('SELECT vstr FROM ValuesStr WHERE rec_table = ? AND rec_id = ? AND f_id = ? ORDER BY lang IS NOT NULL, id LIMIT 1');
    const of = (field: number): string | null => (get.get(o.recTable, o.recId, field) as { vstr: string | null } | undefined)?.vstr ?? null;
    return { name: of(F.PlaceName), short: of(F.PlaceShort) };
  }

  private setNum(o: RecRef, field: number, coords: boolean, v: { num: number; num2?: number | null } | null): boolean {
    const db = this.db;
    // Genery stores no row for 0 / false; a coordinate may be 0
    const want = v && (coords || v.num !== 0) ? v : null;
    if (want && (!Number.isFinite(want.num) || (coords && !Number.isFinite(want.num2 ?? NaN)))) throw new WorkspaceError('bad number');
    if (want && coords && (Math.abs(want.num) > 90 || Math.abs(want.num2!) > 180)) throw new WorkspaceError('coordinates out of range');
    const row = db.prepare('SELECT id, vnum, vnum2 FROM ValuesNum WHERE rec_table = ? AND rec_id = ? AND f_id = ? ORDER BY id').get(o.recTable, o.recId, field) as { id: number; vnum: number; vnum2: number | null } | undefined;
    const n2 = want?.num2 ?? null;
    if (!want) return row ? Number(db.prepare('DELETE FROM ValuesNum WHERE id = ?').run(row.id).changes) > 0 : false;
    if (row) return Number(db.prepare('UPDATE ValuesNum SET vnum = ?, vnum2 = ? WHERE id = ? AND (vnum IS NOT ? OR vnum2 IS NOT ?)').run(want.num, n2, row.id, want.num, n2).changes) > 0;
    db.prepare('INSERT INTO ValuesNum (f_id, rec_table, rec_id, vnum, vnum2) VALUES (?, ?, ?, ?, ?)').run(field, o.recTable, o.recId, want.num, n2);
    return true;
  }

  setCols(t: Target, cols: EditCols): void {
    const o = this.resolve(t);
    const c = this.columns(cols, o);
    const names = Object.keys(c);
    if (names.length === 0) return;
    const sql = BY_CODE.get(o.recTable);
    if (!sql) throw new WorkspaceError(`object ${t} has no such columns`);
    const vals = names.map((n) => c[n]!);
    const whole = 'parent_id' in c ? this.wholeNames(o.recId) : [];
    const res = this.db.prepare(`UPDATE ${sql} SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ? AND (${names.map((n) => `${n} IS NOT ?`).join(' OR ')})`).run(...vals, o.recId, ...vals);
    if (Number(res.changes) > 0) this.touch(o);
    for (const id of whole) {
      if (id === o.recId && 'maskfull' in c) continue;
      const { parent_id: parent } = this.db.prepare('SELECT parent_id FROM Places WHERE id = ?').get(id) as { parent_id: number | null };
      this.db.prepare('UPDATE Places SET maskfull = ? WHERE id = ?').run(this.defaultMask(parent), id);
    }
  }

  /** The place and those inside it whose full name shows every level: it must go on doing so after a move. */
  private wholeNames(id: number): number[] {
    const out: number[] = [];
    const seen = new Set<number>();
    const walk = (p: number): void => {
      if (seen.has(p)) return;
      seen.add(p);
      const row = this.db.prepare('SELECT parent_id, maskfull FROM Places WHERE id = ?').get(p) as { parent_id: number | null; maskfull: number | null };
      const all = this.defaultMask(row.parent_id);
      if (row.maskfull !== null && (row.maskfull & all) === all) out.push(p);
      for (const kid of this.db.prepare('SELECT id FROM Places WHERE parent_id = ?').all(p) as { id: number }[]) walk(kid.id);
    };
    walk(id);
    return out;
  }

  meta(e: Extract<Edit, { op: 'meta' }>): void {
    const o = this.resolve(e.target);
    const level = (n: number, dflt: number): number | null => {
      if (!Number.isInteger(n) || n < 0 || n > 10) throw new WorkspaceError('level must be 0..10');
      return n === dflt ? null : n;
    };
    const sets: [string, number | null][] = [];
    if (e.conf !== undefined) sets.push(['lconf', level(e.conf, 0)]);
    if (e.trust !== undefined) sets.push(['ltrust', level(e.trust, 10)]);
    if (e.fav !== undefined) sets.push(['fav', e.fav ? 1 : null]);
    let changed = false;
    for (const [c, v] of sets) {
      changed = Number(this.db.prepare(`UPDATE Recs SET ${c} = ? WHERE rec_table = ? AND rec_id = ? AND ${c} IS NOT ?`).run(v, o.recTable, o.recId, v).changes) > 0 || changed;
    }
    if (changed) this.touch(o);
  }

  join(e: Extract<Edit, { op: 'join' }>): void {
    const eId = this.expect(e.event, RecTable.Event, 'an event');
    const pId = this.expect(e.person, RecTable.Person, 'a person');
    checkParticipation(this.db, pId, eId, e.role);
    const id = insertParticipation(this.db, pId, eId, e.role);
    if (e.ref) this.refs[e.ref] = guidOf(this.db, { recTable: RecTable.Participation, recId: id });
    this.touch({ recTable: RecTable.Event, recId: eId });
  }

  /** New roles for people already in the event, all at once so that two may swap; what hangs on the participation stays. */
  roles(e: Extract<Edit, { op: 'roles' }>): void {
    const db = this.db;
    const eId = this.expect(e.event, RecTable.Event, 'an event');
    const rows = e.set.map(({ person, role }) => {
      const pId = this.expect(person, RecTable.Person, 'a person');
      const row = db.prepare('SELECT id, er_id AS was FROM EventDetails WHERE p_id = ? AND e_id = ?').get(pId, eId) as { id: number; was: number | null } | undefined;
      if (!row) throw new WorkspaceError('the person does not take part in the event');
      return { id: row.id, pId, role, rank: rankOf(db, eId, row.was ?? 0) };
    });
    for (const r of rows) db.prepare('UPDATE EventDetails SET er_id = ? WHERE id = ?').run(r.role, r.id);
    for (const r of rows) {
      checkRole(db, r.pId, eId, r.role, r.id);
      if (!mayStayInRole(db, eId, r.pId, r.rank)) db.prepare('UPDATE EventDetails SET e_ord = ? WHERE id = ?').run(eOrdFor(db, r.pId, eId, r.role, true), r.id);
      db.prepare('UPDATE EventDetails SET p_ord = ? WHERE id = ?').run(pOrdFor(db, eId, r.role, r.id), r.id);
    }
    this.touch({ recTable: RecTable.Event, recId: eId });
  }

  leave(e: Extract<Edit, { op: 'leave' }>): void {
    const eId = this.expect(e.event, RecTable.Event, 'an event');
    const pId = this.expect(e.person, RecTable.Person, 'a person');
    const res = this.db.prepare('DELETE FROM EventDetails WHERE p_id = ? AND e_id = ?').run(pId, eId);
    if (Number(res.changes) === 0) throw new WorkspaceError('the person does not take part in the event');
    this.touch({ recTable: RecTable.Event, recId: eId });
  }

  link(e: Extract<Edit, { op: 'link' }>): void {
    const db = this.db;
    const L = LINKS[e.kind];
    const mainId = this.expect(e.from, L.mainCode, `a ${e.kind}`);
    const to = this.resolve(e.to);
    // Genery's unique index: a document hangs on an object once
    if (e.kind === 'document' && db.prepare(`SELECT 1 FROM ${L.sql} WHERE ${L.main} = ? AND rec_table = ? AND rec_id = ?`).get(mainId, to.recTable, to.recId)) throw new WorkspaceError('the document is linked to this object before');
    const { inObject, recOrd } = this.linkOrder(L, mainId, to);
    const cols: Record<string, SQLInputValue> = { [L.main]: mainId, rec_table: to.recTable, rec_id: to.recId, [L.inObject]: inObject, rec_ord: recOrd };
    if (e.kind === 'document' && e.frame) Object.assign(cols, this.frameCols(e.frame));
    const names = Object.keys(cols);
    const id = Number(db.prepare(`INSERT INTO ${L.sql} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`).run(...names.map((n) => cols[n]!)).lastInsertRowid);
    if (e.ref) this.refs[e.ref] = guidOf(db, { recTable: L.code, recId: id });
    if (e.main) this.setMain(id, to, true);
    this.touch(to);
  }

  /** Order by the main object's date where both have one, otherwise at the end. */
  private linkOrder(L: (typeof LINKS)[LinkKind], mainId: number, to: RecRef): { inObject: number; recOrd: number } {
    const db = this.db;
    const dates = 'SELECT v.sort FROM ValuesDates v';
    // a source has no date of its own: Genery goes by the first document attached to it
    const date = L.mainCode === RecTable.Source
      ? db.prepare(`${dates} JOIN DocumentDetails d ON v.rec_table = ${RecTable.Document} AND v.rec_id = d.d_id WHERE d.rec_table = ${RecTable.Source} AND d.rec_id = ? AND v.f_id = ? ORDER BY d.d_ord, d.id LIMIT 1`)
      : db.prepare(`${dates} WHERE v.rec_table = ${L.mainCode} AND v.rec_id = ? AND v.f_id = ?`);
    const sortOf = (id: number): number | null => (date.get(id, L.dateField) as { sort: number } | undefined)?.sort ?? null;
    const own = sortOf(mainId);
    const rows = db.prepare(`SELECT id, ${L.main} AS m, ${L.inObject} AS ord FROM ${L.sql} WHERE rec_table = ? AND rec_id = ? ORDER BY ${L.inObject}, id`).all(to.recTable, to.recId) as { id: number; m: number; ord: number | null }[];
    let pos = Math.max(0, ...rows.map((r) => r.ord ?? 0)) + 1;
    if (own !== null) {
      const next = rows.find((r) => { const s = sortOf(r.m); return s !== null && s > own; });
      if (next) {
        pos = next.ord ?? 0;
        db.prepare(`UPDATE ${L.sql} SET ${L.inObject} = ${L.inObject} + 1 WHERE rec_table = ? AND rec_id = ? AND ${L.inObject} >= ?`).run(to.recTable, to.recId, pos);
      }
    }
    const recOrd = Number((db.prepare(`SELECT COALESCE(MAX(rec_ord), 0) + 1 AS n FROM ${L.sql} WHERE ${L.main} = ?`).get(mainId) as { n: number }).n);
    return { inObject: pos, recOrd };
  }

  private frameCols(f: { x1: number; y1: number; x2: number; y2: number }): Record<string, number> {
    const c = { x1: Math.min(f.x1, f.x2), y1: Math.min(f.y1, f.y2), x2: Math.max(f.x1, f.x2), y2: Math.max(f.y1, f.y2) };
    if (!Object.values(c).every((n) => Number.isFinite(n) && n >= 0 && n <= 1) || c.x1 === c.x2 || c.y1 === c.y2) throw new WorkspaceError('bad frame');
    return c;
  }

  private docLink(t: Target): { id: number; to: RecRef } {
    const id = this.expect(t, RecTable.DocumentLink, 'a document link');
    const r = this.db.prepare('SELECT rec_table, rec_id FROM DocumentDetails WHERE id = ?').get(id) as { rec_table: number; rec_id: number };
    return { id, to: { recTable: r.rec_table, recId: r.rec_id } };
  }

  frame(e: Extract<Edit, { op: 'frame' }>): void {
    const { id, to } = this.docLink(e.target);
    const c = e.frame ? this.frameCols(e.frame) : { x1: null, y1: null, x2: null, y2: null };
    this.db.prepare('UPDATE DocumentDetails SET x1 = ?, y1 = ?, x2 = ?, y2 = ?, preview = NULL, previewdate = NULL WHERE id = ?').run(c.x1, c.y1, c.x2, c.y2, id);
    this.touch(to);
  }

  private setMain(id: number, to: RecRef, main: boolean): void {
    if (main) this.db.prepare('UPDATE DocumentDetails SET ismain = NULL WHERE rec_table = ? AND rec_id = ? AND ismain IS NOT NULL').run(to.recTable, to.recId);
    this.db.prepare('UPDATE DocumentDetails SET ismain = ? WHERE id = ?').run(main ? 1 : null, id);
  }

  mainPhoto(e: Extract<Edit, { op: 'mainPhoto' }>): void {
    const { id, to } = this.docLink(e.target);
    this.setMain(id, to, e.main);
    this.touch(to);
  }

  unlink(t: Target): void {
    const r = this.resolve(t);
    const L = LINK_BY_CODE.get(r.recTable);
    if (!L) throw new WorkspaceError(`object ${t} is not a link`);
    this.touch(r);
    this.db.prepare(`DELETE FROM ${L.sql} WHERE id = ?`).run(r.recId);
  }

  moveEvent(e: Extract<Edit, { op: 'moveEvent' }>): void {
    const db = this.db;
    const pId = this.expect(e.person, RecTable.Person, 'a person');
    const eId = this.expect(e.event, RecTable.Event, 'an event');
    const rows = db.prepare('SELECT id, e_id, e_ord FROM EventDetails WHERE p_id = ? ORDER BY e_ord, id').all(pId) as { id: number; e_id: number; e_ord: number }[];
    const i = rows.findIndex((r) => r.e_id === eId);
    const a = rows[i];
    const b = rows[i + e.dir];
    if (!a) throw new WorkspaceError('the person does not take part in the event');
    if (!b) return;
    const upd = db.prepare('UPDATE EventDetails SET e_ord = ? WHERE id = ?');
    upd.run(b.e_ord, a.id);
    upd.run(a.e_ord, b.id);
    if (!positionStillValid(db, eId, pId) || !positionStillValid(db, b.e_id, pId)) throw new WorkspaceError('dates contradict this order');
    this.touch({ recTable: RecTable.Person, recId: pId });
  }

  /**
   * Moves values, links and participations of `from` onto `to` (same table). With `append`, texts
   * both sides have are joined: nobody was asked which one to keep.
   */
  private absorb(from: RecRef, to: RecRef, take: ReadonlySet<number>, append = false): void {
    const db = this.db;
    for (const t of ['ValuesStr', 'ValuesDates', 'ValuesNum', 'ValuesLinks']) {
      const rows = db.prepare(`SELECT id, f_id FROM ${t} WHERE rec_table = ? AND rec_id = ?`).all(from.recTable, from.recId) as { id: number; f_id: number }[];
      for (const r of rows) {
        const has = db.prepare(`SELECT id FROM ${t} WHERE rec_table = ? AND rec_id = ? AND f_id = ?`).get(to.recTable, to.recId, r.f_id) as { id: number } | undefined;
        if (has && append && t === 'ValuesStr' && !take.has(r.f_id)) {
          const text = (id: number): string => (db.prepare('SELECT vstr FROM ValuesStr WHERE id = ?').get(id) as { vstr: string | null }).vstr ?? '';
          const [a, b] = [text(has.id), text(r.id)];
          if (b !== '' && !crlf(a).includes(crlf(b))) db.prepare('UPDATE ValuesStr SET vstr = ? WHERE id = ?').run(a === '' ? b : `${a}\r\n${b}`, has.id);
          continue;
        }
        if (has && !take.has(r.f_id)) continue;
        if (has) db.prepare(`DELETE FROM ${t} WHERE rec_table = ? AND rec_id = ? AND f_id = ?`).run(to.recTable, to.recId, r.f_id);
        db.prepare(`UPDATE ${t} SET rec_id = ? WHERE id = ?`).run(to.recId, r.id);
      }
    }
    db.prepare('UPDATE ValuesLinks SET vlink_id = ? WHERE vlink_table = ? AND vlink_id = ?').run(to.recId, from.recTable, from.recId);
    // a document hangs on an object once: the second link gives its frame and main mark to the first
    for (const r of db.prepare('SELECT b.id, a.id AS kept, b.ismain, a.x1 AS ax, b.x1, b.y1, b.x2, b.y2 FROM DocumentDetails b JOIN DocumentDetails a ON a.d_id = b.d_id AND a.rec_table = b.rec_table AND a.rec_id = ? WHERE b.rec_table = ? AND b.rec_id = ?').all(to.recId, from.recTable, from.recId) as { id: number; kept: number; ismain: number | null; ax: number | null; x1: number | null; y1: number | null; x2: number | null; y2: number | null }[]) {
      if (r.ax === null && r.x1 !== null) db.prepare('UPDATE DocumentDetails SET x1 = ?, y1 = ?, x2 = ?, y2 = ?, preview = NULL, previewdate = NULL WHERE id = ?').run(r.x1, r.y1, r.x2, r.y2, r.kept);
      if (r.ismain && !db.prepare('SELECT 1 FROM DocumentDetails WHERE rec_table = ? AND rec_id = ? AND ismain = 1').get(to.recTable, to.recId)) db.prepare('UPDATE DocumentDetails SET ismain = 1 WHERE id = ?').run(r.kept);
      this.absorb({ recTable: RecTable.DocumentLink, recId: r.id }, { recTable: RecTable.DocumentLink, recId: r.kept }, new Set(), true);
      db.prepare('DELETE FROM DocumentDetails WHERE id = ?').run(r.id);
    }
    for (const L of Object.values(LINKS)) {
      const rows = db.prepare(`SELECT id FROM ${L.sql} WHERE rec_table = ? AND rec_id = ? ORDER BY ${L.inObject}, id`).all(from.recTable, from.recId) as { id: number }[];
      let ord = Number((db.prepare(`SELECT COALESCE(MAX(${L.inObject}), 0) AS n FROM ${L.sql} WHERE rec_table = ? AND rec_id = ?`).get(to.recTable, to.recId) as { n: number }).n);
      for (const r of rows) db.prepare(`UPDATE ${L.sql} SET rec_id = ?, ${L.inObject} = ? WHERE id = ?`).run(to.recId, ++ord, r.id);
    }
    const mains = db.prepare('SELECT id FROM DocumentDetails WHERE rec_table = ? AND rec_id = ? AND ismain = 1 ORDER BY d_ord').all(to.recTable, to.recId) as { id: number }[];
    for (const r of mains.slice(1)) db.prepare('UPDATE DocumentDetails SET ismain = NULL WHERE id = ?').run(r.id);
  }

  private levels(recTable: number, recId: number): { conf: number; trust: number } {
    const r = this.db.prepare('SELECT lconf, ltrust FROM Recs WHERE rec_table = ? AND rec_id = ?').get(recTable, recId) as { lconf: number | null; ltrust: number | null };
    return { conf: r.lconf ?? 0, trust: r.ltrust ?? 10 };
  }
  /** `to` becomes at least as private as `from`: it now holds what was written there. */
  private shareConf(from: RecRef, to: RecRef): void {
    const [a, b] = [this.levels(to.recTable, to.recId).conf, this.levels(from.recTable, from.recId).conf];
    if (b > a) this.meta({ op: 'meta', target: guidOf(this.db, to), conf: b });
  }

  /** Two rows of one person in one event become one; the comment to the participation stays. */
  private absorbPart(from: number, to: number, eventTrust: number | null = null): void {
    const [a, b] = [this.levels(RecTable.Participation, to), this.levels(RecTable.Participation, from)];
    // both rows say the same thing: the better proven one holds, the stricter privacy too
    this.meta({ op: 'meta', target: guidOf(this.db, { recTable: RecTable.Participation, recId: to }), conf: Math.max(a.conf, b.conf), trust: Math.max(a.trust, Math.min(b.trust, eventTrust ?? 10)) });
    this.absorb({ recTable: RecTable.Participation, recId: from }, { recTable: RecTable.Participation, recId: to }, new Set(), true);
  }

  mergePersons(e: Extract<Edit, { op: 'mergePersons' }>): void {
    const db = this.db;
    const keep = this.expect(e.keep, RecTable.Person, 'a person');
    const drop = this.expect(e.drop, RecTable.Person, 'a person');
    if (keep === drop) throw new WorkspaceError('cannot merge a person with themselves');
    const sexOf = (id: number) => (db.prepare('SELECT sex FROM Persons WHERE id = ?').get(id) as { sex: number | null }).sex;
    const [ks, ds] = [sexOf(keep), sexOf(drop)];
    if ((ks === 1 || ks === 2) && (ds === 1 || ds === 2) && ks !== ds) throw new WorkspaceError('the two people have different sex');
    if (ks !== 1 && ks !== 2 && (ds === 1 || ds === 2)) db.prepare('UPDATE Persons SET sex = ? WHERE id = ?').run(ds, keep);

    // One birth and one death: the dropped person's event melts into the kept one's.
    for (const role of [1, 4]) {
      const ev = (p: number) => (role === 1 ? birthEventOf(db, p) : ((db.prepare('SELECT e_id FROM EventDetails WHERE p_id = ? AND er_id = 4 ORDER BY e_ord LIMIT 1').get(p) as { e_id: number } | undefined)?.e_id ?? null));
      const a = ev(keep);
      const b = ev(drop);
      if (a === null || b === null || a === b) continue;
      const others = db.prepare('SELECT id, p_id, er_id FROM EventDetails WHERE e_id = ? AND p_id <> ?').all(b, drop) as { id: number; p_id: number; er_id: number }[];
      const partOf = (event: number, p: number) => (db.prepare('SELECT id FROM EventDetails WHERE e_id = ? AND p_id = ?').get(event, p) as { id: number }).id;
      const bTrust = this.levels(RecTable.Event, b).trust;
      for (const o of others) {
        if (o.p_id === keep) throw new WorkspaceError('the two people are parent and child');
        const inA = db.prepare('SELECT p_id FROM EventDetails WHERE e_id = ? AND (p_id = ? OR (er_id = ? AND er_id IN (2, 3)))').get(a, o.p_id, o.er_id) as { p_id: number } | undefined;
        if (inA) {
          if (inA.p_id !== o.p_id) throw new WorkspaceError('the two people have different parents; merge or unlink the parents first');
          this.absorbPart(o.id, partOf(a, o.p_id), bTrust);
          continue;
        }
        const id = insertParticipation(db, o.p_id, a, o.er_id);
        // a guess stays a guess, also when it was marked on the whole event
        const l = this.levels(RecTable.Participation, o.id);
        this.meta({ op: 'meta', target: guidOf(db, { recTable: RecTable.Participation, recId: id }), conf: l.conf, trust: Math.min(l.trust, bTrust) });
        this.absorb({ recTable: RecTable.Participation, recId: o.id }, { recTable: RecTable.Participation, recId: id }, new Set(), true);
      }
      this.absorbPart(partOf(b, drop), partOf(a, keep));
      const takeDate = e.take.includes(role === 1 ? -1 : -4);
      this.shareConf({ recTable: RecTable.Event, recId: b }, { recTable: RecTable.Event, recId: a });
      if (takeDate) this.meta({ op: 'meta', target: guidOf(db, { recTable: RecTable.Event, recId: a }), trust: bTrust });
      this.absorb({ recTable: RecTable.Event, recId: b }, { recTable: RecTable.Event, recId: a }, new Set(takeDate ? [F.EventDate, F.EventPlace] : []), true);
      repositionEvent(db, a);
      deleteObject(db, 'Events', RecTable.Event, b, eventDisplayName(db, b));
      this.touch({ recTable: RecTable.Event, recId: a });
    }
    const parts = db.prepare('SELECT id, e_id, er_id FROM EventDetails WHERE p_id = ? ORDER BY e_ord, id').all(drop) as { id: number; e_id: number; er_id: number }[];
    for (const p of parts) {
      if (db.prepare('SELECT 1 AS ok FROM EventDetails WHERE p_id = ? AND e_id = ?').get(keep, p.e_id)) {
        const roles = db.prepare('SELECT id, er_id FROM EventDetails WHERE e_id = ? AND p_id = ?').get(p.e_id, keep) as { id: number; er_id: number };
        if (roles.er_id !== p.er_id) throw new WorkspaceError('the two people play different roles in the same event');
        this.absorbPart(p.id, roles.id);
        db.prepare('DELETE FROM EventDetails WHERE id = ?').run(p.id);
        continue;
      }
      const ord = eOrdFor(db, keep, p.e_id, p.er_id, true);
      db.prepare('UPDATE EventDetails SET p_id = ?, e_ord = ? WHERE id = ?').run(keep, ord, p.id);
    }
    this.shareConf({ recTable: RecTable.Person, recId: drop }, { recTable: RecTable.Person, recId: keep });
    this.absorb({ recTable: RecTable.Person, recId: drop }, { recTable: RecTable.Person, recId: keep }, new Set(e.take));
    deleteObject(db, 'Persons', RecTable.Person, drop, null);
    this.touch({ recTable: RecTable.Person, recId: keep });
  }

  apply(e: Edit): void {
    switch (e.op) {
      case 'create': return this.create(e);
      case 'delete': return this.delete(e.target);
      case 'set': return this.set(e.target, e.field, e.value);
      case 'cols': return this.setCols(e.target, e.cols);
      case 'meta': return this.meta(e);
      case 'join': return this.join(e);
      case 'roles': return this.roles(e);
      case 'leave': return this.leave(e);
      case 'setParent': {
        const child = this.expect(e.child, RecTable.Person, 'a person');
        setParentTx(this.db, child, e.parent === null ? null : this.expect(e.parent, RecTable.Person, 'a person'), e.which);
        return;
      }
      case 'link': return this.link(e);
      case 'frame': return this.frame(e);
      case 'mainPhoto': return this.mainPhoto(e);
      case 'unlink': return this.unlink(e.target);
      case 'moveEvent': return this.moveEvent(e);
      case 'mergePersons': return this.mergePersons(e);
      default: throw new WorkspaceError(`unknown edit ${(e as { op: string }).op}`);
    }
  }
}

/** Runs the edits as one journal operation: all of them or none. */
export interface By { by?: Signature | undefined; /** The human who allowed an assistant to change human facts. */ agreed?: Signature | undefined }
export function applyEdits(ws: Workspace, batch: EditBatch, now?: Date, actor: 'owner' | 'agent' = 'owner', { by, agreed }: By = {}): EditResult {
  const at = now ?? new Date();
  // whoever does not say who they are is not taken for a human
  const who = by ?? (actor === 'agent' ? { kind: 'ai' as const, name: '', how: 'assistant' as const } : UNKNOWN);
  const { result, op } = runOperation(
    ws,
    { actor, kind: 'edit', summary: batch.summary },
    (db) => signed(db, who, at, agreed ? { agreed } : {}, () => {
      const b = new Batch(db);
      for (const e of batch.edits) b.apply(e);
      b.finish();
      return b.refs;
    }),
    at,
  );
  return { opId: op?.id ?? null, refs: result };
}

/** Which human decisions an assistant's edit would change; nothing is written. */
export function humanFactsTouched(ws: Workspace, batch: EditBatch): HumanFact[] {
  const over = new Error('dry run');
  try {
    runOperation(ws, { actor: 'agent', kind: 'edit', summary: '' }, (db) => {
      signed(db, { kind: 'ai', name: '', how: 'assistant' }, new Date(), {}, () => { const b = new Batch(db); for (const e of batch.edits) b.apply(e); b.finish(); });
      throw over;
    });
  } catch (e) {
    if (e instanceof HumanFactError) return [...e.facts];
    if (e !== over) throw e;
  }
  return [];
}
