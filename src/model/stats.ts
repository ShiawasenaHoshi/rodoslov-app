import { Calendar, DateType } from '../core/atdb/dates.ts';
import type { GDate } from '../core/atdb/dates.ts';
import { ageAt, dateToGDate, fromDay, gregorianDay, julianDay, todayNumber, yearsOf } from './dates-util.ts';
import type { Model, Pair } from './model.ts';
import { PairStatus } from './model.ts';
import { canonicalSurname, normalize } from './search.ts';

export interface Count { name: string; count: number }
export interface GenerationStats { /** 0 is the root, 1 parents, -1 children. */ generation: number; count: number; males: number; females: number; living: number; averageLifespan: number | null }
export interface Stats {
  persons: number;
  living: number;
  deceased: number;
  males: number;
  females: number;
  unknownSex: number;
  events: number;
  couples: number;
  averageLifespan: number | null;
  /** How many people the average is based on. */
  lifespanKnown: number;
  averageAgeOfLiving: number | null;
  averageAgeKnown: number;
  averageChildren: number | null;
  maleNames: Count[];
  femaleNames: Count[];
  surnames: Count[];
  /** `decade` is its first year: 1880 for the 1880s. */
  birthsPerDecade: { decade: number; count: number }[];
  longestLived: { person: number; age: number }[];
  eventsPerType: { type: number; name: string; count: number }[];
  /** Direct ancestors and descendants of the root; empty without a root. */
  byGeneration: GenerationStats[];
}
export interface StatsOptions { now?: Date; root?: number; top?: number; persons?: ReadonlySet<number> }

/** An age good enough for an average: at most a year of spread and no «около». */
function knownAge(from: GDate | null, to: GDate | null): number | null {
  if (!from || !to || [from, to].some((d) => d.type === DateType.About || d.type === DateType.Estimated)) return null;
  const a = ageAt(from, to);
  return a && a.max - a.min <= 1 ? (a.min + a.max) / 2 : null;
}
const average = (a: readonly number[]): number | null => (a.length === 0 ? null : a.reduce((s, x) => s + x, 0) / a.length);

class Counter {
  private readonly groups = new Map<string, Map<string, number>>();
  add(key: string, shown: string): void {
    const g = this.groups.get(key) ?? new Map<string, number>();
    g.set(shown, (g.get(shown) ?? 0) + 1);
    this.groups.set(key, g);
  }
  /** Most common first, each under its most common spelling. */
  top(n: number): Count[] {
    return [...this.groups.values()].map((g) => {
      const forms = [...g].sort((a, b) => b[1] - a[1]);
      return { name: forms[0]![0], count: forms.reduce((s, x) => s + x[1], 0) };
    }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ru')).slice(0, n);
  }
}

export function computeStats(m: Model, opts: StatsOptions = {}): Stats {
  const now = dateToGDate(opts.now ?? new Date());
  const top = opts.top ?? 10;
  const people = [...m.persons.values()].filter((p) => !opts.persons || opts.persons.has(p.id));
  const eventDate = (e: number | null): GDate | null => (e === null ? null : m.eventDate(e));
  const lifespans = new Map<number, number>();
  const ages: number[] = [];
  const childCounts: number[] = [];
  const male = new Counter(), female = new Counter(), surnames = new Counter();
  const decades = new Map<number, number>();
  let living = 0, males = 0, females = 0;
  for (const { id, sex } of people) {
    if (sex === 1) males++; else if (sex === 2) females++;
    const alive = m.isAlive(id);
    const born = eventDate(m.birthEvent(id));
    if (alive) {
      living++;
      const age = knownAge(born, now);
      // no death event on an ancestor from the 18th century means «not entered», not «alive at 250»
      if (age !== null && age <= 120) ages.push(age);
    } else {
      const age = knownAge(born, eventDate(m.deathEvent(id)));
      if (age !== null) lifespans.set(id, age);
    }
    const kids = m.children(id).length;
    if (kids > 0) childCounts.push(kids);
    const given = m.givenName(id).trim();
    if (given && (sex === 1 || sex === 2)) (sex === 1 ? male : female).add(normalize(given), given);
    const surname = (m.birthSurname(id) || m.surname(id)).trim();
    if (surname) surnames.add(canonicalSurname(surname), surname);
    if (born) {
      const y = yearsOf(born);
      if (y.min !== null && y.max !== null && Math.floor(y.min / 10) === Math.floor(y.max / 10)) { const d = Math.floor(y.min / 10) * 10; decades.set(d, (decades.get(d) ?? 0) + 1); }
    }
  }
  const types = new Map<number, number>();
  let events = 0;
  for (const e of m.events.values()) {
    if (opts.persons && !m.participants(e.id).some((x) => opts.persons!.has(x.personId))) continue;
    events++;
    types.set(e.type, (types.get(e.type) ?? 0) + 1);
  }
  const inScope = (p: number | null): boolean => p !== null && (!opts.persons || opts.persons.has(p));
  return {
    persons: people.length, living, deceased: people.length - living, males, females, unknownSex: people.length - males - females, events,
    couples: [...m.pairs.values()].filter((x) => inScope(x.husband) && inScope(x.wife)).length,
    averageLifespan: average([...lifespans.values()]), lifespanKnown: lifespans.size,
    averageAgeOfLiving: average(ages), averageAgeKnown: ages.length,
    averageChildren: average(childCounts),
    maleNames: male.top(top), femaleNames: female.top(top), surnames: surnames.top(top),
    birthsPerDecade: [...decades].map(([decade, count]) => ({ decade, count })).sort((a, b) => a.decade - b.decade),
    longestLived: [...lifespans].map(([person, age]) => ({ person, age: Math.floor(age) })).sort((a, b) => b.age - a.age || a.person - b.person).slice(0, top),
    eventsPerType: [...types].map(([type, count]) => ({ type, name: m.eventTypeName(type), count })).sort((a, b) => b.count - a.count || a.type - b.type),
    byGeneration: opts.root === undefined || !m.persons.has(opts.root) ? [] : generations(m, opts.root, lifespans, opts.persons),
  };
}

function generations(m: Model, root: number, lifespans: ReadonlyMap<number, number>, only?: ReadonlySet<number>): GenerationStats[] {
  const level = new Map<number, number>([[root, 0]]);
  for (const [step, next] of [[1, (p: number) => m.parents(p)], [-1, (p: number) => m.children(p)]] as const) {
    const queue = [root];
    // a person met twice keeps the nearest generation
    for (let i = 0; i < queue.length; i++) for (const q of next(queue[i]!)) if (!level.has(q)) { level.set(q, level.get(queue[i]!)! + step); queue.push(q); }
  }
  const byLevel = new Map<number, number[]>();
  for (const [p, g] of level) if (!only || only.has(p)) byLevel.set(g, [...(byLevel.get(g) ?? []), p]);
  return [...byLevel].sort((a, b) => b[0] - a[0]).map(([generation, people]) => ({
    generation, count: people.length,
    males: people.filter((p) => m.persons.get(p)?.sex === 1).length, females: people.filter((p) => m.persons.get(p)?.sex === 2).length,
    living: people.filter((p) => m.isAlive(p)).length,
    averageLifespan: average(people.map((p) => lifespans.get(p)).filter((x): x is number => x !== undefined)),
  }));
}

export interface Anniversary {
  kind: 'birth' | 'wedding' | 'death';
  event: number;
  persons: number[];
  /** The coming day, Gregorian. */
  date: { y: number; m: number; d: number };
  inDays: number;
  /** Years passed by that day; null when the year of the event is unknown. */
  years: number | null;
  round: boolean;
  /** «Золотая свадьба» for wedding years that have a name. */
  title: string | null;
}
export interface AnniversaryOptions { now?: Date; /** How many days ahead, today included as 0. */ days?: number; livingOnly?: boolean; surname?: string }

/** Traditional Russian names of wedding anniversaries. */
export const WEDDING_NAMES: ReadonlyMap<number, string> = new Map([
  [1, 'Ситцевая'], [2, 'Бумажная'], [3, 'Кожаная'], [4, 'Льняная'], [5, 'Деревянная'], [6, 'Чугунная'], [7, 'Медная'], [8, 'Жестяная'], [10, 'День роз или оловянная'],
  [15, 'Стеклянная или хрустальная'], [20, 'Фарфоровая'], [25, 'Серебряная'], [30, 'Жемчужная'], [35, 'Коралловая'], [40, 'Рубиновая'], [45, 'Сапфировая'], [50, 'Золотая'],
  [55, 'Изумрудная'], [60, 'Бриллиантовая'], [65, 'Железная'], [70, 'Благодатная'], [75, 'Коронная'], [80, 'Дубовая'], [90, 'Гранитная'], [100, 'Красная'],
]);

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
/** Round for people: every ten years, and the quarters of a century. */
export const isRound = (years: number): boolean => years > 0 && (years % 10 === 0 || years % 25 === 0);

/** Gregorian day and month of a date that has both; the year stays null when it is unknown. */
function dayOf(d: GDate | null, thisYear: number): { y: number | null; m: number; d: number } | null {
  if (!d || (d.type !== DateType.Exact && d.type !== DateType.Calculated) || d.calendar === Calendar.BC || d.first.d === null || d.first.m === null) return null;
  const { y, m, d: day } = d.first;
  if (d.calendar !== Calendar.Julian) return { y, m, d: day };
  // without a year take today's gap between the calendars, as churches do
  const g = fromDay(julianDay(y ?? thisYear, m, day));
  return { y: y === null ? null : g.y, m: g.m, d: g.d };
}

export function anniversaries(m: Model, opts: AnniversaryOptions = {}): Anniversary[] {
  const now = opts.now ?? new Date();
  const today = todayNumber(now);
  const year = now.getFullYear();
  const days = opts.days ?? 10;
  const surname = opts.surname ? canonicalSurname(opts.surname) : '';
  const matches = (p: number): boolean => surname === '' || [m.surname(p), m.birthSurname(p)].some((s) => s !== '' && canonicalSurname(s) === surname);
  const out: Anniversary[] = [];
  const add = (kind: Anniversary['kind'], event: number, persons: number[]): void => {
    const date = dayOf(m.eventDate(event), year);
    if (!date || !persons.some(matches)) return;
    for (const y of [year, year + 1]) {
      // people born on 29 February celebrate on the 28th in common years
      const d = date.m === 2 && date.d === 29 && !isLeap(y) ? 28 : date.d;
      const inDays = gregorianDay(y, date.m, d) - today;
      if (inDays < 0) continue;
      const years = date.y === null ? null : y - date.y;
      // the event itself, or one entered ahead of time, is not an anniversary yet
      if (inDays <= days && (years === null || years > 0)) {
        const name = kind === 'wedding' && years !== null ? WEDDING_NAMES.get(years) : undefined;
        out.push({ kind, event, persons, date: { y, m: date.m, d }, inDays, years, round: years !== null && isRound(years), title: name === undefined ? null : years === 10 ? name : `${name} свадьба` });
      }
      break;
    }
  };
  for (const p of m.persons.keys()) {
    const alive = m.isAlive(p);
    const b = m.birthEvent(p);
    if (b !== null && (alive || !opts.livingOnly)) add('birth', b, [p]);
    const d = m.deathEvent(p);
    if (d !== null && !opts.livingOnly) add('death', d, [p]);
  }
  for (const pair of m.pairs.values()) if (lasting(m, pair, opts.livingOnly ?? false)) add('wedding', pair.marriage!, [pair.husband!, pair.wife!]);
  return out.sort((a, b) => a.inDays - b.inDays || a.event - b.event);
}

/** A marriage worth congratulating on: with both spouses known and without a divorce. */
function lasting(m: Model, pair: Pair, livingOnly: boolean): boolean {
  if (pair.marriage === null || pair.husband === null || pair.wife === null || pair.status >= PairStatus.Divorce) return false;
  return !livingOnly || (m.isAlive(pair.husband) && m.isAlive(pair.wife));
}
