import { beforeAll, describe, expect, it } from 'vitest';
import type { Edit } from '../../src/model/edits.ts';
import { F, T } from '../../src/model/fields.ts';
import { BUILTIN_FILTERS, FILTER_FIELDS, applyFilter, filterFields } from '../../src/model/filters.ts';
import type { FilterCondition } from '../../src/model/filters.ts';
import { canonicalName, canonicalPatronymic, canonicalSurname, makeSearch, normalize } from '../../src/model/search.ts';
import { anniversaries, computeStats, isRound } from '../../src/model/stats.ts';
import { birth, build, death, pushkin, str, wedding } from './build.ts';
import type { Built } from './build.ts';

const now = new Date(2026, 1, 20);
const link = (target: string, field: number, to: string): Edit => ({ op: 'set', target, field, value: { kind: 'link', to } });
let f: Built;
beforeAll(async () => {
  f = await build(
    {
      dad: { sex: 1, surname: 'Снежков', name: 'Макар', patronymic: 'Иванович' }, mum: { sex: 2, surname: 'Снежкова', birthSurname: 'Сизова', name: 'Ѳёкла' },
      son: { sex: 1, surname: 'Снежко́в', name: 'Иван' }, dau: { sex: 2, surname: 'Снежкова', name: 'Мария' }, other: { sex: 1, surname: 'Макарев', name: 'Пётр' },
    },
    [
      { ...birth('dad', null, null, '1940-02-29'), place: '$village' }, wedding('dad', 'mum', '1976-02-25'), { ...birth('son', 'dad', 'mum', '1980-02-20'), place: '$city' },
      birth('dau', 'dad', 'mum', '~1985'), death('mum', 'ju:2000-02-12'), birth('mum', null, null, '1945'), birth('other', null, null, '<1950'),
    ],
    [
      { op: 'create', ref: 'district', table: 'place' }, { op: 'create', ref: 'village', table: 'place', cols: { parent: '$district' } }, { op: 'create', ref: 'city', table: 'place' }, { op: 'create', ref: 'src', table: 'source' },
      str('$district', F.PlaceName, 'Бузулукский уезд'), str('$village', F.PlaceName, 'Макаревка'), str('$city', F.PlaceName, 'Самара'), str('$src', F.SourceTitle, 'Ревизская сказка'),
      link('$other', F.Residence, '$city'), str('$other', F.Occupation, 'кузнец'), { op: 'meta', target: '$son', fav: true, conf: 3 }, { op: 'link', kind: 'source', from: '$src', to: '$e2' },
    ],
  );
});

describe('normalisation', () => {
  it('folds spelling but keeps vowels', () => {
    expect(normalize('  Ѳеодоръ  Снежко́въ, Алексѣй І. ')).toBe('феодор снежков алексей и');
    expect(normalize('объезд Пётръ')).toBe('объезд петр');
    expect(normalize('Волков')).not.toBe(normalize('Валков'));
  });
  it('brings names to one form', () => {
    expect(canonicalName('Іоаннъ')).toBe('иван');
    expect(['Иванович', 'Ивановна', 'Иоаннович', 'Иванов'].map(canonicalPatronymic)).toEqual(['иван', 'иван', 'иван', 'иван']);
    expect(canonicalPatronymic('Ильич')).toBe(canonicalPatronymic('Ильинична'));
    expect(canonicalPatronymic('Димитриевич')).toBe(canonicalPatronymic('Дмитриевна'));
    expect(['Снежкова', 'Пушкина', 'Толстая', 'Горькая', 'Птицына'].map(canonicalSurname)).toEqual(['Снежков', 'Пушкин', 'Толстой', 'Горький', 'Птицын'].map(canonicalSurname));
  });
});

describe('search', () => {
  it('needs every word, folds spelling, puts people first', () => {
    const s = makeSearch(f.m);
    const keys = (q: string): string[] => s(q).filter((h) => h.table === T.Person).map((h) => f.key(h.id));
    expect(keys('фекла снежк')).toEqual(['mum']);
    expect(keys('снежков иван')[0]).toBe('son');
    expect(keys('иван кузнец')).toEqual([]);
    expect(keys('кузнец')).toEqual(['other']);
    expect(keys('"снежков макар"')).toEqual(['dad']);
    expect(keys('"макар снежков"')).toEqual([]);
    const all = s('макар');
    expect(all[0]!.table).toBe(T.Person);
    expect(all.some((h) => h.table === T.Place)).toBe(true);
    // a place whose own name starts with the word beats people who merely live there
    expect(s('самар')[0]).toMatchObject({ table: T.Place, title: 'Самара' });
    expect(s('ревиз')[0]).toMatchObject({ table: T.Source });
    expect(s('нежков').length).toBeGreaterThan(0);
    expect(s('р', 2)).toHaveLength(2);
    expect(s('  " ')).toEqual([]);
  });
  it('works on the sample', () => {
    const h = makeSearch(pushkin())('пушкин александр');
    expect(h[0]!.title).toContain('Пушкин Александр');
    expect(h.some((x) => x.table === T.Event)).toBe(true);
  });
});

describe('filters', () => {
  const run = (...conditions: FilterCondition[]): string[] => [...applyFilter(f.m, { name: '', all: true, conditions })].map(f.key).sort();
  const guid = (table: number, key: string): string => f.m.guidOf(table, f.id(key))!;
  it('matches fields', () => {
    expect(run({ field: 'sex', op: 'is', value: 2 })).toEqual(['dau', 'mum']);
    expect(run({ field: 'alive', op: 'no' })).toEqual(['mum']);
    expect(run({ field: 'surname', op: 'startsWith', value: 'сиз' })).toEqual(['mum']);
    expect(run({ field: `text:${F.Occupation}`, op: 'notEmpty' })).toEqual(['other']);
    expect(run({ field: 'birthYear', op: 'lt', value: 1950 })).toEqual(['dad', 'mum', 'other']);
    expect(run({ field: 'birthYear', op: 'eq', value: 1985 })).toEqual(['dau']);
    expect(run({ field: 'hasChildren', op: 'yes' }, { field: 'sex', op: 'is', value: 1 })).toEqual(['dad']);
    expect(run({ field: 'favourite', op: 'yes' })).toEqual(['son']);
    expect(run({ field: 'conf', op: 'ge', value: 1 })).toEqual(['son']);
    expect(run({ field: 'trust', op: 'eq', value: 10 })).toHaveLength(5);
    expect(run({ field: 'hasSources', op: 'yes' })).toEqual(['dad', 'mum', 'son']);
    expect(run({ field: 'created', op: 'after', value: '2020-01-01' })).toHaveLength(5);
  });
  it('matches places with their parts and relatives, by guid', () => {
    const place = (name: string): string => f.m.layer.places.find((p) => f.m.str(T.Place, p.meta.recId, F.PlaceName) === name)!.meta.guid;
    expect(run({ field: 'birthPlace', op: 'in', value: place('Бузулукский уезд') })).toEqual(['dad']);
    expect(run({ field: 'residence', op: 'in', value: place('Самара') })).toEqual(['other']);
    expect(run({ field: 'ancestorOf', op: 'is', value: guid(T.Person, 'son') })).toEqual(['dad', 'mum']);
    expect(run({ field: 'descendantOf', op: 'is', value: guid(T.Person, 'mum') })).toEqual(['dau', 'son']);
    expect(run({ field: 'bloodOf', op: 'is', value: guid(T.Person, 'son') })).toEqual(['dad', 'dau', 'mum']);
  });
  it('combines conditions and never matches everyone by mistake', () => {
    const conditions: FilterCondition[] = [{ field: 'favourite', op: 'yes' }, { field: 'alive', op: 'no' }];
    expect(applyFilter(f.m, { name: '', all: false, conditions }).size).toBe(2);
    expect(run({ field: 'gone', op: 'is', value: 1 })).toEqual([]);
    expect(run()).toHaveLength(5);
    expect(run({ field: 'bloodOf', op: 'isNot', value: 'deadbeef' })).toEqual([]);
  });
  it('describes every field and every built-in filter', () => {
    expect(new Set(FILTER_FIELDS.map((x) => x.id)).size).toBe(FILTER_FIELDS.length);
    const m = pushkin();
    const count = Object.fromEntries(BUILTIN_FILTERS.map((x) => [x.name, applyFilter(m, JSON.parse(JSON.stringify(x))).size]));
    expect(count['Мужчины']! + count['Женщины']!).toBe(53);
    expect(count['Живые']! + count['Умершие']!).toBe(53);
    for (const x of BUILTIN_FILTERS) for (const c of x.conditions) expect(filterFields(m).find((y) => y.id === c.field)?.ops).toContain(c.op);
  });
});

describe('stats', () => {
  it('counts the family', () => {
    const s = computeStats(f.m, { now, root: f.id('son') });
    expect(s).toMatchObject({ persons: 5, living: 4, males: 3, females: 2, couples: 1, averageChildren: 2, lifespanKnown: 1, averageLifespan: 54.5, averageAgeKnown: 2, averageAgeOfLiving: (85 + 46) / 2 });
    expect(s.surnames[0]).toEqual({ name: 'Снежков', count: 3 });
    expect(s.birthsPerDecade).toEqual([{ decade: 1940, count: 2 }, { decade: 1980, count: 2 }]);
    expect(s.byGeneration.map((g) => [g.generation, g.count])).toEqual([[1, 2], [0, 1]]);
  });
  it('is sane on the sample', () => {
    const s = computeStats(pushkin(), { now });
    expect(s.persons).toBe(53);
    expect(s.averageLifespan).toBeGreaterThan(45);
    expect(s.averageLifespan).toBeLessThan(70);
    expect(s.eventsPerType[0]!.count).toBe(53);
    expect(s.longestLived[0]!.age).toBeGreaterThan(80);
  });
});

describe('anniversaries', () => {
  const list = (o: Parameters<typeof anniversaries>[1]): string[] => anniversaries(f.m, { now, days: 10, ...o }).map((a) => `${a.kind} ${a.persons.map(f.key).join('+')} ${a.inDays} ${a.years}${a.round ? ' round' : ''}${a.title ? ` ${a.title}` : ''}`);
  it('looks ahead, converts Julian dates and moves 29 February', () => {
    expect(list({})).toEqual(['birth son 0 46', 'wedding dad+mum 5 50 round Золотая свадьба', 'death mum 5 26', 'birth dad 8 86'].sort((a, b) => Number(a.split(' ')[2]) - Number(b.split(' ')[2])));
    expect(list({ livingOnly: true })).toEqual(['birth son 0 46', 'birth dad 8 86']);
    expect(list({ surname: 'Сизов', livingOnly: false })).toEqual(['wedding dad+mum 5 50 round Золотая свадьба', 'death mum 5 26']);
    expect(list({ days: 3 })).toEqual(['birth son 0 46']);
    expect(list({ now: new Date(2027, 11, 31), days: 60 })).toEqual(['birth son 51 48', 'wedding dad+mum 56 52', 'death mum 56 28', 'birth dad 60 88']);
  });
  it('knows round years', () => { expect([10, 25, 30, 75, 100, 46, 0, 15].map(isRound)).toEqual([true, true, true, true, true, false, false, false]); });
});
