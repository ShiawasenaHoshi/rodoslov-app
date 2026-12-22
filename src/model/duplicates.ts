import { certainDays, isVague, toDays, yearsOf } from './dates-util.ts';
import type { DayRange } from './dates-util.ts';
import type { Model } from './model.ts';
import { canonicalName, canonicalPatronymic, canonicalSurname } from './search.ts';

export interface DuplicatePair { a: number; b: number; /** 0…1 */ score: number; reasons: string[] }
export interface DuplicateOptions { minScore?: number }
export const DEFAULT_DUPLICATE_SCORE = 0.6;

interface Profile {
  id: number;
  sex: number | null;
  surnames: string[];
  name: string;
  patronymic: string;
  birth: number | null;
  death: number | null;
  birthDays: DayRange;
  deathDays: DayRange;
}

const disjoint = (x: DayRange, y: DayRange): boolean => (x.max !== null && y.min !== null && x.max < y.min) || (y.max !== null && x.min !== null && y.max < x.min);

/**
 * Pairs that may be one person. Only people with the same normalised surname and given name are
 * compared, so the work stays near-linear; proven contradictions exclude a pair outright.
 */
export function findDuplicates(m: Model, opts: DuplicateOptions = {}): DuplicatePair[] {
  const minScore = opts.minScore ?? DEFAULT_DUPLICATE_SCORE;
  const blocks = new Map<string, Profile[]>();
  for (const { id, sex } of m.persons.values()) {
    const name = canonicalName(m.givenName(id));
    if (!name) continue;
    const birth = m.birthEvent(id);
    const death = m.deathEvent(id);
    const surnames = [...new Set([m.surname(id), m.birthSurname(id)].map(canonicalSurname).filter(Boolean))];
    const p: Profile = {
      id, sex: sex === 1 || sex === 2 ? sex : null, surnames, name, patronymic: canonicalPatronymic(m.patronymic(id)), birth, death,
      birthDays: certainDays(birth === null ? null : m.eventDate(birth)), deathDays: certainDays(death === null ? null : m.eventDate(death)),
    };
    for (const s of surnames.length > 0 ? surnames : ['']) {
      const k = `${s}|${name}`;
      const list = blocks.get(k);
      if (list) list.push(p); else blocks.set(k, [p]);
    }
  }

  const nameOf = (p: number | null): string => (p === null ? '' : canonicalName(m.givenName(p)));
  /** Parents, children, spouses and any two people named separately in one event. */
  const together = (a: number, b: number): boolean => {
    const events = new Set(m.eventsOf(a).map((x) => x.eventId));
    return m.eventsOf(b).some((x) => events.has(x.eventId));
  };
  const isAncestor = (a: number, b: number): boolean => {
    const seen = new Set([b]);
    for (const p of seen) for (const q of m.parents(p)) { if (q === a) return true; seen.add(q); }
    return false;
  };
  const sameDate = (ea: number | null, eb: number | null): 'day' | 'year' | 'near' | null => {
    const da = ea === null ? null : m.eventDate(ea);
    const db = eb === null ? null : m.eventDate(eb);
    if (!da || !db) return null;
    const x = toDays(da);
    const y = toDays(db);
    const vague = isVague(da) || isVague(db);
    if (!vague && x.min !== null && x.min === x.max && y.min === x.min && y.max === y.min) return 'day';
    const xa = yearsOf(da);
    const yb = yearsOf(db);
    if (!vague && xa.min !== null && xa.min === xa.max && yb.min === xa.min && yb.max === yb.min) return 'year';
    // open-ended dates overlap with almost anything and prove nothing
    return x.min !== null && x.max !== null && y.min !== null && y.max !== null ? 'near' : null;
  };

  const compare = (a: Profile, b: Profile): DuplicatePair | null => {
    if (a.sex !== null && b.sex !== null && a.sex !== b.sex) return null;
    if (a.patronymic && b.patronymic && a.patronymic !== b.patronymic) return null;
    if (disjoint(a.birthDays, b.birthDays) || disjoint(a.deathDays, b.deathDays)) return null;
    const outlives = (x: Profile, y: Profile): boolean => x.deathDays.max !== null && y.birthDays.min !== null && x.deathDays.max < y.birthDays.min;
    if (outlives(a, b) || outlives(b, a)) return null;
    const reasons: string[] = [];
    let score = 0;
    const add = (n: number, reason: string): void => { score += n; reasons.push(reason); };
    if (a.surnames.some((s) => b.surnames.includes(s))) add(0.3, 'совпадают фамилия и имя'); else add(0.1, 'совпадает имя');
    if (a.patronymic && b.patronymic) add(0.2, 'совпадает отчество');
    const born = sameDate(a.birth, b.birth);
    if (born === 'day') add(0.35, 'одна дата рождения'); else if (born === 'year') add(0.2, 'один год рождения'); else if (born) add(0.05, 'близкие даты рождения');
    const died = sameDate(a.death, b.death);
    if (died === 'day') add(0.35, 'одна дата смерти'); else if (died === 'year') add(0.2, 'один год смерти'); else if (died) add(0.05, 'близкие даты смерти');
    const pa = a.birth === null ? null : m.eventPlace(a.birth);
    if (pa !== null && b.birth !== null && m.eventPlace(b.birth) === pa) add(0.1, 'одно место рождения');

    const [fa, fb, ma, mb] = [m.father(a.id), m.father(b.id), m.mother(a.id), m.mother(b.id)];
    // the same parents alone mean siblings: families gave a dead child's name to the next one
    if (fa !== null && fa === fb) add(0.05, 'один отец');
    else if (nameOf(fa) && nameOf(fb)) { if (nameOf(fa) === nameOf(fb)) add(0.1, 'одинаковое имя отца'); else return null; }
    if (ma !== null && ma === mb) add(0.05, 'одна мать');
    else if (nameOf(ma) && nameOf(mb)) { if (nameOf(ma) === nameOf(mb)) add(0.1, 'одинаковое имя матери'); else score -= 0.3; }

    const sa = m.spouses(a.id).map((x) => x.person);
    const sb = m.spouses(b.id).map((x) => x.person);
    if (sa.some((x) => sb.includes(x))) add(0.25, 'один и тот же супруг');
    else if (sa.length > 0 && sb.length > 0) {
      const names = new Set(sa.map(nameOf).filter(Boolean));
      if (sb.some((x) => names.has(nameOf(x)))) add(0.2, 'одинаковое имя супруга'); else score -= 0.1;
    }
    if (score < minScore - 1e-9 || together(a.id, b.id) || isAncestor(a.id, b.id) || isAncestor(b.id, a.id)) return null;
    return { a: Math.min(a.id, b.id), b: Math.max(a.id, b.id), score: Math.min(1, Math.round(score * 100) / 100), reasons };
  };

  const found = new Map<string, DuplicatePair>();
  const done = new Set<string>();
  for (const list of blocks.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!;
        const b = list[j]!;
        const k = `${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`;
        // two people can meet in two blocks: by surname and by birth surname
        if (a.surnames.length > 1 && b.surnames.length > 1) { if (done.has(k)) continue; done.add(k); }
        const r = compare(a, b);
        if (r) found.set(k, r);
      }
    }
  }
  return [...found.values()].sort((x, y) => y.score - x.score || x.a - y.a || x.b - y.b);
}

/** Possible duplicates of one person, for the hint while a card is being filled in. */
export function duplicatesOf(m: Model, person: number, opts: DuplicateOptions = {}): DuplicatePair[] {
  return findDuplicates(m, opts).filter((x) => x.a === person || x.b === person);
}
