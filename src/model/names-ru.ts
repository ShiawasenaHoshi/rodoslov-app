/** Suggestions for a child's surname and patronymic. Only hints: the user can type anything. */
const IRREGULAR: Record<string, readonly [string, string]> = {
  'илья': ['Ильич', 'Ильинична'], 'кузьма': ['Кузьмич', 'Кузьминична'], 'фома': ['Фомич', 'Фоминична'], 'лука': ['Лукич', 'Лукинична'], 'никита': ['Никитич', 'Никитична'],
  'яков': ['Яковлевич', 'Яковлевна'], 'михаил': ['Михайлович', 'Михайловна'], 'лев': ['Львович', 'Львовна'], 'павел': ['Павлович', 'Павловна'], 'пётр': ['Петрович', 'Петровна'], 'петр': ['Петрович', 'Петровна'],
  'савва': ['Саввич', 'Саввична'], 'фока': ['Фокич', 'Фокична'], 'иероним': ['Иеронимович', 'Иеронимовна'],
};
export function patronymicFrom(father: string, sex: 1 | 2): string {
  const name = father.trim().split(/\s+/)[0] ?? '';
  if (name === '') return '';
  const known = IRREGULAR[name.toLowerCase()];
  if (known) return known[sex - 1]!;
  const end = (m: string, f: string) => (sex === 1 ? m : f);
  if (/[её]й$/.test(name) || /ай$|уй$/.test(name)) return name.slice(0, -1) + end('евич', 'евна');
  if (/ий$/.test(name)) return (/(?:[бвгджзклмнпрстфхцчшщ]{2}|к)ий$/i.test(name) && !/рий$|лий$|ний$|сий$|вий$|тий$/i.test(name) ? name.slice(0, -2) + 'и' : name.slice(0, -2) + (/митрий$/i.test(name) ? 'и' : 'ь')) + end('евич', 'евна');
  if (/ь$/.test(name)) return name.slice(0, -1) + end('евич', 'евна');
  if (/[ая]$/.test(name)) return name.slice(0, -1) + end('ич', 'ична');
  if (/[бвгджзклмнпрстфхцчшщ]$/i.test(name)) return name + (/[жшчщц]$/i.test(name) ? end('евич', 'евна') : end('ович', 'овна'));
  return '';
}
export function surnameFor(surname: string, sex: 1 | 2): string {
  const s = surname.trim();
  if (sex === 2) {
    if (/(?:ов|ев|ёв|ин|ын)$/i.test(s)) return `${s}а`;
    if (/[сц]кий$/i.test(s) || /[ыо]й$/i.test(s)) return `${s.slice(0, -2)}ая`;
  } else {
    if (/(?:ов|ев|ёв|ин|ын)а$/i.test(s)) return s.slice(0, -1);
    if (/[сц]кая$/i.test(s)) return `${s.slice(0, -2)}ий`;
  }
  return s;
}
