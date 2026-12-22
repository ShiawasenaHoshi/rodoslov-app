import type { Model } from './model.ts';

/**
 * Whose tree to draw when nobody has been chosen: the starred person, otherwise a guess.
 * Files often begin with the oldest known ancestor, and the direct line of such a person is the whole
 * clan. So the first record is taken only when it knows a fair share of ancestors; if not, the person
 * who knows most of them. The guess is announced on the tree.
 * `kept` is the guess made before: an edit must not switch the tree to somebody else.
 */
export function mainPerson(m: Model, kept: number | null = null): { id: number | null; guessed: boolean } {
  const star = m.layer.persons.find((p) => p.meta.favorite)?.meta.recId;
  if (star !== undefined) return { id: star, guessed: false };
  if (kept !== null && m.persons.has(kept)) return { id: kept, guessed: m.persons.size > 1 };
  let [first, best, most, own] = [null as number | null, null as number | null, -1, 0];
  for (const p of m.persons.keys()) {
    const line = new Set([p]);
    for (const q of line) for (const r of m.parents(q)) line.add(r);
    if (first === null) { first = p; own = line.size - 1; }
    if (line.size > most) { most = line.size; best = p; }
  }
  if (first === null) return { id: null, guessed: false };
  return { id: own > 0 && own * 2 >= most - 1 ? first : best, guessed: m.persons.size > 1 };
}
