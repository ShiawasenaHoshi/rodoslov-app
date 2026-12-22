import { certainDays, fullMonths, fullYears, todayNumber, yearsText } from './dates-util.ts';
import type { DayRange } from './dates-util.ts';
import { findDuplicates } from './duplicates.ts';
import { F, FIRST_USER_ID, T } from './fields.ts';
import type { Model, Pair } from './model.ts';
import { canonicalSurname } from './search.ts';

export type CheckRule =
  | 'max-age' | 'alive-too-old' | 'parent-too-old' | 'parent-too-young' | 'spouse-too-young' | 'event-order'
  | 'double-wedding' | 'divorce-without-wedding' | 'births-too-close'
  | 'duplicate' | 'no-clan' | 'no-relatives' | 'own-ancestor';

export interface Check {
  /** Rule and guids of the objects: survives reopening, so a dismissed check stays dismissed. */
  id: string;
  rule: CheckRule;
  severity: 'error' | 'warning';
  persons: number[];
  events: number[];
  text: string;
}

export interface CheckLimits {
  maxAge: number;
  maxParentAge: number;
  /** Genery has one limit for a parent and a spouse. */
  minParentAge: number;
  minSpouseAge: number;
  minMonthsBetweenBirths: number;
  /** Twins may be born on both sides of midnight. */
  twinDays: number;
  /** A child can be born this long after the father's death. */
  posthumousDays: number;
  minDuplicateScore: number;
}
/** The first four are the defaults users know from Genery. */
export const DEFAULT_LIMITS: Readonly<CheckLimits> = {
  maxAge: 120, maxParentAge: 75, minParentAge: 13, minSpouseAge: 13, minMonthsBetweenBirths: 9, twinDays: 2, posthumousDays: 300, minDuplicateScore: 0.7,
};
export const RULE_TITLES: Readonly<Record<CheckRule, string>> = {
  'max-age': 'Возраст больше максимального', 'alive-too-old': 'Нет сведений о смерти', 'parent-too-old': 'Слишком большой возраст родителя',
  'parent-too-young': 'Слишком малый возраст родителя', 'spouse-too-young': 'Слишком малый возраст супруга',
  'event-order': 'Неправильный порядок событий или некорректные даты', 'double-wedding': 'Две свадьбы без развода между ними',
  'divorce-without-wedding': 'Развод без свадьбы', 'births-too-close': 'Меньше 9 месяцев между датами рождения детей',
  duplicate: 'Возможный дубль', 'no-clan': 'Не указан род', 'no-relatives': 'Нет родственников', 'own-ancestor': 'Человек — свой собственный предок',
};

const WEDDING = 3, UNOFFICIAL_WEDDING = 31, CHURCH_WEDDING = 37;
const WEDDINGS: ReadonlySet<number> = new Set([WEDDING, UNOFFICIAL_WEDDING, CHURCH_WEDDING]);
/** Divorce, annulment, unofficial divorce. */
const DIVORCES: ReadonlySet<number> = new Set([4, 24, 36]);
/** Will opening, burial, cremation. */
const AFTER_DEATH: ReadonlySet<number> = new Set([20, 34, 35]);
const BURIALS: ReadonlySet<number> = new Set([34, 35]);

/** x is certainly earlier than y. */
const before = (x: DayRange, y: DayRange): boolean => x.max !== null && y.min !== null && x.max < y.min;
/** Smallest and largest age (full years) the dates allow. */
const minAge = (birth: DayRange, at: DayRange): number | null => (birth.max === null || at.min === null ? null : fullYears(birth.max, at.min));
const maxAge = (birth: DayRange, at: DayRange): number | null => (birth.min === null || at.max === null ? null : fullYears(birth.min, at.max));

/** Everything the dates and links of the file prove wrong, plus a few hints of our own. */
export function runChecks(m: Model, limits: Partial<CheckLimits> & { now?: Date } = {}): Check[] {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const now = todayNumber(limits.now ?? new Date());
  const out: Check[] = [];
  const seen = new Set<string>();
  const report = (rule: CheckRule, severity: Check['severity'], persons: number[], events: number[], text: string): void => {
    const guids = [...persons.map((p) => m.guidOf(T.Person, p)), ...events.map((e) => m.guidOf(T.Event, e))].map(String).sort();
    const id = `${rule}:${guids.join('+')}`;
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ id, rule, severity, persons, events, text });
  };

  const daysCache = new Map<number, DayRange>();
  const days = (e: number | null): DayRange => {
    if (e === null) return { min: null, max: null };
    let d = daysCache.get(e);
    if (!d) { d = certainDays(m.eventDate(e)); daysCache.set(e, d); }
    return d;
  };
  const typeOf = (e: number): number => m.events.get(e)?.type ?? 0;
  const birthDays = (p: number): DayRange => days(m.birthEvent(p));
  const name = (p: number): string => m.fullName(p);
  const title = (e: number): string => `«${m.eventTitle(e)}»`;

  for (const p of m.persons.keys()) {
    const be = m.birthEvent(p);
    const de = m.deathEvent(p);
    const birth = days(be);
    const death = days(de);

    // ── ages ──
    if (de !== null && be !== null) {
      const a = minAge(birth, death);
      if (a !== null && a > L.maxAge) report('max-age', 'error', [p], [be, de], `${name(p)}: возраст на момент смерти ${yearsText(a)}, больше максимального (${L.maxAge})`);
    } else if (be !== null) {
      const a = minAge(birth, { min: now, max: now });
      if (a !== null && a > L.maxAge) report('alive-too-old', 'warning', [p], [be], `${name(p)}: сейчас было бы ${yearsText(a)}, но событие «Смерть» не указано`);
    }

    // ── own events against own birth and death ──
    if (be !== null && de !== null && before(death, birth)) report('event-order', 'error', [p], [be, de], `${name(p)}: смерть раньше рождения`);
    for (const x of m.eventsOf(p)) {
      const e = x.eventId;
      if (e === be || e === de) continue;
      const type = typeOf(e);
      const at = days(e);
      const parentRole = type === 1 && (x.roleId === 2 || x.roleId === 3);
      if (before(at, birth)) {
        report('event-order', 'error', [p], be === null ? [e] : [be, e], parentRole ? `${name(p)}: родитель родился позже ребёнка (${title(e)})` : `${name(p)}: событие ${title(e)} раньше рождения`);
        continue;
      }
      if (BURIALS.has(type) && (x.roleId === 36 || x.roleId === 37) && before(at, death)) report('event-order', 'error', [p], de === null ? [e] : [de, e], `${name(p)}: событие ${title(e)} раньше смерти`);
      // user types and plain participants can be posthumous: a rehabilitation, an award, a memorial
      if (!AFTER_DEATH.has(type) && type < FIRST_USER_ID && x.roleId !== 26) {
        const grace = parentRole && x.roleId === 2 ? L.posthumousDays : 0;
        if (death.max !== null && at.min !== null && at.min > death.max + grace) report('event-order', 'error', [p], de === null ? [e] : [de, e], parentRole ? `${name(p)}: ребёнок родился после смерти ${x.roleId === 3 ? 'матери' : 'отца'} (${title(e)})` : `${name(p)}: событие ${title(e)} после смерти`);
      }
      const kind = m.roleKind(x.roleId);
      if (kind !== 'husband' && kind !== 'wife') continue;
      const oldest = maxAge(birth, at);
      if (type === 1 || type === 8) {
        const kids = m.participants(e).filter((y) => m.roleKind(y.roleId) === 'child').map((y) => y.personId);
        const youngest = minAge(birth, at);
        const whose = kids.length > 0 ? ` (${kids.map(name).join(', ')})` : '';
        if (oldest !== null && oldest < L.minParentAge) report('parent-too-young', 'error', [p, ...kids], [e], `${name(p)}: возраст родителя при событии ${title(e)}${whose} не больше ${oldest}, меньше минимального (${L.minParentAge})`);
        // an adoptive parent may be of any age above the minimum, as in Genery
        if (type === 1 && youngest !== null && youngest > L.maxParentAge) report('parent-too-old', 'warning', [p, ...kids], [e], `${name(p)}: возраст родителя при событии ${title(e)}${whose} не меньше ${youngest}, больше максимального (${L.maxParentAge})`);
      } else if (WEDDINGS.has(type) && oldest !== null && oldest < L.minSpouseAge) {
        report('spouse-too-young', 'warning', [p], [e], `${name(p)}: возраст при событии ${title(e)} не больше ${oldest}, меньше минимального (${L.minSpouseAge})`);
      }
    }

    // ── births of one mother ──
    const births = new Map<number, number[]>();
    for (const x of m.eventsOf(p)) {
      if (x.roleId !== 3 || typeOf(x.eventId) !== 1) continue;
      const kids = m.participants(x.eventId).filter((y) => y.roleId === 1).map((y) => y.personId);
      if (kids.length > 0) births.set(x.eventId, kids);
    }
    // a span of nine months or more can never prove closeness and would hide its neighbours
    const dated = [...births].map(([e, kids]) => ({ e, kids, r: days(e) })).filter((x) => x.r.min !== null && x.r.max !== null && fullMonths(x.r.min, x.r.max) < L.minMonthsBetweenBirths).sort((a, b) => a.r.min! - b.r.min!);
    for (let i = 0; i < dated.length; i++) {
      for (let j = i + 1; j < dated.length; j++) {
        const [a, b] = [dated[i]!, dated[j]!];
        if (fullMonths(a.r.min!, b.r.min!) >= L.minMonthsBetweenBirths) break;
        const widest = Math.max(b.r.max! - a.r.min!, a.r.max! - b.r.min!);
        const farthest = widest === b.r.max! - a.r.min! ? fullMonths(a.r.min!, b.r.max!) : fullMonths(b.r.min!, a.r.max!);
        if (farthest >= L.minMonthsBetweenBirths || b.r.min! - a.r.max! <= L.twinDays) continue;
        const kids = [...a.kids, ...b.kids];
        report('births-too-close', 'warning', [p, ...kids], [a.e, b.e], `${name(p)}: меньше ${L.minMonthsBetweenBirths} месяцев между рождением детей: ${kids.map((k) => `${name(k)} (${m.dateText(T.Event, m.birthEvent(k) ?? 0, F.EventDate)})`).join(' и ')}`);
      }
    }

    // ── no relatives ──
    if (m.pairsOf(p).length === 0 && m.parentPairsOf(p).length === 0) report('no-relatives', 'warning', [p], [], `${name(p)}: нет ни родителей, ни супругов, ни детей`);
  }

  for (const pair of m.pairs.values()) checkWeddings(m, pair, typeOf, days, report);
  checkClans(m, report);
  for (const loop of ancestorLoops(m)) report('own-ancestor', 'error', loop, [], `Человек оказался своим собственным предком: ${loop.map(name).join(', ')}`);
  for (const d of findDuplicates(m, { minScore: L.minDuplicateScore })) report('duplicate', 'warning', [d.a, d.b], [], `Возможно, это один человек: ${name(d.a)} и ${name(d.b)} (${d.reasons.join(', ')})`);
  return out.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'));
}

type Report = (rule: CheckRule, severity: Check['severity'], persons: number[], events: number[], text: string) => void;

function checkWeddings(m: Model, pair: Pair, typeOf: (e: number) => number, days: (e: number | null) => DayRange, report: Report): void {
  const { husband: h, wife: w } = pair;
  if (h === null || w === null) return;
  const couple = (e: number): boolean => {
    const roles = m.participants(e).filter((x) => m.roleKind(x.roleId) !== 'none');
    return roles.some((x) => x.personId === h) && roles.some((x) => x.personId === w);
  };
  const shared = m.eventsOf(h).map((x) => x.eventId).filter((e) => WEDDINGS.has(typeOf(e)) || DIVORCES.has(typeOf(e))).filter(couple);
  const weddings = shared.filter((e) => WEDDINGS.has(typeOf(e)));
  const divorces = shared.filter((e) => DIVORCES.has(typeOf(e)));
  const names = `${m.fullName(h)} и ${m.fullName(w)}`;
  if (divorces.length > 0 && weddings.length === 0) report('divorce-without-wedding', 'warning', [h, w], divorces, `${names}: развод без свадьбы`);
  // a church wedding next to a civil one is normal, so only events of one type are compared
  for (const type of [WEDDING, UNOFFICIAL_WEDDING, CHURCH_WEDDING]) {
    const same = weddings.filter((e) => typeOf(e) === type);
    const free = [...divorces];
    for (let i = 1; i < same.length; i++) {
      const [a, b] = before(days(same[i]!), days(same[i - 1]!)) ? [same[i]!, same[i - 1]!] : [same[i - 1]!, same[i]!];
      const k = free.findIndex((d) => !before(days(d), days(a)) && !before(days(b), days(d)));
      if (k >= 0) free.splice(k, 1);
      else report('double-wedding', 'warning', [h, w], [a, b], `${names}: две свадьбы без развода между ними`);
    }
  }
  if (weddings.length > 0) for (const d of divorces) if (weddings.every((e) => before(days(d), days(e)))) report('event-order', 'error', [h, w], [d, ...weddings], `${names}: развод раньше свадьбы`);
}

/** People without a clan although blood relatives' surname has one. */
function checkClans(m: Model, report: Report): void {
  const own = (p: number): string => {
    const birth = m.birthSurname(p);
    if (birth) return canonicalSurname(birth);
    const s = canonicalSurname(m.surname(p));
    // a wife's only recorded surname may be her husband's: no evidence that she is of his clan
    const husbands = m.persons.get(p)?.sex === 2 ? m.spouses(p) : [];
    const father = m.father(p);
    return husbands.some((x) => canonicalSurname(m.surname(x.person)) === s) && (father === null || canonicalSurname(m.surname(father)) !== s) ? '' : s;
  };
  const clans = new Map<string, Map<number, number>>();
  const without: { p: number; s: string }[] = [];
  for (const p of m.persons.keys()) {
    const s = own(p);
    if (!s) continue;
    const clan = m.link(T.Person, p, F.Clan)?.recId;
    if (clan === undefined) { without.push({ p, s }); continue; }
    const counts = clans.get(s) ?? new Map<number, number>();
    counts.set(clan, (counts.get(clan) ?? 0) + 1);
    clans.set(s, counts);
  }
  for (const { p, s } of without) {
    const best = [...(clans.get(s) ?? [])].sort((a, b) => b[1] - a[1])[0];
    if (best) report('no-clan', 'warning', [p], [], `${m.fullName(p)}: не указан род, хотя у однофамильцев он есть («${m.clanName(best[0])}»)`);
  }
}

/** Groups of people who are each other's ancestors (Tarjan's components, without recursion). */
function ancestorLoops(m: Model): number[][] {
  const index = new Map<number, number>();
  const low = new Map<number, number>();
  const onStack = new Set<number>();
  const stack: number[] = [];
  const loops: number[][] = [];
  for (const start of m.persons.keys()) {
    if (index.has(start)) continue;
    const work: { p: number; parents: number[]; i: number }[] = [];
    const enter = (p: number): void => { index.set(p, index.size); low.set(p, index.get(p)!); stack.push(p); onStack.add(p); work.push({ p, parents: m.parents(p), i: 0 }); };
    enter(start);
    while (work.length > 0) {
      const top = work.at(-1)!;
      if (top.i < top.parents.length) {
        const q = top.parents[top.i++]!;
        if (!index.has(q)) enter(q);
        else if (onStack.has(q)) low.set(top.p, Math.min(low.get(top.p)!, index.get(q)!));
        continue;
      }
      work.pop();
      const parent = work.at(-1);
      if (parent) low.set(parent.p, Math.min(low.get(parent.p)!, low.get(top.p)!));
      if (low.get(top.p) !== index.get(top.p)) continue;
      const group: number[] = [];
      for (let q = -1; q !== top.p;) { q = stack.pop()!; onStack.delete(q); group.push(q); }
      if (group.length > 1 || top.parents.includes(top.p)) loops.push(group.reverse());
    }
  }
  return loops;
}
