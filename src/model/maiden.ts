import type { Model } from './model.ts';
import { surnameFor } from './names-ru.ts';
import { canonicalSurname } from './search.ts';

/** «Ершов (Йоршов)», «Щукина?»: every spelling, without gender and doubt. */
const spellings = (s: string): string[] => s.replaceAll('?', '').split(/[()/,]+/).map((x) => canonicalSurname(x.trim())).filter(Boolean);

/**
 * The surname a woman was born with, or '' when nobody knows it. The field for it is often empty, and
 * then the only surname on record may be her husband's: it counts as her own when it is her father's,
 * or when no husband has it. Some files have the two surnames swapped: the father tells which is which.
 */
export function maidenSurname(m: Model, p: number): string {
  // «?» stands for a surname nobody knows
  const [born, now] = [m.birthSurname(p), m.surname(p)].map((s) => (spellings(s).length ? s.trim() : '')) as [string, string];
  const father = m.father(p);
  const his = father === null ? '' : m.surname(father).trim();
  const same = (a: string, b: string): boolean => { const x = spellings(b); return spellings(a).some((s) => x.includes(s)); };
  if (born && (same(born, his) || !same(now, his))) return born;
  if (now && (same(now, his) || !m.spouses(p).some((x) => same(now, m.surname(x.person))))) return now;
  return surnameFor(his.split(/[(/,]/)[0]!, 2);
}
