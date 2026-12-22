import type { DatabaseSync } from 'node:sqlite';
import { AtdbFormatError } from './errors.ts';
import type { AtdbHandle } from './open.ts';
import { RecTable } from './rec-tables.ts';
import type { FieldValue, GeneryLayer, RecMeta, RecRef } from './genery-layer.ts';

type Row = Record<string, unknown>;
type ObjectKey = Exclude<keyof GeneryLayer, 'values'>;

export type SchemaKey = 'eventTypes' | 'eventRoles' | 'fields';
export const SCHEMA_KEYS: readonly SchemaKey[] = ['eventTypes', 'eventRoles', 'fields'];

/** Layer key -> SQL table name; every object table of schema v8. */
export const LAYER_TABLES: Record<ObjectKey, string> = {
  persons: 'Persons',
  events: 'Events',
  participations: 'EventDetails',
  eventTypes: 'EventTypes',
  eventRoles: 'EventRoles',
  fields: 'Fields',
  places: 'Places',
  sources: 'Sources',
  citations: 'SourceDetails',
  documents: 'Documents',
  documentLinks: 'DocumentDetails',
  clans: 'Families',
  tasks: 'Tasks',
  taskLinks: 'TaskDetails',
};

const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const req = (v: unknown, what: string): number => {
  if (v === null || v === undefined) throw new AtdbFormatError(`missing ${what}`);
  return Number(v);
};
const str = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const bool = (v: unknown): boolean => v !== null && v !== undefined && Number(v) !== 0;
const hex = (v: unknown): string => Buffer.from(v as Uint8Array).toString('hex');

function loadRecs(db: DatabaseSync): Map<string, RecMeta> {
  const map = new Map<string, RecMeta>();
  const rows = db
    .prepare('SELECT rec_table, rec_id, guid, di, de, lconf, ltrust, fav FROM Recs')
    .all() as Row[];
  for (const r of rows) {
    const meta: RecMeta = {
      recTable: Number(r.rec_table),
      recId: Number(r.rec_id),
      guid: hex(r.guid),
      created: String(r.di),
      edited: str(r.de),
      conf: num(r.lconf),
      trust: num(r.ltrust),
      favorite: bool(r.fav),
    };
    map.set(`${meta.recTable}:${meta.recId}`, meta);
  }
  return map;
}

export function readGeneryLayer(handle: AtdbHandle): GeneryLayer {
  const { db } = handle;
  const recs = loadRecs(db);
  const meta = (recTable: number, id: unknown): RecMeta => {
    const recId = Number(id);
    const m = recs.get(`${recTable}:${recId}`);
    if (!m) throw new AtdbFormatError(`no Recs row for rec_table=${recTable} rec_id=${recId}`);
    return m;
  };
  const schema = (recTable: number, id: unknown) => {
    const ref = { recTable, recId: Number(id) };
    const m = recs.get(`${recTable}:${ref.recId}`) ?? null;
    return { ref, meta: m, builtIn: m === null };
  };
  const all = (sql: string) => db.prepare(sql).all() as Row[];
  const ref = (t: unknown, id: unknown): RecRef => ({ recTable: req(t, 'rec_table'), recId: req(id, 'rec_id') });

  const values: FieldValue[] = [];
  for (const r of all('SELECT * FROM ValuesStr ORDER BY id')) {
    values.push({
      kind: 'str', id: Number(r.id), fieldId: Number(r.f_id), owner: ref(r.rec_table, r.rec_id),
      conf: num(r.lconf), trust: num(r.ltrust), lang: str(r.lang), text: str(r.vstr),
    });
  }
  for (const r of all('SELECT * FROM ValuesDates ORDER BY id')) {
    values.push({
      kind: 'date', id: Number(r.id), fieldId: Number(r.f_id), owner: ref(r.rec_table, r.rec_id),
      conf: num(r.lconf), trust: num(r.ltrust),
      first: { d: num(r.d), m: num(r.m), y: num(r.y) },
      second: { d: num(r.d2), m: num(r.m2), y: num(r.y2) },
      calendar: num(r.calendar), calendar2: num(r.calendar2), dateType: num(r.type),
      sort: [num(r.sort), num(r.sort2), num(r.sort3), num(r.sort4)],
    });
  }
  for (const r of all('SELECT * FROM ValuesNum ORDER BY id')) {
    values.push({
      kind: 'num', id: Number(r.id), fieldId: Number(r.f_id), owner: ref(r.rec_table, r.rec_id),
      conf: num(r.lconf), trust: num(r.ltrust), num: num(r.vnum), num2: num(r.vnum2),
    });
  }
  for (const r of all('SELECT * FROM ValuesLinks ORDER BY id')) {
    values.push({
      kind: 'link', id: Number(r.id), fieldId: Number(r.f_id), owner: ref(r.rec_table, r.rec_id),
      conf: num(r.lconf), trust: num(r.ltrust), link: ref(r.vlink_table, r.vlink_id),
    });
  }

  return {
    persons: all('SELECT id, sex FROM Persons ORDER BY id').map((r) => ({
      meta: meta(RecTable.Person, r.id), sex: num(r.sex),
    })),
    events: all('SELECT id, et_id FROM Events ORDER BY id').map((r) => ({
      meta: meta(RecTable.Event, r.id), eventTypeId: req(r.et_id, 'Events.et_id'),
    })),
    participations: all('SELECT * FROM EventDetails ORDER BY id').map((r) => ({
      meta: meta(RecTable.Participation, r.id),
      personId: req(r.p_id, 'EventDetails.p_id'), eventId: req(r.e_id, 'EventDetails.e_id'),
      roleId: req(r.er_id, 'EventDetails.er_id'), orderInPerson: num(r.e_ord), orderInEvent: num(r.p_ord),
    })),
    eventTypes: all('SELECT id, ord FROM EventTypes ORDER BY id').map((r) => ({
      ...schema(RecTable.EventType, r.id), order: req(r.ord, 'EventTypes.ord'),
    })),
    eventRoles: all('SELECT * FROM EventRoles ORDER BY id').map((r) => ({
      ...schema(RecTable.EventRole, r.id), eventTypeId: num(r.et_id), maxCount: num(r.maxcount),
      order: num(r.ord), roleType: num(r.roletype), isMain: bool(r.ismain),
    })),
    fields: all('SELECT id, tablecode, datatype, area, defval, noautofill, et_id, et_ord FROM Fields ORDER BY id').map((r) => ({
      ...schema(RecTable.Field, r.id), tableCode: req(r.tablecode, 'Fields.tablecode'),
      dataType: num(r.datatype), area: str(r.area), defaultValue: num(r.defval),
      noAutofill: bool(r.noautofill), eventTypeId: num(r.et_id), eventTypeOrder: num(r.et_ord),
    })),
    places: all('SELECT id, parent_id, group_id, maskfull, maskshort FROM Places ORDER BY id').map((r) => ({
      meta: meta(RecTable.Place, r.id), parentId: num(r.parent_id), groupId: num(r.group_id),
      maskFull: num(r.maskfull), maskShort: num(r.maskshort),
    })),
    sources: all('SELECT id, stype FROM Sources ORDER BY id').map((r) => ({
      meta: meta(RecTable.Source, r.id), sourceType: num(r.stype),
    })),
    citations: all('SELECT * FROM SourceDetails ORDER BY id').map((r) => ({
      meta: meta(RecTable.Citation, r.id), sourceId: req(r.s_id, 'SourceDetails.s_id'),
      target: ref(r.rec_table, r.rec_id), orderInSource: num(r.s_ord), orderInTarget: num(r.rec_ord),
    })),
    documents: all('SELECT id, path FROM Documents ORDER BY id').map((r) => ({
      meta: meta(RecTable.Document, r.id), path: String(r.path),
    })),
    documentLinks: all('SELECT id, d_id, rec_table, rec_id, d_ord, rec_ord, ismain, x1, y1, x2, y2 FROM DocumentDetails ORDER BY id').map((r) => ({
      meta: meta(RecTable.DocumentLink, r.id), documentId: req(r.d_id, 'DocumentDetails.d_id'),
      target: ref(r.rec_table, r.rec_id), orderInDocument: num(r.d_ord), orderInTarget: num(r.rec_ord),
      isMain: bool(r.ismain),
      frame: r.x1 === null ? null : { x1: Number(r.x1), y1: Number(r.y1), x2: Number(r.x2), y2: Number(r.y2) },
    })),
    clans: all('SELECT id, color FROM Families ORDER BY id').map((r) => ({
      meta: meta(RecTable.Clan, r.id), color: num(r.color),
    })),
    tasks: all('SELECT id FROM Tasks ORDER BY id').map((r) => ({ meta: meta(RecTable.Task, r.id) })),
    taskLinks: all('SELECT * FROM TaskDetails ORDER BY id').map((r) => ({
      meta: meta(RecTable.TaskLink, r.id), taskId: req(r.t_id, 'TaskDetails.t_id'),
      target: ref(r.rec_table, r.rec_id), orderInTask: num(r.t_ord), orderInTarget: num(r.rec_ord),
    })),
    values,
  };
}
