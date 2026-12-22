// The date model of .atdb files and the sort keys stored with every date. Keys must come out exactly as Genery
// computes them: both programs order events by them.

export const DateType = {
  Exact: 0,
  About: 1,
  Before: 2,
  After: 3,
  Between: 4,
  Or: 5,
  Calculated: 6,
  Estimated: 7,
  From: 8,
  To: 9,
  FromTo: 10,
} as const;

export const Calendar = { Gregorian: 0, Julian: 1, BC: 2 } as const;

export interface DateParts {
  d: number | null;
  m: number | null;
  y: number | null;
}

export interface GDate {
  type: number;
  first: DateParts;
  second: DateParts;
  calendar: number;
  calendar2: number;
}

export interface SortKeys {
  sort: number;
  sort2: number;
  sort3: number | null;
  sort4: number | null;
  swapped: boolean;
}

export interface DateRow {
  d: number | null;
  m: number | null;
  y: number | null;
  d2: number | null;
  m2: number | null;
  y2: number | null;
  calendar: number | null;
  calendar2: number | null;
  type: number;
  sort: number;
  sort2: number;
  sort3: number | null;
  sort4: number | null;
}

const MONTH_LEN = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const BIG = 999999990;

function isLeap(y: number, julian: boolean): boolean {
  return julian ? y % 4 === 0 : y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

function daysInMonth(m: number, y: number, julian: boolean): number {
  const base = m >= 1 && m <= 12 ? MONTH_LEN[m]! : 0;
  return isLeap(y, julian) && m === 2 ? base + 1 : base;
}

function dayNumber(d: number, m: number, y: number, julian: boolean): number {
  let n = d;
  for (let i = 1; i < m; i++) n += daysInMonth(i, y, julian);
  const k = y - 1;
  const centuries = julian ? 0 : Math.trunc(k / 100) - Math.trunc(k / 400);
  return n + k * 365 + Math.trunc(k / 4) - centuries;
}

/** The same day in the Gregorian calendar. (Genery is a few days off on the first days of a month in years 1-300.) */
function julianToGregorian(d: number, m: number, y: number): [number, number, number] {
  // both calendars count from 1 January of year 1; the Julian one started two days earlier
  let rest = dayNumber(d, m, y, true) - 2;
  let year = y + 1;
  while (dayNumber(1, 1, year, false) > rest) year--;
  rest -= dayNumber(1, 1, year, false) - 1;
  let month = 1;
  while (rest > daysInMonth(month, year, false)) rest -= daysInMonth(month++, year, false);
  return [rest, month, year];
}

function sortKey(p: DateParts, cal: number, x0: number, upper: boolean): number {
  let d: number;
  let m: number;
  let y: number;
  let x = x0;
  if (cal === Calendar.BC) {
    const k = upper ? 0 : -99;
    d = k;
    m = k;
    y = p.y !== null ? 1 - p.y : k * 101;
  } else {
    const k = upper ? 99 : 0;
    d = p.d ?? k;
    m = p.m ?? k;
    y = p.y ?? k * 101;
    if (cal === Calendar.Julian && p.y !== null) {
      if (p.m !== null && p.d !== null) {
        [d, m, y] = julianToGregorian(d, m, y);
      } else if (p.m !== null || p.d === null) {
        m = p.m ?? (upper ? 12 : 1);
        d = p.d ?? (upper ? daysInMonth(m, y, true) : 1);
        [d, m, y] = julianToGregorian(d, m, y);
      }
    }
  }
  if (y < 0) x -= 2;
  return y * 100000 + m * 1000 + d * 10 + x;
}

export function computeSortKeys(date: GDate): SortKeys {
  const k1 = (x: number, upper: boolean) => sortKey(date.first, date.calendar, x, upper);
  const k2 = (x: number, upper: boolean) => sortKey(date.second, date.calendar2, x, upper);
  let sort: number;
  let sort2: number;
  let sort3: number | null = null;
  let sort4: number | null = null;
  switch (date.type) {
    case DateType.Before:
      [sort, sort2] = [-BIG, k1(0, false)];
      break;
    case DateType.After:
      [sort, sort2] = [k1(2, true), BIG];
      break;
    case DateType.Between:
      [sort, sort2] = [k1(2, true), k2(0, false)];
      break;
    case DateType.From:
      [sort, sort2] = [k1(1, false), BIG];
      break;
    case DateType.To:
      [sort, sort2] = [-BIG, k1(1, true)];
      break;
    case DateType.FromTo:
      [sort, sort2] = [k1(1, false), k2(1, true)];
      break;
    default:
      [sort, sort2] = [k1(1, false), k1(1, true)];
      if (date.type === DateType.Or) [sort3, sort4] = [k2(1, false), k2(1, true)];
  }
  const swapped = sort > 100000 && sort2 > 100000 && sort > sort2;
  if (swapped) [sort, sort2] = [sort2, sort];
  return { sort, sort2, sort3, sort4, swapped };
}

/** Row values as Genery stores them: swap applied, defaults (calendar 0, absent parts) as NULL. */
export function normalizeForStorage(date: GDate): { row: DateRow } {
  const keys = computeSortKeys(date);
  const [a, b] = keys.swapped ? [date.second, date.first] : [date.first, date.second];
  const [c1, c2] = keys.swapped ? [date.calendar2, date.calendar] : [date.calendar, date.calendar2];
  return {
    row: {
      d: a.d,
      m: a.m,
      y: a.y,
      d2: b.d,
      m2: b.m,
      y2: b.y,
      calendar: c1 === 0 ? null : c1,
      calendar2: c2 === 0 ? null : c2,
      type: date.type,
      sort: keys.sort,
      sort2: keys.sort2,
      sort3: keys.sort3,
      sort4: keys.sort4,
    },
  };
}

/** Largest year Genery keeps. */
export const MAX_YEAR = 9999;

/**
 * 31 without a month; with a year, the month's length in the part's
 * own calendar (Julian leap rule only for calendar 1 — BC years use the Gregorian rule on the
 * stored year); without a year, the longest length (29 for February).
 */
function maxDay(m: number | null, y: number | null, cal: number): number {
  if (m === null) return 31;
  if (y === null) return daysInMonth(m, 4, true);
  return daysInMonth(m, y, cal === Calendar.Julian);
}

/**
 * Genery never refuses a date: it clamps every part into range (year 1..9999, month 1..12, day within
 * the month) and may keep a second calendar on a single date. We accept exactly the values it can store
 * and refuse only what it would have clamped.
 */
function validateParts(p: DateParts, cal: number, label: string): void {
  if (p.d === null && p.m === null && p.y === null) throw new RangeError(`${label}: at least a day, month or year is required`);
  if (!Number.isInteger(cal) || cal < 0 || cal > 2) throw new RangeError(`${label}: unknown calendar ${String(cal)}`);
  if (p.y !== null && (!Number.isInteger(p.y) || p.y <= 0 || p.y > MAX_YEAR)) {
    throw new RangeError(`${label}: year must be 1..${MAX_YEAR} (BC years use the BC calendar)`);
  }
  if (p.m !== null && (!Number.isInteger(p.m) || p.m < 1 || p.m > 12)) throw new RangeError(`${label}: month must be 1..12`);
  if (p.d !== null) {
    if (!Number.isInteger(p.d) || p.d < 1) throw new RangeError(`${label}: day must be >= 1`);
    if (p.d > maxDay(p.m, p.y, cal)) throw new RangeError(`${label}: day out of range for the month`);
  }
}

/** Whether the date type uses the second part (d2/m2/y2). */
const hasSecond = (t: number): boolean =>
  t === DateType.Between || t === DateType.Or || t === DateType.FromTo;

export function validateDate(date: GDate): void {
  if (!Number.isInteger(date.type) || date.type < 0 || date.type > 10) throw new RangeError('unknown date type');
  validateParts(date.first, date.calendar, 'date');
  const secondUsed = date.second.d !== null || date.second.m !== null || date.second.y !== null;
  if (hasSecond(date.type)) {
    if (!secondUsed) throw new RangeError('second date is required for this date type');
    validateParts(date.second, date.calendar2, 'second date');
  } else {
    if (secondUsed) throw new RangeError('second date is allowed only for between/or/from-to dates');
    if (!Number.isInteger(date.calendar2) || date.calendar2 < 0 || date.calendar2 > 2) throw new RangeError('unknown calendar2');
  }
}

const EMPTY: DateParts = { d: null, m: null, y: null };

function parseOperand(text: string): { parts: DateParts; calendar: number } {
  const m = /^(ju:|bc:)?(\d{1,4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(text.trim());
  if (!m) throw new RangeError(`cannot parse date "${text}"`);
  const calendar = m[1] === 'ju:' ? Calendar.Julian : m[1] === 'bc:' ? Calendar.BC : Calendar.Gregorian;
  return {
    parts: {
      y: Number(m[2]),
      m: m[3] !== undefined ? Number(m[3]) : null,
      d: m[4] !== undefined ? Number(m[4]) : null,
    },
    calendar,
  };
}

/** CLI syntax: see `--help`. Throws RangeError on malformed or invalid input. */
export function parseGDate(text: string): GDate {
  let s = text.trim();
  let type: number = DateType.Exact;
  const prefixes: Array<[string, number]> = [
    ['calc:', DateType.Calculated],
    ['est:', DateType.Estimated],
    ['from:', DateType.From],
    ['to:', DateType.To],
    ['~', DateType.About],
    ['<', DateType.Before],
    ['>', DateType.After],
  ];
  for (const [p, t] of prefixes) {
    if (s.startsWith(p)) {
      type = t;
      s = s.slice(p.length).trim();
      break;
    }
  }
  let a = s;
  let b: string | null = null;
  if (type === DateType.Exact || type === DateType.From) {
    const range = s.indexOf('..');
    const or = s.indexOf('|');
    if (range >= 0 && type === DateType.Exact) type = DateType.Between;
    else if (range >= 0) type = DateType.FromTo;
    else if (or >= 0 && type === DateType.Exact) type = DateType.Or;
    const sep = range >= 0 ? range : or >= 0 && type === DateType.Or ? or : -1;
    if (sep >= 0) {
      a = s.slice(0, sep);
      b = s.slice(sep + (range >= 0 ? 2 : 1));
    }
  }
  const first = parseOperand(a);
  const second = b !== null ? parseOperand(b) : { parts: { ...EMPTY }, calendar: 0 };
  const date: GDate = {
    type,
    first: first.parts,
    second: second.parts,
    calendar: first.calendar,
    calendar2: second.calendar,
  };
  validateDate(date);
  return date;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * One date part as Genery displays it: "DD.MM.YYYY" with absent parts left out. A full Julian
 * date is shown in Gregorian with the differing Julian parts in parentheses, e.g.
 * "06(26).06(05).1799". When the Gregorian year differs from the Julian one, the whole Gregorian
 * date is followed by the full Julian date in parentheses: "06.01.1851 (25.12.1850)". Partial
 * Julian dates are shown as stored; BC dates get the suffix "\u00a0до\u00a0н.э." (no-break
 * spaces). All observed in Genery 6.4.2's own cache.
 */
function formatPart(p: DateParts, cal: number): string {
  if (cal === Calendar.Julian && p.d !== null && p.m !== null && p.y !== null) {
    const [d, m, y] = julianToGregorian(p.d, p.m, p.y);
    if (y !== p.y) return `${pad2(d)}.${pad2(m)}.${y} (${pad2(p.d)}.${pad2(p.m)}.${p.y})`;
    const show = (g: number, j: number): string => (g === j ? pad2(g) : `${pad2(g)}(${pad2(j)})`);
    return `${show(d, p.d)}.${show(m, p.m)}.${y}`;
  }
  const parts = [p.d !== null ? pad2(p.d) : null, p.m !== null ? pad2(p.m) : null, p.y !== null ? String(p.y) : null];
  const text = parts.filter((s) => s !== null).join('.');
  return cal === Calendar.BC ? `${text}\u00a0до\u00a0н.э.` : text;
}

/**
 * A date as Genery 6.4.2 displays it (and writes into Log.name on event delete). Checked against
 * Genery's own cache for every kind: exact, «около», «до», «после», «между», «или», «вычислено»,
 * «предположительно», «с», «по», «с … по», BC and year-crossing Julian dates.
 */
export function formatGeneryDate(date: GDate): string {
  const a = formatPart(date.first, date.calendar);
  const b = (): string => formatPart(date.second, date.calendar2);
  switch (date.type) {
    case DateType.About:
      return `Около ${a}`;
    case DateType.Before:
      return `До ${a}`;
    case DateType.After:
      return `После ${a}`;
    case DateType.Between:
      return `Между ${a} и ${b()}`;
    case DateType.Or:
      return `${a} или ${b()}`;
    case DateType.Calculated:
      return `Вычислено ${a}`;
    case DateType.Estimated:
      return `Предположительно ${a}`;
    case DateType.From:
      return `С ${a}`;
    case DateType.To:
      return `По ${a}`;
    case DateType.FromTo:
      return `С ${a} по ${b()}`;
    default:
      return a;
  }
}
