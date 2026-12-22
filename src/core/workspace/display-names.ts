import type { DatabaseSync } from 'node:sqlite';
import { formatGeneryDate } from '../atdb/dates.ts';
import { RecTable } from '../atdb/rec-tables.ts';

/**
 * Log.name Genery writes on delete. Observed in Genery 6.4.2 (2026-12-18) on our exported files:
 * - a deleted person: Log.name NULL; before the person Genery deletes every event where they are
 *   the only participant with a main role (see deletePerson);
 * - a deleted event: "<type>, <date as Genery shows it>", e.g. "Смерть, 07.03.1919",
 *   "Рождение, 31(19).05.1832" (date format: formatGeneryDate, checked against Genery's cache).
 * Medium confidence — still to check in Genery:
 * - an undated event is named by its type alone;
 * - date kinds not seen in Genery's cache: «до», «или», «вычислено», «по» (formatGeneryDate),
 *   a Julian date crossing a year, partial Julian and BC dates.
 */

export const PersonField = { Surname: 64, Name: 66, Patronymic: 67 } as const;
const EVENT_DATE_FIELD = 29;

/** Name field of user-defined event types (ValuesStr on EventTypes). */
const EVENT_TYPE_NAME_FIELD = 134;
const BUILTIN_TYPE_MAX_ID = 200;

/** Built-in event type names. */
export const BUILTIN_EVENT_TYPE_NAMES: ReadonlyMap<number, string> = new Map([
  [1, 'Рождение'],
  [2, 'Смерть'],
  [3, 'Свадьба'],
  [4, 'Развод'],
  [5, 'Проживание'],
  [6, 'Устройство на работу'],
  [7, 'Крещение'],
  [8, 'Усыновление'],
  [9, 'Крещение (бапт.)'],
  [10, 'Бар мицва'],
  [11, 'Бат мицва'],
  [12, 'Благословение'],
  [13, 'Взрослое крещение'],
  [14, 'Миропомазание'],
  [15, 'Первое причастие'],
  [16, 'Посвящение'],
  [17, 'Получение гражданства'],
  [18, 'Эмиграция'],
  [19, 'Иммиграция'],
  [20, 'Вскрытие завещания'],
  [21, 'Запись завещания'],
  [22, 'Окончание учебы'],
  [23, 'Выход на пенсию'],
  [24, 'Объявление брака недействительным'],
  [25, 'Подача на развод'],
  [26, 'Обручение'],
  [27, 'Помолвка'],
  [28, 'Брачный контракт'],
  [29, 'Брачная лицензия'],
  [30, 'Брачный договор'],
  [31, 'Неофициальный брак'],
  [32, 'Обучение'],
  [33, 'Служба в армии'],
  [34, 'Захоронение'],
  [35, 'Кремация'],
  [36, 'Неофициальный развод'],
  [37, 'Венчание'],
]);

export function eventTypeName(db: DatabaseSync, etId: number): string | null {
  if (etId <= BUILTIN_TYPE_MAX_ID) return BUILTIN_EVENT_TYPE_NAMES.get(etId) ?? null;
  const r = db
    .prepare('SELECT vstr FROM ValuesStr WHERE rec_table = ? AND rec_id = ? AND f_id = ? ORDER BY lang IS NOT NULL, id LIMIT 1')
    .get(RecTable.EventType, etId, EVENT_TYPE_NAME_FIELD) as { vstr: string | null } | undefined;
  return r?.vstr?.trim() || null;
}

type N = number | null;
interface StoredDate {
  d: N; m: N; y: N; d2: N; m2: N; y2: N; calendar: N; calendar2: N; type: N;
}

/**
 * Log.name Genery writes when an event is deleted: "<type>, <date as Genery shows it>", e.g.
 * "Смерть, 07.03.1919", "Рождение, 31(19).05.1832"; participants are not part of it.
 * Undated events: "<type>" alone (medium confidence — not observed).
 */
export function eventDisplayName(db: DatabaseSync, id: number): string {
  const etId = (db.prepare('SELECT et_id FROM Events WHERE id = ?').get(id) as { et_id: number }).et_id;
  const type = eventTypeName(db, etId) ?? `#${etId}`;
  const r = db
    .prepare('SELECT d, m, y, d2, m2, y2, calendar, calendar2, type FROM ValuesDates WHERE rec_table = ? AND rec_id = ? AND f_id = ?')
    .get(RecTable.Event, id, EVENT_DATE_FIELD) as StoredDate | undefined;
  if (!r) return type;
  const date = formatGeneryDate({
    type: r.type ?? 0,
    first: { d: r.d, m: r.m, y: r.y },
    second: { d: r.d2, m: r.m2, y: r.y2 },
    calendar: r.calendar ?? 0,
    calendar2: r.calendar2 ?? 0,
  });
  return date !== '' ? `${type}, ${date}` : type;
}
