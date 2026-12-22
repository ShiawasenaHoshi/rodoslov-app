import { Calendar, DateType } from '../core/atdb/dates.ts';
import type { DateParts, GDate } from '../core/atdb/dates.ts';
import { fromDay, julianDay } from './dates-util.ts';
import { F, T } from './fields.ts';
import type { Model, Pair } from './model.ts';
import { numberAncestors, numberDescendants } from './numbering.ts';
import type { Numbering } from './numbering.ts';

export interface RosterOptions {
  direction: 'up' | 'down';
  numbering?: Numbering;
  /** Including the root's own generation. */
  generations?: number;
  includeSpouses?: boolean;
  includeNotes?: boolean;
  includeSources?: boolean;
  /** Active filter: people outside it end their line. */
  persons?: ReadonlySet<number>;
}
export type ParagraphKind = 'life' | 'marriage' | 'events' | 'death' | 'note';
export interface RosterParagraph { kind: ParagraphKind; text: string; notes: number[] }
export interface RosterRef { person: number; number: string; name: string }
export interface RosterEntry {
  person: number;
  number: string;
  /** Full name with life years. */
  title: string;
  /** Sources of the person as a whole: they stand by the name, not after some event. */
  titleNotes: number[];
  paragraphs: RosterParagraph[];
  /** Down: children in the roster. Up: parents in the roster. */
  children: RosterRef[];
  /** Entry this person came from: the parent (down) or the child (up). */
  from: RosterRef | null;
  /** Set when the person is described under another number; then paragraphs are empty. */
  repeatOf: string | null;
  /** All footnotes of the entry, in order. */
  notes: number[];
}
export interface RosterFootnote { number: number; source: number; position: string; text: string }
export interface RosterGeneration { index: number; title: string; entries: RosterEntry[] }
export interface Roster { title: string; direction: 'up' | 'down'; generations: RosterGeneration[]; footnotes: RosterFootnote[] }

// ── dates in prose ──
const GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const PREP = ['январе', 'феврале', 'марте', 'апреле', 'мае', 'июне', 'июле', 'августе', 'сентябре', 'октябре', 'ноябре', 'декабре'];
const INS = ['январём', 'февралём', 'мартом', 'апрелем', 'маем', 'июнем', 'июлем', 'августом', 'сентябрём', 'октябрём', 'ноябрём', 'декабрём'];
const ACC = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
type Case = 'when' | 'gen' | 'ins' | 'acc';
const MONTHS: Record<Case, readonly string[]> = { when: PREP, gen: GEN, ins: INS, acc: ACC };
const YEAR: Record<Case, string> = { when: 'году', gen: 'года', ins: 'годом', acc: 'год' };

function part(p: DateParts, cal: number, c: Case): string {
  const era = cal === Calendar.BC ? ' до н. э.' : '';
  if (p.d !== null && p.m !== null) {
    if (p.y === null) return `${p.d} ${GEN[p.m - 1]}`;
    if (cal === Calendar.Julian) {
      const g = fromDay(julianDay(p.y, p.m, p.d));
      const old = `${p.d} ${GEN[p.m - 1]}${g.y === p.y ? '' : ` ${p.y} года`}`;
      return `${g.d} ${GEN[g.m - 1]} ${g.y} года (${old} по старому стилю)`;
    }
    return `${p.d} ${GEN[p.m - 1]} ${p.y} года${era}`;
  }
  const prep = c === 'when' ? 'в ' : '';
  if (p.m !== null) return `${prep}${MONTHS[c][p.m - 1]}${p.y === null ? '' : ` ${p.y} года${era}`}`;
  if (p.y !== null) return `${prep}${p.y} ${YEAR[c]}${era}`;
  return p.d === null ? '' : `${p.d}-го числа`;
}

/** A date inside a sentence: «в 1799 году», «6 июня 1799 года», «между 1743 и 1748 годами». */
export function dateProse(d: GDate): string {
  const a = (c: Case): string => part(d.first, d.calendar, c);
  const b = (c: Case): string => part(d.second, d.calendar2, c);
  const bareYears = [d.first, d.second].every((p) => p.y !== null && p.m === null && p.d === null) && d.calendar === d.calendar2 && d.calendar !== Calendar.BC;
  switch (d.type) {
    case DateType.About: return `около ${a('gen')}`;
    case DateType.Before: return `до ${a('gen')}`;
    case DateType.After: return `после ${a('gen')}`;
    case DateType.Between: return bareYears ? `между ${d.first.y} и ${d.second.y} годами` : `между ${a('ins')} и ${b('ins')}`;
    case DateType.Or: return bareYears ? `в ${d.first.y} или ${d.second.y} году` : `${a('when')} или ${b('when')}`;
    case DateType.Calculated: return `${a('when')} (вычислено)`;
    case DateType.Estimated: return `предположительно ${a('when')}`;
    case DateType.From: return `с ${a('gen')}`;
    case DateType.To: return `по ${a('acc')}`;
    case DateType.FromTo: return bareYears ? `с ${d.first.y} по ${d.second.y} год` : `с ${a('gen')} по ${b('acc')}`;
    default: return a('when');
  }
}

const end = (s: string): string => (/[.!?…]$/.test(s) ? s : `${s}.`);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

const WEDDING_TYPES: ReadonlySet<number> = new Set([3, 31, 37]);
const DIVORCE_TYPES: ReadonlySet<number> = new Set([4, 36]);
const BAPTISM_TYPES: ReadonlySet<number> = new Set([7, 9, 13]);
const BURIAL_TYPES: ReadonlySet<number> = new Set([34, 35]);
/** Roles told elsewhere: born, died, and parents of a child (children have their own entries). */
const TOLD_ROLES: ReadonlySet<number> = new Set([1, 2, 3, 4, 10, 11]);

class Writer {
  readonly footnotes: RosterFootnote[] = [];
  private readonly m: Model;
  private readonly opts: RosterOptions;
  private readonly byKey = new Map<string, number>();
  constructor(m: Model, opts: RosterOptions) { this.m = m; this.opts = opts; }

  /** Footnote numbers of an object's sources; the same source and position is one footnote. */
  cite(table: number, id: number): number[] {
    if (!this.opts.includeSources) return [];
    return this.m.citationsOf(table, id).map((c) => {
      const position = oneLine(this.m.str(T.Citation, c.meta.recId, F.CitePosition));
      const key = `${c.sourceId}|${position}`;
      let n = this.byKey.get(key);
      if (n === undefined) {
        n = this.footnotes.length + 1;
        this.byKey.set(key, n);
        this.footnotes.push({ number: n, source: c.sourceId, position, text: end([this.m.sourceTitle(c.sourceId), position].filter(Boolean).join(', ')) });
      }
      return n;
    });
  }
  /** «6 июня 1799 года, Москва» */
  when(e: number): string {
    const d = this.m.eventDate(e);
    const place = this.m.eventPlace(e);
    return [d ? dateProse(d) : '', place === null ? '' : oneLine(this.m.placeName(place))].filter(Boolean).join(', ');
  }
  note(e: number): string {
    const s = this.opts.includeNotes ? oneLine(this.m.str(T.Event, e, F.EventComment)) : '';
    return s ? ` ${end(s)}` : '';
  }
  /** Names typed with stray spaces are common; prose should not show them. */
  name(p: number): string { return oneLine(this.m.fullName(p)); }
  verb(p: number, male: string, female: string): string { return this.m.persons.get(p)?.sex === 2 ? female : male; }

  /** «Родился 6 июня 1799 года, Москва.» or '' when nothing is known. */
  fact(e: number, verb: string): string {
    const w = this.when(e);
    return w ? `${end(`${verb} ${w}`)}` : '';
  }

  life(p: number): RosterParagraph {
    const { m } = this;
    const out: string[] = [];
    const notes: number[] = [];
    const b = m.birthEvent(p);
    if (b !== null) { out.push(this.fact(b, this.verb(p, 'Родился', 'Родилась')) + this.note(b)); notes.push(...this.cite(T.Event, b)); }
    for (const x of m.eventsOf(p)) {
      const type = m.events.get(x.eventId)?.type ?? 0;
      if (!BAPTISM_TYPES.has(type) || (x.roleId !== 30 && x.roleId !== 26)) continue;
      const god = m.participants(x.eventId).filter((g) => g.roleId === 31 || g.roleId === 32).map((g) => this.name(g.personId));
      const s = this.fact(x.eventId, this.verb(p, 'Крещён', 'Крещена')) || (god.length > 0 ? `${this.verb(p, 'Крещён', 'Крещена')}.` : '');
      out.push(s + (god.length > 0 ? ` Восприемники: ${end(god.join(', '))}` : '') + this.note(x.eventId));
      notes.push(...this.cite(T.Event, x.eventId));
    }
    const occupation = oneLine(m.str(T.Person, p, F.Occupation));
    if (occupation) out.push(`Основное занятие: ${end(occupation)}`);
    const home = m.link(T.Person, p, F.Residence);
    if (home) out.push(`Место жительства: ${end(oneLine(m.placeName(home.recId)))}`);
    return { kind: 'life', text: out.map((s) => s.trim()).filter(Boolean).join(' '), notes };
  }

  marriages(p: number): RosterParagraph[] {
    const { m } = this;
    const pairs = m.pairsOf(p);
    const known = pairs.filter((x) => (x.husband === p ? x.wife : x.husband) !== null);
    return known.map((pair: Pair, i) => {
      const s = (pair.husband === p ? pair.wife : pair.husband)!;
      const female = pair.wife === s;
      const own = pair.status === 4 ? (female ? 'Мать детей' : 'Отец детей') : pair.status === 5 ? (female ? 'Невеста' : 'Жених') : female ? 'Жена' : 'Муж';
      const years = m.lifeYears(s);
      const out = [end(`${own}${known.length > 1 ? ` (${i + 1})` : ''}: ${this.name(s)}${years ? ` (${years})` : ''}`)];
      const notes = this.cite(T.Person, s);
      const born = m.birthEvent(s);
      const died = m.deathEvent(s);
      // years are already in the brackets, so only a place is worth a sentence
      if (born !== null && m.eventPlace(born) !== null) { out.push(this.fact(born, female ? 'Родилась' : 'Родился')); notes.push(...this.cite(T.Event, born)); }
      if (died !== null && m.eventPlace(died) !== null) { out.push(this.fact(died, female ? 'Умерла' : 'Умер')); notes.push(...this.cite(T.Event, died)); }
      for (const x of m.eventsOf(p)) {
        const type = m.events.get(x.eventId)?.type ?? 0;
        if (!(WEDDING_TYPES.has(type) || DIVORCE_TYPES.has(type)) || !m.participants(x.eventId).some((y) => y.personId === s && m.roleKind(y.roleId) !== 'none')) continue;
        const w = this.when(x.eventId);
        out.push(`${m.eventTypeName(type)}${w ? `: ${w}` : ''}.${this.note(x.eventId)}`);
        notes.push(...this.cite(T.Event, x.eventId));
      }
      return { kind: 'marriage', text: out.filter(Boolean).join(' '), notes };
    });
  }

  others(p: number): RosterParagraph | null {
    const { m } = this;
    const out: string[] = [];
    const notes: number[] = [];
    for (const x of m.eventsOf(p)) {
      const type = m.events.get(x.eventId)?.type ?? 0;
      const kind = m.roleKind(x.roleId);
      if (TOLD_ROLES.has(x.roleId)) continue;
      if ((WEDDING_TYPES.has(type) || DIVORCE_TYPES.has(type)) && kind !== 'none') continue;
      if (BAPTISM_TYPES.has(type) && (x.roleId === 30 || x.roleId === 26)) continue;
      if (BURIAL_TYPES.has(type) && x.roleId !== 27) continue;
      const parts = [this.when(x.eventId)];
      for (const f of m.fieldsOf(T.Event, type)) {
        if (f.id === F.EventDate || f.id === F.EventPlace || f.id === F.EventComment || f.type === 'coords' || f.type === 'comment') continue;
        const v = oneLine(m.fieldText(T.Event, x.eventId, f));
        if (v) parts.push(`${f.label.toLowerCase()}: ${v}`);
      }
      const role = m.role(x.roleId);
      // a godfather or a witness tells about somebody else's event, so name them
      const secondary = x.roleId === 27 || x.roleId === 31 || x.roleId === 32 || (role !== undefined && !role.isMain && role.eventTypeId !== null && x.roleId !== 26);
      const main = m.participants(x.eventId).filter((y) => y.personId !== p && y.roleId !== 27 && y.roleId !== 31 && y.roleId !== 32).map((y) => this.name(y.personId));
      const head = secondary ? `${m.roleName(x.roleId, m.persons.get(p)?.sex ?? null)}: ${m.eventTypeName(type).toLowerCase()}${main.length > 0 ? ` (${main.join(', ')})` : ''}` : m.eventTypeName(type);
      const body = parts.filter(Boolean).join('; ');
      out.push(end(`${head}${body ? `${secondary ? ', ' : ': '}${body}` : ''}`) + this.note(x.eventId));
      notes.push(...this.cite(T.Event, x.eventId));
    }
    return out.length > 0 ? { kind: 'events', text: out.join(' '), notes } : null;
  }

  death(p: number): RosterParagraph | null {
    const { m } = this;
    const out: string[] = [];
    const notes: number[] = [];
    const d = m.deathEvent(p);
    if (d !== null) {
      const reason = oneLine(m.str(T.Event, d, F.DeathReason));
      out.push((this.fact(d, this.verb(p, 'Умер', 'Умерла')) || `${this.verb(p, 'Умер', 'Умерла')}, дата неизвестна.`) + (reason ? ` Причина смерти: ${end(reason)}` : '') + this.note(d));
      notes.push(...this.cite(T.Event, d));
    }
    for (const x of m.eventsOf(p)) {
      const type = m.events.get(x.eventId)?.type ?? 0;
      if (!BURIAL_TYPES.has(type) || x.roleId === 27) continue;
      const verb = type === 34 ? this.verb(p, 'Похоронен', 'Похоронена') : this.verb(p, 'Кремирован', 'Кремирована');
      out.push((this.fact(x.eventId, verb) || `${verb}.`) + this.note(x.eventId));
      notes.push(...this.cite(T.Event, x.eventId));
    }
    return out.length > 0 ? { kind: 'death', text: out.join(' '), notes } : null;
  }

  paragraphs(p: number): RosterParagraph[] {
    const comment = this.opts.includeNotes ? this.m.str(T.Person, p, F.PersonComment).trim() : '';
    const all: (RosterParagraph | null)[] = [
      this.life(p), ...(this.opts.includeSpouses ?? true ? this.marriages(p) : []), this.others(p), this.death(p),
      ...comment.split(/\n\s*\n/).filter((s) => s.trim()).map((s): RosterParagraph => ({ kind: 'note', text: s.trim(), notes: [] })),
    ];
    return all.filter((x): x is RosterParagraph => x !== null && (x.text !== '' || x.notes.length > 0)).map((x) => ({ ...x, notes: [...new Set(x.notes)] }));
  }
}

/** Pedigree as structured text: generations of numbered people with paragraphs and footnotes. */
export function buildRoster(m: Model, root: number, opts: RosterOptions): Roster {
  const walkOpts = { ...(opts.generations === undefined ? {} : { generations: opts.generations }), ...(opts.persons ? { persons: opts.persons } : {}), ...(opts.numbering ? { numbering: opts.numbering } : {}) };
  const list = opts.direction === 'up' ? numberAncestors(m, root, walkOpts) : numberDescendants(m, root, walkOpts);
  const writer = new Writer(m, opts);
  const refs = list.map((e): RosterRef => ({ person: e.person, number: e.number, name: writer.name(e.person) }));
  const next = new Map<number, RosterRef[]>();
  list.forEach((e, i) => { if (e.parent !== null) next.set(e.parent, [...(next.get(e.parent) ?? []), refs[i]!]); });
  const described = new Set<number>();
  const generations: RosterGeneration[] = [];
  list.forEach((e, i) => {
    let g = generations[e.generation - 1];
    if (!g) { g = { index: e.generation, title: `Поколение ${e.generation}`, entries: [] }; generations.push(g); }
    const years = m.lifeYears(e.person);
    // numbers can be switched off, so a repeat is recognised by the person as well
    const repeat = e.repeatOf !== null && described.has(e.person);
    described.add(e.person);
    const titleNotes = repeat ? [] : [...new Set(writer.cite(T.Person, e.person))];
    const paragraphs = repeat ? [] : writer.paragraphs(e.person);
    g.entries.push({
      person: e.person, number: e.number, title: `${writer.name(e.person)}${years ? ` (${years})` : ''}`, titleNotes, paragraphs,
      children: next.get(i) ?? [], from: e.parent === null ? null : refs[e.parent]!, repeatOf: repeat ? e.repeatOf : null,
      notes: [...new Set([...titleNotes, ...paragraphs.flatMap((x) => x.notes)])],
    });
  });
  return { title: `${opts.direction === 'up' ? 'Восходящая роспись' : 'Нисходящая роспись'}${list.length > 0 ? `: ${writer.name(root)}` : ''}`, direction: opts.direction, generations, footnotes: writer.footnotes };
}
