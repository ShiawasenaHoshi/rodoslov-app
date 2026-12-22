import { expect, test } from 'vitest';
import { Calendar, DateType } from '../../src/core/atdb/dates.ts';
import { parseParts, parseRuDate } from '../../src/model/date-parse.ts';
import { patronymicFrom, surnameFor } from '../../src/model/names-ru.ts';

test.each([
  ['12.03.1880', 12, 3, 1880], ['03.1880', null, 3, 1880], ['1880 г.', null, null, 1880], ['12 марта 1880 года', 12, 3, 1880], ['май 1880', null, 5, 1880],
  ['3 мая 1901', 3, 5, 1901], ['12.03', 12, 3, null], ['1880-03-12', 12, 3, 1880], ['сентябрь 1799', null, 9, 1799],
] as const)('parts: %s', (text, d, m, y) => { expect(parseParts(text)).toEqual({ d, m, y }); });

test.each([
  ['около 1880', DateType.About], ['~1880', DateType.About], ['до 1880', DateType.Before], ['после 03.1880', DateType.After], ['между 1880 и 1885', DateType.Between],
  ['1880-1885', DateType.Between], ['1880 или 1881', DateType.Or], ['с 1811 по 1817', DateType.FromTo], ['с 1811', DateType.From], ['по 1817', DateType.To],
  ['вычислено 1880', DateType.Calculated], ['предп. 1880', DateType.Estimated], ['октябрь 1880', DateType.Exact],
] as const)('kind: %s', (text, type) => { expect(parseRuDate(text)?.type).toBe(type); });

test('calendars', () => {
  expect(parseRuDate('12.03.1880 ст. ст.')?.calendar).toBe(Calendar.Julian);
  expect(parseRuDate('44 до н.э.')).toMatchObject({ calendar: Calendar.BC, first: { y: 44 } });
});
test.each(['', 'когда-то', '32.01.1880', '30.02.1880', '12.13.1880', 'марта'])('refused: %s', (t) => { expect(parseRuDate(t)).toBeNull(); });

test.each([
  ['Иван', 'Иванович', 'Ивановна'], ['Алексей', 'Алексеевич', 'Алексеевна'], ['Василий', 'Васильевич', 'Васильевна'], ['Дмитрий', 'Дмитриевич', 'Дмитриевна'],
  ['Георгий', 'Георгиевич', 'Георгиевна'], ['Юрий', 'Юрьевич', 'Юрьевна'], ['Игорь', 'Игоревич', 'Игоревна'], ['Илья', 'Ильич', 'Ильинична'], ['Никита', 'Никитич', 'Никитична'],
  ['Лазарь', 'Лазаревич', 'Лазаревна'], ['Захарий', 'Захарьевич', 'Захарьевна'], ['Николай', 'Николаевич', 'Николаевна'], ['Терентий', 'Терентьевич', 'Терентьевна'],
  ['Игнатий', 'Игнатьевич', 'Игнатьевна'], ['Евгений', 'Евгеньевич', 'Евгеньевна'], ['Аркадий', 'Аркадьевич', 'Аркадьевна'], ['Лаврентий', 'Лаврентьевич', 'Лаврентьевна'],
])('patronymic of %s', (n, m, f) => { expect([patronymicFrom(n, 1), patronymicFrom(n, 2)]).toEqual([m, f]); });
test('surname follows the sex', () => {
  expect([surnameFor('Пушкин', 2), surnameFor('Пушкина', 1), surnameFor('Троцкий', 2), surnameFor('Толстой', 2), surnameFor('Ганнибал', 2)]).toEqual(['Пушкина', 'Пушкин', 'Троцкая', 'Толстая', 'Ганнибал']);
});
