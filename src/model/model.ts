import type { Citation, DateValue, DocumentLink, EventRole, FieldValue, GeneryLayer, Participation, RecMeta, RecRef, TaskLink } from '../core/atdb/genery-layer.ts';
import { formatGeneryDate } from '../core/atdb/dates.ts';
import type { GDate } from '../core/atdb/dates.ts';
import { BUILTIN_FIELDS, F, FIRST_USER_ID, T, USER_TYPES } from './fields.ts';
import type { FieldDef, FieldType } from './fields.ts';
import { CHILD_ROLES, EVENT_TYPE_NAMES, FEMALE_ROLES, MALE_ROLES, ROLE_NAMES, UNIVERSAL_ROLE_IDS } from './schema-names.ts';

export type RoleKind = 'none' | 'child' | 'husband' | 'wife';

/** Pair statuses, in Genery's order: a higher one wins. */
export const PairStatus = { Undefined: 0, Children: 4, BeforeMarriage: 5, Marriage: 6, UnoffMarriage: 7, Divorce: 8, UnoffDivorce: 9 } as const;

export interface Pair {
  key: string;
  husband: number | null;
  wife: number | null;
  status: number;
  /** Event ids: wedding (or church wedding, unofficial marriage) and divorce. */
  marriage: number | null;
  divorce: number | null;
  children: PairChild[];
}
export interface PairChild { person: number; event: number; adopted: boolean }

export interface FieldInfo extends FieldDef { area: string | null; order: number; user: boolean; noAutofill: boolean }

const key = (table: number, id: number): string => `${table}:${id}`;
const fkey = (table: number, id: number, field: number): string => `${table}:${id}:${field}`;
const push = <K, V>(m: Map<K, V[]>, k: K, v: V): void => { const a = m.get(k); if (a) a.push(v); else m.set(k, [v]); };
const byOrd = <X>(f: (x: X) => number | null) => (a: X, b: X): number => (f(a) ?? 0) - (f(b) ?? 0);

/** Files hold CR LF; everything above the file works with LF, and saving puts CR LF back. */
const lines = (text: string | null): string => (text ?? '').replaceAll('\r\n', '\n');

/** Indexed read-only view of a Genery file. Ids here are Genery's row ids, valid for one snapshot. */
export class Model {
  /** Guids of records with values an AI has set and no human has confirmed; only a `.rodo` knows. */
  unconfirmed: ReadonlySet<string> = new Set();
  readonly layer: GeneryLayer;
  readonly persons = new Map<number, { id: number; guid: string; sex: number | null; meta: RecMeta }>();
  readonly events = new Map<number, { id: number; guid: string; type: number; meta: RecMeta }>();
  readonly pairs = new Map<string, Pair>();
  readonly fields: FieldInfo[] = [];
  private readonly metaByGuid = new Map<string, RecMeta>();
  private readonly metaByRef = new Map<string, RecMeta>();
  private readonly values = new Map<string, FieldValue>();
  private readonly partsByPerson = new Map<number, Participation[]>();
  private readonly partsByEvent = new Map<number, Participation[]>();
  private readonly docs = new Map<string, DocumentLink[]>();
  private readonly cites = new Map<string, Citation[]>();
  private readonly tasks = new Map<string, TaskLink[]>();
  readonly roles = new Map<number, EventRole>();
  private readonly places = new Map<number, GeneryLayer['places'][number]>();
  private readonly pairsOfPerson = new Map<number, Pair[]>();
  private readonly parentPairs = new Map<number, { pair: Pair; child: PairChild }[]>();

  constructor(layer: GeneryLayer) {
    this.layer = layer;
    const groups: { meta: RecMeta | null }[][] = [layer.persons, layer.events, layer.participations, layer.eventTypes, layer.eventRoles, layer.fields, layer.places, layer.sources, layer.citations, layer.documents, layer.documentLinks, layer.clans, layer.tasks, layer.taskLinks];
    for (const g of groups) for (const o of g) if (o.meta) { this.metaByGuid.set(o.meta.guid, o.meta); this.metaByRef.set(key(o.meta.recTable, o.meta.recId), o.meta); }
    for (const v of layer.values) { const k = fkey(v.owner.recTable, v.owner.recId, v.fieldId); const was = this.values.get(k); if (!was || (was.kind === 'str' && was.lang !== null && v.kind === 'str' && v.lang === null)) this.values.set(k, v); }
    for (const p of layer.persons) this.persons.set(p.meta.recId, { id: p.meta.recId, guid: p.meta.guid, sex: p.sex, meta: p.meta });
    for (const e of layer.events) this.events.set(e.meta.recId, { id: e.meta.recId, guid: e.meta.guid, type: e.eventTypeId, meta: e.meta });
    for (const p of layer.participations) { push(this.partsByPerson, p.personId, p); push(this.partsByEvent, p.eventId, p); }
    for (const a of this.partsByPerson.values()) a.sort(byOrd((p) => p.orderInPerson));
    for (const a of this.partsByEvent.values()) a.sort(byOrd((p) => p.orderInEvent));
    // the read layer's names are swapped for d_ord/rec_ord: d_ord is the order inside the object
    for (const l of layer.documentLinks) push(this.docs, key(l.target.recTable, l.target.recId), l);
    for (const l of layer.citations) push(this.cites, key(l.target.recTable, l.target.recId), l);
    for (const l of layer.taskLinks) push(this.tasks, key(l.target.recTable, l.target.recId), l);
    for (const a of this.docs.values()) a.sort(byOrd((l) => l.orderInDocument));
    for (const a of this.cites.values()) a.sort(byOrd((l) => l.orderInSource));
    for (const a of this.tasks.values()) a.sort(byOrd((l) => l.orderInTask));
    for (const r of layer.eventRoles) this.roles.set(r.ref.recId, r);
    for (const p of layer.places) this.places.set(p.meta.recId, p);
    this.buildFields();
    this.buildPairs();
  }

  // ── objects and values ──
  meta(guid: string): RecMeta | undefined { return this.metaByGuid.get(guid); }
  metaOf(table: number, id: number): RecMeta | undefined { return this.metaByRef.get(key(table, id)); }
  guidOf(table: number, id: number): string | null { return this.metaOf(table, id)?.guid ?? null; }
  value(table: number, id: number, field: number): FieldValue | undefined { return this.values.get(fkey(table, id, field)); }
  str(table: number, id: number, field: number): string { const v = this.value(table, id, field); return v?.kind === 'str' ? lines(v.text) : ''; }
  num(table: number, id: number, field: number): number | null { const v = this.value(table, id, field); return v?.kind === 'num' ? v.num : null; }
  link(table: number, id: number, field: number): RecRef | null { const v = this.value(table, id, field); return v?.kind === 'link' ? v.link : null; }
  dateValue(table: number, id: number, field: number): DateValue | null { const v = this.value(table, id, field); return v?.kind === 'date' ? v : null; }
  date(table: number, id: number, field: number): GDate | null { const v = this.dateValue(table, id, field); return v ? toGDate(v) : null; }
  dateText(table: number, id: number, field: number): string { const d = this.date(table, id, field); return d ? formatGeneryDate(d) : ''; }
  coords(table: number, id: number, field: number): { lat: number; lon: number } | null {
    const v = this.value(table, id, field);
    return v?.kind === 'num' && v.num !== null && v.num2 !== null ? { lat: v.num, lon: v.num2 } : null;
  }

  // ── fields ──
  private buildFields(): void {
    const rows = new Map(this.layer.fields.map((f) => [f.ref.recId, f]));
    for (const f of BUILTIN_FIELDS) {
      const r = rows.get(f.id);
      if (r) this.fields.push({ ...f, area: r.area, order: r.eventTypeOrder ?? 0, user: false, noAutofill: r.noAutofill });
    }
    for (const r of this.layer.fields) {
      if (r.ref.recId < FIRST_USER_ID) continue;
      const type: FieldType | undefined = USER_TYPES.get(r.dataType ?? 12);
      if (!type) continue;
      const base = { id: r.ref.recId, table: r.tableCode, type, label: this.str(T.Field, r.ref.recId, F.FieldName) || `Поле ${r.ref.recId}`, area: r.area, order: r.eventTypeOrder ?? 999, user: true, noAutofill: r.noAutofill };
      this.fields.push(r.eventTypeId === null ? base : { ...base, eventType: r.eventTypeId });
    }
  }
  fieldsOf(table: number, eventType?: number): FieldInfo[] {
    return this.fields.filter((f) => f.table === table && (f.eventType === undefined || f.eventType === eventType));
  }
  fieldText(table: number, id: number, f: FieldDef): string {
    const v = this.value(table, id, f.id);
    if (!v) return '';
    if (v.kind === 'str') return lines(v.text);
    if (v.kind === 'date') return formatGeneryDate(toGDate(v));
    if (v.kind === 'num') return f.type === 'bool' ? (v.num ? 'да' : '') : f.type === 'coords' ? `${v.num}, ${v.num2}` : String(v.num ?? '');
    return v.link.recTable === T.Place ? this.placeName(v.link.recId) : v.link.recTable === T.Clan ? this.clanName(v.link.recId) : this.fullName(v.link.recId);
  }

  // ── names ──
  surname(p: number): string { return this.str(T.Person, p, F.Surname); }
  givenName(p: number): string { return this.str(T.Person, p, F.Name); }
  patronymic(p: number): string { return this.str(T.Person, p, F.Patronymic); }
  birthSurname(p: number): string { return this.str(T.Person, p, F.BirthSurname); }
  /** «Фамилия (девичья) Имя Отчество», with prefix and suffix. */
  fullName(p: number): string {
    const birth = this.birthSurname(p);
    const s = [this.str(T.Person, p, F.Prefix), this.surname(p), birth && birth !== this.surname(p) ? `(${birth})` : '', this.givenName(p), this.patronymic(p), this.str(T.Person, p, F.Suffix)].filter(Boolean).join(' ');
    return s || 'Без имени';
  }
  /** Birth–death years: «1880–1943», «р. 1880», «ум. 1943». */
  lifeYears(p: number): string {
    const y = (e: number | null): string => { const d = e === null ? null : this.eventDate(e); return d ? yearText(d) : ''; };
    const b = y(this.birthEvent(p));
    const dEv = this.deathEvent(p);
    const d = y(dEv);
    if (b && d) return `${b}–${d}`;
    if (b) return dEv !== null ? `${b}–?` : `р. ${b}`;
    return d ? `ум. ${d}` : '';
  }
  placeName(id: number, short = false): string {
    const mask = short ? this.places.get(id)?.maskShort : this.places.get(id)?.maskFull;
    const parts: string[] = [];
    let cur: number | null = id;
    for (let bit = 0; cur !== null && bit < 20; bit++) {
      const own: string = short ? this.str(T.Place, cur, F.PlaceShort) || this.str(T.Place, cur, F.PlaceName) : this.str(T.Place, cur, F.PlaceName);
      if (((mask ?? 0) >> bit) & 1 && own) parts.unshift(own);
      cur = this.places.get(cur)?.parentId ?? null;
    }
    return parts.join(', ') || this.str(T.Place, id, F.PlaceName) || 'Место без названия';
  }
  clanName(id: number): string { return this.str(T.Clan, id, F.ClanName) || this.str(T.Clan, id, F.ClanMale) || 'Род без названия'; }
  sourceTitle(id: number): string { return this.str(T.Source, id, F.SourceTitle) || 'Источник без названия'; }
  documentTitle(id: number): string { return this.str(T.Document, id, F.DocTitle) || (this.layer.documents.find((d) => d.meta.recId === id)?.path.split(/[\\/]/).at(-1) ?? 'Документ'); }
  taskTitle(id: number): string { return this.str(T.Task, id, F.TaskTitle) || 'Задача без названия'; }
  eventTypeName(type: number): string { return type < FIRST_USER_ID ? (EVENT_TYPE_NAMES[type] ?? `Тип ${type}`) : this.str(T.EventType, type, F.EventTypeName) || `Тип ${type}`; }
  roleName(role: number, sex: number | null = null): string {
    const b = ROLE_NAMES[role];
    if (b) return FEMALE_ROLES.has(role) || (sex === 2 && !MALE_ROLES.has(role)) ? b[1] : b[0];
    const m = this.str(T.EventRole, role, F.RoleMale);
    const f = this.str(T.EventRole, role, F.RoleFemale);
    return (sex === 2 ? f || m : m || f) || `Роль ${role}`;
  }
  /** «Свадьба, 1880» — an event as one line. */
  eventTitle(id: number): string {
    const e = this.events.get(id);
    return e ? [this.eventTypeName(e.type), this.dateText(T.Event, id, F.EventDate)].filter(Boolean).join(', ') : '';
  }
  /** Any object as one line, for links and lists. */
  title(table: number, id: number): string {
    switch (table) {
      case T.Person: return this.fullName(id);
      case T.Event: return this.eventTitle(id);
      case T.Place: return this.placeName(id);
      case T.Source: return this.sourceTitle(id);
      case T.Document: return this.documentTitle(id);
      case T.Clan: return this.clanName(id);
      case T.Task: return this.taskTitle(id);
      default: return `${table}/${id}`;
    }
  }

  // ── events ──
  eventsOf(person: number): readonly Participation[] { return this.partsByPerson.get(person) ?? []; }
  participants(event: number): readonly Participation[] { return this.partsByEvent.get(event) ?? []; }
  eventDate(event: number): GDate | null { return this.date(T.Event, event, F.EventDate); }
  eventPlace(event: number): number | null { return this.link(T.Event, event, F.EventPlace)?.recId ?? null; }
  private eventWithRole(p: number, role: number): number | null { return this.eventsOf(p).find((x) => x.roleId === role)?.eventId ?? null; }
  birthEvent(p: number): number | null { return this.eventWithRole(p, 1); }
  deathEvent(p: number): number | null { return this.eventWithRole(p, 4); }
  /** Genery's rule: alive means no «Умер» role. */
  isAlive(p: number): boolean { return this.deathEvent(p) === null; }
  /** Roles of an event type plus «Участник» and «Свидетель». */
  rolesOf(type: number): EventRole[] {
    const own = this.layer.eventRoles.filter((r) => r.eventTypeId === type && r.ref.recId !== 200).sort(byOrd((r) => r.order));
    return [...own, ...UNIVERSAL_ROLE_IDS.map((id) => this.roles.get(id)).filter((r): r is EventRole => r !== undefined)];
  }
  role(id: number): EventRole | undefined { return this.roles.get(id); }
  roleKind(id: number): RoleKind {
    if (id < FIRST_USER_ID) return CHILD_ROLES.has(id) ? 'child' : MALE_ROLES.has(id) ? 'husband' : FEMALE_ROLES.has(id) ? 'wife' : 'none';
    const t = this.roles.get(id)?.roleType ?? 0;
    return t === 1 ? 'child' : t === 0 ? 'none' : this.str(T.EventRole, id, F.RoleMale) ? 'husband' : 'wife';
  }

  // ── links to documents, sources, tasks ──
  documentsOf(table: number, id: number): readonly DocumentLink[] { return this.docs.get(key(table, id)) ?? []; }
  citationsOf(table: number, id: number): readonly Citation[] { return this.cites.get(key(table, id)) ?? []; }
  tasksOf(table: number, id: number): readonly TaskLink[] { return this.tasks.get(key(table, id)) ?? []; }
  mainPhoto(table: number, id: number): DocumentLink | null { return this.documentsOf(table, id).find((l) => l.isMain) ?? null; }

  // ── kinship ──
  private buildPairs(): void {
    for (const e of this.layer.events) {
      const id = e.meta.recId;
      let h: number | null = null;
      let w: number | null = null;
      const kids: Participation[] = [];
      for (const p of this.participants(id)) {
        const k = this.roleKind(p.roleId);
        if (k === 'husband') h ??= p.personId;
        else if (k === 'wife') w ??= p.personId;
        else if (k === 'child') kids.push(p);
      }
      if (h === null && w === null) continue;
      const k = `${h ?? 0}-${w ?? 0}`;
      let pair = this.pairs.get(k);
      if (!pair) {
        pair = { key: k, husband: h, wife: w, status: PairStatus.Undefined, marriage: null, divorce: null, children: [] };
        this.pairs.set(k, pair);
        if (h !== null) push(this.pairsOfPerson, h, pair);
        if (w !== null) push(this.pairsOfPerson, w, pair);
      }
      const up = (s: number): void => { pair!.status = Math.max(pair!.status, s); };
      switch (e.eventTypeId) {
        case 1: case 8: up(PairStatus.Children); break;
        case 26: case 27: up(PairStatus.BeforeMarriage); break;
        case 3: case 37: up(PairStatus.Marriage); if (pair.marriage === null || e.eventTypeId === 3) pair.marriage = id; break;
        case 31: up(PairStatus.UnoffMarriage); pair.marriage ??= id; break;
        case 4: up(PairStatus.Divorce); pair.divorce = id; break;
        case 36: up(PairStatus.UnoffDivorce); pair.divorce ??= id; break;
      }
      for (const c of kids) {
        const child: PairChild = { person: c.personId, event: id, adopted: e.eventTypeId === 8 };
        pair.children.push(child);
        push(this.parentPairs, c.personId, { pair, child });
      }
    }
    // children in the order Genery keeps the parents' events
    for (const pair of this.pairs.values()) {
      const parent = pair.husband ?? pair.wife!;
      const pos = new Map(this.eventsOf(parent).map((p, i) => [p.eventId, i]));
      pair.children.sort((a, b) => (pos.get(a.event) ?? 0) - (pos.get(b.event) ?? 0));
    }
    for (const [p, list] of this.pairsOfPerson) {
      const pos = new Map(this.eventsOf(p).map((x, i) => [x.eventId, i]));
      const first = (x: Pair): number => Math.min(...[x.marriage, ...x.children.map((c) => c.event)].map((e) => (e === null ? 1e9 : (pos.get(e) ?? 1e9))));
      list.sort((a, b) => first(a) - first(b));
    }
  }
  pairsOf(p: number): readonly Pair[] { return this.pairsOfPerson.get(p) ?? []; }
  /** Pairs the person is a child of: by birth first, then adoptive. */
  parentPairsOf(p: number): readonly { pair: Pair; child: PairChild }[] { return [...(this.parentPairs.get(p) ?? [])].sort((a, b) => Number(a.child.adopted) - Number(b.child.adopted)); }
  private bloodPair(p: number): Pair | null { return this.parentPairs.get(p)?.find((x) => !x.child.adopted)?.pair ?? null; }
  father(p: number): number | null { return this.bloodPair(p)?.husband ?? null; }
  mother(p: number): number | null { return this.bloodPair(p)?.wife ?? null; }
  parents(p: number): number[] { return [this.father(p), this.mother(p)].filter((x): x is number => x !== null); }
  /** Children by birth, in list order, without repeats. */
  children(p: number, adopted = false): number[] {
    const own = this.pairsOf(p).flatMap((x) => x.children).filter((c) => adopted || !c.adopted);
    const pos = new Map(this.eventsOf(p).map((x, i) => [x.eventId, i]));
    return [...new Set(own.sort((a, b) => (pos.get(a.event) ?? 0) - (pos.get(b.event) ?? 0)).map((c) => c.person))];
  }
  spouses(p: number): { person: number; pair: Pair }[] {
    return this.pairsOf(p).flatMap((pair) => { const o = pair.husband === p ? pair.wife : pair.husband; return o === null ? [] : [{ person: o, pair }]; });
  }
  /** Full and half siblings. */
  siblings(p: number): { person: number; full: boolean }[] {
    const f = this.father(p);
    const m = this.mother(p);
    const ids = new Set([...(f === null ? [] : this.children(f)), ...(m === null ? [] : this.children(m))]);
    ids.delete(p);
    return [...ids].map((s) => ({ person: s, full: f !== null && m !== null && this.father(s) === f && this.mother(s) === m }));
  }
}

export function toGDate(v: DateValue): GDate {
  return { type: v.dateType ?? 0, first: v.first, second: v.second, calendar: v.calendar ?? 0, calendar2: v.calendar2 ?? 0 };
}

/** Year of a date for compact display: «~1880», «<1900», «44 до н.э.». */
export function yearText(d: GDate): string {
  const y = d.first.y ?? d.second.y;
  if (y === null) return '';
  const mark = d.type === 1 || d.type === 6 || d.type === 7 ? '~' : d.type === 2 || d.type === 9 ? '<' : d.type === 3 || d.type === 8 ? '>' : '';
  const range = (d.type === 4 || d.type === 5 || d.type === 10) && d.second.y !== null && d.second.y !== d.first.y ? `/${d.second.y}` : '';
  return `${mark}${y}${range}${d.calendar === 2 ? ' до н.э.' : ''}`;
}

export const buildModel = (layer: GeneryLayer): Model => new Model(layer);
