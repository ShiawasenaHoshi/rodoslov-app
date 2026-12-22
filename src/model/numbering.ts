import type { Model } from './model.ts';

/** Genery's options: Соса-Страдониц (up), д'Абовилль (1.1.2), Коновалов (4-3), plain sequence, none. */
export type Numbering = 'sosa' | 'daboville' | 'konovalov' | 'sequential' | 'none';

export interface NumberedPerson {
  person: number;
  number: string;
  /** 1 for the root, growing away from it. */
  generation: number;
  /** Index in the result of the entry this one was reached from. */
  parent: number | null;
  /** Number of the first entry of the same person; such entries are not expanded again. */
  repeatOf: string | null;
}

export interface NumberingOptions {
  /** Including the root's own generation. */
  generations?: number;
  /** When given, people outside the set are left out together with everyone reached only through them. */
  persons?: ReadonlySet<number>;
}

/**
 * Breadth-first walk. Each person is expanded once, so a tree with cousin marriages stays linear
 * and wrong data where someone is their own ancestor still ends.
 */
function walk(root: number, opts: NumberingOptions, next: (person: number) => { person: number; slot: number }[], number: (seq: number, slot: number, parent: string | null) => string): NumberedPerson[] {
  const out: NumberedPerson[] = [{ person: root, number: number(1, 1, null), generation: 1, parent: null, repeatOf: null }];
  const first = new Map([[root, out[0]!.number]]);
  for (let i = 0; i < out.length; i++) {
    const e = out[i]!;
    if (e.repeatOf !== null || e.generation >= (opts.generations ?? Infinity)) continue;
    for (const { person, slot } of next(e.person)) {
      if (opts.persons && !opts.persons.has(person)) continue;
      const n = number(out.length + 1, slot, e.number);
      const repeatOf = first.get(person) ?? null;
      if (repeatOf === null) first.set(person, n);
      out.push({ person, number: n, generation: e.generation + 1, parent: i, repeatOf });
    }
  }
  return out;
}

/** Ancestors by generation; Sosa numbers are exact at any depth (father 2n, mother 2n + 1). */
export function numberAncestors(m: Model, root: number, opts: NumberingOptions & { numbering?: Numbering } = {}): NumberedPerson[] {
  if (!m.persons.has(root)) return [];
  const kind = opts.numbering ?? 'sosa';
  return walk(root, opts, (p) => {
    const f = m.father(p);
    const mo = m.mother(p);
    return [...(f === null ? [] : [{ person: f, slot: 0 }]), ...(mo === null ? [] : [{ person: mo, slot: 1 }])];
  }, (seq, slot, parent) => {
    switch (kind) {
      case 'none': return '';
      case 'sequential': return String(seq);
      case 'konovalov': return parent === null ? '1' : `${seq}-${parent.split('-')[0]}`;
      // d'Aboville describes descendants only; for ancestors it falls back to Sosa
      default: return parent === null ? '1' : String(BigInt(parent) * 2n + BigInt(slot));
    }
  });
}

/** Descendants by generation: 1, 1.1, 1.2, 1.2.1… or 1, 2-1, 3-1, 4-3…; children in the parents' order. */
export function numberDescendants(m: Model, root: number, opts: NumberingOptions & { numbering?: Numbering } = {}): NumberedPerson[] {
  if (!m.persons.has(root)) return [];
  const kind = opts.numbering ?? 'daboville';
  return walk(root, opts, (p) => m.children(p).map((person, i) => ({ person, slot: i + 1 })), (seq, slot, parent) => {
    switch (kind) {
      case 'none': return '';
      case 'sequential': return String(seq);
      case 'konovalov': return parent === null ? '1' : `${seq}-${parent.split('-')[0]}`;
      default: return parent === null ? '1' : `${parent}.${slot}`;
    }
  });
}
