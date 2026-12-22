/** Built-in Genery fields: storage type and Russian label (labels as in Genery). */
export type FieldType = 'text' | 'comment' | 'url' | 'email' | 'int' | 'real' | 'bool' | 'coords' | 'date' | 'place' | 'clan' | 'person';
export type Storage = 'str' | 'num' | 'date' | 'link';

export const STORAGE: Record<FieldType, Storage> = {
  text: 'str', comment: 'str', url: 'str', email: 'str', int: 'num', real: 'num', bool: 'num', coords: 'num', date: 'date',
  place: 'link', clan: 'link', person: 'link',
};

export interface FieldDef { id: number; table: number; type: FieldType; label: string; eventType?: number }

export const T = {
  DocumentLink: 3, Document: 4, Participation: 5, EventRole: 6, Event: 7, EventType: 8, Clan: 9, Field: 10,
  Person: 13, Place: 14, Citation: 15, Source: 16, Task: 18, TaskLink: 21,
} as const;

/** Field ids used by name in code. */
export const F = {
  LinkText: 5, DocPlace: 8, DocTitle: 9, DocDate: 10, DocType: 11, DocComment: 16, PartText: 19,
  EventPlace: 28, EventDate: 29, EventComment: 37, DeathReason: 38,
  ClanMale: 48, ClanFemale: 49, ClanName: 50, ClanComment: 52,
  TaskTitle: 54, TaskComment: 57, TaskDue: 146, TaskState: 147, TaskDone: 151,
  Residence: 63, Surname: 64, BirthSurname: 65, Name: 66, Patronymic: 67, Prefix: 69, Suffix: 70, Occupation: 73,
  Clan: 83, NoChildren: 84, Phone: 85, Email: 86, PersonComment: 89,
  PlaceName: 93, PlaceShort: 94, PlaceNamedFrom: 95, PlaceCoords: 97, PlaceUrl: 99, PlaceComment: 104,
  CitePosition: 105, CiteQuote: 108,
  SourceLocation: 109, SourceTitle: 110, SourceComment: 115, SourcePerson: 138, SourceUrl: 142,
  RoleMale: 132, RoleFemale: 133, EventTypeName: 134, FieldName: 135, TaskLinkText: 150,
} as const;

const d = (id: number, table: number, type: FieldType, label: string, eventType?: number): FieldDef =>
  eventType === undefined ? { id, table, type, label } : { id, table, type, label, eventType };

export const BUILTIN_FIELDS: readonly FieldDef[] = [
  d(5, 3, 'text', 'Подпись'),
  d(8, 4, 'place', 'Место'), d(9, 4, 'text', 'Описание'), d(10, 4, 'date', 'Дата'), d(11, 4, 'text', 'Тип'), d(16, 4, 'comment', 'Комментарий'), d(128, 4, 'coords', 'Координаты'),
  d(19, 5, 'text', 'Комментарий к участию'),
  d(132, 6, 'text', 'Мужское название'), d(133, 6, 'text', 'Женское название'),
  d(28, 7, 'place', 'Место'), d(29, 7, 'date', 'Дата'), d(37, 7, 'comment', 'Комментарий'), d(120, 7, 'coords', 'Координаты'),
  d(38, 7, 'text', 'Причина смерти', 2), d(39, 7, 'text', 'Род войск', 33), d(40, 7, 'text', 'Воинское звание', 33),
  d(41, 7, 'text', 'Место работы', 6), d(42, 7, 'text', 'Должность', 6),
  d(43, 7, 'text', 'Образовательное учреждение', 22), d(44, 7, 'text', 'Специальность', 22), d(45, 7, 'text', 'Уровень образования', 22),
  d(117, 7, 'text', 'Образовательное учреждение', 32), d(118, 7, 'text', 'Специальность', 32), d(119, 7, 'text', 'Уровень образования', 32),
  d(46, 7, 'place', 'Откуда', 18), d(25, 7, 'place', 'Откуда', 19),
  d(134, 8, 'text', 'Название'),
  d(48, 9, 'text', 'Мужская фамилия'), d(49, 9, 'text', 'Женская фамилия'), d(50, 9, 'text', 'Название рода'), d(52, 9, 'comment', 'Комментарий'),
  d(135, 10, 'text', 'Название'),
  d(64, 13, 'text', 'Фамилия'), d(66, 13, 'text', 'Имя'), d(67, 13, 'text', 'Отчество'), d(65, 13, 'text', 'Фамилия при рождении'),
  d(69, 13, 'text', 'Префикс имени'), d(70, 13, 'text', 'Суффикс имени'), d(83, 13, 'clan', 'Род'), d(63, 13, 'place', 'Место жительства'),
  d(73, 13, 'text', 'Основное занятие'), d(85, 13, 'text', 'Телефон'), d(86, 13, 'email', 'Email'), d(154, 13, 'text', 'Национальность'),
  d(155, 13, 'text', 'Вероисповедание'), d(153, 13, 'text', 'Внешность'), d(84, 13, 'bool', 'Детей нет'), d(89, 13, 'comment', 'Комментарий'),
  d(93, 14, 'text', 'Название места'), d(94, 14, 'text', 'Краткое название'), d(95, 14, 'date', 'Дата именования'), d(97, 14, 'coords', 'Координаты'),
  d(99, 14, 'url', 'URL'), d(104, 14, 'comment', 'Комментарий'),
  d(105, 15, 'text', 'Позиция в источнике'), d(108, 15, 'comment', 'Цитата'),
  d(110, 16, 'text', 'Название источника'), d(109, 16, 'place', 'Местонахождение'), d(138, 16, 'person', 'Персона'), d(142, 16, 'url', 'URL'), d(115, 16, 'comment', 'Комментарий'),
  d(54, 18, 'text', 'Название задачи'), d(146, 18, 'date', 'Срок выполнения'), d(147, 18, 'text', 'Текущее состояние'), d(151, 18, 'bool', 'Выполнено'), d(57, 18, 'comment', 'Комментарий'),
  d(150, 21, 'text', 'Подпись'),
];

const BY_ID = new Map(BUILTIN_FIELDS.map((f) => [f.id, f]));
export const builtinField = (id: number): FieldDef | undefined => BY_ID.get(id);

/** ATFieldType codes a user field can have. */
export const USER_TYPES: ReadonlyMap<number, FieldType> = new Map([[2, 'int'], [3, 'real'], [4, 'date'], [5, 'bool'], [6, 'place'], [7, 'url'], [8, 'email'], [12, 'text']]);
export const USER_TYPE_LABELS: ReadonlyArray<readonly [number, string]> = [[12, 'Текст'], [2, 'Целое число'], [5, 'Да/нет'], [4, 'Дата'], [6, 'Место'], [7, 'URL'], [8, 'Email']];
export const FIRST_USER_ID = 201;

export function fieldTypeOf(id: number, dataType: number | null): FieldType | null {
  return id < FIRST_USER_ID ? (BY_ID.get(id)?.type ?? null) : (USER_TYPES.get(dataType ?? 12) ?? null);
}

/** Numbers as people type them, with a decimal comma or point. */
export const numberOf = (s: string): number => Number(s.trim().replace(/\s/g, '').replace(',', '.'));
/** «50.6, 38.4» or «50,6 38,4»; null when it is not a place on Earth. */
export function coordsOf(s: string): [number, number] | null {
  const m = /^\s*(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*$/.exec(s);
  if (!m) return null;
  const [a, b] = [numberOf(m[1]!), numberOf(m[2]!)];
  return Math.abs(a) <= 90 && Math.abs(b) <= 180 ? [a, b] : null;
}
