import { describe, expect, it } from 'vitest';
import { runChecks } from '../../src/model/checks.ts';
import type { CheckRule } from '../../src/model/checks.ts';
import { findDuplicates } from '../../src/model/duplicates.ts';
import { F } from '../../src/model/fields.ts';
import { birth, build, death, pushkin, str, wedding } from './build.ts';
import type { Built, EventSpec, PersonSpec } from './build.ts';

const M = { sex: 1 as const }, W = { sex: 2 as const };
const now = new Date(2026, 0, 15);
const OURS: readonly CheckRule[] = ['no-relatives', 'duplicate', 'no-clan'];
const rules = (f: Built): string[] => runChecks(f.m, { now }).filter((c) => !OURS.includes(c.rule)).map((c) => c.rule);
const check = async (people: Record<string, PersonSpec>, events: EventSpec[]): Promise<string[]> => rules(await build(people, events));
const divorce = (h: string, w: string, date?: string): EventSpec => ({ type: 4, who: [[7, h], [8, w]], ...(date ? { date } : {}) });

describe('runChecks', () => {
  const a = { a: M };
  const pc = { p: M, c: M };
  const hw = { h: M, w: W };
  const mum = { m: W, x: M, y: M };
  it.each<[string, Record<string, PersonSpec>, EventSpec[], string[]]>([
    ['age at death', a, [birth('a', null, null, '1700'), death('a', '1822')], ['max-age']],
    ['age may be exactly the limit', a, [birth('a', null, null, '1700'), death('a', '1821')], []],
    ['about widens', a, [birth('a', null, null, '~1700'), death('a', '1825')], []],
    ['no death event', a, [birth('a', null, null, '1850')], ['alive-too-old']],
    ['still possible', a, [birth('a', null, null, '1950')], []],
    ['death event without a date', a, [birth('a', null, null, '1850'), death('a')], []],
    ['parent too young', pc, [birth('p', null, null, '1850'), death('p', '1900'), birth('c', 'p', null, '1862'), death('c', '1900')], ['parent-too-young']],
    ['parent just old enough', pc, [birth('p', null, null, '1850'), death('p', '1900'), birth('c', 'p', null, '1863'), death('c', '1900')], []],
    ['parent too old', pc, [birth('p', null, null, '1800'), death('p', '1900'), birth('c', 'p', null, '1877'), death('c', '1900')], ['parent-too-old']],
    ['parent born later', pc, [birth('p', null, null, '1880'), death('p', '1900'), birth('c', 'p', null, '1870'), death('c', '1900')], ['event-order']],
    ['before 1870 may be fine', pc, [birth('p', null, null, '1850'), death('p', '1900'), birth('c', 'p', null, '>1861'), death('c', '1900')], []],
    ['posthumous child', pc, [birth('p', null, null, '1850'), death('p', '1880-01-01'), birth('c', 'p', null, '1880-08-01'), death('c', '1900')], []],
    ['father dead for years', pc, [birth('p', null, null, '1850'), death('p', '1880'), birth('c', 'p', null, '1882'), death('c', '1900')], ['event-order']],
    ['mother dead', { p: W, c: M }, [birth('p', null, null, '1850'), death('p', '1880-01-01'), birth('c', null, 'p', '1880-01-02'), death('c', '1900')], ['event-order']],
    ['death before birth', a, [birth('a', null, null, '1850'), death('a', '1849')], ['event-order']],
    ['same year is not a proof', a, [birth('a', null, null, '1850-06-01'), death('a', '1850')], []],
    ['burial after death, baptism after death', a, [birth('a', null, null, '1850'), death('a', '1860'), { type: 34, who: [[36, 'a']], date: '1861' }, { type: 7, who: [[30, 'a']], date: '1862' }], ['event-order']],
    ['burial before death', a, [birth('a', null, null, '1850'), death('a', '1860'), { type: 34, who: [[36, 'a']], date: '1859' }], ['event-order']],
    ['young spouse', hw, [birth('w', null, null, '1850'), death('w', '1900'), wedding('h', 'w', '1861')], ['spouse-too-young']],
    ['two weddings', hw, [wedding('h', 'w', '1861'), wedding('h', 'w', '1870')], ['double-wedding']],
    ['divorce between', hw, [wedding('h', 'w', '1861'), divorce('h', 'w', '1865'), wedding('h', 'w', '1870')], []],
    ['divorce outside', hw, [wedding('h', 'w', '1861'), wedding('h', 'w', '1870'), divorce('h', 'w', '1875')], ['double-wedding']],
    ['undated divorce may be between', hw, [wedding('h', 'w', '1861'), wedding('h', 'w', '1870'), divorce('h', 'w')], []],
    ['civil and church weddings', hw, [wedding('h', 'w', '1920'), { type: 37, who: [[40, 'h'], [41, 'w']], date: '1921' }], []],
    ['divorce only', hw, [divorce('h', 'w', '1865')], ['divorce-without-wedding']],
    ['divorce first', hw, [divorce('h', 'w', '1865'), wedding('h', 'w', '1870')], ['event-order']],
    ['births too close', mum, [birth('x', null, 'm', '1980-01-10'), birth('y', null, 'm', '1980-08-10')], ['births-too-close']],
    ['nine months', mum, [birth('x', null, 'm', '1980-01-10'), birth('y', null, 'm', '1980-10-10')], []],
    ['twins', mum, [birth('x', null, 'm', '1980-01-10'), birth('y', null, 'm', '1980-01-12')], []],
    ['months only', mum, [birth('x', null, 'm', '1980-01'), birth('y', null, 'm', '1980-06')], ['births-too-close']],
    ['the same month may be twins', mum, [birth('x', null, 'm', '1980-01'), birth('y', null, 'm', '1980-01-20')], []],
    ['years only', mum, [birth('x', null, 'm', '1980'), birth('y', null, 'm', '1980')], []],
    ['Julian and Gregorian twins', mum, [birth('x', null, 'm', 'ju:1980-01-01'), birth('y', null, 'm', '1980-01-14')], []],
    ['own ancestor', { a: M, b: M, c: M }, [birth('a', 'b', null), birth('b', 'a', null), birth('c', 'a', null)], ['own-ancestor']],
  ])('%s', async (_, people, events, expected) => { expect(await check(people, events)).toEqual(expected); });

  it('hints at lonely people, missing clans and duplicates', async () => {
    const f = await build(
      { a: { sex: 1, surname: 'Снежков', name: 'Иван' }, b: { sex: 2, surname: 'Снежкова', name: 'Анна' }, h: { sex: 1, surname: 'Снежков', name: 'Пётр' }, w: { sex: 2, surname: 'Снежкова', name: 'Фёкла' } },
      [birth('a', 'h', null), birth('b', 'h', null), wedding('h', 'w')],
      [{ op: 'create', ref: 'clan', table: 'clan' }, str('$clan', F.ClanName, 'Снежковы'), ...['a', 'h'].map((p) => ({ op: 'set' as const, target: `$${p}`, field: F.Clan, value: { kind: 'link' as const, to: '$clan' } }))],
    );
    const c = runChecks(f.m, { now });
    // the wife's surname is her husband's, so nothing says she is of the clan
    expect(c.map((x) => [x.rule, x.persons.map(f.key)])).toEqual([['no-clan', ['b']]]);
    const alone = await build({ a: M }, []);
    expect(runChecks(alone.m, { now }).map((x) => x.rule)).toEqual(['no-relatives']);
  });
  it('has stable unique ids and finds nothing proven wrong in the Pushkin sample', () => {
    const m = pushkin();
    const c = runChecks(m, { now });
    expect(new Set(c.map((x) => x.id)).size).toBe(c.length);
    expect(runChecks(m, { now }).map((x) => x.id)).toEqual(c.map((x) => x.id));
    expect(c.filter((x) => x.severity === 'error')).toEqual([]);
  });
});

describe('findDuplicates', () => {
  const ivan = (o: PersonSpec = {}): PersonSpec => ({ sex: 1, surname: 'Снежков', name: 'Иван', patronymic: 'Петрович', ...o });
  const pairs = async (people: Record<string, PersonSpec>, events: EventSpec[]): Promise<string[]> => { const f = await build(people, events); return findDuplicates(f.m).map((d) => `${f.key(d.a)}-${f.key(d.b)}`); };
  it('finds one person entered twice, across spellings', async () => {
    expect(await pairs({ a: ivan(), b: ivan({ surname: 'Снежковъ', name: 'Іоаннъ', patronymic: 'Петров' }), c: ivan({ patronymic: 'Лукич' }) }, [birth('a', null, null, '1850'), birth('b', null, null, '1850'), birth('c', null, null, '1850')])).toEqual(['a-b']);
  });
  it('needs more than a name', async () => { expect(await pairs({ a: ivan(), b: ivan() }, [])).toEqual([]); });
  it('excludes relatives, proven differences and people of one event', async () => {
    expect(await pairs({ a: ivan(), b: ivan() }, [birth('a', null, null, '1850'), birth('b', null, null, '1851')])).toEqual([]);
    expect(await pairs({ a: ivan(), b: ivan({ patronymic: 'Иванович' }) }, [birth('b', 'a', null, '1850')])).toEqual([]);
    expect(await pairs({ d: M, a: ivan(), b: ivan() }, [birth('a', 'd', null, '1850'), birth('b', 'd', null, '1853')])).toEqual([]);
    // the first Ivan died before the second was born
    expect(await pairs({ d: M, a: ivan(), b: ivan() }, [birth('a', 'd', null), death('a', '1852'), birth('b', 'd', null, '1853')])).toEqual([]);
  });
  it('matches a wife by birth surname', async () => {
    const w = (o: PersonSpec): PersonSpec => ({ sex: 2, name: 'Анна', ...o });
    expect(await pairs({ a: w({ surname: 'Сизова', birthSurname: 'Снежкова' }), b: w({ surname: 'Снежкова' }) }, [birth('a', null, null, '1850-01-02'), birth('b', null, null, '1850-01-02')])).toEqual(['a-b']);
  });
  it('is quiet on the Pushkin sample', () => { expect(findDuplicates(pushkin())).toEqual([]); });
});
