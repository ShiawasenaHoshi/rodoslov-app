import { F, T } from './fields.ts';
import type { Model } from './model.ts';

const LETTERS: Readonly<Record<string, string>> = { 'ё': 'е', 'і': 'и', 'ї': 'и', 'ѣ': 'е', 'ѳ': 'ф', 'ѵ': 'и' };

/**
 * Text folded for comparison: case, stress marks, pre-reform letters, final «ъ», punctuation.
 * Vowels such as о/а are kept apart on purpose: Волков and Валков may be two families.
 */
export function normalize(s: string): string {
  return s
    .normalize('NFC')
    // U+0300 too: some keyboards type the grave accent as a stress mark
    .replace(/[̀́]/g, '')
    .toLowerCase()
    .replace(/[ёіїѣѳѵ]/g, (c) => LETTERS[c]!)
    .replace(/ъ(?![\p{L}\p{M}])/gu, '')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

/** Church and folk forms of the same given name, as metric books and family memory mix them. */
const NAME_FORMS: readonly string[] = [
  'иван иоанн', 'авдотья евдокия евдокея авдотия', 'татьяна татиана', 'наталья наталия', 'мария марья', 'софья софия', 'анастасия настасья',
  'федор феодор', 'федосья феодосия', 'федот феодот', 'семен симеон', 'сергей сергий', 'алексей алексий', 'дмитрий димитрий', 'егор георгий юрий',
  'илья илия', 'матвей матфей', 'михаил михайла михайло', 'гаврила гавриил', 'данила даниил', 'кирилл кирил кирилла', 'игнат игнатий', 'лаврентий лаврентии',
  'осип иосиф', 'ефим евфимий', 'ефимия евфимия афимья', 'ефросинья евфросиния', 'аксинья ксения ксенья', 'акулина акилина', 'арина ирина', 'елена алена',
  'агафья агафия', 'дарья дария', 'лукерья гликерия', 'пелагея пелагия', 'прасковья параскева', 'степанида стефанида', 'степан стефан', 'устинья иустина устина',
  'яков иаков', 'захар захарий захария', 'артем артемий', 'кузьма козьма косма', 'прокопий прокофий', 'тихон тихан', 'харитина харитинья',
  'соломония соломонида', 'ульяна иулиания юлиания', 'матрена матрона', 'фекла текла', 'евгения евгенья', 'анисья анисия', 'емельян емилиан', 'лазарь лазар',
];
const FORM_OF = new Map(NAME_FORMS.flatMap((g) => g.split(' ').map((n) => [n, g.split(' ')[0]!] as const)));
/** Normalised first given name with church/folk forms brought to one. */
export function canonicalName(name: string): string {
  const first = normalize(name).split(' ')[0] ?? '';
  return FORM_OF.get(first) ?? first;
}
const stem = (s: string): string => s.replace(/[аяйьи]+$/, '');
const STEM_OF = new Map([...FORM_OF].map(([n, c]) => [stem(n), stem(c)] as const));
/** The father's name inside a patronymic: Иванович, Ивановна, Иоаннович and «Иванов сын» → иван. */
export function canonicalPatronymic(patronymic: string): string {
  const w = stem((normalize(patronymic).split(' ')[0] ?? '').replace(/(ович|овна|евич|евна|инична|ична|ич|ова|ов|ева|ев|ина|ин)$/, ''));
  return STEM_OF.get(w) ?? w;
}
/** Normalised surname with the feminine ending removed: Иванова → иванов, Толстая → толстой. */
export function canonicalSurname(surname: string): string {
  return normalize(surname).split(' ').map((w) => w
    .replace(/([оеи])(в|н)а$/, '$1$2')
    .replace(/(ын)а$/, '$1')
    .replace(/(ая|яя|ый|ий|ой)$/, 'ой')).join(' ');
}

export interface SearchHit { table: number; id: number; title: string; subtitle: string; score: number }
export type Search = (query: string, limit?: number) => SearchHit[];

interface Entry { table: number; id: number; title: string; subtitle: string; main: string; extra: string }

/** People first, then what is usually looked up by name. */
const ORDER: readonly number[] = [T.Person, T.Place, T.Clan, T.Source, T.Document, T.Task, T.Event];

function parseQuery(q: string): string[] {
  const out: string[] = [];
  const rest = q.replace(/["«„“]([^"»“”]*)["»“”]/g, (_, phrase: string) => { const n = normalize(phrase); if (n) out.push(`${n} `); return ' '; });
  return [...out, ...normalize(rest).split(' ').filter(Boolean)];
}

/** 3 = start of a word in the title, 2 = inside the title, 1 = start of a word elsewhere, 0 = inside, -1 = none. */
function rank(e: Entry, word: string): number {
  // a quoted phrase carries a trailing space, so it must match whole words
  const w = ` ${word}`;
  if (e.main.includes(w)) return 3;
  if (word.endsWith(' ')) return e.extra.includes(w) ? 1 : -1;
  if (e.main.includes(word)) return 2;
  if (e.extra.includes(w)) return 1;
  return e.extra.includes(word) ? 0 : -1;
}

/** Builds the index once per snapshot; a query is a linear scan (a few ms for 2000 people). */
export function makeSearch(m: Model): Search {
  const strings = new Map<string, string[]>();
  for (const v of m.layer.values) {
    if (v.kind !== 'str' || !v.text) continue;
    const k = `${v.owner.recTable}:${v.owner.recId}`;
    const a = strings.get(k);
    if (a) a.push(v.text); else strings.set(k, [v.text]);
  }
  const entries: Entry[] = [];
  const add = (table: number, id: number, title: string, subtitle: string, main: string, ...extra: string[]): void => {
    // the bar keeps a quoted phrase from matching across two unrelated fields
    const rest = [...extra, ...(strings.get(`${table}:${id}`) ?? [])].map(normalize).filter(Boolean).join(' | ');
    entries.push({ table, id, title, subtitle, main: ` ${normalize(main)} `, extra: ` ${rest} ` });
  };
  const evPlace = (e: number | null): string => { const p = e === null ? null : m.eventPlace(e); return p === null ? '' : m.placeName(p); };
  for (const p of m.persons.keys()) {
    const years = m.lifeYears(p);
    const home = m.link(T.Person, p, F.Residence);
    const place = evPlace(m.birthEvent(p)) || (home ? m.placeName(home.recId) : '');
    const clan = m.link(T.Person, p, F.Clan);
    add(T.Person, p, m.fullName(p), [years, place].filter(Boolean).join(', '), m.fullName(p), years, place, home ? m.placeName(home.recId) : '', evPlace(m.deathEvent(p)), clan ? m.clanName(clan.recId) : '');
  }
  for (const p of m.layer.places) {
    const id = p.meta.recId;
    const own = m.str(T.Place, id, F.PlaceName);
    // only the place's own name is primary, or a province would bury itself under its villages
    add(T.Place, id, m.placeName(id), 'Место', `${own} ${m.str(T.Place, id, F.PlaceShort)}`, m.placeName(id));
  }
  for (const c of m.layer.clans) add(T.Clan, c.meta.recId, m.clanName(c.meta.recId), 'Род', m.clanName(c.meta.recId));
  for (const s of m.layer.sources) add(T.Source, s.meta.recId, m.sourceTitle(s.meta.recId), 'Источник', m.sourceTitle(s.meta.recId));
  for (const d of m.layer.documents) {
    const id = d.meta.recId;
    const title = m.str(T.Document, id, F.DocTitle) || (d.path.split(/[\\/]/).at(-1) ?? 'Документ');
    add(T.Document, id, title, 'Документ', title, d.path, m.dateText(T.Document, id, F.DocDate));
  }
  for (const t of m.layer.tasks) add(T.Task, t.meta.recId, m.taskTitle(t.meta.recId), 'Задача', m.taskTitle(t.meta.recId));
  for (const e of m.events.keys()) {
    const people = m.participants(e).map((p) => m.fullName(p.personId));
    const place = evPlace(e);
    add(T.Event, e, m.eventTitle(e), [people.slice(0, 2).join(', ') + (people.length > 2 ? ` и ещё ${people.length - 2}` : ''), place].filter(Boolean).join(' · '), m.eventTitle(e), ...people, place);
  }

  return (query, limit = 50) => {
    const words = parseQuery(query);
    if (words.length === 0) return [];
    const hits: SearchHit[] = [];
    for (const e of entries) {
      let worst = 3;
      let whole = 0;
      for (const w of words) {
        const r = rank(e, w);
        if (r < worst) worst = r;
        if (r < 0) break;
        if (e.main.includes(` ${w.trimEnd()} `)) whole++;
      }
      if (worst < 0) continue;
      const score = worst * 1000 + (ORDER.length - ORDER.indexOf(e.table)) * 100 + Math.round((whole / words.length) * 50) + (e.main.startsWith(` ${words[0]!}`) ? 20 : 0);
      hits.push({ table: e.table, id: e.id, title: e.title, subtitle: e.subtitle, score });
    }
    return hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title, 'ru') || a.id - b.id).slice(0, limit);
  };
}
