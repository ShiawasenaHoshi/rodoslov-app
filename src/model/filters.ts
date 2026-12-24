import { toDays, yearsOf } from './dates-util.ts';
import { BUILTIN_FIELDS, F, T } from './fields.ts';
import type { Model } from './model.ts';
import { normalize } from './search.ts';

/** Plain data, safe to keep in JSON. Objects are referred to by guid (row ids can be reused). */
export interface FilterCondition { field: string; op: FilterOp; value?: string | number }
export interface PersonFilter { name: string; /** true: every condition, false: at least one. */ all: boolean; conditions: FilterCondition[] }

export type FilterOp =
  | 'is' | 'isNot' | 'yes' | 'no' | 'contains' | 'notContains' | 'startsWith' | 'notStartsWith' | 'equals' | 'notEquals'
  | 'empty' | 'notEmpty' | 'eq' | 'ne' | 'lt' | 'gt' | 'le' | 'ge' | 'in' | 'notIn' | 'before' | 'after' | 'on';
export const OP_LABELS: Readonly<Record<FilterOp, string>> = {
  is: 'Равно', isNot: 'Не равно', yes: 'Да', no: 'Нет', contains: 'Содержит', notContains: 'Не содержит', startsWith: 'Начинается с', notStartsWith: 'Не начинается с',
  equals: 'Равно', notEquals: 'Не равно', empty: 'Не заполнено', notEmpty: 'Заполнено', eq: 'Равно', ne: 'Не равно', lt: 'Меньше', gt: 'Больше', le: 'Не больше', ge: 'Не меньше',
  in: 'Находится в', notIn: 'Не находится в', before: 'До', after: 'После', on: 'В этот день',
};

/** What the value editor should be; `person`, `place` and `clan` take a guid, `date` takes YYYY-MM-DD. */
export type FilterValueKind = 'none' | 'sex' | 'text' | 'number' | 'date' | 'person' | 'place' | 'clan';
export interface FilterField { id: string; label: string; ops: readonly FilterOp[]; value: FilterValueKind; group: string }

const TEXT: readonly FilterOp[] = ['contains', 'notContains', 'startsWith', 'notStartsWith', 'equals', 'notEquals', 'empty', 'notEmpty'];
const NUMBER: readonly FilterOp[] = ['eq', 'ne', 'lt', 'gt', 'le', 'ge', 'empty', 'notEmpty'];
const LEVEL: readonly FilterOp[] = ['eq', 'ne', 'le', 'ge'];
const FLAG: readonly FilterOp[] = ['yes', 'no'];
const PLACE: readonly FilterOp[] = ['in', 'notIn', 'empty', 'notEmpty'];
const DATE: readonly FilterOp[] = ['on', 'before', 'after'];
const LINK: readonly FilterOp[] = ['is', 'isNot', 'empty', 'notEmpty'];
const MAIN = 'Основное', LIFE = 'Рождение и смерть', LINKS = 'Связи', KIN = 'Родство', FIELDS = 'Поля', SERVICE = 'Служебное';

const isText = (type: string): boolean => type === 'text' || type === 'comment' || type === 'url' || type === 'email';
const field = (id: string, label: string, ops: readonly FilterOp[], value: FilterValueKind, group: string): FilterField => ({ id, label, ops, value, group });

/** Built-in fields; `filterFields(m)` adds the file's own ones. Text fields are `text:<field id>`. */
export const FILTER_FIELDS: readonly FilterField[] = [
  field('sex', 'Пол', ['is', 'isNot'], 'sex', MAIN),
  field('alive', 'Ныне живущий', FLAG, 'none', MAIN),
  field('surname', 'Фамилия', TEXT, 'text', MAIN),
  field('name', 'Имя', TEXT, 'text', MAIN),
  field('clan', 'Род', LINK, 'clan', MAIN),
  field('favourite', 'Фаворит', FLAG, 'none', MAIN),
  field('birthYear', 'Год рождения', NUMBER, 'number', LIFE),
  field('deathYear', 'Год смерти', NUMBER, 'number', LIFE),
  field('birthPlace', 'Место рождения', PLACE, 'place', LIFE),
  field('deathPlace', 'Место смерти', PLACE, 'place', LIFE),
  field('residence', 'Место жительства', PLACE, 'place', LIFE),
  field('hasPhoto', 'Есть фото', FLAG, 'none', LINKS),
  field('hasDocuments', 'Есть документы', FLAG, 'none', LINKS),
  field('hasSources', 'Есть источники', FLAG, 'none', LINKS),
  field('hasParents', 'Есть родители', FLAG, 'none', KIN),
  field('hasChildren', 'Есть дети', FLAG, 'none', KIN),
  field('hasSpouse', 'Есть супруг', FLAG, 'none', KIN),
  field('ancestorOf', 'Предок персоны', ['is', 'isNot'], 'person', KIN),
  field('descendantOf', 'Потомок персоны', ['is', 'isNot'], 'person', KIN),
  field('bloodOf', 'Кровный родственник персоны', ['is', 'isNot'], 'person', KIN),
  ...BUILTIN_FIELDS.filter((f) => f.table === T.Person && isText(f.type) && f.id !== F.Surname && f.id !== F.Name).map((f) => field(`text:${f.id}`, f.label, TEXT, 'text', FIELDS)),
  field('ai', 'Есть значения от ИИ без подтверждения', FLAG, 'none', SERVICE),
  field('conf', 'Уровень конфиденциальности', LEVEL, 'number', SERVICE),
  field('trust', 'Уровень достоверности', LEVEL, 'number', SERVICE),
  field('created', 'Создано', DATE, 'date', SERVICE),
  field('edited', 'Изменено', DATE, 'date', SERVICE),
];

/** Fields for this file: the built-in ones and the user's own text fields of a person. */
export function filterFields(m: Model): FilterField[] {
  return [...FILTER_FIELDS, ...m.fieldsOf(T.Person).filter((f) => f.user && isText(f.type)).map((f) => field(`text:${f.id}`, f.label, TEXT, 'text', FIELDS))];
}

const flag = (name: string, id: string, op: 'yes' | 'no'): PersonFilter => ({ name, all: true, conditions: [{ field: id, op }] });
export const BUILTIN_FILTERS: readonly PersonFilter[] = [
  flag('Живые', 'alive', 'yes'),
  flag('Умершие', 'alive', 'no'),
  flag('Без фото', 'hasPhoto', 'no'),
  { name: 'Без даты рождения', all: true, conditions: [{ field: 'birthYear', op: 'empty' }] },
  flag('Без источников', 'hasSources', 'no'),
  flag('Без родителей', 'hasParents', 'no'),
  flag('Фавориты', 'favourite', 'yes'),
  flag('Поставлено ИИ, не подтверждено', 'ai', 'yes'),
  { name: 'Мужчины', all: true, conditions: [{ field: 'sex', op: 'is', value: 1 }] },
  { name: 'Женщины', all: true, conditions: [{ field: 'sex', op: 'is', value: 2 }] },
];

/** Everyone reachable from `start` (without it unless a loop leads back); ends on cyclic data. */
function closure(start: Iterable<number>, next: (p: number) => Iterable<number>): Set<number> {
  const seen = new Set<number>();
  const queue = [...start];
  for (let i = 0; i < queue.length; i++) for (const q of next(queue[i]!)) if (!seen.has(q)) { seen.add(q); queue.push(q); }
  return seen;
}
const without = (s: Set<number>, p: number): Set<number> => { s.delete(p); return s; };
export const ancestorsSet = (m: Model, p: number): Set<number> => without(closure([p], (x) => m.parents(x)), p);
export const descendantsSet = (m: Model, p: number): Set<number> => without(closure([p], (x) => m.children(x)), p);
/** People who share an ancestor with p, and p's ancestors and descendants. */
export function bloodRelatives(m: Model, p: number): Set<number> {
  const up = ancestorsSet(m, p).add(p);
  return without(new Set([...up, ...closure(up, (x) => m.children(x))]), p);
}

/** The place, everything inside it, and the same for its other historical names. */
export function placeWithParts(m: Model, place: number): Set<number> {
  const inside = new Map<number, number[]>();
  const groups = new Map<number, number[]>();
  const groupOf = new Map<number, number>();
  const push = (map: Map<number, number[]>, k: number, v: number): void => { const a = map.get(k); if (a) a.push(v); else map.set(k, [v]); };
  for (const p of m.layer.places) {
    if (p.parentId !== null) push(inside, p.parentId, p.meta.recId);
    if (p.groupId !== null) { push(groups, p.groupId, p.meta.recId); groupOf.set(p.meta.recId, p.groupId); }
  }
  const same = (x: number): number[] => { const g = groupOf.get(x); return g === undefined ? [] : groups.get(g)!; };
  return closure([place], (x) => [...(inside.get(x) ?? []), ...same(x)]).add(place);
}

type Test = (p: number) => boolean;
/** An object given by guid (as saved) or by row id (within one snapshot). */
const resolve = (m: Model, table: number, value: string | number | undefined): number | null => {
  if (typeof value === 'number') return value;
  const meta = value === undefined ? undefined : m.meta(value);
  return meta?.recTable === table ? meta.recId : null;
};

const NEVER: Test = () => false;
const flagTest = (op: FilterOp, has: Test): Test => (op === 'yes' ? has : op === 'no' ? (p) => !has(p) : NEVER);

function textTest(op: FilterOp, value: string | number | undefined, get: (p: number) => string): Test {
  const v = normalize(String(value ?? ''));
  const text = (p: number): string => normalize(get(p));
  switch (op) {
    case 'contains': return (p) => text(p).includes(v);
    case 'notContains': return (p) => !text(p).includes(v);
    case 'startsWith': return (p) => text(p).startsWith(v);
    case 'notStartsWith': return (p) => !text(p).startsWith(v);
    case 'equals': return (p) => text(p) === v;
    case 'notEquals': return (p) => text(p) !== v;
    // by the raw value: «?» is an entered value even though it normalises to nothing
    case 'empty': return (p) => get(p).trim() === '';
    case 'notEmpty': return (p) => get(p).trim() !== '';
    default: return NEVER;
  }
}

/** Comparisons hold only when the whole range satisfies them: «около», «до» and «между» stay honest. */
function rangeTest(op: FilterOp, value: string | number | undefined, get: (p: number) => { min: number | null; max: number | null }): Test {
  const v = Number(value);
  switch (op) {
    case 'empty': return (p) => { const r = get(p); return r.min === null && r.max === null; };
    case 'notEmpty': return (p) => { const r = get(p); return r.min !== null || r.max !== null; };
    default:
  }
  if (value === undefined || value === '' || Number.isNaN(v)) return NEVER;
  const eq = (r: { min: number | null; max: number | null }): boolean => r.min !== null && r.max !== null && r.min <= v && v <= r.max;
  switch (op) {
    case 'eq': return (p) => eq(get(p));
    case 'ne': return (p) => !eq(get(p));
    case 'lt': return (p) => { const r = get(p); return r.max !== null && r.max < v; };
    case 'le': return (p) => { const r = get(p); return r.max !== null && r.max <= v; };
    case 'gt': return (p) => { const r = get(p); return r.min !== null && r.min > v; };
    case 'ge': return (p) => { const r = get(p); return r.min !== null && r.min >= v; };
    default: return NEVER;
  }
}

const NOWHERE = { min: null, max: null };

function compile(m: Model, c: FilterCondition): Test {
  const yearOf = (event: (p: number) => number | null) => (p: number) => { const e = event(p); const d = e === null ? null : m.eventDate(e); return d && (toDays(d).min !== null || toDays(d).max !== null) ? yearsOf(d) : NOWHERE; };
  const placeTest = (get: (p: number) => number | null): Test => {
    if (c.op === 'empty') return (p) => get(p) === null;
    if (c.op === 'notEmpty') return (p) => get(p) !== null;
    const place = resolve(m, T.Place, c.value);
    if (place === null) return NEVER;
    const set = placeWithParts(m, place);
    const inside: Test = (p) => { const x = get(p); return x !== null && set.has(x); };
    return c.op === 'in' ? inside : c.op === 'notIn' ? (p) => !inside(p) : NEVER;
  };
  const eventPlace = (event: (p: number) => number | null) => placeTest((p) => { const e = event(p); return e === null ? null : m.eventPlace(e); });
  const kinTest = (set: (m: Model, p: number) => Set<number>): Test => {
    const p = resolve(m, T.Person, c.value);
    if (p === null) return NEVER;
    const s = set(m, p);
    return c.op === 'is' ? (x) => s.has(x) : c.op === 'isNot' ? (x) => !s.has(x) : NEVER;
  };
  const dateTest = (get: (p: number) => string | null): Test => {
    const v = String(c.value ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return NEVER;
    // stored as «YYYY-MM-DD HH:MM:SS» in UTC, so ISO days compare as text
    return (p) => { const d = get(p)?.slice(0, 10); return !!d && (c.op === 'on' ? d === v : c.op === 'before' ? d < v : c.op === 'after' ? d > v : false); };
  };
  const meta = (p: number) => m.persons.get(p)!.meta;
  if (c.field.startsWith('text:')) { const id = Number(c.field.slice(5)); return textTest(c.op, c.value, (p) => m.str(T.Person, p, id)); }
  switch (c.field) {
    case 'sex': { const v = Number(c.value); const is: Test = (p) => (m.persons.get(p)?.sex ?? 0) === v; return c.op === 'is' ? is : c.op === 'isNot' ? (p) => !is(p) : NEVER; }
    case 'alive': return flagTest(c.op, (p) => m.isAlive(p));
    case 'surname': {
      // a married woman is looked for by either surname
      const a = textTest(c.op, c.value, (p) => m.surname(p));
      const b = textTest(c.op, c.value, (p) => m.birthSurname(p));
      const both = c.op === 'empty' || c.op === 'notContains' || c.op === 'notStartsWith' || c.op === 'notEquals';
      return both ? (p) => a(p) && b(p) : (p) => a(p) || b(p);
    }
    case 'name': return textTest(c.op, c.value, (p) => m.givenName(p));
    case 'clan': {
      const get = (p: number): number | null => m.link(T.Person, p, F.Clan)?.recId ?? null;
      if (c.op === 'empty') return (p) => get(p) === null;
      if (c.op === 'notEmpty') return (p) => get(p) !== null;
      const clan = resolve(m, T.Clan, c.value);
      return clan === null ? NEVER : c.op === 'is' ? (p) => get(p) === clan : c.op === 'isNot' ? (p) => get(p) !== clan : NEVER;
    }
    case 'favourite': return flagTest(c.op, (p) => meta(p).favorite);
    case 'birthYear': return rangeTest(c.op, c.value, yearOf((p) => m.birthEvent(p)));
    case 'deathYear': return rangeTest(c.op, c.value, yearOf((p) => m.deathEvent(p)));
    case 'birthPlace': return eventPlace((p) => m.birthEvent(p));
    case 'deathPlace': return eventPlace((p) => m.deathEvent(p));
    case 'residence': return placeTest((p) => m.link(T.Person, p, F.Residence)?.recId ?? null);
    case 'hasPhoto': return flagTest(c.op, (p) => m.mainPhoto(T.Person, p) !== null);
    case 'hasDocuments': return flagTest(c.op, (p) => m.documentsOf(T.Person, p).length > 0);
    // a source of the birth is a source about the person
    case 'hasSources': return flagTest(c.op, (p) => m.citationsOf(T.Person, p).length > 0 || m.eventsOf(p).some((x) => m.citationsOf(T.Event, x.eventId).length > 0));
    case 'hasParents': return flagTest(c.op, (p) => m.parents(p).length > 0);
    case 'hasChildren': return flagTest(c.op, (p) => m.children(p).length > 0);
    case 'hasSpouse': return flagTest(c.op, (p) => m.spouses(p).length > 0);
    case 'ancestorOf': return kinTest(ancestorsSet);
    case 'descendantOf': return kinTest(descendantsSet);
    case 'bloodOf': return kinTest(bloodRelatives);
    case 'ai': return flagTest(c.op, (p) => m.unconfirmed.has(meta(p).guid) || m.eventsOf(p).some((x) => m.unconfirmed.has(x.meta.guid) || m.unconfirmed.has(m.guidOf(T.Event, x.eventId)!)));
    // NULL means the default: confidentiality 0, trust 10
    case 'conf': return rangeTest(c.op, c.value, (p) => { const n = meta(p).conf ?? 0; return { min: n, max: n }; });
    case 'trust': return rangeTest(c.op, c.value, (p) => { const n = meta(p).trust ?? 10; return { min: n, max: n }; });
    case 'created': return dateTest((p) => meta(p).created);
    case 'edited': return dateTest((p) => meta(p).edited);
    // a filter saved by a newer version, or for a deleted field, must not silently match everyone
    default: return NEVER;
  }
}

/** People matching the filter; a filter without conditions matches everyone. */
export function applyFilter(m: Model, filter: PersonFilter): Set<number> {
  const tests = filter.conditions.map((c) => compile(m, c));
  const out = new Set<number>();
  for (const p of m.persons.keys()) if (tests.length === 0 || (filter.all ? tests.every((t) => t(p)) : tests.some((t) => t(p)))) out.add(p);
  return out;
}
