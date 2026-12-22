import { Calendar, DateType, validateDate } from '../core/atdb/dates.ts';
import type { DateParts, GDate } from '../core/atdb/dates.ts';

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const EMPTY: DateParts = { d: null, m: null, y: null };

/** «12.03.80» is 1880 or 1980, never the year 80: that one is written «0080». Before Christ short years are usual. */
const shortYear = (y: string | undefined, bc: boolean): boolean => !bc && y !== undefined && y.length < 3;

/** «12.03.1880», «03.1880», «1880», «12 марта 1880», «март 1880», «12.03», «1880-03-12». */
export function parseParts(text: string, bc = false): DateParts | null {
  const s = text.trim().toLowerCase().replace(/\s*(г\.?|года?|году)$/, '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return { d: +m[3]!, m: +m[2]!, y: +m[1]! };
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{1,4})$/.exec(s);
  if (m) return shortYear(m[3], bc) ? null : { d: +m[1]!, m: +m[2]!, y: +m[3]! };
  m = /^(\d{1,2})[./](\d{3,4})$/.exec(s);
  if (m) return { d: null, m: +m[1]!, y: +m[2]! };
  m = /^(\d{1,2})[./](\d{1,2})$/.exec(s);
  if (m) return { d: +m[1]!, m: +m[2]!, y: null };
  m = /^(\d{1,4})$/.exec(s);
  if (m) return shortYear(m[1], bc) ? null : { d: null, m: null, y: +m[1]! };
  m = /^(?:(\d{1,2})\s+)?([а-яё]+)\.?(?:\s+(\d{1,4}))?$/.exec(s);
  if (m) {
    const word = m[2]!;
    const i = /^ма[йяе]/.test(word) ? 4 : MONTHS.findIndex((x, k) => k !== 4 && word.startsWith(x));
    if (i >= 0 && (m[1] || m[3]) && !shortYear(m[3], bc)) return { d: m[1] ? +m[1] : null, m: i + 1, y: m[3] ? +m[3] : null };
  }
  return null;
}

const PREFIX: readonly (readonly [RegExp, number])[] = [
  [/^(?:около|ок(?=[\s.\d])\.?|примерно|~)\s*/i, DateType.About], [/^(?:до(?=[\s\d])|ранее|<)\s*/i, DateType.Before], [/^(?:после|позже|>)\s*/i, DateType.After],
  [/^(?:вычислено|расч[её]т)\s*/i, DateType.Calculated], [/^(?:предположительно|предп\.?|вероятно)\s*/i, DateType.Estimated],
];
const RANGE: readonly (readonly [RegExp, number])[] = [
  [/^между\s+(.+?)\s+и\s+(.+)$/i, DateType.Between], [/^с\s+(.+?)\s+по\s+(.+)$/i, DateType.FromTo], [/^(.+?)\s+или\s+(.+)$/i, DateType.Or],
  [/^(\d{3,4})\s*[-–—]\s*(\d{3,4})$/, DateType.Between],
];

/** Free text → a date, or null when it is not understood. «ст. ст.» marks the Julian calendar, «до н.э.» BC. */
export function parseRuDate(text: string, calendar = 0): GDate | null {
  let s = text.trim().replace(/ /g, ' ').replace(/\s+/g, ' ');
  if (s === '') return null;
  // «юл.» alone is the calendar, «12 июл» is a month
  const julian = /\(?(?:ст\.?\s*ст\.?|по старому стилю|(?<![а-яё])юл\.?(?=\)?$))\)?/i;
  if (julian.test(s)) { calendar = Calendar.Julian; s = s.replace(julian, '').trim(); }
  if (/до\s+н\.?\s*э\.?$/i.test(s)) { calendar = Calendar.BC; s = s.replace(/\s*до\s+н\.?\s*э\.?$/i, ''); }
  const parts = (t: string): DateParts | null => parseParts(t, calendar === Calendar.BC);
  const make = (type: number, a: DateParts | null, b: DateParts | null = EMPTY): GDate | null => {
    if (!a || !b) return null;
    const g: GDate = { type, first: a, second: b, calendar, calendar2: b === EMPTY ? 0 : calendar } as GDate;
    try { validateDate(g); return g; } catch { return null; }
  };
  for (const [re, type] of RANGE) { const m = re.exec(s); if (m) return make(type, parts(m[1]!), parts(m[2]!)); }
  for (const [re, type] of PREFIX) if (re.test(s)) return make(type, parts(s.replace(re, '')));
  const from = /^(с|по)\s+(.+)$/i.exec(s);
  if (from) return make(from[1]!.toLowerCase() === 'с' ? DateType.From : DateType.To, parts(from[2]!));
  return make(DateType.Exact, parts(s));
}

export const partsText = (p: DateParts): string =>
  [p.d === null ? null : String(p.d).padStart(2, '0'), p.m === null ? null : String(p.m).padStart(2, '0'), p.y === null ? null : p.y > 0 && p.y < 100 ? String(p.y).padStart(4, '0') : String(p.y)].filter((x) => x !== null).join('.');

export const DATE_KINDS: readonly (readonly [number, string])[] = [
  [DateType.Exact, 'Точно'], [DateType.About, 'Около'], [DateType.Before, 'До'], [DateType.After, 'После'], [DateType.Between, 'Между'], [DateType.Or, 'Или'],
  [DateType.Calculated, 'Вычислено'], [DateType.Estimated, 'Предположительно'], [DateType.From, 'С'], [DateType.To, 'По'], [DateType.FromTo, 'С … по'],
];
export const isRange = (type: number): boolean => type === DateType.Between || type === DateType.Or || type === DateType.FromTo;
