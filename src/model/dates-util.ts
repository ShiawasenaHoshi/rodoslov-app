import { Calendar, DateType } from '../core/atdb/dates.ts';
import type { DateParts, GDate } from '../core/atdb/dates.ts';

/** Inclusive range of Gregorian day numbers (1 = 0001-01-01); null is an open end. */
export interface DayRange { min: number | null; max: number | null }
export interface AgeRange { min: number; max: number }
export interface Ymd { y: number; m: number; d: number }

const EPOCH = 306; // day number of 0000-03-01 is 1 - 306
const div = (a: number, b: number): number => Math.floor(a / b);

/** Day number of a proleptic Gregorian date; years are astronomical (0 = 1 BC). */
export function gregorianDay(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y; // the year starts in March, so the leap day comes last
  return 365 * yy + div(yy, 4) - div(yy, 100) + div(yy, 400) + div(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - EPOCH;
}
/** Day number (Gregorian scale) of a Julian date: the calendars coincide in the 3rd century. */
export function julianDay(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  return 365 * yy + div(yy, 4) + div(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - EPOCH - 2;
}
export function fromDay(n: number): Ymd {
  const z = n + EPOCH - 1;
  const era = div(z, 146097);
  const doe = z - era * 146097;
  const yoe = div(doe - div(doe, 1460) + div(doe, 36524) - div(doe, 146096), 365);
  const doy = doe - (365 * yoe + div(yoe, 4) - div(yoe, 100));
  const mp = div(5 * doy + 2, 153);
  const m = mp < 10 ? mp + 3 : mp - 9;
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d: doy - div(153 * mp + 2, 5) + 1 };
}

const OPEN: DayRange = { min: null, max: null };

/** Whole span of one stored part; a missing year says nothing about the day number. */
function partRange(p: DateParts, cal: number): DayRange {
  if (p.y === null) return OPEN;
  if (cal === Calendar.BC) {
    // Genery keeps only the year for BC dates; which calendar it was is unknown, so take both
    const y = 1 - p.y;
    return { min: Math.min(gregorianDay(y, 1, 1), julianDay(y, 1, 1)), max: Math.max(gregorianDay(y + 1, 1, 1), julianDay(y + 1, 1, 1)) - 1 };
  }
  const day = cal === Calendar.Julian ? julianDay : gregorianDay;
  // a day without a month cannot narrow the year
  if (p.m === null) return { min: day(p.y, 1, 1), max: day(p.y + 1, 1, 1) - 1 };
  if (p.d === null) return { min: day(p.y, p.m, 1), max: (p.m === 12 ? day(p.y + 1, 1, 1) : day(p.y, p.m + 1, 1)) - 1 };
  const n = day(p.y, p.m, p.d);
  return { min: n, max: n };
}

const lo = (...v: (number | null)[]): number | null => (v.includes(null) ? null : Math.min(...(v as number[])));
const hi = (...v: (number | null)[]): number | null => (v.includes(null) ? null : Math.max(...(v as number[])));
const add = (v: number | null, n: number): number | null => (v === null ? null : v + n);

/**
 * Days a date can mean. «До» and «после» exclude the named period, like Genery's sort keys;
 * «между» includes both ends, because people write it both ways and checks must not overclaim.
 * «Около», «вычислено» and «предположительно» give their nominal span: see `certainDays`.
 */
export function toDays(d: GDate): DayRange {
  const a = partRange(d.first, d.calendar);
  const b = (): DayRange => partRange(d.second, d.calendar2);
  switch (d.type) {
    case DateType.Before: return { min: null, max: add(a.min, -1) };
    case DateType.After: return { min: add(a.max, 1), max: null };
    case DateType.From: return { min: a.min, max: null };
    case DateType.To: return { min: null, max: a.max };
    case DateType.Between: case DateType.FromTo: {
      const s = b();
      // one end without a year stays open; two known ends may be stored in the wrong order
      if (a.min === null || s.min === null) return { min: a.min, max: s.max };
      return { min: lo(a.min, s.min), max: hi(a.max, s.max) };
    }
    case DateType.Or: { const s = b(); return { min: lo(a.min, s.min), max: hi(a.max, s.max) }; }
    default: return a;
  }
}

/** How far a vague date may be off, in years, before a check may call it a contradiction. */
export const VAGUE_YEARS: Readonly<Record<number, number>> = { [DateType.About]: 10, [DateType.Estimated]: 10, [DateType.Calculated]: 2 };
export const isVague = (d: GDate): boolean => d.type in VAGUE_YEARS;

/** `toDays` widened for vague dates: what the date really proves. */
export function certainDays(d: GDate | null): DayRange {
  if (!d) return OPEN;
  const r = toDays(d);
  const w = Math.round((VAGUE_YEARS[d.type] ?? 0) * 365.25);
  return w === 0 ? r : { min: add(r.min, -w), max: add(r.max, w) };
}

const partYear = (p: DateParts, cal: number): number | null => {
  if (p.y === null) return null;
  if (cal === Calendar.BC) return 1 - p.y;
  // only a full Julian date is shown in the Gregorian year; «1850 (ст. ст.)» stays 1850
  return cal === Calendar.Julian && p.m !== null && p.d !== null ? fromDay(julianDay(p.y, p.m, p.d)).y : p.y;
};

/** Years as a reader sees them (BC years are 1 - year); null is an open or unknown end. */
export function yearsOf(d: GDate): DayRange {
  const a = partYear(d.first, d.calendar);
  const b = (): number | null => partYear(d.second, d.calendar2);
  const precise = d.first.m !== null;
  switch (d.type) {
    // «до 1850» is 1849 at most, «до мая 1850» may still be 1850
    case DateType.Before: return { min: null, max: precise ? a : add(a, -1) };
    case DateType.After: return { min: precise ? a : add(a, 1), max: null };
    case DateType.From: return { min: a, max: null };
    case DateType.To: return { min: null, max: a };
    case DateType.Between: case DateType.FromTo: { const s = b(); return a === null || s === null ? { min: a, max: s } : { min: Math.min(a, s), max: Math.max(a, s) }; }
    case DateType.Or: return { min: lo(a, b()), max: hi(a, b()) };
    default: return { min: a, max: a };
  }
}

/** Full years from one day to another; negative when `to` is earlier. */
export function fullYears(from: number, to: number): number {
  const a = fromDay(from);
  const b = fromDay(to);
  return b.y - a.y - (b.m < a.m || (b.m === a.m && b.d < a.d) ? 1 : 0);
}
export function fullMonths(from: number, to: number): number {
  const a = fromDay(from);
  const b = fromDay(to);
  return (b.y - a.y) * 12 + b.m - a.m - (b.d < a.d ? 1 : 0);
}

/** Age in full years; null when either date is open-ended or the moment is before the birth. */
export function ageAt(birth: GDate, moment: GDate): AgeRange | null {
  const b = toDays(birth);
  const m = toDays(moment);
  if (b.min === null || b.max === null || m.min === null || m.max === null) return null;
  const max = fullYears(b.min, m.max);
  return max < 0 || m.max < b.min ? null : { min: Math.max(0, fullYears(b.max, m.min)), max };
}

/** Russian plural: plural(21, 'год', 'года', 'лет') → «год». */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b > 1 && b < 5 ? few : many;
}
export const yearsText = (n: number): string => `${n} ${plural(n, 'год', 'года', 'лет')}`;

/** Age as text: «34 года», «~34 года», «33–35 лет», «5 месяцев»; '' when it cannot be told. */
export function ageText(birth: GDate, moment: GDate): string {
  const a = ageAt(birth, moment);
  if (!a) return '';
  const vague = isVague(birth) || isVague(moment) ? '~' : '';
  if (a.max === 0) {
    const b = toDays(birth);
    const m = toDays(moment);
    if (vague === '' && b.min === b.max && m.min === m.max) {
      const months = fullMonths(b.min!, m.min!);
      const days = m.min! - b.min!;
      return months > 0 ? `${months} ${plural(months, 'месяц', 'месяца', 'месяцев')}` : `${days} ${plural(days, 'день', 'дня', 'дней')}`;
    }
    return 'меньше года';
  }
  // with a vague date the one-year spread of a bare year is noise: show the difference of years
  if (a.min === a.max || (vague && a.max - a.min === 1)) return vague + yearsText(a.max);
  return `${vague}${a.min}–${yearsText(a.max)}`;
}

/** An exact Gregorian date from a JS date (local time). */
export function dateToGDate(d: Date): GDate {
  return { type: DateType.Exact, first: { d: d.getDate(), m: d.getMonth() + 1, y: d.getFullYear() }, second: { d: null, m: null, y: null }, calendar: 0, calendar2: 0 };
}
export const todayNumber = (d: Date): number => gregorianDay(d.getFullYear(), d.getMonth() + 1, d.getDate());
