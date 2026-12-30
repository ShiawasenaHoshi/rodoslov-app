import type { GDate } from '../core/atdb/dates.ts';
import { refsIn } from '../core/rodo/facts.ts';
import type { Author, HumanFact } from '../core/rodo/sign.ts';
import { runChecks } from '../model/checks.ts';
import { parseRuDate } from '../model/date-parse.ts';
import { yearsOf } from '../model/dates-util.ts';
import { Draft } from '../model/draft.ts';
import type { Edit, EditValue, Target } from '../model/edits.ts';
import { authorText, dayText, guidTitle, slotLabel, valueText } from '../model/fact-text.ts';
import { coordsOf, F, numberOf, T } from '../model/fields.ts';
import { relationship } from '../model/kinship.ts';
import type { FieldInfo, Model } from '../model/model.ts';
import { patronymicFrom, surnameFor } from '../model/names-ru.ts';
import { EVENT_TYPE_NAMES } from '../model/schema-names.ts';
import { canonicalSurname, makeSearch, normalize } from '../model/search.ts';
import type { Search } from '../model/search.ts';
import { anniversaries } from '../model/stats.ts';
import { preview, titleOf } from './preview.ts';
import { misfit, TOOLS } from './tools.ts';

/** Starts the title of every edit made through the tools, so the history tells them from the user's own. */
export const MARK = 'Помощник: ';
export interface ManyRow { id: number; title: string; lines: string[] }
export interface ManyQuestion { title: string; notes: string[]; rows: ManyRow[] }
export interface AssistantHost {
  /** Same object until the tree changes. */
  model(): Model;
  file(): { name: string; dirty: boolean; undo: string | null };
  canEdit(): boolean;
  /** The user has a half-filled card on screen. */
  busy(): boolean;
  /** Asks the user in the window, every time. Throws a Refusal unless the answer is yes. */
  confirm(question: string, detail: string): Promise<void>;
  /** One question about many records; the answer is which of them to change. Throws a Refusal like confirm. */
  confirmMany(q: ManyQuestion): Promise<readonly number[]>;
  apply(summary: string, edits: Edit[], agreed?: { reasons: string }): Promise<Record<string, string>>;
  /** Human decisions these edits would change; none in a file that does not keep who set what. */
  touched?(edits: Edit[]): readonly HumanFact[];
  /** Like confirm, but about the user's own earlier decision: leaving it as it is comes first. */
  confirmOver?(question: string, detail: string): Promise<void>;
  /** Object guid → slot → who set it. */
  authors?(): Readonly<Record<string, Readonly<Record<string, Author>>>>;
  /** The last edit was proposed by an assistant and became the user's own decision. */
  agreedLast?(): boolean;
  undo(): Promise<void>;
  save(): Promise<void>;
  show(table: number, guid: string): void;
}
type Args = Record<string, unknown>;

/** A refusal in words meant for the assistant and the user. */
export class Refusal extends Error {}
const no = (text: string): never => { throw new Refusal(text); };
const MAX_TEXT = 40_000;
const KINDS: Readonly<Record<number, string>> = { [T.Person]: 'Человек', [T.Event]: 'Событие', [T.Place]: 'Место', [T.Source]: 'Источник', [T.Document]: 'Документ', [T.Clan]: 'Род', [T.Task]: 'Задача' };
const searches = new WeakMap<Model, Search>();
const searchOf = (m: Model): Search => { let s = searches.get(m); if (!s) { s = makeSearch(m); searches.set(m, s); } return s; };

// ── reading ──
const ref = (m: Model, table: number, id: number): string => `[${m.guidOf(table, id)}]`;
function person(m: Model, id: number): string {
  const years = m.lifeYears(id);
  return `${m.fullName(id)}${years ? ` (${years})` : ''} ${ref(m, T.Person, id)}`;
}
function event(m: Model, id: number): string {
  const place = m.eventPlace(id);
  return `${m.eventTitle(id)}${place === null ? '' : `, ${m.placeName(place)}`} ${ref(m, T.Event, id)}`;
}
const line = (m: Model, table: number, id: number): string => (table === T.Person ? person(m, id) : table === T.Event ? event(m, id) : `${m.title(table, id)} ${ref(m, table, id)}`);

/** Lines of a long text are set in, so that «Отец: …» inside a comment does not look like a field. */
const inset = (s: string): string => s.trim().replace(/\r?\n/g, '\n    ');
function find(m: Model, id: unknown): { table: number; id: number; guid: string } {
  const guid = String(id).trim().replace(/^\[|\]$/g, '').toLowerCase();
  const meta = m.meta(guid);
  if (!meta || !(meta.recTable in KINDS)) return no(`Записи с id ${guid} в открытом древе нет. Найдите её через search_tree.`);
  return { table: meta.recTable, id: meta.recId, guid };
}
function findPerson(m: Model, id: unknown): number {
  const r = find(m, id);
  return r.table === T.Person ? r.id : no(`${r.guid} — это не человек, а ${KINDS[r.table]!.toLowerCase()}.`);
}
function page<X>(all: readonly X[], a: Args, show: (x: X) => string, empty: string): string {
  const limit = Math.min(200, Math.max(1, (a.limit as number | undefined) ?? 50));
  const from = Math.max(0, (a.offset as number | undefined) ?? 0);
  const part = all.slice(from, from + limit);
  if (part.length === 0) return all.length ? `Дальше ничего нет, всего ${all.length}.` : empty;
  const more = from + part.length < all.length ? `\nПоказаны ${from + 1}–${from + part.length} из ${all.length}, дальше: offset ${from + part.length}.` : '';
  return `Всего: ${all.length}\n${part.map((x) => `- ${show(x)}`).join('\n')}${more}`;
}

function record(m: Model, table: number, id: number): string {
  const out: string[] = [`${KINDS[table]}: ${line(m, table, id)}`];
  const list = (title: string, rows: readonly string[]): void => { if (rows.length) out.push(`${title}:`, ...rows.map((r) => `- ${r}`)); };
  const sources = (t: number, i: number): string[] => m.citationsOf(t, i).map((c) => [line(m, T.Source, c.sourceId), m.str(T.Citation, c.meta.recId, F.CitePosition), inset(m.str(T.Citation, c.meta.recId, F.CiteQuote))].filter(Boolean).join('; '));
  const documents = (t: number, i: number): string[] => m.documentsOf(t, i).map((d) => line(m, T.Document, d.documentId));
  const type = table === T.Event ? m.events.get(id)!.type : undefined;
  const meta = m.metaOf(table, id)!;
  if (table === T.Person) {
    const sex = m.persons.get(id)!.sex;
    out.push(`Пол: ${sex === 1 ? 'мужской' : sex === 2 ? 'женский' : 'не указан'}`, m.isAlive(id) ? 'Смерть не записана' : 'Умер(ла)');
  }
  for (const f of m.fieldsOf(table, type)) { const v = m.fieldText(table, id, f); if (v) out.push(`${f.label}: ${inset(v)}`); }
  if (meta.conf) out.push(`Конфиденциальность: ${meta.conf} из 10`);
  if (meta.trust !== null && meta.trust !== 10) out.push(`Достоверность: ${meta.trust} из 10`);
  if (table === T.Person) {
    const f = m.father(id), mo = m.mother(id);
    if (f !== null) out.push(`Отец: ${person(m, f)}`);
    if (mo !== null) out.push(`Мать: ${person(m, mo)}`);
    list('Супруги', m.spouses(id).map((s) => person(m, s.person)));
    list('Дети', m.children(id).map((c) => person(m, c)));
    list('Приёмные дети', m.children(id, true).filter((c) => !m.children(id).includes(c)).map((c) => person(m, c)));
    list('Братья и сёстры', m.siblings(id).map((s) => `${person(m, s.person)}${s.full ? '' : ', неполнородные'}`));
    list('События', m.eventsOf(id).map((p) => {
      const others = m.participants(p.eventId).filter((x) => x.personId !== id).map((x) => `${m.roleName(x.roleId, m.persons.get(x.personId)?.sex ?? null)}: ${m.fullName(x.personId)}`);
      const comment = inset(m.str(T.Event, p.eventId, F.EventComment));
      return [`${m.roleName(p.roleId, m.persons.get(id)!.sex)} — ${event(m, p.eventId)}`, others.join(', '), comment, ...sources(T.Event, p.eventId).map((s) => `источник: ${s}`)].filter(Boolean).join('; ');
    }));
  }
  if (table === T.Event) list('Участники', m.participants(id).map((p) => `${m.roleName(p.roleId, m.persons.get(p.personId)?.sex ?? null)}: ${person(m, p.personId)}`));
  if (table === T.Place) {
    list('Входят сюда', m.layer.places.filter((p) => p.parentId === id).map((p) => line(m, T.Place, p.meta.recId)));
    list('События здесь', [...m.events.keys()].filter((e) => m.eventPlace(e) === id).map((e) => `${event(m, e)}: ${m.participants(e).map((p) => m.fullName(p.personId)).join(', ')}`));
  }
  const targets = (links: readonly { target: { recTable: number; recId: number } }[]): string[] => links.filter((l) => l.target.recTable in KINDS).map((l) => line(m, l.target.recTable, l.target.recId));
  if (table === T.Source) list('На него ссылаются', targets(m.layer.citations.filter((c) => c.sourceId === id)));
  if (table === T.Document) { out.push(`Файл: ${m.layer.documents.find((d) => d.meta.recId === id)!.path}`); list('К чему относится', targets(m.layer.documentLinks.filter((d) => d.documentId === id))); }
  if (table === T.Task) list('К чему относится', targets(m.layer.taskLinks.filter((x) => x.taskId === id)));
  if (table === T.Clan) list('Люди рода', [...m.persons.keys()].filter((p) => m.link(T.Person, p, F.Clan)?.recId === id).map((p) => person(m, p)));
  list('Источники', sources(table, id));
  list('Документы', documents(table, id));
  return out.join('\n');
}

/** Who set what in a record, its events and links included. */
function signatures(m: Model, guid: string, table: number, id: number, authors: Readonly<Record<string, Readonly<Record<string, Author>>>>): string {
  const guids = [guid, ...(table === T.Person ? m.eventsOf(id) : table === T.Event ? m.participants(id) : []).flatMap((p) => (table === T.Person ? [m.guidOf(T.Event, p.eventId)!, p.meta.guid] : [p.meta.guid]))];
  const rows = guids.flatMap((g) => {
    const by = new Map<string, string[]>();
    for (const [slot, a] of Object.entries(authors[g] ?? {})) { const k = `${authorText(a)}, ${dayText(a.at)}`; by.set(k, [...(by.get(k) ?? []), slotLabel([m], slot)]); }
    return [...by].map(([who, what]) => `- ${g === guid ? '' : `${guidTitle([m], g)}: `}${[...new Set(what)].join(', ')} — ${who}`);
  });
  return rows.length ? `\nКто поставил (остальное пришло с импортом, автор неизвестен):\n${rows.join('\n')}` : '';
}
/** What the human had decided, one line per value. */
function decisions(m: Model, facts: readonly HumanFact[]): string {
  const rows = facts.map(({ change: c, set }) => {
    const gone = c.slot === 'x' && c.new === null;
    const was = valueText([m], set.slot, set.new);
    const by = `(${authorText(set)}, ${dayText(set.at)})`;
    if (c.slot === 'x' && c.new !== null) return `• ${refsIn(c.new).map((g) => m.meta(g) && guidTitle([m], g)).filter(Boolean).join(' — ') || 'Событие'}: связь убрана → вернуть ${by}`;
    const flat = (t: string): string => { const x = t.replaceAll(/\s*\n\s*/g, ' ⏎ '); return x.length > 200 ? `${x.slice(0, 200)}…` : x; };
    return `• ${guidTitle([m], c.guid)}. ${slotLabel([m], set.slot)}: ${was === '' ? 'пусто' : `«${flat(was)}»`}${gone ? ' → удалить' : ` → ${c.new === null ? 'пусто' : `«${flat(valueText([m], c.slot, c.new))}»`}`} ${by}`;
  });
  return rows.length > 15 ? [...rows.slice(0, 15), `… и ещё: ${rows.length - 15}`].join('\n') : rows.join('\n');
}

/** `sure`: the whole span of the date is inside; otherwise an overlap is enough. */
const within = (d: GDate | null, from: unknown, to: unknown, sure = false): boolean => {
  if (from === undefined && to === undefined) return true;
  if (!d) return false;
  const y = yearsOf(d);
  if (y.min === null && y.max === null) return false;
  if (sure) return (from === undefined || (y.min ?? -Infinity) >= (from as number)) && (to === undefined || (y.max ?? Infinity) <= (to as number));
  return (from === undefined || (y.max ?? Infinity) >= (from as number)) && (to === undefined || (y.min ?? -Infinity) <= (to as number));
};
const placeHas = (m: Model, place: number | null, word: string): boolean => place !== null && normalize(m.placeName(place)).includes(word);
function peopleWhere(m: Model, a: Args, sure = false): number[] {
  const surname = a.surname === undefined ? null : canonicalSurname(String(a.surname));
  const name = normalize(String(a.name ?? ''));
  const place = normalize(String(a.place ?? ''));
  const when = (e: number | null): GDate | null => (e === null ? null : m.eventDate(e));
  const found = [...m.persons.values()].filter(({ id, sex }) =>
    (surname === null || canonicalSurname(m.surname(id)) === surname || canonicalSurname(m.birthSurname(id)) === surname)
    && normalize(m.givenName(id)).startsWith(name)
    && (a.sex === undefined || sex === (a.sex === 'male' ? 1 : 2))
    && (a.living === undefined || m.isAlive(id) === a.living)
    && within(when(m.birthEvent(id)), a.born_from, a.born_to, sure) && within(when(m.deathEvent(id)), a.died_from, a.died_to, sure)
    && (place === '' || placeHas(m, m.link(T.Person, id, F.Residence)?.recId ?? null, place) || m.eventsOf(id).some((e) => placeHas(m, m.eventPlace(e.eventId), place))));
  return found.map((p) => ({ id: p.id, name: m.fullName(p.id) })).sort((x, y) => x.name.localeCompare(y.name, 'ru')).map((p) => p.id);
}
const listPeople = (m: Model, a: Args): string => page(peopleWhere(m, a), a, (p) => person(m, p), 'Таких людей в древе нет.');
function eventTypeId(m: Model, name: unknown): number {
  const want = normalize(String(name));
  const own = m.layer.eventTypes.filter((t) => !t.builtIn).map((t) => t.ref.recId);
  const all = [...Object.keys(EVENT_TYPE_NAMES).map(Number), ...own];
  return all.find((t) => normalize(m.eventTypeName(t)) === want) ?? no(`Типа события «${String(name)}» нет. Есть: ${all.map((t) => m.eventTypeName(t)).join(', ')}.`);
}
function listEvents(m: Model, a: Args): string {
  const type = a.type === undefined ? null : eventTypeId(m, a.type);
  const place = normalize(String(a.place ?? ''));
  const found = [...m.events.values()].filter((e) => (type === null || e.type === type) && within(m.eventDate(e.id), a.from, a.to) && (place === '' || placeHas(m, m.eventPlace(e.id), place)));
  const year = (e: number): number => { const d = m.eventDate(e); const y = d && yearsOf(d); return y?.min ?? y?.max ?? Infinity; };
  const sorted = found.map((e) => ({ id: e.id, y: year(e.id) })).sort((x, y) => (x.y === y.y ? x.id - y.id : x.y - y.y));
  return page(sorted, a, (e) => `${event(m, e.id)}: ${m.participants(e.id).map((p) => m.fullName(p.personId)).join(', ')}`, 'Таких событий в древе нет.');
}
function relatives(m: Model, a: Args): string {
  const start = findPerson(m, a.id);
  const up = a.direction === 'ancestors';
  const depth = Math.min(30, Math.max(1, (a.generations as number | undefined) ?? 4));
  const names = up ? ['Родители', 'Деды и бабушки'] : ['Дети', 'Внуки'];
  const out = [`${up ? 'Предки' : 'Потомки'}: ${person(m, start)}`];
  const seen = new Set([start]);
  let level = [start];
  for (let g = 0; g < depth && level.length; g++) {
    const next: number[] = [];
    const rows: string[] = [];
    for (const p of level) for (const x of up ? m.parents(p) : m.children(p)) if (!seen.has(x)) { seen.add(x); next.push(x); rows.push(`- ${person(m, x)}, ${up ? 'родитель' : 'ребёнок'}: ${m.fullName(p)}`); }
    if (rows.length) out.push(`${names[g] ?? `Поколение ${g + 1}`} (${rows.length}):`, ...rows);
    level = next;
  }
  if (seen.size === 1) out.push('В древе никого нет.');
  else if (level.some((p) => (up ? m.parents(p) : m.children(p)).length)) out.push('Дальше есть ещё поколения.');
  return out.join('\n');
}

// ── writing ──
const given = (a: Args, k: string): boolean => a[k] !== undefined;
const words = (a: Args, k: string): string => (a[k] == null ? '' : String(a[k]).trim());
function date(a: Args, k: string): GDate | null {
  if (words(a, k) === '') return null;
  return parseRuDate(words(a, k), a.old_style ? 1 : 0) ?? no(`Не понял дату «${words(a, k)}». Примеры: 12.03.1880, март 1880, около 1880, между 1880 и 1885.`);
}
/** Reuses the place shown under this very name; a lone name shared by several places is a question for the user. */
function placeTarget(m: Model, d: Draft, name: string): Target {
  const want = normalize(name);
  const id = (list: Model['layer']['places']): number[] => list.map((p) => p.meta.recId);
  const same = id(m.layer.places.filter((p) => normalize(m.placeName(p.meta.recId)) === want));
  const own = same.length ? same : id(m.layer.places.filter((p) => normalize(m.str(T.Place, p.meta.recId, F.PlaceName)) === want));
  if (own.length > 1) no(`Мест «${name}» несколько: ${own.map((p) => m.placeName(p)).join(' | ')}. Назовите нужное полностью.`);
  return d.target(T.Place, own.length ? { id: own[0]! } : { create: name })!;
}
const link = (to: Target): EditValue => ({ kind: 'link', to });
function setPlace(m: Model, d: Draft, target: Target, field: number, name: string): void { d.value(target, field, name ? link(placeTarget(m, d, name)) : null); }
function setComment(m: Model, d: Draft, target: Target, table: number, id: number | null, field: number, a: Args): void {
  if (given(a, 'comment') && given(a, 'add_to_comment')) no('Нужно что-то одно: comment или add_to_comment.');
  if (given(a, 'comment')) d.text(target, field, words(a, 'comment'));
  const add = words(a, 'add_to_comment');
  if (add) d.text(target, field, [id === null ? '' : m.str(table, id, field), add].filter(Boolean).join('\n'));
}
function setFields(m: Model, d: Draft, target: Target, table: number, type: number | undefined, fields: unknown): void {
  const known = m.fieldsOf(table, type);
  for (const [label, v] of Object.entries((fields ?? {}) as Args)) {
    const f: FieldInfo = known.find((x) => normalize(x.label) === normalize(label)) ?? no(`Поля «${label}» здесь нет. Есть: ${known.map((x) => x.label).join(', ')}.`);
    const text = v === null ? '' : String(v).trim();
    if (text === '') { d.value(target, f.id, null); continue; }
    switch (f.type) {
      case 'date': d.value(target, f.id, { kind: 'date', date: date({ v: text }, 'v')! }); break;
      case 'place': setPlace(m, d, target, f.id, text); break;
      case 'person': d.value(target, f.id, link(m.guidOf(T.Person, findPerson(m, text))!)); break;
      case 'clan': { const c = m.layer.clans.find((x) => normalize(m.clanName(x.meta.recId)) === normalize(text)); d.value(target, f.id, link(d.target(T.Clan, c ? { id: c.meta.recId } : { create: text })!)); break; }
      case 'bool': d.value(target, f.id, /^(да|true|1)$/i.test(text) ? { kind: 'num', num: 1 } : /^(нет|false|0)$/i.test(text) ? null : no(`${f.label}: нужно «да» или «нет».`)); break;
      case 'coords': { const [num, num2] = coordsOf(text) ?? no(`${f.label}: нужны широта и долгота, например 50.6, 38.4.`); d.value(target, f.id, { kind: 'num', num, num2 }); break; }
      case 'int': case 'real': { const n = numberOf(text); if (!Number.isFinite(n) || (f.type === 'int' && !Number.isInteger(n))) no(`${f.label}: нужно число.`); d.value(target, f.id, { kind: 'num', num: n }); break; }
      default: d.text(target, f.id, text);
    }
  }
}
/** Everything add_person and update_person have in common. */
function setPerson(m: Model, d: Draft, target: Target, id: number | null, a: Args): void {
  for (const [k, f] of [['surname', F.Surname], ['name', F.Name], ['patronymic', F.Patronymic], ['birth_surname', F.BirthSurname], ['occupation', F.Occupation]] as const) if (given(a, k)) d.text(target, f, words(a, k));
  if (given(a, 'residence')) setPlace(m, d, target, F.Residence, words(a, 'residence'));
  setComment(m, d, target, T.Person, id, F.PersonComment, a);
  setFields(m, d, target, T.Person, undefined, a.fields);
  const happening = (now: number | null, type: number, role: number, prefix: string, force: boolean): Target | null => {
    const dk = `${prefix}_date`, pk = `${prefix}_place`;
    if (now === null && !force && !words(a, dk) && !words(a, pk)) return null;
    const e = now === null ? d.create('event', { eventType: type }) : m.guidOf(T.Event, now)!;
    if (now === null) d.edits.push({ op: 'join', event: e, person: target, role });
    if (given(a, dk)) { const v = date(a, dk); d.value(e, F.EventDate, v ? { kind: 'date', date: v } : null); }
    if (given(a, pk)) setPlace(m, d, e, F.EventPlace, words(a, pk));
    return e;
  };
  happening(id === null ? null : m.birthEvent(id), 1, 1, 'birth', false);
  const death = id === null ? null : m.deathEvent(id);
  if (a.dead === false) {
    if (words(a, 'death_date') || words(a, 'death_place') || words(a, 'death_reason')) no('dead: false нельзя указать вместе с данными о смерти.');
    if (death !== null) d.edits.push({ op: 'delete', target: m.guidOf(T.Event, death)! });
    return;
  }
  const e = happening(death, 2, 4, 'death', a.dead === true || words(a, 'death_reason') !== '');
  if (e && given(a, 'death_reason')) d.text(e, F.DeathReason, words(a, 'death_reason'));
}

interface Change { /** Worth telling the user in any case. */ warn?: string; summary: string; edits: Edit[]; done: (m: Model, refs: Record<string, string>) => string }

function addPerson(m: Model, a: Args, d = new Draft(m)): Change {
  if (!words(a, 'surname') && !words(a, 'name')) no('Нужны хотя бы имя или фамилия.');
  const rel = a.relation as string | undefined;
  if ((rel === undefined) !== (a.relative_id === undefined)) no('relative_id и relation указываются вместе.');
  const relSex = rel === undefined ? undefined : ['father', 'husband', 'son', 'brother'].includes(rel) ? 1 as const : 2 as const;
  const asked = a.sex === undefined ? undefined : a.sex === 'male' ? 1 as const : 2 as const;
  if (relSex && asked && relSex !== asked) no('Пол не подходит к родству.');
  const sex = relSex ?? asked;
  const child = rel === 'son' || rel === 'daughter' || rel === 'brother' || rel === 'sister';
  if (given(a, 'other_parent_id') && rel !== 'son' && rel !== 'daughter') no('other_parent_id нужен только для сына или дочери.');
  if ((given(a, 'wedding_date') || given(a, 'wedding_place') || given(a, 'unofficial')) && rel !== 'husband' && rel !== 'wife') no('Свадьба указывается только для мужа или жены.');
  let father: number | null = null, mother: number | null = null, base: number | null = null;
  if (rel !== undefined) {
    base = findPerson(m, a.relative_id);
    const bs = m.persons.get(base)!.sex;
    if (rel === 'father' && m.father(base) !== null) no(`Отец уже есть: ${person(m, m.father(base)!)}.`);
    if (rel === 'mother' && m.mother(base) !== null) no(`Мать уже есть: ${person(m, m.mother(base)!)}.`);
    if (rel === 'brother' || rel === 'sister') { father = m.father(base); mother = m.mother(base); if (father === null && mother === null) no('Сначала добавьте кого-то из родителей: братья и сёстры связаны через них.'); }
    if (rel === 'son' || rel === 'daughter') {
      if (bs !== 1 && bs !== 2) no(`У родителя не указан пол: ${person(m, base)}.`);
      const partners = [...new Set(m.spouses(base).map((s) => s.person))];
      if (!given(a, 'other_parent_id') && partners.length > 1) no(`Супругов несколько, спросите, кто второй родитель, и укажите other_parent_id: ${partners.map((p) => person(m, p)).join('; ')}.`);
      const other = given(a, 'other_parent_id') ? findPerson(m, a.other_parent_id) : (partners[0] ?? null);
      if (other !== null && m.persons.get(other)!.sex === bs) no('Родители должны быть разного пола.');
      [father, mother] = bs === 1 ? [base, other] : [other, base];
    }
  }
  const twin = [...m.persons.keys()].find((p) => normalize(`${m.surname(p)} ${m.givenName(p)} ${m.patronymic(p)}`) === normalize(`${words(a, 'surname')} ${words(a, 'name')} ${words(a, 'patronymic')}`));
  const target = d.create('person', sex ? { sex } : undefined);
  const full: Args = { ...a };
  if (child && father !== null && sex) {
    if (!given(a, 'surname') && m.surname(father)) full.surname = surnameFor(m.surname(father), sex);
    if (!given(a, 'patronymic')) full.patronymic = patronymicFrom(m.givenName(father), sex);
  }
  setPerson(m, d, target, null, full);
  // as the window does: a brother or sister is of the same clan, a child of the father's
  const clanOf = rel === 'son' || rel === 'daughter' ? father : rel === 'father' || rel === 'brother' || rel === 'sister' ? base : null;
  const clan = clanOf === null ? null : m.link(T.Person, clanOf, F.Clan);
  if (clan) d.value(target, F.Clan, link(m.guidOf(T.Clan, clan.recId)!));
  if (rel === 'father' || rel === 'mother') d.edits.push({ op: 'setParent', child: m.guidOf(T.Person, base!)!, which: rel, parent: target });
  if (father !== null) d.edits.push({ op: 'setParent', child: target, which: 'father', parent: m.guidOf(T.Person, father)! });
  if (mother !== null) d.edits.push({ op: 'setParent', child: target, which: 'mother', parent: m.guidOf(T.Person, mother)! });
  if (rel === 'husband' || rel === 'wife') {
    const w = d.create('event', { eventType: a.unofficial ? 31 : 3 });
    const [husband, wife] = a.unofficial ? [28, 29] : [5, 6];
    const [mine, theirs] = rel === 'husband' ? [husband, wife] : [wife, husband];
    d.edits.push({ op: 'join', event: w, person: target, role: mine }, { op: 'join', event: w, person: m.guidOf(T.Person, base!)!, role: theirs });
    const when = date(a, 'wedding_date');
    if (when) d.value(w, F.EventDate, { kind: 'date', date: when });
    if (words(a, 'wedding_place')) setPlace(m, d, w, F.EventPlace, words(a, 'wedding_place'));
  }
  const key = target.slice(1);
  return {
    ...(twin === undefined ? {} : { warn: `человек с таким же именем уже был: ${person(m, twin)}` }),
    summary: `новый человек — ${[words(full, 'surname'), words(full, 'name')].filter(Boolean).join(' ')}`, edits: d.edits,
    done: (now, refs) => `Добавлено.\n${record(now, T.Person, now.meta(refs[key]!)!.recId)}${twin === undefined ? '' : `\nВнимание: человек с таким же именем уже был: ${person(m, twin)}. Если это он, отмените добавление через undo_last.`}`,
  };
}
function descends(m: Model, who: number, from: number): boolean {
  const seen = new Set([from]);
  for (const p of seen) for (const c of m.children(p)) { if (c === who) return true; seen.add(c); }
  return false;
}
function updatePerson(m: Model, a: Args, d = new Draft(m)): Change {
  const id = findPerson(m, a.id);
  const guid = m.guidOf(T.Person, id)!;
  if (given(a, 'sex')) d.edits.push({ op: 'cols', target: guid, cols: { sex: a.sex === 'male' ? 1 : 2 } });
  setPerson(m, d, guid, id, a);
  for (const which of ['father', 'mother'] as const) {
    const k = `${which}_id`;
    if (!given(a, k)) continue;
    const parent = words(a, k) ? findPerson(m, a[k]) : null;
    if (parent !== null && descends(m, parent, id)) no(`${person(m, parent)} — потомок этого человека, родителем он быть не может.`);
    d.edits.push({ op: 'setParent', child: guid, which, parent: parent === null ? null : m.guidOf(T.Person, parent)! });
  }
  return { summary: `правка человека — ${m.fullName(id)}`, edits: d.edits, done: (now) => `Изменено.\n${record(now, T.Person, now.meta(guid)!.recId)}` };
}

interface Seat { person: number; role: number }
function seats(m: Model, type: number, list: unknown, taken: readonly number[]): Seat[] {
  const roles = m.rolesOf(type);
  const busy = [...taken];
  return ((list ?? []) as Args[]).map((x) => {
    const p = findPerson(m, x.person_id);
    const sex = m.persons.get(p)!.sex;
    const free = roles.filter((r) => !(r.maxCount === 1 && busy.includes(r.ref.recId)));
    const fits = (r: number): boolean => { const k = m.roleKind(r); return !(k === 'husband' && sex === 2) && !(k === 'wife' && sex === 1); };
    const want = normalize(words(x, 'role'));
    const named = (r: number): boolean => normalize(m.roleName(r, 1)) === want || normalize(m.roleName(r, 2)) === want;
    const hit = want ? free.find((r) => named(r.ref.recId) && fits(r.ref.recId)) : free.find((r) => fits(r.ref.recId));
    if (!hit) return no(`${m.fullName(p)}: ${want ? `роль «${words(x, 'role')}» не подходит или занята` : 'свободной роли нет'}. Роли события: ${roles.map((r) => m.roleName(r.ref.recId, sex)).join(', ')}.`);
    busy.push(hit.ref.recId);
    return { person: p, role: hit.ref.recId };
  });
}
function setEvent(m: Model, d: Draft, target: Target, id: number | null, type: number, a: Args): void {
  if (given(a, 'date')) { const v = date(a, 'date'); d.value(target, F.EventDate, v ? { kind: 'date', date: v } : null); }
  if (given(a, 'place')) setPlace(m, d, target, F.EventPlace, words(a, 'place'));
  setComment(m, d, target, T.Event, id, F.EventComment, a);
  setFields(m, d, target, T.Event, type, a.fields);
}
function addEvent(m: Model, a: Args, d = new Draft(m)): Change {
  const type = eventTypeId(m, a.type);
  if (type === 1 || type === 2) no('Рождение и смерть записываются через add_person и update_person.');
  const list = seats(m, type, a.participants, []);
  if (list.length === 0) no('Нужен хотя бы один участник.');
  const target = d.create('event', { eventType: type });
  for (const s of list) d.edits.push({ op: 'join', event: target, person: m.guidOf(T.Person, s.person)!, role: s.role });
  setEvent(m, d, target, null, type, a);
  const key = target.slice(1);
  return { summary: `новое событие — ${m.eventTypeName(type)}`, edits: d.edits, done: (now, refs) => `Добавлено.\n${record(now, T.Event, now.meta(refs[key]!)!.recId)}` };
}
function updateEvent(m: Model, a: Args, d = new Draft(m)): Change {
  const r = find(m, a.id);
  if (r.table !== T.Event) no('Это не событие.');
  const type = m.events.get(r.id)!.type;
  const now = m.participants(r.id);
  const out = new Set(((a.remove_participants ?? []) as string[]).map((x) => findPerson(m, x)));
  for (const p of out) {
    if (!now.some((x) => x.personId === p)) no(`${m.fullName(p)} в этом событии не участвует.`);
    d.edits.push({ op: 'leave', event: r.guid, person: m.guidOf(T.Person, p)! });
  }
  const stay = now.filter((x) => !out.has(x.personId));
  const add = seats(m, type, a.add_participants, stay.map((x) => x.roleId));
  if (stay.length + add.length === 0) no('В событии не останется участников. Если оно не нужно, удалите его через delete_record.');
  for (const s of add) d.edits.push({ op: 'join', event: r.guid, person: m.guidOf(T.Person, s.person)!, role: s.role });
  setEvent(m, d, r.guid, r.id, type, a);
  return { summary: `правка события — ${m.eventTypeName(type)}`, edits: d.edits, done: (after) => `Изменено.\n${record(after, T.Event, after.meta(r.guid)!.recId)}` };
}
function addSource(m: Model, a: Args, d = new Draft(m)): Change {
  const to = find(m, a.to_id);
  if (to.table !== T.Person && to.table !== T.Event) no('Источник можно указать у человека или события.');
  const name = words(a, 'source');
  const old = m.layer.sources.find((s) => s.meta.guid === name.toLowerCase() || normalize(m.sourceTitle(s.meta.recId)) === normalize(name));
  if (!old && /^[0-9a-f]{32}$/i.test(name)) no('Источника с таким id нет.');
  const from = d.target(T.Source, old ? { id: old.meta.recId } : { create: name })!;
  d.edits.push({ op: 'link', ref: 'link', kind: 'source', from, to: to.guid });
  if (words(a, 'position')) d.text('$link', F.CitePosition, words(a, 'position'));
  if (words(a, 'quote')) d.text('$link', F.CiteQuote, words(a, 'quote'));
  return { summary: `источник — ${m.title(to.table, to.id)}`, edits: d.edits, done: (now) => `Источник указан${old ? '' : ', он новый'}.\n${record(now, to.table, now.meta(to.guid)!.recId)}` };
}
function deleteRecord(m: Model, a: Args): Change {
  const r = find(m, a.id);
  if (![T.Person, T.Event, T.Source, T.Task].includes(r.table as 13)) no(`${KINDS[r.table]} можно удалить только в самом Родослове.`);
  const title = line(m, r.table, r.id);
  return {
    summary: `удаление — ${m.title(r.table, r.id)}`, edits: [{ op: 'delete', target: r.guid }],
    done: (now) => { const gone = m.events.size - now.events.size - (r.table === T.Event ? 1 : 0); return `Удалено: ${KINDS[r.table]!.toLowerCase()} ${title}.${gone > 0 ? ` Вместе с ним удалено событий: ${gone}.` : ''} Вернуть можно через undo_last.`; },
  };
}
const CHANGES: Readonly<Record<string, (m: Model, a: Args, d?: Draft) => Change>> = { add_person: addPerson, update_person: updatePerson, add_event: addEvent, update_event: updateEvent, add_source: addSource, delete_record: deleteRecord };

// ── many at once ──
const MANY = 1000;
interface Item { tool: string; args: Args }
interface Part { edits: Edit[]; change: Change }
/** An edit that leaves everything as it is. */
function idle(m: Model, e: Edit): boolean {
  if (e.op === 'setParent') { const o = m.meta(e.child); const now = o ? (e.which === 'father' ? m.father(o.recId) : m.mother(o.recId)) : null; return o !== undefined && (now === null ? null : m.guidOf(T.Person, now)) === e.parent; }
  if (e.op === 'cols') { const o = m.meta(e.target); return o?.recTable === T.Person && Object.keys(e.cols).join() === 'sex' && m.persons.get(o.recId)!.sex === e.cols.sex; }
  if (e.op !== 'set') return false;
  const o = m.meta(e.target);
  if (!o) return false;
  const now = m.value(o.recTable, o.recId, e.field);
  const v = e.value;
  if (!now || v === null) return !now && v === null;
  if (v.kind === 'str') return now.kind === 'str' && m.str(o.recTable, o.recId, e.field) === v.text;
  if (v.kind === 'num') return now.kind === 'num' && now.num === v.num && (now.num2 ?? null) === (v.num2 ?? null);
  if (v.kind === 'link') return now.kind === 'link' && m.guidOf(now.link.recTable, now.link.recId) === v.to;
  const was = m.date(o.recTable, o.recId, e.field);
  const flat = (d: GDate): string => [d.type, d.calendar, d.calendar2, d.first.d, d.first.m, d.first.y, d.second.d, d.second.m, d.second.y].join();
  return was !== null && flat(was) === flat(v.date);
}
const filled = (m: Model, e: Edit): boolean => {
  const o = e.op === 'set' || e.op === 'cols' ? m.meta(e.target) : undefined;
  if (!o) return false;
  return e.op === 'set' ? m.value(o.recTable, o.recId, e.field) !== undefined : Boolean(m.persons.get(o.recId)?.sex);
};
/** One draft for all, so that a place new to several records is created once. */
function assemble(m: Model, items: readonly Item[], onlyEmpty: boolean, same = false): Part[] {
  const d = new Draft(m);
  const wrong: string[] = [];
  const parts = items.flatMap(({ tool, args }, i): Part[] => {
    const from = d.edits.length;
    try {
      const change = CHANGES[tool]!(m, args, d);
      return [{ change, edits: d.edits.slice(from).filter((e) => !idle(m, e) && !(onlyEmpty && filled(m, e))) }];
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
      wrong.push(`${same ? '' : `№ ${i + 1}, ${tool}: `}${e.message}`);
      return [];
    }
  });
  // the same mistake in a value common to all is said once
  const said = [...new Set(wrong)];
  if (said.length) no(`Ничего не сделано, сначала исправьте:\n${said.slice(0, 20).join('\n')}${said.length > 20 ? `\n… и ещё: ${said.length - 20}` : ''}`);
  return parts;
}
/** Every item is made from the tree as it is now, so two about one record would overwrite each other. */
function clashes(m: Model, items: readonly Item[]): void {
  const seen = new Map<string, number>();
  items.forEach(({ tool, args }, i) => {
    const guid = (x: unknown): string => String(x).trim().replace(/^\[|\]$/g, '').toLowerCase();
    const parent = tool === 'add_person' && (args.relation === 'father' || args.relation === 'mother');
    const key = tool.startsWith('update_') ? guid(args.id) : parent ? `${guid(args.relative_id)} ${String(args.relation)}` : null;
    if (key === null) return;
    const other = seen.get(key) ?? (parent ? seen.get(key.split(' ')[0]!) : seen.get(`${key} father`) ?? seen.get(`${key} mother`));
    if (other !== undefined) no(`Правки № ${other + 1} и № ${i + 1} об одной записи. Объедините их в одну или сделайте вторую отдельно. Ничего не сделано.`);
    seen.set(key, i);
  });
  const parents = new Map<number, Map<string, number | null>>();
  for (const { tool, args } of items) if (tool === 'update_person') for (const k of ['father_id', 'mother_id']) if (given(args, k)) { const c = findPerson(m, args.id); parents.set(c, (parents.get(c) ?? new Map()).set(k, words(args, k) ? findPerson(m, args[k]) : null)); }
  const up = (p: number): number[] => (['father_id', 'mother_id'] as const).flatMap((k) => { const s = parents.get(p); const x = s?.has(k) ? s.get(k)! : k === 'father_id' ? m.father(p) : m.mother(p); return x === null ? [] : [x]; });
  for (const start of parents.keys()) {
    const known = new Set(up(start));
    for (const p of known) { if (p === start) no(`${person(m, start)} после этих правок окажется собственным предком. Ничего не сделано.`); for (const x of up(p)) known.add(x); }
  }
}
const names = (rows: readonly string[], max = 40): string => `${rows.slice(0, max).map((r) => `\n- ${r}`).join('')}${rows.length > max ? `\n… и ещё: ${rows.length - max}` : ''}`;

async function changeMany(h: AssistantHost, tool: string, a: Args): Promise<string> {
  const m = h.model();
  let items: Item[];
  /** For the assistant: who was left out and why. */
  const left: string[] = [];
  const onlyEmpty = a.only_empty === true;
  if (tool === 'update_people') {
    const set = a.set as Args;
    if (Object.keys(set).filter((k) => k !== 'old_style').length === 0) no('Не указано, что менять: set пустой.');
    if ((a.where === undefined) === (a.ids === undefined)) no('Нужно что-то одно: where или ids.');
    const except = new Set(((a.except_ids ?? []) as string[]).map((x) => findPerson(m, x)));
    let people: number[];
    if (a.ids !== undefined) people = [...new Set((a.ids as string[]).map((x) => findPerson(m, x)))];
    else {
      const w = a.where as Args;
      if (Object.keys(w).length === 0) no('Условия не указаны. Чтобы изменить всех, назовите условие явно, например living.');
      people = peopleWhere(m, w, true);
      const { born_from: _a, born_to: _b, died_from: _c, died_to: _d, ...rest } = w;
      if (Object.keys(rest).length < Object.keys(w).length) {
        const sure = new Set(people);
        const vague = peopleWhere(m, w).filter((p) => !sure.has(p) && !except.has(p));
        if (vague.length) left.push(`Дата неточная, по ней не решить, подходит ли человек (${vague.length}):${names(vague.map((p) => person(m, p)))}`);
        const has = (e: number | null): boolean => { const d = e === null ? null : m.eventDate(e); const y = d && yearsOf(d); return Boolean(y && (y.min !== null || y.max !== null)); };
        const asks = (k: string): boolean => given(w, `${k}_from`) || given(w, `${k}_to`);
        const none = peopleWhere(m, rest).filter((p) => !except.has(p) && ((asks('born') && !has(m.birthEvent(p))) || (asks('died') && !has(m.deathEvent(p)))));
        if (none.length) left.push(`Нужная дата не записана (${none.length}):${names(none.map((p) => person(m, p)))}`);
      }
    }
    items = people.filter((p) => !except.has(p)).map((p) => ({ tool: 'update_person', args: { ...set, id: m.guidOf(T.Person, p)! } }));
    if (items.length === 0) no(['Подходящих людей нет, ничего не сделано.', ...left].join('\n'));
  } else {
    items = (a.changes as Item[]).map((x) => ({ tool: x.tool, args: x.args }));
    if (items.length === 0) no('Не указано, что менять: changes пустой.');
    const bad = items.flatMap((x, i) => { const why = misfit(TOOLS.find((t) => t.name === x.tool)!.schema, x.args); return why ? [`№ ${i + 1}, ${x.tool}: ${why}`] : []; });
    if (bad.length) no(`Ничего не сделано, сначала исправьте:${names(bad, 20)}`);
    clashes(m, items);
  }
  if (items.length > MANY) no(`Слишком много за один раз: ${items.length}, можно до ${MANY}. Разделите, например, по годам.`);

  let parts = assemble(m, items, onlyEmpty, tool === 'update_people');
  const about = (i: number): string => { const { tool: t, args } = items[i]!; return t.startsWith('update_') ? titleOf(m, find(m, args.id).guid) : parts[i]!.change.summary.replace(/^./, (c) => c.toUpperCase()); };
  let rows = parts.flatMap((p, i) => (p.edits.length ? [i] : []));
  if (rows.length < parts.length) left.unshift(`${onlyEmpty ? 'Уже заполнено' : 'Уже так и стоит'}, менять нечего: ${parts.length - rows.length}.`);
  if (rows.length === 0) no(['Ничего не сделано.', ...left].join('\n'));
  const joined = (): Edit[] => rows.flatMap((i) => parts[i]!.edits);
  const notes: string[] = [];
  if ((h.touched?.(joined()) ?? []).length > 0) {
    const his = rows.filter((i) => (h.touched!(assemble(m, [items[i]!], onlyEmpty)[0]!.edits)).length > 0);
    if (his.length) {
      const what = his.map(about);
      notes.push(`Не тронуто, потому что это поставил человек (${his.length}): ${what.slice(0, 5).join('; ')}${his.length > 5 ? ` и ещё ${his.length - 5}` : ''}`);
      left.push(`Поставил человек, пачкой такое не меняется (${his.length}):${names(what)}\nЕсли пользователь хочет это рассмотреть, предложите правку по одной записи через ${tool === 'update_people' ? 'update_person' : 'отдельный вызов'} с доводами в reasons.`);
      const skip = new Set(his);
      items = items.filter((_, i) => !skip.has(i));
      parts = items.length ? assemble(m, items, onlyEmpty) : [];
      rows = parts.flatMap((p, i) => (p.edits.length ? [i] : []));
      if (rows.length === 0) no(['Ничего не сделано.', ...left].join('\n'));
    }
    if (h.touched!(joined()).length > 0) no('Вместе эти правки меняют то, что поставил человек. Ничего не сделано, внесите их по одной.');
  }

  const all = joined();
  const shown = rows.map((i): ManyRow => {
    const title = about(i);
    const lines = preview(m, parts[i]!.edits, all).split('\n').filter((l) => l !== title && !(l.startsWith('  • ') && l.endsWith(`: ${title}`)));
    return { id: i, title, lines };
  });
  for (const i of rows) if (parts[i]!.change.warn) notes.push(`${about(i)}: ${parts[i]!.change.warn!.replaceAll(/ \[[0-9a-f]{32}\]/g, '')}`);
  const yes = new Set(await h.confirmMany({ title: `Помощник просит внести правок: ${rows.length}`, notes, rows: shown }));
  if (h.model() !== m) no('Пока вы отвечали, древо изменилось. Ничего не сделано, повторите.');
  const off = rows.filter((i) => !yes.has(i)).map(about);
  items = rows.filter((i) => yes.has(i)).map((i) => items[i]!);
  if (items.length === 0) no('Пользователь снял все галочки. Ничего не сделано.');
  parts = assemble(m, items, onlyEmpty);
  const refs = await h.apply(`${MARK}${tool === 'update_people' ? 'одинаковая правка, людей' : 'правок сразу'}: ${items.length}`, parts.flatMap((p) => p.edits));
  const now = h.model();
  const made = parts.flatMap((p, i) => { const c = items[i]!.tool.startsWith('add_') && p.edits.find((e) => e.op === 'create' && (e.table === 'person' || e.table === 'event')); const x = c && c.op === 'create' ? now.meta(refs[c.ref]!) : undefined; return x ? [line(now, x.recTable, x.recId)] : []; });
  return [`Внесено правок: ${items.length}. Отменить все разом можно через undo_last.`, ...(made.length ? [`Новые записи:${names(made, 200)}`] : []),
    ...(off.length ? [`Пользователь снял галочки, это не менялось и повторять не надо (${off.length}):${names(off)}`] : []), ...left, 'Правки ещё не сохранены в файл.'].join('\n');
}

function answer(m: Model, h: AssistantHost, tool: string, a: Args): string {
  switch (tool) {
    case 'tree_info': {
      const f = h.file();
      const main = m.layer.persons.find((p) => p.meta.favorite)?.meta.recId;
      const L = m.layer;
      return [`Файл: ${f.name}, ${f.dirty ? 'есть несохранённые правки' : 'всё сохранено'}`, `Людей ${m.persons.size}, событий ${m.events.size}, мест ${L.places.length}, источников ${L.sources.length}, документов ${L.documents.length}, родов ${L.clans.length}, задач ${L.tasks.length}`,
        ...(main === undefined ? [] : [`Отмечен звёздочкой: ${person(m, main)}`]), h.canEdit() ? 'Правки разрешены, каждую пользователь подтверждает в окне Родослова.' : 'Доступ только для чтения.'].join('\n');
    }
    case 'search_tree': return page(searchOf(m)(String(a.query), 1000), a, (x) => `${KINDS[x.table]}: ${x.title}${x.subtitle && x.table !== T.Place ? ` (${x.subtitle})` : ''} ${ref(m, x.table, x.id)}`, 'Ничего не найдено.');
    case 'get_record': { const r = find(m, a.id); return record(m, r.table, r.id) + signatures(m, r.guid, r.table, r.id, h.authors?.() ?? {}); }
    case 'list_people': return listPeople(m, a);
    case 'list_events': return listEvents(m, a);
    case 'list_relatives': return relatives(m, a);
    case 'kinship': {
      const x = findPerson(m, a.from_id), y = findPerson(m, a.to_id);
      if (x === y) return 'Это один и тот же человек.';
      const k = relationship(m, x, y);
      return k ? `${m.fullName(y)} для ${m.fullName(x)}: ${k.term}.\n${k.description}\nЦепочка: ${k.path.map((p) => m.fullName(p)).join(' → ')}` : 'Родство по древу не прослеживается.';
    }
    case 'find_problems': return page(runChecks(m), a, (c) => `${c.severity === 'error' ? 'Ошибка' : 'Проверить'}: ${c.text} ${c.persons.map((p) => ref(m, T.Person, p)).join(' ')}`, 'Замечаний нет.');
    case 'anniversaries': return page(anniversaries(m, { days: Math.min(366, Math.max(0, (a.days as number | undefined) ?? 30)) }), { limit: 200 },
      (x) => `${String(x.date.d).padStart(2, '0')}.${String(x.date.m).padStart(2, '0')}.${x.date.y}, ${{ birth: 'рождение', wedding: 'свадьба', death: 'смерть' }[x.kind]}${x.years === null ? '' : `, лет: ${x.years}`}${x.title ? `, ${x.title}` : ''}: ${x.persons.map((p) => person(m, p)).join(' и ')}`, 'В эти дни памятных дат нет.');
    case 'show_in_app': { const r = find(m, a.id); h.show(r.table, r.guid); return `Открыто в Родослове: ${line(m, r.table, r.id)}`; }
    default: return no(`Нет такого инструмента: ${tool}`);
  }
}

/** Runs one tool. Refusals throw an Error whose text can be shown as it is. */
export async function callTool(h: AssistantHost, name: string, args: unknown): Promise<string> {
  const tool = TOOLS.find((t) => t.name === name) ?? no(`Нет такого инструмента: ${name}`);
  const bad = misfit(tool.schema, args);
  if (bad) no(bad);
  const a = args as Args;
  const cut = (s: string): string => (s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT)}\n… (обрезано)` : s);
  if (tool.kind === 'read') return cut(answer(h.model(), h, name, a));
  if (!h.canEdit()) no('Правки помощнику не разрешены. Их включает пользователь в Родослове: Настройки → Помощник.');
  if (h.busy()) no('В Родослове открыто окно с недописанным текстом. Попросите пользователя сохранить или закрыть его и повторите.');
  if (name === 'save_file') { if (!h.file().dirty) return 'Сохранять нечего: правок нет.'; await h.confirm('Помощник просит сохранить файл. Сохранить?', `${h.file().name}: в файл попадут все несохранённые правки, и ваши тоже.`); await h.save(); return 'Файл сохранён.'; }
  if (name === 'undo_last') {
    const last = h.file().undo;
    if (!last?.startsWith(MARK)) return no(last ? `Последняя правка сделана не помощником («${last}»). Её можно отменить в самом Родослове.` : 'Отменять нечего.');
    if (h.agreedLast?.()) no(`Эту правку пользователь принял как своё решение («${last.slice(MARK.length)}»), помощник её не отменяет. Её можно отменить в самом Родослове.`);
    await h.confirm('Помощник просит отменить свою правку. Отменить?', last.slice(MARK.length));
    await h.undo();
    return `Отменено: ${last.slice(MARK.length)}.`;
  }
  if (name === 'update_people' || name === 'change_many') return cut(await changeMany(h, name, a));
  const m = h.model();
  const change = CHANGES[name]!(m, a);
  if (change.edits.length === 0) no('Не указано, что менять.');
  const over = h.touched?.(change.edits) ?? [];
  if (over.length > 0) {
    const reasons = typeof a.reasons === 'string' ? a.reasons.trim() : '';
    const list = decisions(m, over);
    if (reasons === '') no(`Это поставил человек, и сам помощник такое не меняет. Ничего не сделано.\n${list}\nСкажите пользователю, что стоит сейчас, что вы предлагаете и почему. Если он готов это рассмотреть, повторите вызов и изложите доводы в reasons: Родослов покажет их и спросит.`);
    // the user signs these words, so all of them are shown, and marked so that they cannot pass for the program's own
    const lines = reasons.split(/[\r\n\u2028\u2029]+/).map((l) => l.trim()).filter(Boolean);
    if (reasons.length > 1500 || lines.length > 20) no('Доводы слишком длинные: в окно помещается до 1500 знаков и 20 строк. Ничего не сделано, повторите короче.');
    const ask = h.confirmOver ?? h.confirm;
    await ask('Помощник предлагает изменить то, что поставил человек', `Стоит сейчас и что предлагается:\n${list}\n\nДоводы помощника:\n${lines.map((l) => `› ${l}`).join('\n')}\n\nВся правка:\n${preview(m, change.edits)}`);
    const made = await h.apply(MARK + change.summary, change.edits, { reasons: lines.join('\n') });
    return cut(`${change.done(h.model(), made)}\nПользователь согласился, решение записано за ним. Правка ещё не сохранена в файл.`);
  }
  await h.confirm(name === 'delete_record' ? 'Помощник просит удалить запись. Удалить?' : 'Помощник просит изменить древо. Внести правку?', preview(m, change.edits));
  const refs = await h.apply(MARK + change.summary, change.edits);
  return cut(`${change.done(h.model(), refs)}\nПравка ещё не сохранена в файл.`);
}
