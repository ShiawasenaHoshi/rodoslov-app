import { formatGeneryDate } from '../core/atdb/dates.ts';
import type { Edit, EditValue, Target } from '../model/edits.ts';
import { F, T } from '../model/fields.ts';
import type { Model } from '../model/model.ts';
import { TABLE_NAME } from '../model/draft.ts';

const MAX = 300;
const MAX_LINES = 30;
/** On one line, so that a text from the tree cannot pass for a line of the question; what is cut is said. */
const flat = (s: string): string => { const t = s.trim().replaceAll(/\s*[\r\n\u2028\u2029]+\s*/g, ' ⏎ '); return t.length > MAX ? `${t.slice(0, MAX)}… (всего знаков: ${t.length})` : t; };
const NEW: Readonly<Record<string, string>> = { person: 'Новый человек', event: 'Новое событие', place: 'Новое место', source: 'Новый источник', clan: 'Новый род' };
const NAMES: readonly number[] = [F.Surname, F.Name, F.Patronymic, F.PlaceName, F.SourceTitle, F.ClanName];
const SEX: Readonly<Record<number, string>> = { 1: 'мужской', 2: 'женский' };

const at = (m: Model, t: Target): { table: number; id: number } | null => { const x = m.meta(t); return x ? { table: x.recTable, id: x.recId } : null; };
/** How a record already in the tree is called in the questions. */
export function titleOf(m: Model, t: Target): string {
  const o = at(m, t);
  if (!o) return t;
  if (o.table === T.Person) { const y = m.lifeYears(o.id); return flat(`${m.fullName(o.id)}${y ? ` (${y})` : ''}`); }
  if (o.table === T.Event) return flat(`${m.eventTitle(o.id)}: ${mainOf(m, o.id).map((p) => m.fullName(p)).join(', ')}`);
  return flat(m.title(o.table, o.id));
}
/** What the edits will do, in the user's words and taken from the edits themselves, not from what the assistant says about them.
 *  `all` is the whole batch when `edits` is a part of it: a part may use a place that another one creates. */
export function preview(m: Model, edits: readonly Edit[], all: readonly Edit[] = edits): string {
  const made = new Map<Target, { table: string; type: number; sex: number | null; parent: Target | null; names: Map<number, string> }>();
  for (const e of all) {
    if (e.op === 'create') made.set(`$${e.ref}`, { table: e.table, type: e.cols?.eventType ?? 0, sex: e.cols?.sex ?? null, parent: e.cols?.parent ?? null, names: new Map() });
    if (e.op === 'set' && e.value?.kind === 'str' && NAMES.includes(e.field)) made.get(e.target)?.names.set(e.field, e.value.text);
  }
  const title = (t: Target): string => {
    const n = made.get(t);
    if (n) {
      if (n.table === 'event') return m.eventTypeName(n.type);
      const own = NAMES.flatMap((f) => n.names.get(f) ?? []).join(' ') || 'без имени';
      return flat(n.table === 'place' && n.parent ? `${title(n.parent)}, ${own}` : own);
    }
    return titleOf(m, t);
  };
  const show = (v: EditValue | null): string => (v === null ? 'пусто' : v.kind === 'str' ? `«${flat(v.text)}»` : v.kind === 'date' ? formatGeneryDate(v.date) : v.kind === 'link' ? title(v.to) : v.num2 == null ? String(v.num) : `${v.num}, ${v.num2}`);
  const role = (id: number, person: Target): string => { const o = at(m, person); return m.roleName(id, made.get(person)?.sex ?? (o ? m.persons.get(o.id)?.sex ?? null : null)); };
  const groups = new Map<Target, string[]>();
  const put = (t: Target, line: string): void => { const g = groups.get(t); if (g) g.push(line); else groups.set(t, [line]); };
  for (const e of edits) {
    switch (e.op) {
      case 'create': groups.set(`$${e.ref}`, e.cols?.sex ? [`Пол: ${SEX[e.cols.sex] ?? 'другой'}`] : []); break;
      case 'set': {
        const n = made.get(e.target);
        if (n && NAMES.includes(e.field)) break;
        const o = at(m, e.target);
        if (e.target === '$link') { put(e.target, `${e.field === F.CitePosition ? 'Место в источнике' : 'Цитата'}: ${show(e.value)}`); break; }
        const table = o?.table ?? Number(Object.keys(TABLE_NAME).find((k) => TABLE_NAME[Number(k)] === n?.table));
        const type = o?.table === T.Event ? m.events.get(o.id)?.type : n?.type;
        const field = m.fieldsOf(table, type).find((f) => f.id === e.field);
        const before = o && field ? m.fieldText(o.table, o.id, field) : '';
        const yes = field?.type === 'bool' && e.value !== null;
        put(e.target, `${field?.label ?? `Поле ${e.field}`}: ${before ? `${field?.type === 'date' ? before : `«${flat(before)}»`} → ` : ''}${yes ? 'да' : show(e.value)}`);
        break;
      }
      case 'cols': { const o = at(m, e.target); const was = o ? m.persons.get(o.id)?.sex : null; put(e.target, e.cols.sex ? `Пол: ${was ? `${SEX[was] ?? 'другой'} → ` : ''}${SEX[e.cols.sex] ?? 'другой'}` : 'Свойства записи'); break; }
      case 'join': put(e.event, `${role(e.role, e.person)}: ${title(e.person)}`); break;
      case 'leave': put(e.event, `Убрать из события: ${title(e.person)}`); break;
      case 'setParent': {
        const o = at(m, e.child);
        const now = o ? (e.which === 'father' ? m.father(o.id) : m.mother(o.id)) : null;
        put(e.child, `${e.which === 'father' ? 'Отец' : 'Мать'}: ${now === null ? '' : `${title(m.guidOf(T.Person, now)!)} → `}${e.parent === null ? 'пусто' : title(e.parent)}`);
        break;
      }
      case 'link': put(e.to, `Источник: ${title(e.from)}`); break;
      case 'delete': put(e.target, 'Удалить эту запись'); for (const x of goesWith(m, at(m, e.target))) put(e.target, `Вместе с ней: ${x}`); break;
      // the tools make no other edits; a new one must not slip through unnoticed
      default: put('?', `Другое изменение: ${e.op}`);
    }
  }
  const lines: string[] = [];
  for (const [t, rows] of groups) {
    const n = made.get(t);
    lines.push(t === '$link' ? 'Ссылка на источник' : t === '?' ? 'Прочее' : n ? `${NEW[n.table] ?? 'Новая запись'}: ${title(t)}` : title(t), ...rows.map((r) => `  • ${r}`));
  }
  return lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES), `… и ещё строк: ${lines.length - MAX_LINES}`].join('\n') : lines.join('\n');
}

/** Whose event it is: the child of a birth and not the parents. Where the type has no main roles everybody counts. */
function mainOf(m: Model, event: number): number[] {
  const some = m.rolesOf(m.events.get(event)!.type).some((r) => r.isMain);
  return m.participants(event).filter((p) => !some || m.roles.get(p.roleId)?.isMain).map((p) => p.personId);
}
function goesWith(m: Model, o: { table: number; id: number } | null): string[] {
  if (o?.table === T.Person) {
    // same rule as deletePerson: an event goes when this was its only main participant
    const own = m.eventsOf(o.id).map((p) => p.eventId).filter((e) => { const main = mainOf(m, e); return main.length === 1 && main[0] === o.id; });
    return [...new Set(own)].map((e) => flat(m.eventTitle(e)));
  }
  if (o?.table === T.Source) { const n = m.layer.citations.filter((c) => c.sourceId === o.id).length; return n ? [`ссылки на этот источник, штук: ${n}`] : []; }
  return [];
}
