import { describe, expect, it } from 'vitest';
import { parseGDate } from '../../src/core/atdb/dates.ts';
import { ageAt, ageText, certainDays, fromDay, gregorianDay, julianDay, plural, toDays, yearsOf } from '../../src/model/dates-util.ts';

const g = parseGDate;
const day = (y: number, m: number, d: number): number => gregorianDay(y, m, d);

describe('day numbers', () => {
  it('counts from 0001-01-01 and converts back', () => {
    expect(day(1, 1, 1)).toBe(1);
    expect(day(1970, 1, 1)).toBe(719163);
    for (let n = -800000; n < 1200000; n += 997) { const { y, m, d } = fromDay(n); expect(day(y, m, d)).toBe(n); }
  });
  it('converts Julian dates', () => {
    expect(julianDay(1799, 5, 26)).toBe(day(1799, 6, 6));
    expect(julianDay(1850, 12, 25)).toBe(day(1851, 1, 6));
    expect(julianDay(1582, 10, 5)).toBe(day(1582, 10, 15));
    expect(julianDay(1900, 2, 29)).toBe(day(1900, 3, 13));
  });
});

describe('toDays', () => {
  const cases: [string, [number, number, number] | null, [number, number, number] | null][] = [
    ['1850-03-04', [1850, 3, 4], [1850, 3, 4]],
    ['1850-02', [1850, 2, 1], [1850, 2, 28]],
    ['1850', [1850, 1, 1], [1850, 12, 31]],
    ['ju:1850-12-25', [1851, 1, 6], [1851, 1, 6]],
    ['<1850', null, [1849, 12, 31]],
    ['>1850', [1851, 1, 1], null],
    ['1743..1748', [1743, 1, 1], [1748, 12, 31]],
    ['1748..1743', [1743, 1, 1], [1748, 12, 31]],
    ['1743|1748', [1743, 1, 1], [1748, 12, 31]],
    ['from:1850', [1850, 1, 1], null],
    ['to:1850', null, [1850, 12, 31]],
    ['from:1850..1860-05', [1850, 1, 1], [1860, 5, 31]],
  ];
  it.each(cases)('%s', (text, min, max) => {
    expect(toDays(g(text))).toEqual({ min: min && day(...min), max: max && day(...max) });
  });
  it('knows nothing without a year', () => {
    expect(toDays({ ...g('1850-05-06'), first: { d: 6, m: 5, y: null } })).toEqual({ min: null, max: null });
  });
  it('widens vague dates for proofs', () => {
    expect(fromDay(certainDays(g('~1850')).min!).y).toBe(1840);
    expect(certainDays(g('1850'))).toEqual(toDays(g('1850')));
  });
  it('gives years as the reader sees them', () => {
    expect(yearsOf(g('ju:1850-12-25'))).toEqual({ min: 1851, max: 1851 });
    expect(yearsOf(g('ju:1850'))).toEqual({ min: 1850, max: 1850 });
    expect(yearsOf(g('<1850'))).toEqual({ min: null, max: 1849 });
    expect(yearsOf(g('<1850-05'))).toEqual({ min: null, max: 1850 });
  });
});

describe('ages', () => {
  it.each([
    ['1850-05-10', '1884-05-10', '34 года'], ['1850-05-10', '1884-05-09', '33 года'], ['1850', '1884', '33–34 года'], ['~1850', '1884', '~34 года'],
    ['1849..1850', '1884-12-31', '34–35 лет'], ['1799-06-06', '1837-02-10', '37 лет'], ['1851-01-15', '1851-06-20', '5 месяцев'], ['1851-01-15', '1851-01-17', '2 дня'],
    ['1850', '1850', 'меньше года'], ['1850', '<1900', ''], ['1850', '1840', ''], ['1852-02-29', '1853-02-28', '11 месяцев'],
  ])('%s → %s: %s', (b, m, text) => { expect(ageText(g(b), g(m))).toBe(text); });
  it('returns the range', () => { expect(ageAt(g('1850'), g('1884'))).toEqual({ min: 33, max: 34 }); });
  it('declines Russian nouns', () => {
    expect([1, 2, 5, 11, 12, 21, 22, 101, 111].map((n) => plural(n, 'год', 'года', 'лет'))).toEqual(['год', 'года', 'лет', 'лет', 'лет', 'год', 'года', 'год', 'лет']);
  });
});
