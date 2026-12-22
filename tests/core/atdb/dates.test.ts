import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openAtdb } from '../../../src/core/atdb/open.ts';
import {
  Calendar,
  DateType,
  computeSortKeys,
  formatGeneryDate,
  normalizeForStorage,
  parseGDate,
  validateDate,
  type DateParts,
  type GDate,
} from '../../../src/core/atdb/dates.ts';
import { sampleTree } from '../../helpers/fixtures.ts';

const none = { d: null, m: null, y: null };
const exact = (y: number | null, m: number | null, d: number | null, calendar = 0): GDate => ({
  type: DateType.Exact,
  first: { d, m, y },
  second: none,
  calendar,
  calendar2: 0,
});

describe('Genery sort keys', () => {
  it('matches every stored row of Pushkin.atdb except the 7 legacy type 8/10 rows', () => {
    const h = openAtdb(sampleTree());
    try {
      const rows = h.db
        .prepare('SELECT d,m,y,d2,m2,y2,calendar,calendar2,type,sort,sort2,sort3,sort4 FROM ValuesDates')
        .all() as Record<string, number | null>[];
      const bad: number[] = [];
      for (const r of rows) {
        const k = computeSortKeys({
          type: r.type ?? 0,
          first: { d: r.d!, m: r.m!, y: r.y! },
          second: { d: r.d2!, m: r.m2!, y: r.y2! },
          calendar: r.calendar ?? 0,
          calendar2: r.calendar2 ?? 0,
        });
        const same = k.sort === r.sort && k.sort2 === r.sort2 && k.sort3 === r.sort3 && k.sort4 === r.sort4;
        if (!same) bad.push(r.type ?? 0);
      }
      expect(rows.length).toBe(123);
      expect(bad.length).toBe(7);
      expect(bad.every((t) => t === 8 || t === 10)).toBe(true);
    } finally {
      h.close();
    }
  });

  it('swaps a reversed Between date and its stored parts', () => {
    const date: GDate = {
      type: DateType.Between,
      first: { d: null, m: null, y: 1900 },
      second: { d: null, m: null, y: 1800 },
      calendar: 0,
      calendar2: Calendar.Julian,
    };
    expect(computeSortKeys(date).swapped).toBe(true);
    const { row } = normalizeForStorage(date);
    expect(row.y).toBe(1800);
    expect(row.y2).toBe(1900);
    expect(row.calendar).toBe(Calendar.Julian);
    expect(row.calendar2).toBeNull();
    expect(row.sort).toBeLessThan(row.sort2);
  });

  it('does not swap an ordered Between date; stores NULL defaults', () => {
    const date = parseGDate('1800..1900');
    const k = computeSortKeys(date);
    expect(k.swapped).toBe(false);
    const { row } = normalizeForStorage(date);
    expect(row.y).toBe(1800);
    expect(row.calendar).toBeNull();
    expect(row.d).toBeNull();
    expect(row.type).toBe(DateType.Between);
  });

  it('converts Julian dates (O.S. -> N.S.)', () => {
    expect(computeSortKeys(parseGDate('ju:1912-03-05')).sort).toBe(191203181);
    expect(computeSortKeys(parseGDate('1912-03-05')).sort).toBe(191203051);
  });

  it('knows leap years per calendar', () => {
    expect(() => validateDate(parseGDate('ju:1700-02-29'))).not.toThrow();
    expect(() => parseGDate('1700-02-29')).toThrow(RangeError);
    expect(() => parseGDate('1700-02-29')).toThrow(/day/);
  });

  it('computes keys for open-ended and BC types', () => {
    expect(computeSortKeys(parseGDate('<1900'))).toMatchObject({ sort: -999999990 });
    expect(computeSortKeys(parseGDate('>1900')).sort2).toBe(999999990);
    expect(computeSortKeys(parseGDate('bc:44-03-15')).sort).toBeLessThan(0);
  });
});

describe('parseGDate', () => {
  it('parses exact forms', () => {
    expect(parseGDate('1912-03-05')).toEqual(exact(1912, 3, 5));
    expect(parseGDate('1915-01')).toEqual(exact(1915, 1, null));
    expect(parseGDate('1915')).toEqual(exact(1915, null, null));
    expect(parseGDate('ju:1912-03-05')).toEqual(exact(1912, 3, 5, Calendar.Julian));
    expect(parseGDate('bc:44')).toEqual(exact(44, null, null, Calendar.BC));
  });

  it('parses every type prefix', () => {
    const t = (s: string) => parseGDate(s).type;
    expect(t('~1915')).toBe(DateType.About);
    expect(t('calc:1915')).toBe(DateType.Calculated);
    expect(t('est:1915')).toBe(DateType.Estimated);
    expect(t('<1915')).toBe(DateType.Before);
    expect(t('>1915')).toBe(DateType.After);
    expect(t('from:1915')).toBe(DateType.From);
    expect(t('to:1915')).toBe(DateType.To);
    expect(t('1915..1920')).toBe(DateType.Between);
    expect(t('from:1915..1920')).toBe(DateType.FromTo);
    expect(t('1915|1916')).toBe(DateType.Or);
  });

  it('parses calendars independently per side', () => {
    const d = parseGDate('ju:1858..1860');
    expect(d.type).toBe(DateType.Between);
    expect(d.calendar).toBe(Calendar.Julian);
    expect(d.calendar2).toBe(Calendar.Gregorian);
    expect(d.second.y).toBe(1860);
    const f = parseGDate('from:1858-05..ju:1860');
    expect(f.type).toBe(DateType.FromTo);
    expect(f.first).toEqual({ d: null, m: 5, y: 1858 });
    expect(f.calendar2).toBe(Calendar.Julian);
    expect(parseGDate('1915|1916').second.y).toBe(1916);
  });

  it('rejects garbage', () => {
    expect(() => parseGDate('last tuesday')).toThrow(RangeError);
  });
});

describe('validateDate', () => {
  it('rejects bad months, days, years and stray second dates', () => {
    expect(() => validateDate(exact(1900, 13, null))).toThrow(RangeError);
    expect(() => validateDate(exact(1900, 1, 32))).toThrow(RangeError);
    expect(() => validateDate(exact(0, null, null))).toThrow(RangeError);
    expect(() =>
      validateDate({ ...exact(1900, null, null), second: { d: null, m: null, y: 1901 } }),
    ).toThrow(RangeError);
    expect(() => validateDate({ ...exact(1900, null, null), type: DateType.Between })).toThrow(RangeError);
  });

  it('rejects a date without any part', () => {
    expect(() => validateDate(exact(null, null, null))).toThrow(/at least/);
    expect(() => validateDate({ ...exact(null, null, null), type: DateType.About })).toThrow(RangeError);
    expect(() =>
      validateDate({ ...exact(null, null, null), type: DateType.Between, second: { d: null, m: null, y: 1901 } }),
    ).toThrow(RangeError);
    expect(() => validateDate(exact(null, 5, 26))).not.toThrow();
  });

  it('accepts a second calendar on single-date types, as Genery stores them (Pushkin: 14 exact Julian dates)', () => {
    expect(() => validateDate({ ...exact(1799, 5, 26, Calendar.Julian), calendar2: Calendar.Julian })).not.toThrow();
    expect(() => validateDate({ ...exact(1900, null, null), type: DateType.Before, calendar2: Calendar.BC })).not.toThrow();
    expect(() => validateDate({ ...exact(1900, null, null), calendar2: 3 })).toThrow(/calendar2/);
    expect(() => validateDate(parseGDate('1900..ju:1901'))).not.toThrow();
  });

  it('refuses only what Genery would clamp', () => {
    expect(() => validateDate(exact(9999, 12, 31))).not.toThrow();
    expect(() => validateDate(exact(10000, null, null))).toThrow(/year/);
    // BC years use the Gregorian leap rule on the stored year
    expect(() => validateDate(exact(45, 2, 29, Calendar.BC))).toThrow(/day/);
    expect(() => validateDate(exact(44, 2, 29, Calendar.BC))).not.toThrow();
    expect(() => validateDate(exact(null, 2, 29))).not.toThrow();
  });

  it('rejects negative years (BC uses calendar 2)', () => {
    expect(() => validateDate(exact(-44, null, null))).toThrow(/BC/);
    expect(() => validateDate(exact(-44, null, null, Calendar.BC))).toThrow(RangeError);
    expect(() => validateDate(exact(44, null, null, Calendar.BC))).not.toThrow();
  });
});

interface DisplayRow {
  id: number;
  d: number | null;
  m: number | null;
  y: number | null;
  d2: number | null;
  m2: number | null;
  y2: number | null;
  calendar: number | null;
  calendar2: number | null;
  type: number;
  genery: string;
}

describe('formatGeneryDate', () => {
  const oracle = JSON.parse(
    readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../fixtures/genery/pushkin-date-display.json'), 'utf8'),
  ) as { rows: DisplayRow[] };

  it('reproduces every display string from Genery 6.4.2 (atcache oracle)', () => {
    expect(oracle.rows).toHaveLength(123);
    const got = oracle.rows.map((r) => ({
      id: r.id,
      s: formatGeneryDate({
        type: r.type,
        first: { d: r.d, m: r.m, y: r.y },
        second: { d: r.d2, m: r.m2, y: r.y2 },
        calendar: r.calendar ?? 0,
        calendar2: r.calendar2 ?? 0,
      }),
    }));
    expect(got).toEqual(oracle.rows.map((r) => ({ id: r.id, s: r.genery })));
  });

  it('matches the strings observed in Genery 6.4.2 for kinds absent from Pushkin', () => {
    const table: Array<[string, string]> = [
      ['<1850', 'До 1850'],
      ['1850|1855', '1850 или 1855'],
      ['calc:1850', 'Вычислено 1850'],
      ['to:1850', 'По 1850'],
      ['bc:44', '44\u00a0до\u00a0н.э.'],
      ['bc:100..bc:50', 'Между 100\u00a0до\u00a0н.э. и 50\u00a0до\u00a0н.э.'],
      ['ju:1850-03', '03.1850'],
      ['ju:1850', '1850'],
      ['ju:1850-12-25', '06.01.1851 (25.12.1850)'],
      ['ju:1700-02-29', '11(29).03(02).1700'],
      ['~ju:1850-06-01', 'Около 13(01).06.1850'],
      ['est:1801-02', 'Предположительно 02.1801'],
      ['1850..ju:1851-01-01', 'Между 1850 и 13(01).01.1851'],
    ];
    expect(table.map(([input]) => formatGeneryDate(parseGDate(input)))).toEqual(table.map(([, out]) => out));
  });
});
