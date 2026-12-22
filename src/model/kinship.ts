import { PairStatus } from './model.ts';
import type { Model, Pair } from './model.ts';
import { toDays } from './dates-util.ts';

export interface Relationship {
  /** What b is to a: «тёща», «двоюродный брат», or a chain «жена двоюродного брата». */
  term: string;
  /** Shortest chain of person ids from a to b, both included. */
  path: number[];
  /** Step by step: «мать жены», plus common ancestors for blood relatives. */
  description: string;
}

/** A noun in the two cases a chain needs. */
interface Term { nom: string; gen: string }
/** 1 male, 2 female, 0 unknown. */
type Sex = 0 | 1 | 2;
const t = (nom: string, gen: string): Term => ({ nom, gen });
const bySex = (sex: Sex, m: Term, f: Term, n: Term): Term => (sex === 1 ? m : sex === 2 ? f : n);

const FATHER = t('отец', 'отца'), MOTHER = t('мать', 'матери'), PARENT = t('родитель', 'родителя');
const SON = t('сын', 'сына'), DAUGHTER = t('дочь', 'дочери'), CHILD = t('ребёнок', 'ребёнка');
const BROTHER = t('брат', 'брата'), SISTER = t('сестра', 'сестры'), SIBLING = t('брат или сестра', 'брата или сестры');
const GRANDFATHER = t('дедушка', 'дедушки'), GRANDMOTHER = t('бабушка', 'бабушки'), GRANDPARENT = t('дедушка или бабушка', 'дедушки или бабушки');
const UNCLE = t('дядя', 'дяди'), AUNT = t('тётя', 'тёти'), UNCLE_AUNT = t('дядя или тётя', 'дяди или тёти');
const NEPHEW = t('племянник', 'племянника'), NIECE = t('племянница', 'племянницы'), NEPHEW_NIECE = t('племянник или племянница', 'племянника или племянницы');

/** «прадед», «прапрадед», then «пра(3)дед»: long rows of «пра» cannot be counted by eye. */
const pra = (n: number): string => (n < 3 ? 'пра'.repeat(n) : `пра(${n})`);
const COUSIN = ['', '', 'двоюродн', 'троюродн', 'четвероюродн', 'пятиюродн', 'шестиюродн', 'семиюродн'];
const adjective = (stem: string, sex: Sex): Term => (sex === 2 ? t(`${stem}ая`, `${stem}ой`) : t(`${stem}ый`, `${stem}ого`));
const join = (a: Term, b: Term): Term => t(`${a.nom} ${b.nom}`, `${a.gen} ${b.gen}`);
const withDegree = (degree: number, sex: Sex, x: Term): Term => (degree < 2 ? x : join(adjective(COUSIN[degree] ?? `${degree}-юродн`, sex), x));
const prefixed = (n: number, x: Term, neutral?: readonly [Term, Term]): Term => {
  if (neutral) { const [a, b] = neutral; return t(`${pra(n)}${a.nom} или ${pra(n)}${b.nom}`, `${pra(n)}${a.gen} или ${pra(n)}${b.gen}`); }
  return t(pra(n) + x.nom, pra(n) + x.gen);
};

/** Blood term by the number of steps up to the common ancestor and down from it (the terms Genery shows). */
export function bloodTerm(up: number, down: number, sex: Sex): Term {
  if (down === 0) {
    if (up === 1) return bySex(sex, FATHER, MOTHER, PARENT);
    const n = up - 2;
    if (n === 0) return bySex(sex, GRANDFATHER, GRANDMOTHER, GRANDPARENT);
    const ded = t('дед', 'деда');
    return sex === 0 ? prefixed(n, ded, [ded, GRANDMOTHER]) : prefixed(n, sex === 1 ? ded : GRANDMOTHER);
  }
  if (up === 0) {
    if (down === 1) return bySex(sex, SON, DAUGHTER, CHILD);
    const son = t('внук', 'внука'), daughter = t('внучка', 'внучки');
    return sex === 0 ? prefixed(down - 2, son, [son, daughter]) : prefixed(down - 2, sex === 1 ? son : daughter);
  }
  if (up === down) return withDegree(up, sex, bySex(sex, BROTHER, SISTER, SIBLING));
  if (up - down === 1) return withDegree(down, sex, bySex(sex, UNCLE, AUNT, UNCLE_AUNT));
  if (up > down) {
    const n = up - down - 2;
    return withDegree(down + 1, sex, sex === 0 ? prefixed(n, GRANDFATHER, [GRANDFATHER, GRANDMOTHER]) : prefixed(n, sex === 1 ? GRANDFATHER : GRANDMOTHER));
  }
  if (down - up === 1) return withDegree(up, sex, bySex(sex, NEPHEW, NIECE, NEPHEW_NIECE));
  return withDegree(up, sex, join(adjective(`${pra(down - up - 2)}внучат`, sex), bySex(sex, NEPHEW, NIECE, NEPHEW_NIECE)));
}

const married = (s: number): boolean => s === PairStatus.Undefined || s >= PairStatus.Marriage;

function coupleTerm(status: number, sex: Sex): Term {
  const husband = t('муж', 'мужа'), wife = t('жена', 'жены'), spouse = t('супруг', 'супруга');
  const base = bySex(sex, husband, wife, spouse);
  switch (status) {
    case PairStatus.Children: return bySex(sex, t('отец ребёнка', 'отца ребёнка'), t('мать ребёнка', 'матери ребёнка'), t('второй родитель ребёнка', 'второго родителя ребёнка'));
    case PairStatus.BeforeMarriage: return bySex(sex, t('жених', 'жениха'), t('невеста', 'невесты'), t('обручённый партнёр', 'обручённого партнёра'));
    case PairStatus.UnoffMarriage: return join(sex === 2 ? t('неофициальная', 'неофициальной') : t('неофициальный', 'неофициального'), base);
    case PairStatus.Divorce: return join(sex === 2 ? t('бывшая', 'бывшей') : t('бывший', 'бывшего'), base);
    case PairStatus.UnoffDivorce: return join(sex === 2 ? t('бывшая неофициальная', 'бывшей неофициальной') : t('бывший неофициальный', 'бывшего неофициального'), base);
    default: return base;
  }
}

/** U/D blood parent/child, u/d adoptive parent/child, S spouse. */
type Kind = 'U' | 'D' | 'u' | 'd' | 'S';
interface Edge { kind: Kind; to: number; pair?: Pair }
interface Segment { kind: 'blood' | 'u' | 'd' | 'S'; up: number; down: number; from: number; to: number; pair?: Pair }

/** Relationships of everyone to one person: the search runs once, each answer is then cheap. */
export function makeKinship(m: Model, a: number): (b: number) => Relationship | null {
  const sexCache = new Map<number, Sex>();
  const sexOf = (p: number): Sex => {
    let s = sexCache.get(p);
    if (s === undefined) {
      const own = m.persons.get(p)?.sex;
      // a father or a wife has a known gender even when the field is empty
      const pair = own === 1 || own === 2 ? undefined : m.pairsOf(p)[0];
      s = own === 1 || own === 2 ? own : pair ? (pair.husband === p ? 1 : 2) : 0;
      sexCache.set(p, s);
    }
    return s;
  };

  /** Ancestors with the step they were reached from; the first visit is the shortest. */
  const ancestorsOf = (p: number): Map<number, { depth: number; from: number | null }> => {
    const seen = new Map<number, { depth: number; from: number | null }>([[p, { depth: 0, from: null }]]);
    const queue = [p];
    for (let i = 0; i < queue.length; i++) {
      const depth = seen.get(queue[i]!)!.depth + 1;
      for (const q of m.parents(queue[i]!)) if (!seen.has(q)) { seen.set(q, { depth, from: queue[i]! }); queue.push(q); }
    }
    return seen;
  };
  const mine = ancestorsOf(a);

  let reached: Map<number, { from: number; edge: Edge }> | null = null;
  const edges = (p: number): Edge[] => {
    const adoptive = m.parentPairsOf(p).filter((x) => x.child.adopted).flatMap((x) => [x.pair.husband, x.pair.wife]).filter((x): x is number => x !== null);
    const spouses = m.spouses(p).map((x): Edge => ({ kind: 'S', to: x.person, pair: x.pair }));
    const born = m.children(p);
    const own = new Set(born);
    return [
      ...m.parents(p).map((to): Edge => ({ kind: 'U', to })), ...born.map((to): Edge => ({ kind: 'D', to })),
      ...spouses.filter((e) => married(e.pair!.status)), ...spouses.filter((e) => !married(e.pair!.status)),
      ...adoptive.map((to): Edge => ({ kind: 'u', to })), ...m.children(p, true).filter((c) => !own.has(c)).map((to): Edge => ({ kind: 'd', to })),
    ];
  };
  const reach = (): Map<number, { from: number; edge: Edge }> => {
    if (reached) return reached;
    reached = new Map();
    const queue = [a];
    for (let i = 0; i < queue.length; i++) {
      for (const edge of edges(queue[i]!)) if (edge.to !== a && !reached.has(edge.to)) { reached.set(edge.to, { from: queue[i]!, edge }); queue.push(edge.to); }
    }
    return reached;
  };

  /** Nearest common ancestor route from a to b, or null. */
  const blood = (b: number): { up: number; down: number; path: number[]; common: number } | null => {
    const theirs = ancestorsOf(b);
    let best: { up: number; down: number; common: number } | null = null;
    for (const [c, { depth: down }] of theirs) {
      const up = mine.get(c)?.depth;
      if (up !== undefined && (!best || up + down < best.up + best.down)) best = { up, down, common: c };
    }
    if (!best) return null;
    const path: number[] = [];
    for (let x: number | null = best.common; x !== null; x = mine.get(x)!.from) path.unshift(x);
    for (let x = theirs.get(best.common)!.from; x !== null; x = theirs.get(x)!.from) path.push(x);
    return { ...best, path };
  };

  /** Whether two children of `common` have one or two parents in common; null when it is not known. */
  const halfness = (common: number, x: number, y: number): { half: boolean | null; other: number | null } => {
    const viaFather = m.father(x) === common;
    const ox = viaFather ? m.mother(x) : m.father(x);
    const oy = m.father(y) === common ? m.mother(y) : m.father(y);
    return ox === null || oy === null ? { half: null, other: null } : ox === oy ? { half: false, other: ox } : { half: true, other: null };
  };

  const isTwin = (x: number, y: number): boolean => {
    const ex = m.birthEvent(x);
    const ey = m.birthEvent(y);
    if (ex === null || ey === null) return false;
    if (ex === ey) return true;
    const dx = m.eventDate(ex);
    const dy = m.eventDate(ey);
    if (dx?.type !== 0 || dy?.type !== 0) return false;
    const rx = toDays(dx);
    const ry = toDays(dy);
    return rx.min !== null && rx.min === rx.max && ry.min === rx.min && ry.max === rx.min;
  };

  const twin = (sex: Sex): Term => bySex(sex, t('брат-близнец', 'брата-близнеца'), t('сестра-близнец', 'сестры-близнеца'), t('брат или сестра близнец', 'брата или сестры близнеца'));

  /** Term for a blood route given as person ids; index `up` is the common ancestor. */
  const routeTerm = (path: readonly number[], up: number): Term => {
    const down = path.length - 1 - up;
    const b = path.at(-1)!;
    const sex = sexOf(b);
    const base = bloodTerm(up, down, sex);
    if (up === 0 || down === 0) return base;
    const x = path[up - 1]!;
    const y = path[up + 1]!;
    const { half } = halfness(path[up]!, x, y);
    if (up === 1 && down === 1) {
      if (half) {
        const stem = m.father(x) === path[up] ? 'единокровн' : 'единоутробн';
        return join(adjective(stem, sex), base);
      }
      return isTwin(x, y) ? twin(sex) : base;
    }
    return half ? join(adjective('неполнородн', sex), base) : base;
  };

  const segmentsOf = (path: readonly number[], kinds: readonly Edge[]): Segment[] => {
    const out: Segment[] = [];
    kinds.forEach((e, i) => {
      const last = out.at(-1);
      const from = path[i]!;
      if (e.kind === 'U' || e.kind === 'D') {
        // «down then up» leads to another family, so it starts a new segment
        if (last?.kind === 'blood' && !(e.kind === 'U' && last.down > 0)) { last.to = e.to; if (e.kind === 'U') last.up++; else last.down++; }
        else out.push({ kind: 'blood', up: e.kind === 'U' ? 1 : 0, down: e.kind === 'D' ? 1 : 0, from, to: e.to });
      } else out.push({ kind: e.kind, up: 0, down: 0, from, to: e.to, ...(e.pair ? { pair: e.pair } : {}) });
    });
    return out;
  };

  const stepTerm = (kind: Kind, to: number, pair?: Pair): Term => {
    const sex = sexOf(to);
    switch (kind) {
      case 'U': return bloodTerm(1, 0, sex);
      case 'D': return bloodTerm(0, 1, sex);
      case 'u': return sex === 2 ? t('приёмная мать', 'приёмной матери') : sex === 1 ? t('приёмный отец', 'приёмного отца') : t('приёмный родитель', 'приёмного родителя');
      case 'd': return bySex(sex, t('приёмный сын', 'приёмного сына'), t('приёмная дочь', 'приёмной дочери'), t('приёмный ребёнок', 'приёмного ребёнка'));
      case 'S': return coupleTerm(pair?.status ?? 0, sex);
    }
  };
  const chain = (terms: readonly Term[]): string => terms.map((x, i) => (i === terms.length - 1 ? x.nom : x.gen)).reverse().join(' ');

  /** Step-by-step chain with «parent, child» folded into «brother». */
  const describe = (path: readonly number[], kinds: readonly Edge[]): string => {
    const terms: Term[] = [];
    for (let i = 0; i < kinds.length; i++) {
      const e = kinds[i]!;
      if (e.kind === 'U' && kinds[i + 1]?.kind === 'D') { terms.push(routeTerm(path.slice(i, i + 3), 1)); i++; } else terms.push(stepTerm(e.kind, e.to, e.pair));
    }
    return chain(terms);
  };

  /** One-word terms for relatives by marriage and adoption, by the shape of the chain. */
  const special = (seg: readonly Segment[], b: number): string | null => {
    if (seg.some((s) => s.kind === 'S' && !married(s.pair!.status))) return null;
    const shape = seg.map((s) => (s.kind === 'blood' ? 'U'.repeat(s.up) + 'D'.repeat(s.down) : s.kind)).join(',');
    const sex = sexOf(b);
    const pick = (male: string, female: string, neutral: string): string => (sex === 1 ? male : sex === 2 ? female : neutral);
    const spouse = seg[0]!.kind === 'S' ? sexOf(seg[0]!.to) : 0;
    switch (shape) {
      case 'S,U': return spouse === 2 ? pick('тесть', 'тёща', 'тесть или тёща') : spouse === 1 ? pick('свёкор', 'свекровь', 'свёкор или свекровь') : null;
      case 'S,UD': return spouse === 2 ? pick('шурин', 'свояченица', 'шурин или свояченица') : spouse === 1 ? pick('деверь', 'золовка', 'деверь или золовка') : null;
      case 'S,UD,S': return spouse === 2 && sexOf(seg[1]!.to) === 2 && sex === 1 ? 'свояк' : spouse === 1 && sexOf(seg[1]!.to) === 1 && sex === 2 ? 'невестка' : null;
      case 'D,S': case 'UD,S': return pick('зять', 'невестка', 'зять или невестка');
      case 'D,S,U': return pick('сват', 'сватья', 'сват или сватья');
      case 'U,S': return pick('отчим', 'мачеха', 'отчим или мачеха');
      case 'S,D': return pick('пасынок', 'падчерица', 'пасынок или падчерица');
      case 'U,S,D': return pick('сводный брат', 'сводная сестра', 'сводный брат или сестра');
      case 'u,D': case 'U,d': case 'u,d': return pick('приёмный брат', 'приёмная сестра', 'приёмный брат или сестра');
      default: return null;
    }
  };

  return (b) => {
    if (!m.persons.has(a) || !m.persons.has(b)) return null;
    if (a === b) return { term: 'тот же человек', path: [a], description: 'тот же человек' };
    const spouse = m.spouses(a).filter((x) => x.person === b).sort((x, y) => y.pair.status - x.pair.status)[0];
    const kin = blood(b);
    const couple = spouse && (married(spouse.pair.status) || !kin) ? stepTerm('S', b, spouse.pair).nom : null;
    if (kin) {
      const edgesOf = kin.path.slice(1).map((to, i): Edge => ({ kind: i < kin.up ? 'U' : 'D', to }));
      const term = routeTerm(kin.path, kin.up).nom;
      if (couple) return { term: couple, path: [a, b], description: `${couple}; также ${term}` };
      const steps = describe(kin.path, edgesOf);
      const notes = steps === term ? [] : [steps];
      if (kin.up > 0 && kin.down > 0) {
        const { half, other } = halfness(kin.common, kin.path[kin.up - 1]!, kin.path[kin.up + 1]!);
        const names = [kin.common, ...(other === null ? [] : [other])].map((x) => m.fullName(x)).join(' и ');
        notes.push(`${other === null ? 'общий предок' : 'общие предки'}: ${names}${half === null ? ' (второй общий предок неизвестен)' : ''}`);
      }
      return { term, path: kin.path, description: notes.join('; ') || term };
    }
    if (couple) return { term: couple, path: [a, b], description: couple };
    const seen = reach();
    if (!seen.has(b)) return null;
    const path = [b];
    const kinds: Edge[] = [];
    for (let x = b; x !== a;) { const s = seen.get(x)!; kinds.unshift(s.edge); path.unshift(s.from); x = s.from; }
    const seg = segmentsOf(path, kinds);
    let at = 0;
    const terms = seg.map((s): Term => {
      if (s.kind !== 'blood') { at++; return stepTerm(s.kind, s.to, s.pair); }
      const part = path.slice(at, at + s.up + s.down + 1);
      at += s.up + s.down;
      return routeTerm(part, s.up);
    });
    return { term: special(seg, b) ?? chain(terms), path, description: describe(path, kinds) };
  };
}

/** What b is to a; null when no chain of relatives links them. */
export function relationship(m: Model, a: number, b: number): Relationship | null {
  return makeKinship(m, a)(b);
}
