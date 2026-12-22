import { describe, expect, it } from 'vitest';
import { parseGDate } from '../../src/core/atdb/dates.ts';
import { F } from '../../src/model/fields.ts';
import { numberAncestors, numberDescendants } from '../../src/model/numbering.ts';
import { buildRoster, dateProse } from '../../src/model/roster.ts';
import { birth, build, death, pushkin, str, wedding } from './build.ts';

const M = { sex: 1 as const }, W = { sex: 2 as const };

describe('numbering', () => {
  it('numbers descendants in both styles', async () => {
    const f = await build({ a: M, b: M, c: W, d: M, e: M, x: W }, [birth('b', 'a', 'x'), birth('c', 'a', 'x'), birth('d', 'b', null), birth('e', null, 'c')]);
    const show = (l: ReturnType<typeof numberDescendants>): string => l.map((n) => `${f.key(n.person)}:${n.number}`).join(' ');
    expect(show(numberDescendants(f.m, f.id('a')))).toBe('a:1 b:1.1 c:1.2 d:1.1.1 e:1.2.1');
    expect(show(numberDescendants(f.m, f.id('a'), { numbering: 'konovalov' }))).toBe('a:1 b:2-1 c:3-1 d:4-2 e:5-3');
    expect(show(numberDescendants(f.m, f.id('a'), { generations: 2 }))).toBe('a:1 b:1.1 c:1.2');
    expect(show(numberDescendants(f.m, f.id('a'), { persons: new Set(['a', 'c', 'e', 'd'].map(f.id)) }))).toBe('a:1 c:1.2 e:1.2.1');
    expect(show(numberAncestors(f.m, f.id('e')))).toBe('e:1 c:3 a:6 x:7');
  });
  it('refers to repeated ancestors instead of repeating them', async () => {
    // cousins married: their common grandfather is 8 and 12 for the child
    const f = await build({ me: M, dad: M, mum: W, gd1: M, gd2: M, top: M, above: M }, [
      birth('me', 'dad', 'mum'), birth('dad', 'gd1', null), birth('mum', 'gd2', null), birth('gd1', 'top', null), birth('gd2', 'top', null), birth('top', 'above', null)]);
    const list = numberAncestors(f.m, f.id('me')).map((n) => `${f.key(n.person)}:${n.number}${n.repeatOf ? `=${n.repeatOf}` : ''}`);
    expect(list).toEqual(['me:1', 'dad:2', 'mum:3', 'gd1:4', 'gd2:6', 'top:8', 'top:12=8', 'above:16']);
    const r = buildRoster(f.m, f.id('me'), { direction: 'up' });
    const again = r.generations[3]!.entries[1]!;
    expect(again).toMatchObject({ number: '12', repeatOf: '8', paragraphs: [], children: [] });
  });
  it('ends on cyclic data', async () => {
    const f = await build({ a: M, b: M }, [birth('a', 'b', null), birth('b', 'a', null)]);
    expect(numberAncestors(f.m, f.id('a')).map((n) => n.repeatOf)).toEqual([null, null, '1']);
    expect(numberDescendants(f.m, f.id('a')).length).toBe(3);
  });
});

describe('dateProse', () => {
  it.each([
    ['1799', 'в 1799 году'], ['1799-06', 'в июне 1799 года'], ['1799-06-06', '6 июня 1799 года'], ['ju:1799-05-26', '6 июня 1799 года (26 мая по старому стилю)'],
    ['ju:1850-12-25', '6 января 1851 года (25 декабря 1850 года по старому стилю)'], ['~1799', 'около 1799 года'], ['<1799-06', 'до июня 1799 года'], ['>1799', 'после 1799 года'],
    ['1743..1748', 'между 1743 и 1748 годами'], ['1743-05..1748', 'между маем 1743 года и 1748 годом'], ['1743|1748', 'в 1743 или 1748 году'], ['from:1811..1817', 'с 1811 по 1817 год'],
    ['to:1811-10', 'по октябрь 1811 года'], ['est:1799', 'предположительно в 1799 году'], ['bc:44', 'в 44 году до н. э.'],
  ])('%s → %s', (d, text) => { expect(dateProse(parseGDate(d))).toBe(text); });
});

describe('buildRoster', () => {
  it('tells a life with footnotes', async () => {
    const f = await build(
      { a: { sex: 1, surname: 'Иванов', name: 'Пётр' }, w: { sex: 2, surname: 'Иванова', birthSurname: 'Снежкова', name: 'Анна' }, god: { sex: 1, surname: 'Сизов', name: 'Лука' }, kid: { sex: 2, surname: 'Иванова', name: 'Дарья' } },
      [
        { ...birth('a', null, null, '1850-03-04'), place: '$village' }, { type: 7, who: [[30, 'a'], [31, 'god']], date: '1850-03-06' }, wedding('a', 'w', '1871'), birth('kid', 'a', 'w', '1873'),
        { type: 33, who: [[26, 'a']], date: 'from:1870..1876' }, death('a', '1900'), { type: 34, who: [[36, 'a']], place: '$village' }, death('w'),
      ],
      [
        { op: 'create', ref: 'village', table: 'place' }, { op: 'create', ref: 'book', table: 'source' }, str('$village', F.PlaceName, 'Таловка'), str('$book', F.SourceTitle, 'Метрическая книга'),
        { op: 'link', ref: 'c1', kind: 'source', from: '$book', to: '$e0' }, { op: 'link', ref: 'c2', kind: 'source', from: '$book', to: '$a' }, { op: 'link', ref: 'c3', kind: 'source', from: '$book', to: '$e5' },
        str('$c1', F.CitePosition, 'л. 5'), str('$c2', F.CitePosition, 'л. 5'), str('$a', F.Occupation, 'кузнец'), str('$a', F.PersonComment, 'Первый.\n\nВторой.'), str('$e5', F.DeathReason, 'чахотка'),
      ],
    );
    const r = buildRoster(f.m, f.id('a'), { direction: 'down', includeSpouses: true, includeNotes: true, includeSources: true });
    const e = r.generations[0]!.entries[0]!;
    expect(e.title).toBe('Иванов Пётр (1850–1900)');
    expect(e.paragraphs.map((p) => p.text)).toEqual([
      'Родился 4 марта 1850 года, Таловка. Крещён 6 марта 1850 года. Восприемники: Сизов Лука. Основное занятие: кузнец.',
      'Жена: Иванова (Снежкова) Анна. Свадьба: в 1871 году.',
      'Служба в армии: с 1870 по 1876 год.',
      'Умер в 1900 году. Причина смерти: чахотка. Похоронен Таловка.',
      'Первый.', 'Второй.',
    ]);
    expect(e.children).toEqual([{ person: f.id('kid'), number: '1.1', name: 'Иванова Дарья' }]);
    expect(r.generations[1]!.entries[0]!.from?.number).toBe('1');
    expect(r.footnotes.map((n) => n.text)).toEqual(['Метрическая книга, л. 5.', 'Метрическая книга.']);
    expect(e.notes).toEqual([1, 2]);
    // the source of the person stands by the name, those of events after their paragraphs
    expect(e.titleNotes).toEqual([1]);
    expect(e.paragraphs.map((p) => p.notes)).toEqual([[1], [], [], [2], [], []]);
    const bare = buildRoster(f.m, f.id('a'), { direction: 'down', includeSpouses: false });
    expect(bare.footnotes).toEqual([]);
    expect(bare.generations[0]!.entries[0]!.paragraphs.map((p) => p.kind)).toEqual(['life', 'events', 'death']);
  });
  it('covers the Pushkin sample', () => {
    const m = pushkin();
    const down = buildRoster(m, 5, { direction: 'down', numbering: 'konovalov', includeSpouses: true, includeNotes: true, includeSources: true });
    const all = down.generations.flatMap((g) => g.entries);
    expect(new Set(all.map((e) => e.number)).size).toBe(all.length);
    expect(all.length).toBeGreaterThan(25);
    const poet = all.find((e) => e.person === 2)!;
    expect(poet.paragraphs.map((p) => p.text).join('\n')).toContain('Родился 6 июня 1799 года (26 мая по старому стилю)');
    const up = buildRoster(m, 2, { direction: 'up' });
    expect(up.generations.map((g) => g.title)[0]).toBe('Поколение 1');
    expect(up.generations[1]!.entries.map((e) => e.number)).toEqual(['2', '3']);
    for (const e of [...all, ...up.generations.flatMap((g) => g.entries)]) for (const p of e.paragraphs) expect(p.text).not.toMatch(/undefined|null|\.\.|  | ,/);
  });
});
