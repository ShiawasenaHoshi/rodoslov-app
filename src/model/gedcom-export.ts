// GEDCOM 5.5.1 export. The layout follows Genery 6.4.2's own export (checked against a real file):
// row ids as xrefs, `_UID`, `_MARNM`, inline OBJE with `_PRIM`/`_DATE`, MAP under PLAC, custom fields
// as «label: value» lines at the top of a NOTE, then the comment (in documents after a blank line).
import { Calendar, DateType, formatGeneryDate } from '../core/atdb/dates.ts';
import type { DateParts, GDate } from '../core/atdb/dates.ts';
import type { FieldValue, Participation, RecMeta } from '../core/atdb/genery-layer.ts';
import { F, T } from './fields.ts';
import type { Model, Pair } from './model.ts';

export interface GedcomExportOptions {
  /** Ids of the people that passed the filter; all people when absent. */
  persons?: ReadonlySet<number>;
  /** false: living people become a bare INDI «Живой» with sex and family links only. */
  includeLiving: boolean;
  mainPhotosOnly: boolean;
  julianToGregorian: boolean;
  /** Hides people, events, sources, documents and values more confidential than this. */
  maxConf?: number;
  /** Hides everything less trusted than this. */
  minTrust?: number;
  dbGuid?: string | null;
  /** Folder of the attached files next to the .ged, e.g. «Family.ged.files»; Genery prefixes FILE with it. */
  filesDir?: string;
  now?: Date;
}

/** HEAD.SOUR of our files: the importer reads our and Genery's name conventions by it. */
export const RODOSLOV_SYSTEM_ID = 'Rodoslov';

// ── tables shared with the importer ──

/** Events of one person that have a GEDCOM tag of their own; the rest are EVEN + TYPE. */
export const INDI_EVENT_TAGS: Readonly<Record<number, string>> = {
  1: 'BIRT', 2: 'DEAT', 5: 'RESI', 7: 'CHR', 8: 'ADOP', 9: 'BAPM', 10: 'BARM', 11: 'BASM', 12: 'BLES', 13: 'CHRA', 14: 'CONF', 15: 'FCOM', 16: 'ORDN',
  17: 'NATU', 18: 'EMIG', 19: 'IMMI', 20: 'PROB', 21: 'WILL', 22: 'GRAD', 23: 'RETI', 32: 'EDUC', 34: 'BURI', 35: 'CREM',
};
export const FAM_EVENT_TAGS: Readonly<Record<number, string>> = {
  3: 'MARR', 4: 'DIV', 24: 'ANUL', 25: 'DIVF', 26: 'ENGA', 27: 'ENGA', 28: 'MARC', 29: 'MARL', 30: 'MARS', 37: 'MARR',
};
/** Types that share a tag with another one and are told apart by TYPE. */
export const TYPED_FAM_EVENTS: ReadonlySet<number> = new Set([26, 37]);
/** Who the event is about: these people carry it, everybody else is an `_ASSO` of theirs. */
export const PRINCIPAL_ROLE: Readonly<Record<number, number>> = { 1: 1, 2: 4, 7: 30, 8: 9, 34: 36, 35: 37 };
export const PARTICIPANT_ROLE = 26;
const WITNESS_ROLE = 27;

export const GED_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const RU_MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const RU_MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// ── dates ──

/** Julian day number of a Julian date, then back as a Gregorian one (Fliegel – Van Flandern). */
function toGregorian(p: { d: number; m: number; y: number }): DateParts {
  const a = Math.floor((14 - p.m) / 12);
  const yy = p.y + 4800 - a;
  const jdn = p.d + Math.floor((153 * (p.m + 12 * a - 3) + 2) / 5) + 365 * yy + Math.floor(yy / 4) - 32083;
  const b = jdn + 32044;
  const c = Math.floor((4 * b + 3) / 146097);
  const e = b - Math.floor((146097 * c) / 4);
  const f = Math.floor((4 * e + 3) / 1461);
  const g = e - Math.floor((1461 * f) / 4);
  const h = Math.floor((5 * g + 2) / 153);
  return { d: g - Math.floor((153 * h + 2) / 5) + 1, m: h + 3 - 12 * Math.floor(h / 10), y: 100 * c + f - 4800 + Math.floor(h / 10) };
}

function gregorianPart(p: DateParts, cal: number): [DateParts, number] {
  if (cal !== Calendar.Julian) return [p, cal];
  // a bare year or month is less precise than the 10–13 day gap, so only the mark goes
  return [p.d !== null && p.m !== null && p.y !== null ? toGregorian({ d: p.d, m: p.m, y: p.y }) : p, Calendar.Gregorian];
}

/** GEDCOM needs a year, and a month if there is a day; null when the part has no valid form. */
function gedPart(p: DateParts, cal: number): string | null {
  if (p.y === null || (p.d !== null && p.m === null)) return null;
  const text = [p.d, p.m === null ? null : GED_MONTHS[p.m - 1], p.y].filter((x) => x !== null).join(' ');
  return cal === Calendar.Julian ? `@#DJULIAN@ ${text}` : cal === Calendar.BC ? `${text} B.C.` : text;
}

function phrasePart(p: DateParts, cal: number): string {
  let s: string;
  if (p.d !== null && p.m !== null) s = `${p.d} ${RU_MONTHS_GEN[p.m - 1]}`;
  else if (p.d !== null) s = `${p.d}-е число`;
  else s = p.m !== null ? RU_MONTHS[p.m - 1]! : '';
  if (p.y !== null) s = `${s} ${p.y}`.trim();
  return cal === Calendar.Julian ? `${s} ст. ст.` : cal === Calendar.BC ? `${s} до н. э.` : s;
}

const PHRASE: Readonly<Record<number, readonly [string, string]>> = {
  [DateType.Exact]: ['', ''], [DateType.About]: ['около ', ''], [DateType.Before]: ['до ', ''], [DateType.After]: ['после ', ''],
  [DateType.Between]: ['между ', ' и '], [DateType.Or]: ['', ' или '], [DateType.Calculated]: ['вычислено ', ''], [DateType.Estimated]: ['предположительно ', ''],
  [DateType.From]: ['с ', ''], [DateType.To]: ['по ', ''], [DateType.FromTo]: ['с ', ' по '],
};

/**
 * DATE value. What GEDCOM cannot say («1880 или 1881», a day without a year) becomes a date phrase
 * in plain Russian: any program shows it, and our importer reads it back.
 */
export function gedcomDate(date: GDate, julianToGregorian = false): string {
  let { first, second, calendar, calendar2 } = date;
  if (julianToGregorian) {
    [first, calendar] = gregorianPart(first, calendar);
    [second, calendar2] = gregorianPart(second, calendar2);
  }
  const two = date.type === DateType.Between || date.type === DateType.Or || date.type === DateType.FromTo;
  const a = gedPart(first, calendar);
  const b = two ? gedPart(second, calendar2) : '';
  const [before, sep] = PHRASE[date.type] ?? ['', ''];
  const phrase = `(${before}${phrasePart(first, calendar)}${two ? sep + phrasePart(second, calendar2) : ''})`;
  if (a === null || b === null) return phrase;
  switch (date.type) {
    case DateType.About: return `ABT ${a}`;
    case DateType.Before: return `BEF ${a}`;
    case DateType.After: return `AFT ${a}`;
    case DateType.Between: return `BET ${a} AND ${b}`;
    case DateType.Or: return `INT ${a} ${phrase}`;
    case DateType.Calculated: return `CAL ${a}`;
    case DateType.Estimated: return `EST ${a}`;
    case DateType.From: return `FROM ${a}`;
    case DateType.To: return `TO ${a}`;
    case DateType.FromTo: return `FROM ${a} TO ${b}`;
    default: return a;
  }
}

/** Date as Genery writes it into document notes: partial Julian dates get «ст». */
function noteDate(d: GDate): string {
  const partial = d.calendar === Calendar.Julian && (d.first.d === null || d.first.m === null || d.first.y === null);
  return formatGeneryDate(d) + (partial ? '\u00a0ст' : '');
}

// ── lines ──

/** Genery keeps values near 70 characters; 5.5.1 allows 255 for the whole line. */
const CHUNK = 70;

function chunks(line: string): string[] {
  const out: string[] = [];
  let rest = line;
  while (rest.length > CHUNK) {
    let n = CHUNK;
    // readers trim values, so a split must have no space on either side, nor cut «@@» or a surrogate pair
    const bad = (i: number): boolean => /\s/.test(rest[i - 1]!) || /\s/.test(rest[i]!) || (rest[i - 1] === '@' && rest[i] === '@') || /[\udc00-\udfff]/.test(rest[i]!);
    while (n > 1 && bad(n)) n--;
    if (n === 1) break;
    out.push(rest.slice(0, n));
    rest = rest.slice(n);
  }
  out.push(rest);
  return out;
}

/** One value as lines; line breaks become CONT, long lines CONC. */
function textLines(level: number, tag: string, text: string): string[] {
  const out: string[] = [];
  text.replaceAll('@', '@@').split(/\r\n|\r|\n/).forEach((line, i) => {
    chunks(line).forEach((c, j) => {
      const head = j > 0 ? `${level + 1} CONC` : i > 0 ? `${level + 1} CONT` : `${level} ${tag}`;
      out.push(c === '' ? head : `${head} ${c}`);
    });
  });
  return out;
}

/** For names, titles and other one-line values. */
const oneLine = (level: number, tag: string, text: string): string[] => textLines(level, tag, text.replace(/\s*[\r\n]+\s*/g, ' ').trim());

const coord = (v: number, plus: string, minus: string): string => `${v < 0 ? minus : plus}${Math.abs(v).toFixed(6)}`;

/** `_UID` as Genery builds it: table code, creation day as int32 YYYYMMDD, the 16-byte guid; base64. */
export function generyUid(meta: RecMeta): string {
  const day = Number(meta.created.slice(0, 10).replaceAll('-', '')) || 0;
  const bytes = [meta.recTable, day & 255, (day >> 8) & 255, (day >> 16) & 255, (day >> 24) & 255];
  for (let i = 0; i < 32; i += 2) bytes.push(parseInt(meta.guid.slice(i, i + 2), 16));
  return btoa(String.fromCharCode(...bytes));
}

// ── export ──

class Exporter {
  private readonly m: Model;
  private readonly o: GedcomExportOptions;
  private readonly people = new Set<number>();
  private readonly fams: { id: number; pair: Pair; children: Pair['children'] }[] = [];
  private readonly famByKey = new Map<string, number>();
  private readonly citedSources = new Set<number>();

  constructor(m: Model, o: GedcomExportOptions) {
    this.m = m;
    this.o = o;
    for (const p of m.persons.values()) if ((!o.persons || o.persons.has(p.id)) && this.allowed(p.meta)) this.people.add(p.id);
    for (const pair of m.pairs.values()) {
      // a hidden event hides the kinship it states
      const children = pair.children.filter((c) => this.people.has(c.person) && this.eventAllowed(c.event));
      const spouses = [pair.husband, pair.wife].filter((x) => x !== null && this.people.has(x));
      if (spouses.length === 0 || (spouses.length + children.length < 2 && !this.pairEvents(pair).length)) continue;
      if (children.length === 0 && this.pairEvents(pair).length === 0) continue;
      this.fams.push({ id: this.fams.length + 1, pair, children });
      this.famByKey.set(pair.key, this.fams.length);
    }
  }

  private allowed(x: { conf: number | null; trust: number | null }): boolean {
    return (this.o.maxConf === undefined || (x.conf ?? 0) <= this.o.maxConf) && (this.o.minTrust === undefined || (x.trust ?? 10) >= this.o.minTrust);
  }
  private eventAllowed(id: number): boolean { const e = this.m.events.get(id); return e !== undefined && this.allowed(e.meta); }
  private hidden(p: number): boolean { return !this.o.includeLiving && this.m.isAlive(p); }

  // values are read only through these, so levels set on a single value are honoured everywhere
  private val(table: number, id: number, field: number): FieldValue | undefined { const v = this.m.value(table, id, field); return v && this.allowed(v) ? v : undefined; }
  private str(table: number, id: number, field: number): string { return this.val(table, id, field) ? this.m.str(table, id, field) : ''; }
  private date(table: number, id: number, field: number): GDate | null { return this.val(table, id, field) ? this.m.date(table, id, field) : null; }
  private place(table: number, id: number, field: number): number | null { return this.val(table, id, field) ? (this.m.link(table, id, field)?.recId ?? null) : null; }

  /** The whole chain from the top, whatever the display mask hides: the hierarchy must survive. */
  private placePath(id: number): string[] {
    const parts: string[] = [];
    for (let cur: number | null = id, n = 0; cur !== null && n < 20; n++) {
      const name = this.m.str(T.Place, cur, F.PlaceName);
      if (name) parts.unshift(name);
      cur = this.placeParent(cur);
    }
    return parts;
  }
  private parents: Map<number, number | null> | null = null;
  private placeParent(id: number): number | null {
    this.parents ??= new Map(this.m.layer.places.map((p) => [p.meta.recId, p.parentId]));
    return this.parents.get(id) ?? null;
  }

  /** «Label: value» lines for the fields that have no tag of their own. */
  private fieldLines(table: number, id: number, skip: ReadonlySet<number>, eventType?: number): string[] {
    const out: string[] = [];
    for (const f of this.m.fieldsOf(table, eventType)) {
      const v = skip.has(f.id) ? undefined : this.val(table, id, f.id);
      if (!v) continue;
      let text: string;
      if (v.kind === 'link' && v.link.recTable === T.Place) text = this.placePath(v.link.recId).join(', ');
      else if (v.kind === 'link' && v.link.recTable === T.Person) text = !this.people.has(v.link.recId) ? '' : this.hidden(v.link.recId) ? 'Живой' : this.m.fullName(v.link.recId);
      else if (v.kind === 'date') text = noteDate(this.m.date(table, id, f.id)!);
      else text = this.m.fieldText(table, id, f);
      if (text) out.push(`${f.label}: ${text}`);
    }
    return out;
  }
  private note(level: number, fields: string[], comment: string, gap = '\n'): string[] {
    const text = [fields.join('\n'), comment].filter(Boolean).join(gap);
    return text ? textLines(level, 'NOTE', text) : [];
  }

  private placeLines(level: number, place: number | null, own: { lat: number; lon: number } | null): string[] {
    if (place === null && !own) return [];
    // 5.5.1: from the lowest jurisdiction to the highest (Genery writes its display order)
    const out = oneLine(level, 'PLAC', place === null ? '' : this.placePath(place).reverse().join(', '));
    const at = own ?? (place !== null && this.val(T.Place, place, F.PlaceCoords) ? this.m.coords(T.Place, place, F.PlaceCoords) : null);
    if (at) out.push(`${level + 1} MAP`, `${level + 2} LATI ${coord(at.lat, 'N', 'S')}`, `${level + 2} LONG ${coord(at.lon, 'E', 'W')}`);
    // the point of the event, not of the place: other programs do not care, our importer does
    if (own) out.push(`${level + 2} _EVENT Y`);
    const c = place === null ? '' : this.str(T.Place, place, F.PlaceComment);
    if (c) out.push(...textLines(level + 1, 'NOTE', c));
    return out;
  }

  private objects(level: number, table: number, id: number): string[] {
    const out: string[] = [];
    for (const l of this.m.documentsOf(table, id)) {
      const d = this.m.metaOf(T.Document, l.documentId);
      const path = this.documentPath(l.documentId);
      if (!d || !path || !this.allowed(d) || !this.allowed(l.meta) || (this.o.mainPhotosOnly && !l.isMain)) continue;
      out.push(`${level} OBJE`);
      out.push(...oneLine(level + 1, 'FILE', this.o.filesDir ? `${this.o.filesDir}\\${path}` : path));
      out.push(`${level + 2} FORM ${/\.([^.\\/]+)$/.exec(path)?.[1]?.toLowerCase() ?? 'unknown'}`);
      const title = this.str(T.Document, d.recId, F.DocTitle);
      if (title) out.push(...oneLine(level + 1, 'TITL', title));
      if (l.isMain) out.push(`${level + 1} _PRIM Y`);
      const date = this.date(T.Document, d.recId, F.DocDate);
      if (date) out.push(`${level + 1} _DATE ${gedcomDate(date, this.o.julianToGregorian)}`);
      const lines = this.fieldLines(T.Document, d.recId, DOC_TAGGED);
      const caption = this.str(T.DocumentLink, l.meta.recId, F.LinkText);
      if (caption) lines.push(`Подпись: ${caption}`);
      out.push(...this.note(level + 1, lines, this.str(T.Document, d.recId, F.DocComment), '\n\n'));
    }
    return out;
  }
  private paths: Map<number, string> | null = null;
  private documentPath(id: number): string {
    this.paths ??= new Map(this.m.layer.documents.map((d) => [d.meta.recId, d.path]));
    return this.paths.get(id) ?? '';
  }

  private citations(level: number, table: number, id: number): string[] {
    const out: string[] = [];
    for (const c of this.m.citationsOf(table, id)) {
      const s = this.m.metaOf(T.Source, c.sourceId);
      if (!s || !this.allowed(s) || !this.allowed(c.meta)) continue;
      this.citedSources.add(c.sourceId);
      out.push(`${level} SOUR @S${c.sourceId}@`);
      const page = this.str(T.Citation, c.meta.recId, F.CitePosition);
      if (page) out.push(...oneLine(level + 1, 'PAGE', page));
      const quote = this.str(T.Citation, c.meta.recId, F.CiteQuote);
      if (quote) out.push(`${level + 1} DATA`, ...textLines(level + 2, 'TEXT', quote));
    }
    return out;
  }

  /** Date, place, fields, comment, files and sources of an event, in Genery's order. */
  private details(level: number, e: number): string[] {
    const type = this.m.events.get(e)!.type;
    const out: string[] = [];
    const date = this.date(T.Event, e, F.EventDate);
    if (date) out.push(`${level} DATE ${gedcomDate(date, this.o.julianToGregorian)}`);
    out.push(...this.placeLines(level, this.place(T.Event, e, F.EventPlace), this.val(T.Event, e, EVENT_COORDS) ? this.m.coords(T.Event, e, EVENT_COORDS) : null));
    const cause = type === 2 ? this.str(T.Event, e, F.DeathReason) : '';
    if (cause) out.push(...oneLine(level, 'CAUS', cause));
    const agency = AGENCY_FIELD[type];
    const agencyText = agency === undefined ? '' : this.str(T.Event, e, agency);
    if (agencyText) out.push(...oneLine(level, 'AGNC', agencyText));
    out.push(...this.note(level, this.fieldLines(T.Event, e, EVENT_TAGGED, type), this.str(T.Event, e, F.EventComment)));
    out.push(...this.objects(level, T.Event, e));
    out.push(...this.citations(level, T.Event, e));
    return out;
  }

  /** People of the event who are not its subject: godparents, witnesses (`_ASSO`, as webtrees writes it). */
  private associates(level: number, parts: readonly Participation[]): string[] {
    return parts.filter((p) => this.people.has(p.personId)).flatMap((p) => {
      // a note about a living witness is their personal data just as their name is
      const text = this.hidden(p.personId) ? '' : this.str(T.Participation, p.meta.recId, F.PartText);
      return [`${level} _ASSO @I${p.personId}@`, ...oneLine(level + 1, 'RELA', this.m.roleName(p.roleId, this.m.persons.get(p.personId)?.sex ?? null)), ...(text ? textLines(level + 1, 'NOTE', text) : [])];
    });
  }

  private spousesOf(e: number): { h: number | null; w: number | null } {
    let h: number | null = null;
    let w: number | null = null;
    for (const p of this.m.participants(e)) {
      const k = this.m.roleKind(p.roleId);
      if (k === 'husband') h ??= p.personId;
      else if (k === 'wife') w ??= p.personId;
    }
    return { h, w };
  }
  private famEvents: Map<string, number[]> | null = null;
  /** Events of the couple itself: a husband or wife takes part and no child does. */
  private pairEvents(pair: Pair): number[] {
    if (!this.famEvents) {
      this.famEvents = new Map();
      for (const p of [...this.m.pairs.values()].flatMap((x) => [x.husband, x.wife])) {
        if (p === null) continue;
        for (const part of this.m.eventsOf(p)) {
          const e = part.eventId;
          const { h, w } = this.spousesOf(e);
          if ((h !== p && (h !== null || w !== p)) || !this.eventAllowed(e) || this.m.participants(e).some((x) => this.m.roleKind(x.roleId) === 'child')) continue;
          const key = `${h ?? 0}-${w ?? 0}`;
          const list = this.famEvents.get(key) ?? [];
          if (!list.includes(e)) list.push(e);
          this.famEvents.set(key, list);
        }
      }
    }
    return this.famEvents.get(pair.key) ?? [];
  }

  private famLines({ id, pair, children }: Exporter['fams'][number]): string[] {
    const out = [`0 @F${id}@ FAM`];
    const spouses = [pair.husband, pair.wife].filter((x): x is number => x !== null && this.people.has(x));
    if (pair.husband !== null && this.people.has(pair.husband)) out.push(`1 HUSB @I${pair.husband}@`);
    if (pair.wife !== null && this.people.has(pair.wife)) out.push(`1 WIFE @I${pair.wife}@`);
    for (const c of new Set(children.map((x) => x.person))) out.push(`1 CHIL @I${c}@`);
    // a wedding date is personal data of a living spouse
    if (spouses.some((p) => this.hidden(p))) return out;
    for (const e of this.pairEvents(pair)) {
      const type = this.m.events.get(e)!.type;
      const rest = this.m.participants(e).filter((p) => p.personId !== pair.husband && p.personId !== pair.wife);
      const own = this.m.participants(e).filter((p) => !rest.includes(p));
      const body = [...this.details(2, e), ...own.flatMap((p) => this.partNote(p)), ...this.associates(2, rest)];
      const tag = FAM_EVENT_TAGS[type];
      if (tag && !TYPED_FAM_EVENTS.has(type)) out.push(body.length ? `1 ${tag}` : `1 ${tag} Y`, ...body);
      else out.push(`1 ${tag ?? 'EVEN'}`, ...oneLine(2, 'TYPE', this.m.eventTypeName(type)), ...body);
    }
    return out;
  }
  private partNote(p: Participation): string[] {
    const text = this.str(T.Participation, p.meta.recId, F.PartText);
    return text ? textLines(2, 'NOTE', text) : [];
  }

  /** An event as told by one of the people it is about; empty when it is not theirs to tell. */
  private personEvent(person: number, part: Participation): string[] {
    const e = part.eventId;
    const type = this.m.events.get(e)!.type;
    const all = this.m.participants(e);
    const kids = all.filter((p) => this.m.roleKind(p.roleId) === 'child');
    const { h, w } = this.spousesOf(e);
    if ((h !== null || w !== null) && kids.length === 0) return []; // in FAM
    const main = PRINCIPAL_ROLE[type];
    let hosts = kids.length > 0 ? kids : all.filter((p) => p.roleId === main || p.roleId >= 201);
    if (hosts.length === 0) hosts = all.filter((p) => p.roleId !== WITNESS_ROLE);
    if (hosts.length === 0) hosts = [...all];
    if (!hosts.some((p) => p.personId === person)) return [];

    const rest = all.filter((p) => !hosts.includes(p) && p.personId !== (kids.length ? h : null) && p.personId !== (kids.length ? w : null));
    const body: string[] = [];
    if (hosts.length > 1 && type !== 1) body.push(`2 _UID ${generyUid(this.m.events.get(e)!.meta)}`);
    const plain = main ?? PARTICIPANT_ROLE;
    if (part.roleId !== plain) body.push(...oneLine(2, '_ROLE', this.m.roleName(part.roleId, this.m.persons.get(person)?.sex ?? null)));
    body.push(...this.details(2, e), ...this.partNote(part), ...this.associates(2, rest));
    if (type === 8 && part.roleId === main) {
      const fam = this.famByKey.get(`${h ?? 0}-${w ?? 0}`);
      if (fam !== undefined) body.push(`2 FAMC @F${fam}@`, `3 ADOP ${h !== null && w !== null ? 'BOTH' : h !== null ? 'HUSB' : 'WIFE'}`);
    }
    // a guest at a christening must not look christened: only the subject gets the real tag
    const tag = main !== undefined && part.roleId !== main ? undefined : INDI_EVENT_TAGS[type];
    if (!tag) return ['1 EVEN', ...oneLine(2, 'TYPE', this.m.eventTypeName(type)), ...body];
    if (tag === 'EDUC') return [...oneLine(1, 'EDUC', this.str(T.Event, e, EDUCATION_LEVEL)), ...body];
    // a dateless RESI is where Genery puts the person's «Место жительства»; TYPE tells ours apart
    if (tag === 'RESI') return ['1 RESI', ...(body.some((l) => l.startsWith('2 DATE')) ? [] : oneLine(2, 'TYPE', this.m.eventTypeName(type))), ...body];
    // Genery leaves an empty birth out: the link to the parents says it all
    if (body.length === 0) return tag === 'BIRT' ? [] : [`1 ${tag} Y`];
    return [`1 ${tag}`, ...body];
  }

  private indiLines(p: number): string[] {
    const { sex, meta } = this.m.persons.get(p)!;
    const out = [`0 @I${p}@ INDI`];
    const hidden = this.hidden(p);
    const s = (f: number): string => this.str(T.Person, p, f).trim();
    const sexLine = `1 SEX ${sex === 1 ? 'M' : sex === 2 ? 'F' : 'U'}`;
    if (hidden) out.push('1 NAME Живой //', '2 GIVN Живой', sexLine);
    else {
      const given = [s(F.Name), s(F.Patronymic)].filter(Boolean).join(' ');
      const slash = (s(F.BirthSurname) || s(F.Surname)).replaceAll('/', ' ');
      out.push(`1 _UID ${generyUid(meta)}`, ...oneLine(1, 'NAME', `${given.replaceAll('/', ' ')} /${slash}/`));
      const parts: [string, string][] = [['NPFX', s(F.Prefix)], ['GIVN', given], ['SURN', s(F.BirthSurname)], ['NSFX', s(F.Suffix)], ['_MARNM', s(F.Surname)], ['_PATR', s(F.Patronymic)]];
      for (const [tag, text] of parts) if (text) out.push(...oneLine(2, tag, text));
      out.push(sexLine);
    }
    const own = hidden ? [] : this.m.eventsOf(p).filter((x) => this.eventAllowed(x.eventId));
    const born = own.filter((x) => x.roleId === 1);
    for (const x of born) out.push(...this.personEvent(p, x));
    out.push(...this.familyLinks(p, 'child'));
    for (const x of own) if (!born.includes(x)) out.push(...this.personEvent(p, x));
    if (!hidden) out.push(...this.attributes(p));
    out.push(...this.familyLinks(p, 'spouse'));
    if (hidden) return out;
    out.push(...this.objects(1, T.Person, p), ...this.citations(1, T.Person, p));
    out.push(...this.note(1, this.fieldLines(T.Person, p, PERSON_TAGGED), s(F.PersonComment)));
    return out;
  }

  private familyLinks(p: number, as: 'child' | 'spouse'): string[] {
    const out: string[] = [];
    if (as === 'spouse') {
      for (const pair of this.m.pairsOf(p)) { const f = this.famByKey.get(pair.key); if (f !== undefined) out.push(`1 FAMS @F${f}@`); }
      return out;
    }
    const seen = new Set<number>();
    for (const { pair, child } of this.m.parentPairsOf(p)) {
      const f = this.famByKey.get(pair.key);
      if (f === undefined || seen.has(f) || !this.eventAllowed(child.event)) continue;
      seen.add(f);
      out.push(`1 FAMC @F${f}@`);
      if (child.adopted) out.push('2 PEDI adopted');
    }
    return out;
  }

  private attributes(p: number): string[] {
    const s = (f: number): string => this.str(T.Person, p, f).trim();
    const out: string[] = [];
    const contacts = [...(s(F.Phone) ? oneLine(2, 'PHON', s(F.Phone)) : []), ...(s(F.Email) ? oneLine(2, 'EMAIL', s(F.Email)) : [])];
    const home = this.placeLines(2, this.place(T.Person, p, F.Residence), null);
    if (home.length || contacts.length) out.push('1 RESI', ...home, ...contacts);
    for (const [tag, f] of PERSON_ATTRIBUTES) if (s(f)) out.push(...textLines(1, tag, s(f)));
    if (this.val(T.Person, p, F.NoChildren) && this.m.num(T.Person, p, F.NoChildren)) out.push('1 NCHI 0');
    const clan = this.val(T.Person, p, F.Clan) ? this.m.link(T.Person, p, F.Clan) : null;
    if (clan) out.push(...oneLine(1, '_CLAN', this.m.clanName(clan.recId)));
    return out;
  }

  private sourceLines(id: number): string[] {
    const out = [`0 @S${id}@ SOUR`, ...oneLine(1, 'TITL', this.m.sourceTitle(id)), ...this.objects(1, T.Source, id)];
    out.push(...this.note(1, this.fieldLines(T.Source, id, SOURCE_TAGGED), this.str(T.Source, id, F.SourceComment)));
    return out;
  }

  run(): string {
    const now = this.o.now ?? new Date();
    const head = ['0 HEAD', `1 SOUR ${RODOSLOV_SYSTEM_ID}`, '2 NAME Rodoslov', '2 VERS 1.0', '1 CHAR UTF-8', `1 DATE ${now.getDate()} ${GED_MONTHS[now.getMonth()]} ${now.getFullYear()}`];
    if (this.o.dbGuid) head.push(`1 _DBGUID ${this.o.dbGuid}`);
    head.push('1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 SUBM @U0@');
    const indi = [...this.people].flatMap((p) => this.indiLines(p));
    const fams = this.fams.flatMap((f) => this.famLines(f));
    // a source nobody exported refers to may tell about somebody left out
    const whole = !this.o.persons && this.o.includeLiving && this.people.size === this.m.persons.size;
    const sources = this.m.layer.sources.filter((s) => this.allowed(s.meta) && (whole || this.citedSources.has(s.meta.recId))).flatMap((s) => this.sourceLines(s.meta.recId));
    return [...head, ...indi, ...fams, ...sources, '0 @U0@ SUBM', '1 NAME Rodoslov', '0 TRLR', ''].join('\r\n');
  }
}

const EVENT_COORDS = 120;
/** «Уровень образования» of «Обучение» is what EDUC holds. */
export const EDUCATION_LEVEL = 119;
/** Employer or school of an event: AGNC. */
export const AGENCY_FIELD: Readonly<Record<number, number>> = { 6: 41, 22: 43, 32: 117 };
export const PERSON_ATTRIBUTES: readonly (readonly [string, number])[] = [['OCCU', F.Occupation], ['NATI', 154], ['RELI', 155], ['DSCR', 153]];

// fields written under tags of their own, so not repeated in the note
const DOC_TAGGED: ReadonlySet<number> = new Set([F.DocTitle, F.DocComment]);
const EVENT_TAGGED: ReadonlySet<number> = new Set([F.EventPlace, F.EventDate, F.EventComment, EVENT_COORDS, F.DeathReason, EDUCATION_LEVEL, 41, 43, 117]);
const SOURCE_TAGGED: ReadonlySet<number> = new Set([F.SourceTitle, F.SourceComment]);
const PERSON_TAGGED: ReadonlySet<number> = new Set([
  F.Surname, F.Name, F.Patronymic, F.BirthSurname, F.Prefix, F.Suffix, F.Clan, F.Residence, F.Phone, F.Email, F.NoChildren, F.PersonComment, ...PERSON_ATTRIBUTES.map(([, f]) => f),
]);

/** The whole file as text with CRLF line ends; write it as UTF-8 (Genery adds no BOM). */
export function exportGedcom(m: Model, opts: GedcomExportOptions): string {
  return new Exporter(m, opts).run();
}
