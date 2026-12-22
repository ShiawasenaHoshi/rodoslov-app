// GEDCOM import: bytes → text → record tree → edits. Reads 5.5.1 as Genery and Rodoslov write it and
// the usual dialects of other programs. Two rules: nothing the engine would refuse is emitted (one
// refused edit rolls the whole import back), and nothing is silently lost — a tag without a home
// goes into the comment as text.
import { pathKey } from './paths.ts';
import { Calendar, DateType, validateDate } from '../core/atdb/dates.ts';
import type { DateParts, GDate } from '../core/atdb/dates.ts';
import type { Edit, EditTable, EditValue, Target } from './edits.ts';
import { BUILTIN_FIELDS, F, FIRST_USER_ID, T } from './fields.ts';
import type { FieldDef } from './fields.ts';
import { AGENCY_FIELD, EDUCATION_LEVEL, FAM_EVENT_TAGS, GED_MONTHS, INDI_EVENT_TAGS, PARTICIPANT_ROLE, PERSON_ATTRIBUTES, PRINCIPAL_ROLE, RODOSLOV_SYSTEM_ID } from './gedcom-export.ts';
import type { Model } from './model.ts';
import { EVENT_TYPE_NAMES, FEMALE_ROLES, MALE_ROLES, ROLE_NAMES } from './schema-names.ts';

/** The file cannot be read at all; the message is Russian and meant for the user. */
export class GedcomError extends Error {}

export interface GedNode {
  tag: string;
  /** Own id without the @ signs. */
  xref: string | null;
  /** Text with CONT/CONC joined; a pointer keeps its @ signs. */
  value: string;
  children: GedNode[];
  line: number;
}
export interface GedTree { records: GedNode[]; byXref: ReadonlyMap<string, GedNode>; warnings: string[] }

// ── bytes ──

/** Text of a .ged file. Throws GedcomError for ANSEL with non-Latin letters: there is no decoder for it. */
export function decodeGedcom(bytes: Uint8Array): string {
  const as = (enc: string): string => new TextDecoder(enc).decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return as('utf-16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return as('utf-16be');
  // «UNICODE» files without a BOM: the first character is the ASCII digit 0
  if (bytes[0] === 0x30 && bytes[1] === 0) return as('utf-16le');
  if (bytes[0] === 0 && bytes[1] === 0x30) return as('utf-16be');
  let utf8: string | null = null;
  try { utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { /* not UTF-8 */ }
  // valid UTF-8 with non-ASCII letters is never a one-byte code page by chance, whatever CHAR says
  if (utf8 !== null) return utf8;
  const char = /^\s*1\s+CHAR\s+(\S+)/m.exec(new TextDecoder('latin1').decode(bytes.subarray(0, 8192)).replaceAll('\r', '\n'))?.[1]?.toUpperCase() ?? '';
  if (char === 'ANSEL') throw new GedcomError('Кодировка ANSEL не поддерживается. Сохраните файл в исходной программе в кодировке UTF-8.');
  if (char.startsWith('IBM') || char.includes('DOS') || char.includes('866')) return as('ibm866');
  if (char.startsWith('MAC')) return as('x-mac-cyrillic');
  return as('windows-1251');
}

// ── records ──

const POINTER = /^@([^@#\s][^@]*)@$/;
const pointer = (v: string): string | null => POINTER.exec(v.trim())?.[1] ?? null;

export function parseGedcom(text: string): GedTree {
  const records: GedNode[] = [];
  const byXref = new Map<string, GedNode>();
  const warnings: string[] = [];
  const stack: GedNode[] = [];
  let broken = 0;
  let last: GedNode | null = null;
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    if (raw.trim() === '') continue;
    const m = /^\s*(\d{1,2})\s+(?:@([^@#\s][^@]*)@\s+)?([A-Za-z0-9_]+)(?:\s([^]*))?$/.exec(raw);
    if (!m) {
      if (records.length === 0) throw new GedcomError('Это не файл GEDCOM: он должен начинаться со строки «0 HEAD».');
      // some programs break long notes without CONT
      if (last) last.value += `\n${raw}`;
      broken++;
      continue;
    }
    const level = Math.min(Number(m[1]), stack.length);
    const tag = m[3]!.toUpperCase();
    const own = m[4] ?? '';
    const value = pointer(own) === null ? own.replaceAll('@@', '@') : own.trim();
    if (records.length === 0 && tag !== 'HEAD') throw new GedcomError('Это не файл GEDCOM: он должен начинаться со строки «0 HEAD».');
    const parent = stack[level - 1];
    if (parent && (tag === 'CONT' || tag === 'CONC')) {
      parent.value += tag === 'CONT' ? `\n${value}` : value;
      last = parent;
      continue;
    }
    const node: GedNode = { tag, xref: m[2]?.trim() ?? null, value, children: [], line: i + 1 };
    if (parent) parent.children.push(node);
    else records.push(node);
    if (node.xref !== null && level === 0) {
      if (byXref.has(node.xref)) warnings.push(`Строка ${i + 1}: номер @${node.xref}@ встречается дважды, ссылки ведут на первую запись.`);
      else byXref.set(node.xref, node);
    }
    stack.length = level;
    stack.push(node);
    last = node;
  }
  if (records.length === 0) throw new GedcomError('Файл пуст.');
  if (broken > 0) warnings.push(`Строк не по формату GEDCOM: ${broken}. Они присоединены к тексту предыдущей строки.`);
  return { records, byXref, warnings };
}

// ── dates ──

const NONE: DateParts = { d: null, m: null, y: null };
interface Part { parts: DateParts; calendar: number }
const RU_MONTH = [/^янв/, /^фев/, /^мар/, /^апр/, /^ма[йя]/, /^июн/, /^июл/, /^авг/, /^сен/, /^окт/, /^ноя/, /^дек/];
const num = (s: string | undefined): number | null => (s === undefined ? null : Number(s));

function make(type: number, a: Part | null, b?: Part | null): GDate | null {
  if (!a || b === null) return null;
  const d: GDate = { type, first: a.parts, second: b?.parts ?? { ...NONE }, calendar: a.calendar, calendar2: b?.calendar ?? 0 };
  try { validateDate(d); } catch { return null; }
  return d;
}

/** `[@#DJULIAN@] [day] [MON] year[/yy] [B.C.]`; also «5 MAY» without a year, which many programs write. */
function gedPart(text: string): Part | null {
  let s = text.trim();
  let calendar: number = Calendar.Gregorian;
  const esc = /^@#D([A-Z ]+)@\s*/i.exec(s);
  if (esc) {
    const name = esc[1]!.trim().toUpperCase();
    if (name === 'JULIAN') calendar = Calendar.Julian;
    else if (name !== 'GREGORIAN') return null;
    s = s.slice(esc[0].length);
  }
  const bc = /\s*(?:\(?B\.?\s?C\.?\)?)$/i.exec(s);
  if (bc && s.length > bc[0].length) { calendar = Calendar.BC; s = s.slice(0, bc.index); }
  const m = /^(?:(?:(\d{1,2})\s+)?([A-Z]{3,9})\.?)?\s*(?:(\d{1,4})(?:\/(\d{2,4}))?)?$/i.exec(s);
  if (!m || (!m[2] && !m[3])) return null;
  const month = m[2] === undefined ? null : GED_MONTHS.findIndex((x) => m[2]!.toUpperCase().startsWith(x)) + 1;
  if (month === 0) return null;
  // «1699/00»: the year began in March, the second number is the year as counted now
  const y = num(m[3]);
  return { parts: { d: num(m[1]), m: month, y: y !== null && m[4] !== undefined ? y + 1 : y }, calendar };
}

/** One date in Russian or in digits: «5 мая 1880 ст. ст.», «май 1880», «05.1880», «1880-05-31», «44 до н. э.». */
function phrasePart(text: string): Part | null {
  let s = text.trim().toLowerCase();
  let calendar: number = Calendar.Gregorian;
  const cut = (re: RegExp): boolean => { const m = re.exec(s); if (m) s = s.slice(0, m.index); return m !== null; };
  if (cut(/\s+до\s+н\.?\s?э\.?$/)) calendar = Calendar.BC;
  else if (cut(/\s+ст\.?(\s?ст(\.|иля|иль)?|арого стиля)?$/) || cut(/\s+старого стиля$/)) calendar = Calendar.Julian;
  cut(/\s*(г\.?|гг\.?|год|года|году)$/);
  const of = (d: number | null, m: number | null, y: number | null): Part => ({ parts: { d, m, y }, calendar });
  let m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  if (m) return of(Number(m[1]), Number(m[2]), Number(m[3]));
  if ((m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(s))) return of(num(m[3]), Number(m[2]), Number(m[1]));
  if ((m = /^(\d{1,2})\.(\d{4})$/.exec(s))) return of(null, Number(m[1]), Number(m[2]));
  if ((m = /^(\d{1,4})$/.exec(s))) return of(null, null, Number(m[1]));
  if ((m = /^(\d{1,2})-е число(?:\s+(\d{1,4}))?$/.exec(s))) return of(Number(m[1]), null, num(m[2]));
  if ((m = /^(?:(\d{1,2})\s+)?([а-я]+)\.?(?:\s+(\d{1,4}))?$/.exec(s))) {
    const month = RU_MONTH.findIndex((re) => re.test(m![2]!)) + 1;
    return month === 0 ? null : of(num(m[1]), month, num(m[3]));
  }
  return gedPart(text);
}

const PHRASES: readonly (readonly [RegExp, number])[] = [
  [/^между\s+(.+?)\s+и\s+(.+)$/i, DateType.Between], [/^с\s+(.+?)\s+по\s+(.+)$/i, DateType.FromTo], [/^(.+?)\s+или\s+(.+)$/i, DateType.Or],
  [/^(\d{4})\s*[-–—]\s*(\d{4})$/, DateType.Between],
  [/^(?:около|ок\.|примерно|~)\s*(.+)$/i, DateType.About], [/^(?:вычислено)\s+(.+)$/i, DateType.Calculated], [/^(?:предположительно|предп\.)\s*(.+)$/i, DateType.Estimated],
  [/^(?:до|<)\s*(.+)$/i, DateType.Before], [/^(?:после|>)\s*(.+)$/i, DateType.After], [/^с\s+(.+)$/i, DateType.From], [/^по\s+(.+)$/i, DateType.To],
];

function parsePhrase(text: string): GDate | null {
  const s = text.replace(/\s+/g, ' ').trim();
  for (const [re, type] of PHRASES) {
    const m = re.exec(s);
    if (m) return make(type, phrasePart(m[1]!), m[2] === undefined ? undefined : phrasePart(m[2]));
  }
  return make(DateType.Exact, phrasePart(s));
}

const FORMS: readonly (readonly [RegExp, number])[] = [
  [/^BET\.?\s+(.+?)\s+AND\s+(.+)$/i, DateType.Between], [/^FROM\s+(.+?)\s+TO\s+(.+)$/i, DateType.FromTo],
  [/^(?:ABT|ABOUT|CIRCA|CIR|CA)\.?\s+(.+)$/i, DateType.About], [/^CAL\.?\s+(.+)$/i, DateType.Calculated], [/^EST\.?\s+(.+)$/i, DateType.Estimated],
  [/^(?:BEF|BEFORE)\.?\s+(.+)$/i, DateType.Before], [/^(?:AFT|AFTER)\.?\s+(.+)$/i, DateType.After], [/^FROM\s+(.+)$/i, DateType.From], [/^TO\s+(.+)$/i, DateType.To],
];

/** DATE value → Genery date. `rest` is the text that did not fit and must be kept elsewhere. */
export function parseGedcomDate(value: string): { date: GDate | null; rest: string } {
  const s = value.replace(/\s+/g, ' ').trim();
  if (s === '') return { date: null, rest: '' };
  const int = /^INT\.?\s+(.+?)\s*\((.*)\)$/i.exec(s);
  if (int) {
    const phrase = parsePhrase(int[2]!);
    if (phrase) return { date: phrase, rest: '' };
    const date = make(DateType.Exact, gedPart(int[1]!));
    return { date, rest: date ? int[2]! : s };
  }
  for (const [re, type] of FORMS) {
    const m = re.exec(s);
    if (!m) continue;
    const date = make(type, gedPart(m[1]!), m[2] === undefined ? undefined : gedPart(m[2]));
    return { date, rest: date ? '' : s };
  }
  const bare = /^\((.*)\)$/.exec(s)?.[1];
  const date = bare === undefined ? (make(DateType.Exact, gedPart(s)) ?? parsePhrase(s)) : parsePhrase(bare);
  return { date, rest: date ? '' : (bare ?? s) };
}

// ── names ──

const PATRONYMIC = { 1: /(ович|евич|ёвич|ьич|мич|тич|кич)$/i, 2: /(овна|евна|ёвна|инична|ична)$/i } as const;
/** «Иван Петров», «Анна Петрова»: how records before the 19th century give a patronymic. */
const OLD_PATRONYMIC = /(ов|ев|ёв|ин|ын)а?$/i;
const GIVEN_IN = /^(екатерина|марина|ирина|галина|полина|кристина|христина|нина|алина|акулина|ангелина|арина|регина|сабина|карина|антонина|константин|валентина?|мартина?|августина?|вениамин|севастьян)$/i;
/** `old` also takes the old short form: safe only where GIVN is known to be name + patronymic, as Genery writes it. */
function splitPatronymic(given: string, sex: 1 | 2 | null, old: boolean): { name: string; patronymic: string } {
  const words = given.split(/\s+/).filter(Boolean);
  if (words.length >= 3 && /^(оглы|оглу|улы|уулу|кызы|кизи|гызы)$/i.test(words.at(-1)!)) return { name: words.slice(0, -2).join(' '), patronymic: words.slice(-2).join(' ') };
  const bare = (words.at(-1) ?? '').replace(/[^\p{L}]/gu, '');
  const fits = (sex !== 2 && PATRONYMIC[1].test(bare)) || (sex !== 1 && PATRONYMIC[2].test(bare)) || (old && OLD_PATRONYMIC.test(bare) && !GIVEN_IN.test(bare));
  return words.length >= 2 && fits ? { name: words.slice(0, -1).join(' '), patronymic: words.at(-1)! } : { name: given, patronymic: '' };
}

// ── tables ──

const PAIR_ROLES: Readonly<Record<number, readonly [number, number]>> = {
  1: [2, 3], 3: [5, 6], 4: [7, 8], 8: [10, 11], 24: [12, 13], 25: [14, 15], 26: [16, 17], 27: [18, 19], 28: [20, 21], 29: [22, 23], 30: [24, 25], 31: [28, 29], 36: [38, 39], 37: [40, 41],
};
const TYPE_ROLES: Readonly<Record<number, readonly number[]>> = { 1: [1], 2: [4], 7: [30, 31, 32], 8: [9], 34: [36], 35: [37] };
const byTag = (t: Readonly<Record<number, string>>, except: readonly number[] = []): Map<string, number> =>
  new Map(Object.entries(t).filter(([id]) => !except.includes(Number(id))).map(([id, tag]) => [tag, Number(id)]));
const INDI_TYPES = byTag(INDI_EVENT_TAGS).set('_MILT', 33).set('MILI', 33).set('_MILI', 33);
const FAM_TYPES = byTag(FAM_EVENT_TAGS, [26, 37]);
/** Standard events Genery has no type for. */
const CUSTOM_TAGS: ReadonlyMap<string, string> = new Map([['CENS', 'Перепись'], ['MARB', 'Оглашение брака'], ['PROP', 'Имущество']]);
/** Bookkeeping of the other program, meaningless here. */
const TECHNICAL: ReadonlySet<string> = new Set(['_UID', 'UID', 'RIN', 'RFN', 'AFN', 'CHAN', 'CREA', '_UPD', '_CREA', 'SUBM', '_FID', 'RESN', 'ANCI', 'DESI']);
const TAG_NAMES: Readonly<Record<string, string>> = {
  AGE: 'Возраст', ADDR: 'Адрес', AGNC: 'Учреждение', CAUS: 'Причина', TITL: 'Титул', NICK: 'Прозвище', _AKA: 'Другое имя', REFN: 'Номер', NCHI: 'Количество детей', NMR: 'Количество браков',
  CAST: 'Сословие', RELI: 'Вероисповедание', NATI: 'Национальность', OCCU: 'Занятие', DSCR: 'Внешность', PHON: 'Телефон', EMAIL: 'Email', WWW: 'Сайт', IDNO: 'Номер документа', SSN: 'Номер документа',
  AUTH: 'Автор', PUBL: 'Публикация', ABBR: 'Краткое название', REPO: 'Хранение', CALN: 'Шифр', TEXT: 'Текст', QUAY: 'Достоверность', DATE: 'Дата', PLAC: 'Место', TYPE: 'Тип', EDUC: 'Образование', EVEN: 'Событие', FACT: 'Факт', NAME: 'Название',
};
const TABLE_CODE = { person: T.Person, event: T.Event, source: T.Source, document: T.Document } as const;
const COMMENT: Readonly<Record<keyof typeof TABLE_CODE, number>> = { person: F.PersonComment, event: F.EventComment, source: F.SourceComment, document: F.DocComment };
type Owner = { target: Target; table: keyof typeof TABLE_CODE; type?: number };

const plain = (s: string): string => s.toLowerCase().replaceAll('ё', 'е').trim();
const child = (n: GedNode, tag: string): GedNode | undefined => n.children.find((c) => c.tag === tag);
const childValue = (n: GedNode, ...tags: string[]): string => n.children.find((c) => tags.includes(c.tag) && c.value.trim() !== '')?.value.trim() ?? '';

export interface GedcomStats { persons: number; families: number; events: number; places: number; sources: number; documents: number }
export interface GedcomImport {
  edits: Edit[];
  stats: GedcomStats;
  /** Russian, for the user. */
  warnings: string[];
  /** Attached files: `stored` is the path in the new documents, `original` is FILE as written. The caller copies them. */
  files: { stored: string; original: string }[];
}

interface PersonState { ref: Target; node: GedNode; sex: 1 | 2 | null; birth: Target | null; father: string | null; mother: string | null; christening: { ref: Target; type: number } | null; famc: string[] }

class Importer {
  readonly edits: Edit[] = [];
  readonly stats: GedcomStats = { persons: 0, families: 0, events: 0, places: 0, sources: 0, documents: 0 };
  readonly warnings: string[] = [];
  readonly files: GedcomImport['files'] = [];
  private readonly tree: GedTree;
  private readonly into: Model | undefined;
  /** Genery-style names: SURN is the birth surname, _MARNM the current one. */
  private readonly own: boolean;
  private readonly genery: boolean;
  private readonly persons = new Map<string, PersonState>();
  private readonly comments = new Map<Target, { field: number; parts: string[] }>();
  private readonly filled = new Set<string>();
  private readonly parts = new Map<Target, { people: Set<Target>; roles: Set<number> }>();
  private readonly shared = new Map<string, { ref: Target; type: number }>();
  private readonly placeRefs = new Map<string, Target>();
  private readonly sourceRefs = new Map<string, Target>();
  private readonly docRefs = new Map<string, Target>();
  private readonly clanRefs = new Map<string, Target>();
  private readonly storedPaths = new Set<string>();
  private readonly docLinks = new Set<string>();
  private readonly typeIds = new Map<string, number>();
  private nextType = FIRST_USER_ID;
  private seq = 0;
  private dangling = 0;

  constructor(tree: GedTree, into: Model | undefined, onDisk: readonly string[]) {
    for (const p of onDisk) this.storedPaths.add(pathKey(p));
    this.tree = tree;
    this.into = into;
    this.warnings.push(...tree.warnings);
    const sour = child(tree.records[0]!, 'SOUR');
    this.genery = sour !== undefined && childValue(sour, 'CORP').toLowerCase().includes('genery');
    this.own = this.genery || sour?.value.trim() === RODOSLOV_SYSTEM_ID;
    for (const [id, name] of Object.entries(EVENT_TYPE_NAMES)) this.typeIds.set(plain(name), Number(id));
    if (!into) return;
    for (const t of into.layer.eventTypes) {
      if (t.ref.recId < FIRST_USER_ID) continue;
      this.typeIds.set(plain(into.eventTypeName(t.ref.recId)), t.ref.recId);
      this.nextType = Math.max(this.nextType, t.ref.recId + 1);
    }
    const byId = new Map(into.layer.places.map((p) => [p.meta.recId, p]));
    for (const p of into.layer.places) {
      const path: string[] = [];
      for (let cur: typeof p | undefined = p, n = 0; cur && n < 20; n++) { path.unshift(into.str(T.Place, cur.meta.recId, F.PlaceName)); cur = cur.parentId === null ? undefined : byId.get(cur.parentId); }
      const k = this.pathKey(path);
      if (this.placeRefs.has(k)) continue;
      const { guid, recId } = p.meta;
      this.placeRefs.set(k, guid);
      const at = into.coords(T.Place, recId, F.PlaceCoords);
      if (at) this.filled.add(`${guid}|${Number(at.lat.toFixed(6))}|${Number(at.lon.toFixed(6))}`);
      this.filled.add(`${guid}|note|${into.str(T.Place, recId, F.PlaceComment).trim()}`);
    }
    for (const c of into.layer.clans) this.clanRefs.set(plain(into.clanName(c.meta.recId)), c.meta.guid);
    for (const d of into.layer.documents) this.storedPaths.add(pathKey(d.path));
  }

  // ── small writers ──
  private create(table: EditTable, cols?: Extract<Edit, { op: 'create' }>['cols']): Target {
    const ref = `${table}${++this.seq}`;
    this.edits.push(cols ? { op: 'create', ref, table, cols } : { op: 'create', ref, table });
    return `$${ref}`;
  }
  /** First value wins; false when the field is taken, so the caller can keep the text. */
  private set(target: Target, field: number, value: EditValue): boolean {
    const k = `${target}:${field}`;
    if (this.filled.has(k)) return false;
    this.filled.add(k);
    this.edits.push({ op: 'set', target, field, value });
    return true;
  }
  private text(target: Target, field: number, text: string): boolean {
    const t = text.trim();
    return t === '' || this.set(target, field, { kind: 'str', text: t });
  }
  private comment(o: Owner, text: string): void {
    const t = text.replace(/^\s*\n/, '').trimEnd();
    if (t.trim() === '') return;
    const c = this.comments.get(o.target);
    if (!c) this.comments.set(o.target, { field: COMMENT[o.table], parts: [t] });
    else if (!c.parts.includes(t)) c.parts.push(t);
  }
  private warn(text: string): void { this.warnings.push(text); }

  /** Any subtree as readable text: «Адрес: …; CITY: …». */
  private asText(n: GedNode, name = TAG_NAMES[n.tag] ?? n.tag): string {
    const target = pointer(n.value);
    const own = target === null ? n.value.trim() : this.titleOf(target);
    const kids = n.children.filter((c) => !TECHNICAL.has(c.tag)).map((c) => this.asText(c)).filter(Boolean);
    const body = [own, ...kids].filter(Boolean).join('; ');
    return body ? `${name}: ${body}` : '';
  }
  private titleOf(xref: string): string {
    const r = this.tree.byXref.get(xref);
    if (!r) return `@${xref}@`;
    if (r.tag === 'INDI') return this.personName(xref);
    return childValue(r, 'NAME', 'TITL') || r.value.trim() || `@${xref}@`;
  }
  private personName(xref: string): string {
    const n = this.tree.byXref.get(xref);
    return (n && childValue(n, 'NAME').replaceAll('/', ' ').replace(/\s+/g, ' ').trim()) || `@${xref}@`;
  }
  private keep(n: GedNode, o: Owner): void { if (!TECHNICAL.has(n.tag)) this.comment(o, this.asText(n)); }

  // ── places ──
  private pathKey(path: string[]): string { return path.map((p) => plain(p)).join('\u0001'); }
  private placeByPath(path: string[]): Target | null {
    let parent: Target | null = null;
    for (let i = 1; i <= path.length; i++) {
      const k = this.pathKey(path.slice(0, i));
      let ref = this.placeRefs.get(k);
      if (!ref) {
        ref = this.create('place', parent ? { parent } : undefined);
        this.text(ref, F.PlaceName, path[i - 1]!);
        this.placeRefs.set(k, ref);
        this.stats.places++;
      }
      parent = ref;
    }
    return parent;
  }
  /** Commas inside brackets do not separate: «Крым (Ялта, Гурзуф)». */
  private splitPlace(text: string): string[] { return text.split(/,(?![^()]*\))/).map((s) => s.trim()).filter(Boolean); }

  /** PLAC with coordinates and note. The note and the coordinates describe the place itself. */
  private place(n: GedNode, o: Owner): Target | null {
    const names = this.splitPlace(n.value);
    // Genery writes places as it shows them, the largest first; the standard says the opposite
    const ref = this.placeByPath(this.genery ? names : names.reverse());
    const isNew = ref?.startsWith('$') ?? false;
    const map = child(n, 'MAP');
    const at = map ? { lat: coord(childValue(map, 'LATI'), 90), lon: coord(childValue(map, 'LONG'), 180) } : null;
    const eventOwn = map !== undefined && childValue(map, '_EVENT') === 'Y';
    if (at && at.lat !== null && at.lon !== null) {
      const value: EditValue = { kind: 'num', num: at.lat, num2: at.lon };
      const k = `${ref}|${at.lat}|${at.lon}`;
      if (ref && isNew && !eventOwn && this.set(ref, F.PlaceCoords, value)) this.filled.add(k);
      // the same village with another point: that point belongs to the event
      else if ((eventOwn || !(ref && this.filled.has(k))) && !(o.table === 'event' && this.set(o.target, 120, value))) this.keep(map!, o);
    } else if (map) this.keep(map, o);
    for (const c of n.children) {
      if (c.tag === 'NOTE') {
        const t = this.noteText(c).trim();
        const k = `${ref}|note|${t}`;
        if (t === '' || this.filled.has(k)) continue;
        if (ref && isNew && this.text(ref, F.PlaceComment, t)) this.filled.add(k);
        else this.comment(o, t);
      } else if (c.tag !== 'MAP' && c.tag !== 'FORM') this.keep(c, o);
    }
    return ref;
  }

  // ── notes ──
  private noteText(n: GedNode): string {
    const target = pointer(n.value);
    if (target === null) return n.value;
    const r = this.tree.byXref.get(target);
    if (!r) this.dangling++;
    return r?.value ?? '';
  }
  /** Takes «label: value» lines at the top (Genery's custom fields) back into fields we know. */
  private note(n: GedNode, o: Owner): void {
    const lines = this.noteText(n).split('\n');
    const kept: string[] = [];
    let i = 0;
    for (; i < lines.length; i++) {
      // the only field Genery writes without a value
      if (o.table === 'person' && lines[i] === 'Детей нет' && this.set(o.target, F.NoChildren, { kind: 'num', num: 1 })) continue;
      const m = /^([^:]{1,60}): (.+)$/.exec(lines[i]!);
      if (!m) break;
      if (!this.labelled(m[1]!, m[2]!.trim(), o)) kept.push(lines[i]!);
    }
    this.comment(o, [...kept, ...lines.slice(i)].join('\n'));
    for (const c of n.children) if (c.tag === 'SOUR') this.cite(c, o); else this.keep(c, o);
  }
  private labelled(label: string, value: string, o: Owner): boolean {
    const table = TABLE_CODE[o.table];
    const fits = (f: FieldDef): boolean => f.table === table && f.label === label && f.type !== 'comment' && (f.eventType === undefined || f.eventType === o.type);
    // the main date came as DATE/_DATE already
    if (o.table === 'document' && label === 'Дата' && this.filled.has(`${o.target}:${F.DocDate}`)) return true;
    const f = BUILTIN_FIELDS.find(fits) ?? this.into?.fields.find(fits);
    if (!f || this.filled.has(`${o.target}:${f.id}`)) return false;
    switch (f.type) {
      case 'text': case 'url': case 'email': return this.text(o.target, f.id, value);
      case 'int': case 'real': return Number.isFinite(Number(value)) && this.set(o.target, f.id, { kind: 'num', num: Number(value) });
      case 'bool': return value === 'да' && this.set(o.target, f.id, { kind: 'num', num: 1 });
      case 'date': { const date = parsePhrase(value); return date !== null && this.set(o.target, f.id, { kind: 'date', date }); }
      case 'place': { const to = this.placeByPath(this.splitPlace(value)); return to !== null && this.set(o.target, f.id, { kind: 'link', to }); }
      case 'coords': {
        const [lat, lon] = value.split(', ').map(Number);
        return lat !== undefined && lon !== undefined && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && this.set(o.target, f.id, { kind: 'num', num: lat, num2: lon });
      }
      default: return false;
    }
  }

  // ── sources and documents ──
  private sourceRecord(r: GedNode): void {
    const target = this.create('source');
    const o: Owner = { target, table: 'source' };
    this.sourceRefs.set(r.xref!, target);
    this.stats.sources++;
    this.text(target, F.SourceTitle, childValue(r, 'TITL', 'ABBR').replaceAll('\n', ' ') || r.value || 'Источник без названия');
    for (const c of r.children) {
      if (c.tag === 'TITL') continue;
      if (c.tag === 'NOTE') this.note(c, o);
      else if (c.tag === 'OBJE') this.attach(c, o);
      else if (c.tag === 'WWW') { if (!this.text(target, F.SourceUrl, c.value)) this.keep(c, o); }
      else this.keep(c, o);
    }
  }
  private cite(n: GedNode, o: Owner): void {
    const xref = pointer(n.value);
    let from: Target | undefined;
    if (xref !== null) {
      from = this.sourceRefs.get(xref);
      if (!from) { this.dangling++; return; }
    } else {
      // a source written inline: equal texts are one source
      const title = n.value.trim();
      if (title === '') { for (const c of n.children) this.keep(c, o); return; }
      from = this.sourceRefs.get(`=${title}`);
      if (!from) {
        from = this.create('source');
        this.text(from, F.SourceTitle, title.replaceAll('\n', ' '));
        this.sourceRefs.set(`=${title}`, from);
        this.stats.sources++;
      }
    }
    const ref = `cite${++this.seq}`;
    this.edits.push({ op: 'link', ref, kind: 'source', from, to: o.target });
    const quote: string[] = [];
    for (const c of n.children) {
      if (c.tag === 'PAGE') this.text(`$${ref}`, F.CitePosition, c.value.replaceAll('\n', ' '));
      else if (c.tag === 'DATA') { quote.push(c.value); for (const d of c.children) quote.push(d.tag === 'TEXT' ? d.value : this.asText(d)); }
      else if (c.tag === 'TEXT') quote.push(c.value);
      else if (c.tag === 'NOTE') quote.push(this.noteText(c));
      else if (c.tag === 'OBJE') this.attach(c, o);
      else if (!TECHNICAL.has(c.tag)) quote.push(this.asText(c));
    }
    this.text(`$${ref}`, F.CiteQuote, quote.map((q) => q.trim()).filter(Boolean).join('\n'));
  }

  /** Path inside the files folder: no drive, no parent folders, no «Name.files» prefix, not taken yet. */
  private storedPath(original: string): string {
    const parts = original.split(/[\\/]+/).filter((p) => p !== '' && p !== '.');
    const absolute = /^([a-z]:|[\\/]|file:)/i.test(original) || parts.includes('..');
    const rel = absolute ? parts.slice(-1) : /\.files$/i.test(parts[0] ?? '') && parts.length > 1 ? parts.slice(1) : parts;
    const path = rel.join(original.includes('\\') ? '\\' : '/').replaceAll('..', '_') || 'file';
    const dot = path.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [path.slice(0, dot), path.slice(dot)] : [path, ''];
    let out = path;
    for (let n = 2; this.storedPaths.has(pathKey(out)); n++) out = `${stem} (${n})${ext}`;
    this.storedPaths.add(pathKey(out));
    return out;
  }
  private attach(n: GedNode, o: Owner): void {
    const xref = pointer(n.value);
    const r = xref === null ? n : this.tree.byXref.get(xref);
    if (!r) { this.dangling++; return; }
    const files = r.children.filter((c) => c.tag === 'FILE' && c.value.trim() !== '');
    if (files.length === 0) {
      if (child(r, 'BLOB')) this.warn(`Строка ${r.line}: файл, вложенный прямо в GEDCOM, пропущен.`);
      this.keep({ ...r, tag: 'Документ', children: r.children.filter((c) => c.tag !== 'BLOB') }, o);
      return;
    }
    const main = [n, r].some((x) => /^Y/i.test(childValue(x, '_PRIM', '_PRIMARY')));
    files.forEach((file, i) => {
      const original = file.value.trim();
      if (/^https?:/i.test(original)) { this.comment(o, `Файл: ${original}`); return; }
      let doc = this.docRefs.get(original);
      if (!doc) {
        const stored = this.storedPath(original);
        doc = this.create('document', { path: stored });
        this.docRefs.set(original, doc);
        this.files.push({ stored, original });
        this.stats.documents++;
        this.document(doc, r, file);
      }
      const k = `${doc}|${o.target}`;
      if (this.docLinks.has(k)) return;
      this.docLinks.add(k);
      this.edits.push({ op: 'link', kind: 'document', from: doc, to: o.target, ...(main && i === 0 ? { main: true } : {}) });
    });
  }
  private document(target: Target, r: GedNode, file: GedNode): void {
    const o: Owner = { target, table: 'document' };
    this.text(target, F.DocTitle, (childValue(file, 'TITL') || childValue(r, 'TITL')).replaceAll('\n', ' '));
    // the date goes first: a repeated «Дата:» line in the note is then recognised
    for (const c of r.children) if (c.tag === '_DATE' || c.tag === 'DATE') this.date(c.value, o, F.DocDate);
    for (const c of r.children) {
      if (c.tag === 'NOTE') this.note(c, o);
      else if (c.tag === '_PLACE' || c.tag === 'PLAC') { const to = this.place(c, o); if (to) this.set(target, F.DocPlace, { kind: 'link', to }); }
      else if (!['FILE', 'TITL', 'FORM', '_DATE', 'DATE', '_PRIM', '_PRIMARY', 'SOUR', 'BLOB', '_CUTOUT', '_PARENTRIN', '_PERSONALPHOTO', '_FILESIZE', '_PHOTO_RIN'].includes(c.tag)) this.keep(c, o);
    }
  }
  private date(value: string, o: Owner, field: number): void {
    const { date, rest } = parseGedcomDate(value);
    if (date && !this.set(o.target, field, { kind: 'date', date })) this.comment(o, `Дата: ${value.trim()}`);
    if (rest) this.comment(o, `Дата: ${rest}`);
  }

  // ── events ──
  private typeByName(name: string): number {
    const k = plain(name);
    let id = this.typeIds.get(k);
    if (id === undefined) {
      // EventTypes.id is a plain rowid, so the engine gives the new type max(id) + 1; edits can name a type only by number
      id = this.nextType++;
      const ref = this.create('eventType');
      this.text(ref, F.EventTypeName, name);
      this.typeIds.set(k, id);
    }
    return id;
  }
  private roleByName(type: number, name: string): number | null {
    const k = plain(name);
    for (const id of [...(TYPE_ROLES[type] ?? []), ...(PAIR_ROLES[type] ?? []), 26, 27]) if (ROLE_NAMES[id]!.some((x) => plain(x) === k)) return id;
    for (const r of this.into?.rolesOf(type) ?? []) if ([1, 2].some((sex) => plain(this.into!.roleName(r.ref.recId, sex)) === k)) return r.ref.recId;
    if (type === 7) {
      if (/god(father|parent)|кр[её]стный/i.test(name)) return 31;
      if (/godmother|кр[её]стная/i.test(name)) return 32;
    }
    return /witness|свидетел/i.test(name) ? 27 : null;
  }
  /** Adds a participant if the engine would accept it. */
  private join(event: Target, p: PersonState, role: number, quiet = false): boolean {
    let s = this.parts.get(event);
    if (!s) this.parts.set(event, (s = { people: new Set(), roles: new Set() }));
    const need = MALE_ROLES.has(role) ? 1 : FEMALE_ROLES.has(role) ? 2 : null;
    const why = s.people.has(p.ref) ? 'уже участвует в этом событии' : need && p.sex !== null && p.sex !== need ? 'пол не подходит к роли' : need && s.roles.has(role) ? 'эта роль уже занята' : null;
    if (why) {
      if (!quiet) this.warn(`${this.personName(p.node.xref!)}: роль «${ROLE_NAMES[role]?.[0] ?? role}» не добавлена — ${why}.`);
      return false;
    }
    s.people.add(p.ref);
    s.roles.add(role);
    this.edits.push({ op: 'join', event, person: p.ref, role });
    return true;
  }
  private newEvent(type: number): Owner {
    this.stats.events++;
    return { target: this.create('event', { eventType: type }), table: 'event', type };
  }
  /** Everything under an event but its participants. The date is set before anybody joins, so the engine places the event once. */
  private details(n: GedNode, o: Owner, handled: readonly string[] = []): void {
    for (const c of n.children) {
      if (handled.includes(c.tag)) continue;
      switch (c.tag) {
        case 'DATE': this.date(c.value, o, F.EventDate); break;
        case 'PLAC': {
          const to = this.place(c, o);
          if (to && !this.set(o.target, F.EventPlace, { kind: 'link', to })) this.keep(c, o);
          break;
        }
        case 'NOTE': this.note(c, o); break;
        case 'SOUR': this.cite(c, o); break;
        case 'OBJE': this.attach(c, o); break;
        case 'CAUS': if (o.type !== 2 || !this.text(o.target, F.DeathReason, c.value)) this.keep(c, o); break;
        case 'AGNC': { const f = AGENCY_FIELD[o.type!]; if (f === undefined || !this.text(o.target, f, c.value)) this.keep(c, o); break; }
        case 'HUSB': case 'WIFE': { const age = childValue(c, 'AGE'); if (age) this.comment(o, `Возраст (${c.tag === 'HUSB' ? 'муж' : 'жена'}): ${age}`); break; }
        default: this.keep(c, o);
      }
    }
  }
  private associates(n: GedNode, o: Owner): void {
    for (const c of n.children) {
      if (c.tag !== '_ASSO' && c.tag !== 'ASSO') continue;
      const xref = pointer(c.value);
      const p = xref === null ? undefined : this.persons.get(xref);
      const rela = childValue(c, 'RELA', 'ROLE');
      if (!p) { if (xref !== null) this.dangling++; this.keep(c, o); continue; }
      let role = this.roleByName(o.type!, rela);
      if (role === 31 && p.sex === 2) role = 32;
      const joined = this.join(o.target, p, role ?? PARTICIPANT_ROLE, true);
      if (role === null || !joined) this.comment(o, `${rela || 'Участник'}: ${this.personName(xref!)}`);
      for (const x of c.children) if (x.tag === 'NOTE') this.comment(o, `${this.personName(xref!)}: ${this.noteText(x)}`); else if (x.tag === 'SOUR') this.cite(x, o);
    }
  }

  private personEvent(p: PersonState, n: GedNode, type: number, extra: readonly string[] = []): Owner {
    const main = PRINCIPAL_ROLE[type] ?? PARTICIPANT_ROLE;
    const roleName = childValue(n, '_ROLE');
    const role = roleName ? this.roleByName(type, roleName) : main;
    const uid = childValue(n, '_UID');
    const known = uid && type !== 1 ? this.shared.get(uid) : undefined;
    const same = known && known.type === type && !this.parts.get(known.ref)?.people.has(p.ref) ? known : undefined;
    const o: Owner = same ? { target: same.ref, table: 'event', type } : this.newEvent(type);
    if (!same) {
      if (uid) this.shared.set(uid, { ref: o.target, type });
      this.details(n, o, ['TYPE', '_ROLE', '_UID', '_ASSO', 'ASSO', ...extra]);
    }
    if (n.value.trim() !== '' && !/^[YN]$/i.test(n.value.trim())) {
      if (type !== 32 || !this.text(o.target, EDUCATION_LEVEL, n.value)) this.comment(o, n.value);
    }
    if (role === null) this.comment(o, `Роль: ${roleName}`);
    this.join(o.target, p, role ?? PARTICIPANT_ROLE);
    if (!same) this.associates(n, o);
    if (type === 7 || type === 9) p.christening ??= { ref: o.target, type };
    return o;
  }

  // ── people ──
  private names(p: PersonState): void {
    const o: Owner = { target: p.ref, table: 'person' };
    const all = p.node.children.filter((c) => c.tag === 'NAME');
    const n = all[0];
    if (!n) return;
    const m = /^([^/]*)(?:\/([^/]*)\/?(.*))?$/s.exec(n.value.replaceAll('\n', ' ').trim());
    const slash = (m?.[2] ?? '').trim();
    const given = (childValue(n, 'GIVN') || (m?.[1] ?? '').trim()).replace(/\s+/g, ' ');
    const surn = [childValue(n, 'SPFX'), childValue(n, 'SURN')].filter(Boolean).join(' ');
    const married = childValue(n, '_MARNM', '_MARNAME') || all.slice(1).filter((x) => /^married$/i.test(childValue(x, 'TYPE'))).map((x) => childValue(x, 'SURN') || (/\/([^/]*)\//.exec(x.value)?.[1] ?? '').trim()).find(Boolean) || '';
    const patr = childValue(n, '_PATR', '_PATN');
    const middle = childValue(n, '_MIDN');
    const words = middle && !given.includes(middle) ? `${given} ${middle}` : given;
    const split = patr && words.endsWith(patr) ? { name: words.slice(0, -patr.length).trim(), patronymic: patr } : patr ? { name: words, patronymic: patr } : splitPatronymic(words, p.sex, this.genery);
    this.text(p.ref, F.Name, split.name);
    this.text(p.ref, F.Patronymic, split.patronymic);
    if (this.own) {
      this.text(p.ref, F.Surname, married || (surn ? '' : slash));
      this.text(p.ref, F.BirthSurname, surn);
    } else {
      const birth = surn || slash;
      this.text(p.ref, F.Surname, married || birth);
      if (married && plain(married) !== plain(birth)) this.text(p.ref, F.BirthSurname, birth);
    }
    this.text(p.ref, F.Prefix, childValue(n, 'NPFX'));
    this.text(p.ref, F.Suffix, childValue(n, 'NSFX') || (m?.[3] ?? '').trim());
    const pieces = new Set(['GIVN', 'SURN', 'SPFX', '_MARNM', '_MARNAME', '_PATR', '_PATN', '_MIDN', 'NPFX', 'NSFX', 'TYPE']);
    for (const c of n.children) {
      if (c.tag === 'SOUR') this.cite(c, o);
      else if (c.tag === 'NOTE') this.note(c, o);
      else if (!pieces.has(c.tag)) this.keep(c, o);
    }
    for (const x of all.slice(1)) {
      const isMarried = /^married$/i.test(childValue(x, 'TYPE'));
      const name = x.value.replaceAll('/', ' ').replace(/\s+/g, ' ').trim() || [childValue(x, 'GIVN'), childValue(x, 'SURN')].filter(Boolean).join(' ');
      if (name && !isMarried) this.comment(o, `Другое имя: ${name}`);
      for (const c of x.children) if (c.tag === 'SOUR') this.cite(c, o); else if (c.tag === 'NOTE') this.note(c, o);
    }
  }

  private residence(p: PersonState, n: GedNode): void {
    const o: Owner = { target: p.ref, table: 'person' };
    const plac = child(n, 'PLAC');
    const simple = n.children.every((c) => ['PLAC', 'PHON', 'EMAIL', 'ADDR'].includes(c.tag)) && n.value.trim() === '';
    if (simple && !(plac && this.filled.has(`${p.ref}:${F.Residence}`))) {
      const to = plac ? this.place(plac, o) : null;
      if (to) this.set(p.ref, F.Residence, { kind: 'link', to });
      for (const c of n.children) if (c.tag !== 'PLAC') this.contact(p, c);
      return;
    }
    const e = this.personEvent(p, n, 5, ['PHON', 'EMAIL']);
    const type = childValue(n, 'TYPE');
    if (type && plain(type) !== plain(EVENT_TYPE_NAMES[5]!)) this.comment(e, `Тип: ${type}`);
    for (const c of n.children) if (c.tag === 'PHON' || c.tag === 'EMAIL') this.contact(p, c);
  }
  private contact(p: PersonState, c: GedNode): void {
    const f = c.tag === 'PHON' ? F.Phone : c.tag === 'EMAIL' || c.tag === '_EMAIL' ? F.Email : null;
    if (f === null || !this.text(p.ref, f, c.value)) this.keep(c, { target: p.ref, table: 'person' });
  }

  private person(p: PersonState): void {
    const o: Owner = { target: p.ref, table: 'person' };
    this.names(p);
    const once = new Set<string>();
    for (const c of p.node.children) {
      const attr = PERSON_ATTRIBUTES.find(([tag]) => tag === c.tag);
      if (attr) {
        const bare = c.children.every((x) => x.tag === 'SOUR' || x.tag === 'NOTE');
        const stored = this.text(p.ref, attr[1], c.value);
        if (bare) {
          if (!stored) this.keep({ ...c, children: [] }, o);
          for (const x of c.children) if (x.tag === 'SOUR') this.cite(x, o); else this.note(x, o);
        } else if (c.tag === 'OCCU') {
          // a job with a date or a place is an event; its position is the value
          const e = this.personEvent(p, { ...c, value: '' }, 6);
          this.text(e.target, 42, c.value);
        } else this.keep(c, o);
        continue;
      }
      switch (c.tag) {
        case 'NAME': case 'SEX': case 'FAMC': case 'FAMS': case 'ADOP': break; // elsewhere
        case 'BIRT': case 'DEAT': case 'BURI': case 'CREM': {
          if (/^N$/i.test(c.value.trim())) break;
          if (once.has(c.tag)) {
            this.warn(`${this.personName(p.node.xref!)}: второе событие ${c.tag} сохранено текстом в комментарии.`);
            this.keep({ ...c, tag: EVENT_TYPE_NAMES[INDI_TYPES.get(c.tag)!]! }, o);
            break;
          }
          once.add(c.tag);
          if (c.tag === 'BIRT') p.birth = this.personEvent(p, c, 1, ['FAMC']).target;
          else this.later.push(() => this.standard(p, c));
          break;
        }
        case 'RESI': this.residence(p, c); break;
        case 'NCHI': if (c.value.trim() === '0') this.set(p.ref, F.NoChildren, { kind: 'num', num: 1 }); else this.keep(c, o); break;
        case 'PHON': case 'EMAIL': case '_EMAIL': this.contact(p, c); break;
        case 'NOTE': this.note(c, o); break;
        case 'SOUR': this.cite(c, o); break;
        case 'OBJE': this.attach(c, o); break;
        case 'ASSO': this.later.push(() => this.association(p, c)); break;
        case '_CLAN': {
          const k = plain(c.value);
          let to = this.clanRefs.get(k);
          if (!to && k) { to = this.create('clan'); this.text(to, F.ClanName, c.value); this.clanRefs.set(k, to); }
          if (to) this.set(p.ref, F.Clan, { kind: 'link', to });
          break;
        }
        default:
          if (INDI_TYPES.has(c.tag)) this.later.push(() => this.standard(p, c));
          else if (CUSTOM_TAGS.has(c.tag)) this.later.push(() => this.personEvent(p, c, this.typeByName(CUSTOM_TAGS.get(c.tag)!)));
          else if ((c.tag === 'EVEN' || c.tag === 'FACT') && (childValue(c, 'TYPE') || child(c, 'DATE') || child(c, 'PLAC'))) this.later.push(() => this.custom(p, c));
          else this.keep(c, o);
      }
    }
  }
  /** Work that needs all the people and families to exist, in file order. */
  private readonly later: (() => void)[] = [];

  private standard(p: PersonState, c: GedNode): void {
    const type = INDI_TYPES.get(c.tag)!;
    const e = this.personEvent(p, c, type, ['FAMC']);
    const name = childValue(c, 'TYPE');
    if (name) this.comment(e, `Тип: ${name}`);
  }
  private custom(p: PersonState, c: GedNode): void {
    const name = (childValue(c, 'TYPE') || 'Событие').replaceAll('\n', ' ');
    // «EVEN» is how a guest's side of a standard event is written: the role then says so
    const type = this.typeByName(name);
    if ((type === 1 || type === 2) && !childValue(c, '_ROLE')) this.keep(c, { target: p.ref, table: 'person' });
    else this.personEvent(p, c, type);
  }
  private association(p: PersonState, c: GedNode): void {
    const xref = pointer(c.value);
    const other = xref === null ? undefined : this.persons.get(xref);
    const rela = childValue(c, 'RELA');
    if (!other && xref !== null) this.dangling++;
    const role = /god|кр[её]стн/i.test(rela) ? (other?.sex === 2 ? 32 : 31) : null;
    if (other && role !== null && p.christening?.type === 7 && this.join(p.christening.ref, other, role, true)) return;
    this.comment({ target: p.ref, table: 'person' }, `${rela || 'Связь'}: ${xref === null ? c.value : this.personName(xref)}`);
  }

  // ── families ──
  private family(r: GedNode, spousesFromIndi: readonly PersonState[]): { h: PersonState | null; w: PersonState | null; extra: PersonState[] } {
    const slot: { h: PersonState | null; w: PersonState | null; extra: PersonState[] } = { h: null, w: null, extra: [] };
    const listed: [PersonState, 'h' | 'w' | null][] = [];
    for (const c of r.children) {
      if (c.tag !== 'HUSB' && c.tag !== 'WIFE') continue;
      const xref = pointer(c.value);
      const p = xref === null ? undefined : this.persons.get(xref);
      if (p) listed.push([p, c.tag === 'HUSB' ? 'h' : 'w']);
      else this.dangling++;
    }
    for (const p of spousesFromIndi) if (!listed.some(([x]) => x === p)) listed.push([p, null]);
    // known sex decides, whatever the tag says; the tag decides for the rest
    const seen = new Set<PersonState>();
    const put = (p: PersonState, side: 'h' | 'w'): void => { if (slot[side]) slot.extra.push(p); else slot[side] = p; };
    for (const [p] of listed) if (p.sex !== null && !seen.has(p)) { seen.add(p); put(p, p.sex === 1 ? 'h' : 'w'); }
    for (const [p, tag] of listed) if (p.sex === null && !seen.has(p)) { seen.add(p); put(p, tag === 'w' ? (slot.w ? 'h' : 'w') : slot.h ? 'w' : 'h'); }
    for (const p of slot.extra) {
      const names = [slot.h, slot.w].filter((x) => x !== null).map((x) => this.personName(x.node.xref!));
      this.warn(`Семья @${r.xref}@: ${this.personName(p.node.xref!)} не может быть вторым мужем или женой в одной паре (${names.join(', ')}); связь записана в комментарий.`);
      this.comment({ target: p.ref, table: 'person' }, `Супруг(а): ${names.join(', ')}`);
    }
    return slot;
  }

  private familyEvents(r: GedNode, h: PersonState | null, w: PersonState | null, extra: PersonState[], hasChildren: boolean): void {
    const first = h ?? w;
    let wedding: Owner | null = null;
    const rest: GedNode[] = [];
    let events = 0;
    for (const c of r.children) {
      let type = FAM_TYPES.get(c.tag);
      let kind = childValue(c, 'TYPE').replaceAll('\n', ' ');
      if (c.tag === 'MARR' && kind) {
        if (/венч|church|relig|церк/i.test(kind)) type = 37;
        else if (/неофиц|unofficial|common.?law|partner/i.test(kind)) type = 31;
        if (type !== 3) kind = /^(венчание|неофициальный брак)$/i.test(kind) ? '' : kind;
      } else if (c.tag === 'ENGA' && plain(kind) === plain(EVENT_TYPE_NAMES[26]!)) { type = 26; kind = ''; }
      else if (c.tag === 'EVEN') { type = this.typeByName(kind || 'Событие'); kind = ''; }
      else if (c.tag === 'RESI') type = 5;
      else if (CUSTOM_TAGS.has(c.tag)) type = this.typeByName(CUSTOM_TAGS.get(c.tag)!);
      if (type === undefined) { if (!['HUSB', 'WIFE', 'CHIL'].includes(c.tag)) rest.push(c); continue; }
      if (!first) { rest.push(c); continue; }
      if (/^N$/i.test(c.value.trim())) continue;
      const o = this.newEvent(type);
      events++;
      if (type === 3 || type === 37) wedding ??= o;
      this.details(c, o, ['TYPE', '_ASSO', 'ASSO', '_UID', 'FAMC']);
      if (kind) this.comment(o, `Тип: ${kind}`);
      if (c.value.trim() !== '' && !/^Y$/i.test(c.value.trim())) this.comment(o, c.value);
      const roles = PAIR_ROLES[type] ?? [PARTICIPANT_ROLE, PARTICIPANT_ROLE];
      if (h) this.join(o.target, h, roles[0]);
      if (w) this.join(o.target, w, roles[1]);
      for (const p of extra) this.join(o.target, p, PARTICIPANT_ROLE);
      this.associates(c, o);
    }
    if (events === 0 && !hasChildren && h && w) {
      // only an event can link a couple in Genery
      this.join((wedding = this.newEvent(31)).target, h, 28);
      this.join(wedding.target, w, 29);
      this.warn(`Семья @${r.xref}@: ни брака, ни детей; пара ${this.personName(h.node.xref!)} и ${this.personName(w.node.xref!)} связана событием «Неофициальный брак».`);
    }
    const o: Owner | null = wedding ?? (first ? { target: first.ref, table: 'person' } : null);
    for (const c of rest) {
      if (!o) { if (!TECHNICAL.has(c.tag)) this.warn(`Семья @${r.xref}@: «${c.tag}» пропущено, у семьи нет родителей.`); continue; }
      if (c.tag === 'NOTE') this.note(c, o);
      else if (c.tag === 'SOUR') this.cite(c, o);
      else if (c.tag === 'OBJE') this.attach(c, o);
      else this.keep(c, o);
    }
  }

  private setParents(kid: PersonState, h: PersonState | null, w: PersonState | null): void {
    const born = (): Target => {
      if (kid.birth === null) {
        kid.birth = this.newEvent(1).target;
        this.join(kid.birth, kid, 1);
      }
      return kid.birth;
    };
    for (const [p, which, role, word] of [[h, 'father', 2, 'отец'], [w, 'mother', 3, 'мать']] as const) {
      if (!p || kid[which] === p.node.xref) continue;
      const name = this.personName(kid.node.xref!);
      if (kid[which] !== null) {
        this.warn(`${name}: ${word === 'отец' ? 'второй отец' : 'вторая мать'} — ${this.personName(p.node.xref!)} — записан в комментарий, у человека может быть только один.`);
        this.comment({ target: kid.ref, table: 'person' }, `Другой родитель (${word}): ${this.personName(p.node.xref!)}`);
      } else if (this.join(born(), p, role)) kid[which] = p.node.xref!;
    }
  }

  private adoption(kid: PersonState, fam: string, h: PersonState | null, w: PersonState | null): void {
    const adops = kid.node.children.filter((c) => c.tag === 'ADOP' && !this.usedAdop.has(c));
    const famOf = (c: GedNode): string | null => pointer(childValue(c, 'FAMC'));
    const n = adops.find((c) => famOf(c) === fam) ?? adops.find((c) => famOf(c) === null);
    let event: Target;
    if (n) {
      this.usedAdop.add(n);
      event = this.personEvent(kid, n, 8, ['FAMC']).target;
      const by = childValue(child(n, 'FAMC') ?? n, 'ADOP').toUpperCase();
      if (by === 'HUSB') w = null;
      if (by === 'WIFE') h = null;
    } else {
      event = this.newEvent(8).target;
      this.join(event, kid, 9);
    }
    if (h) this.join(event, h, 10);
    if (w) this.join(event, w, 11);
  }
  private readonly usedAdop = new Set<GedNode>();

  private families(): void {
    const fams = this.tree.records.filter((r) => r.tag === 'FAM' && r.xref !== null);
    const spouses = new Map<string, PersonState[]>();
    const kidsOf = new Map<string, PersonState[]>();
    const add = (m: Map<string, PersonState[]>, k: string, p: PersonState): void => { const a = m.get(k); if (!a) m.set(k, [p]); else if (!a.includes(p)) a.push(p); };
    const adoptive = new Set<string>();
    /** Families that somebody's FAMS list puts earlier: undated marriages keep the order they are created in. */
    const before = new Map<string, string[]>();
    // CHIL first: it holds the order of the children
    for (const r of fams) {
      for (const c of r.children) {
        if (c.tag !== 'CHIL') continue;
        const xref = pointer(c.value);
        const kid = xref === null ? undefined : this.persons.get(xref);
        if (!kid) { this.dangling++; continue; }
        add(kidsOf, r.xref!, kid);
        if (!kid.famc.includes(r.xref!)) kid.famc.push(r.xref!);
        if (/adopt|foster/i.test(childValue(c, '_FREL') + childValue(c, '_MREL') + childValue(c, 'PEDI'))) adoptive.add(`${kid.node.xref}|${r.xref}`);
      }
    }
    for (const p of this.persons.values()) {
      const listed: string[] = [];
      let previous: string | null = null;
      for (const c of p.node.children) {
        if (c.tag !== 'FAMC' && c.tag !== 'FAMS') continue;
        const xref = pointer(c.value);
        if (xref === null || this.tree.byXref.get(xref)?.tag !== 'FAM') { this.dangling++; continue; }
        if (c.tag === 'FAMS') {
          add(spouses, xref, p);
          if (previous !== null) before.set(xref, [...(before.get(xref) ?? []), previous]);
          previous = xref;
          continue;
        }
        add(kidsOf, xref, p);
        listed.push(xref);
        const pedi = childValue(c, 'PEDI').toLowerCase();
        const byAdop = pedi === '' && p.node.children.some((x) => x.tag === 'ADOP' && pointer(childValue(x, 'FAMC')) === xref);
        if (pedi === 'foster') this.warn(`${this.personName(p.node.xref!)}: приёмная семья записана как усыновление.`);
        if (pedi === 'adopted' || pedi === 'foster' || byAdop) adoptive.add(`${p.node.xref}|${xref}`);
      }
      // the person's own order of parents beats the order of families in the file
      p.famc = [...new Set([...listed, ...p.famc])];
    }
    const late: (() => void)[] = [];
    const ordered = new Set<GedNode>();
    const visited = new Set<GedNode>();
    const visit = (r: GedNode): void => {
      if (visited.has(r)) return;
      visited.add(r);
      for (const x of before.get(r.xref!) ?? []) visit(this.tree.byXref.get(x)!);
      ordered.add(r);
    };
    fams.forEach(visit);
    for (const r of ordered) {
      this.stats.families++;
      const kids = kidsOf.get(r.xref!) ?? [];
      const { h, w, extra } = this.family(r, spouses.get(r.xref!) ?? []);
      this.familyEvents(r, h, w, extra, kids.length > 0 && (h ?? w) !== null);
      for (const kid of kids) {
        const isAdoptive = (f: string): boolean => adoptive.has(`${kid.node.xref}|${f}`);
        if (isAdoptive(r.xref!)) this.adoption(kid, r.xref!, h, w);
        else if (kid.famc.find((f) => !isAdoptive(f)) === r.xref) this.setParents(kid, h, w);
        else late.push(() => this.setParents(kid, h, w));
      }
    }
    for (const f of late) f();
    for (const p of this.persons.values()) for (const c of p.node.children) if (c.tag === 'ADOP' && !this.usedAdop.has(c)) this.personEvent(p, c, 8, ['FAMC']);
  }

  run(): GedcomImport {
    for (const r of this.tree.records) if (r.tag === 'SOUR' && r.xref !== null) this.sourceRecord(r);
    // everybody exists before any event: godparents and parents may come later in the file
    this.tree.records.forEach((node, i) => {
      if (node.tag !== 'INDI') return;
      node.xref ??= `без номера ${i}`;
      if (this.persons.has(node.xref)) { this.warn(`Строка ${node.line}: повторный человек @${node.xref}@ пропущен.`); return; }
      const s = childValue(node, 'SEX').toUpperCase();
      const sex = s.startsWith('M') ? 1 : s.startsWith('F') ? 2 : null;
      this.persons.set(node.xref, { ref: this.create('person', { sex }), node, sex, birth: null, father: null, mother: null, christening: null, famc: [] });
      this.stats.persons++;
    });
    for (const p of this.persons.values()) this.person(p);
    this.families();
    for (const f of this.later) f();
    for (const [target, c] of this.comments) this.text(target, c.field, c.parts.join('\n'));
    if (this.dangling > 0) this.warn(`Ссылок на отсутствующие записи: ${this.dangling}. Они пропущены.`);
    const skipped = new Map<string, number>();
    for (const r of this.tree.records) if (!['HEAD', 'TRLR', 'INDI', 'FAM', 'SOUR', 'NOTE', 'OBJE', 'SUBM', 'SUBN', 'REPO'].includes(r.tag)) skipped.set(r.tag, (skipped.get(r.tag) ?? 0) + 1);
    for (const [tag, n] of skipped) this.warn(`Записи «${tag}» не поддерживаются и пропущены: ${n}.`);
    return { edits: this.edits, stats: this.stats, warnings: this.warnings, files: this.files };
  }
}

/** «N55.75», «55.75», «S12.5», «55,75» → signed degrees; null when unreadable or out of range. */
function coord(text: string, max: number): number | null {
  const m = /^([NSEW])?\s*(-?\d+(?:[.,]\d+)?)\s*°?\s*([NSEW])?$/i.exec(text.trim());
  if (!m) return null;
  const v = Number(m[2]!.replace(',', '.')) * (/[SW]/i.test(m[1] ?? m[3] ?? '') ? -1 : 1);
  return Math.abs(v) <= max ? v : null;
}

/**
 * Edits that add the file's people, for one `applyEdits` batch. For a file that is not empty pass its
 * model as `into`: its places, clans, event types and custom fields are reused, and new event types
 * get the right numbers.
 */
/** `onDisk`: stored paths already in the files folder; a file no document names must not be taken for the new one. */
export function gedcomToEdits(tree: GedTree, into?: Model, onDisk: readonly string[] = []): GedcomImport {
  return new Importer(tree, into, onDisk).run();
}
