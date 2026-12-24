import { formatGeneryDate } from '../core/atdb/dates.ts';
import type { GDate } from '../core/atdb/dates.ts';
import { builtinField, F, fieldTypeOf, FIRST_USER_ID, T } from './fields.ts';
import type { Model } from './model.ts';

/** Facts (src/core/rodo/facts.ts) in the user's words. Several models may be asked in turn: a deleted record is only in the old one. */

const COLUMN: Readonly<Record<string, string>> = {
  'c:sex': 'Пол', 'c:parent_id': 'Входит в', 'c:er_id': 'Роль', 'c:path': 'Файл', 'c:color': 'Цвет', 'c:stype': 'Вид источника', 'c:ismain': 'Главное фото', 'c:frame': 'Рамка на снимке',
  'c:maskfull': 'Уровни в полном названии', 'c:maskshort': 'Уровни в кратком названии', 'c:group': 'То же место, что', 'c:ord': 'Порядок', 'c:maxcount': 'Сколько участников', 'c:defval': 'Значение по умолчанию',
  conf: 'Конфиденциальность', trust: 'Достоверность', fav: 'Звёздочка', x: 'Запись',
};
type Json = null | string | number | Json[] | { [k: string]: Json };
const isRef = (v: Json | undefined): v is { '@': string } => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof v['@'] === 'string';
/** Fields made by the user are named by guid, built-in ones by number. */
function fieldOf(models: readonly Model[], slot: string): { label: string; type: string | null } {
  const name = slot.slice(2);
  if (/^\d+$/.test(name)) { const f = builtinField(Number(name)); return { label: f?.label ?? `Поле ${name}`, type: f?.type ?? null }; }
  for (const m of models) {
    const id = m.meta(name)?.recId;
    if (id !== undefined && id >= FIRST_USER_ID) return { label: m.str(T.Field, id, F.FieldName) || 'Своё поле', type: fieldTypeOf(id, m.layer.fields.find((f) => f.ref.recId === id)?.dataType ?? null) };
  }
  return { label: 'Своё поле', type: null };
}
/** Texts of several lines, where taking both makes sense. */
export const isLongText = (models: readonly Model[], slot: string): boolean => slot.startsWith('f:') && fieldOf(models, slot).type === 'comment';
export const slotLabel = (models: readonly Model[], slot: string): string => (slot.startsWith('f:') ? fieldOf(models, slot).label : COLUMN[slot] ?? 'Свойство записи');

/** What a record is called, links between records included. */
export function guidTitle(models: readonly Model[], guid: string): string {
  for (const m of models) {
    const x = m.meta(guid);
    if (!x) continue;
    if (x.recTable === T.Person) { const y = m.lifeYears(x.recId); return `${m.fullName(x.recId)}${y ? ` (${y})` : ''}`; }
    if (x.recTable === T.Event) { const who = m.participants(x.recId).slice(0, 3).map((p) => m.fullName(p.personId)).join(', '); const d = m.eventDate(x.recId); return `${m.eventTitle(x.recId)}${d ? ` ${formatGeneryDate(d)}` : ''}${who ? `: ${who}` : ''}`; }
    if (x.recTable === T.Participation) { const p = m.layer.participations.find((q) => q.meta.guid === guid)!; return `${m.fullName(p.personId)} — ${m.roleName(p.roleId, m.persons.get(p.personId)?.sex ?? null).toLowerCase()}, ${m.eventTitle(p.eventId).toLowerCase()}`; }
    if (x.recTable === T.Citation) { const c = m.layer.citations.find((q) => q.meta.guid === guid)!; return `Ссылка на источник «${m.sourceTitle(c.sourceId)}»`; }
    if (x.recTable === T.DocumentLink) { const c = m.layer.documentLinks.find((q) => q.meta.guid === guid)!; return `Документ «${m.documentTitle(c.documentId)}» при записи`; }
    if (x.recTable === T.TaskLink) { const c = m.layer.taskLinks.find((q) => q.meta.guid === guid)!; return `Задача «${m.taskTitle(c.taskId)}» при записи`; }
    if (x.recTable === T.EventType) return `Тип события «${m.eventTypeName(x.recId)}»`;
    if (x.recTable === T.EventRole) return `Роль «${m.roleName(x.recId)}»`;
    if (x.recTable === T.Field) return `Поле «${m.str(T.Field, x.recId, F.FieldName)}»`;
    return m.title(x.recTable, x.recId);
  }
  return 'удалённая запись';
}

function one(models: readonly Model[], v: Json, type: string | null): string {
  if (isRef(v)) return guidTitle(models, v['@']);
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return String(v);
  if (typeof v.s === 'string') return v.s.replace(/\r\n?/g, '\n');
  if (Array.isArray(v.d)) {
    const [d, m, y, d2, m2, y2, calendar, calendar2, kind] = v.d as (number | null)[];
    const date: GDate = { type: kind ?? 0, first: { d: d ?? null, m: m ?? null, y: y ?? null }, second: { d: d2 ?? null, m: m2 ?? null, y: y2 ?? null }, calendar: calendar ?? 0, calendar2: calendar2 ?? 0 };
    return formatGeneryDate(date);
  }
  if (Array.isArray(v.n)) return type === 'bool' ? (v.n[0] ? 'да' : 'нет') : v.n.join(', ');
  return 'r' in v ? one(models, v.r!, null) : '';
}
/** A stored value as text; empty for no value. */
export function valueText(models: readonly Model[], slot: string, value: string | null): string {
  if (value === null) return '';
  let v: Json;
  try { v = JSON.parse(value) as Json; } catch { return value; }
  if (slot === 'x') return 'есть';
  if (slot.startsWith('f:')) { const { type } = fieldOf(models, slot); return Array.isArray(v) ? v.map((x) => one(models, x, type)).join(' / ') : one(models, v, type); }
  if (slot === 'c:sex') return v === 1 ? 'мужской' : v === 2 ? 'женский' : 'не указан';
  if (slot === 'fav' || slot === 'c:ismain') return v ? 'да' : 'нет';
  if (slot === 'c:er_id' && typeof v === 'number') return models[0]?.roleName(v) ?? String(v);
  if (slot === 'c:frame') return 'есть';
  return one(models, v, null);
}

/** The record a guid is shown with: a link between records belongs to the person or event it hangs on. */
export function homeOf(models: readonly Model[], guid: string): { table: number; guid: string } | null {
  for (const m of models) {
    const x = m.meta(guid);
    if (!x) continue;
    const at = (table: number, id: number): { table: number; guid: string } | null => { const g = m.guidOf(table, id); return g ? { table, guid: g } : null; };
    if (x.recTable === T.Participation) return at(T.Person, m.layer.participations.find((q) => q.meta.guid === guid)!.personId);
    const link = x.recTable === T.Citation ? m.layer.citations.find((q) => q.meta.guid === guid) : x.recTable === T.DocumentLink ? m.layer.documentLinks.find((q) => q.meta.guid === guid) : x.recTable === T.TaskLink ? m.layer.taskLinks.find((q) => q.meta.guid === guid) : null;
    if (link) return at(link.target.recTable, link.target.recId);
    return { table: x.recTable, guid };
  }
  return null;
}

export const AI_UNNAMED = 'ИИ без имени';
/** «Василий», «ИИ: Claude», «автор неизвестен». With `me`, the code of this computer, a human at another one is told apart: names may be the same. */
export function authorText(a: { kind: string; name: string; id?: string | null; author?: string | null }, me?: string): string {
  const id = a.id ?? a.author;
  if (a.kind === 'human') return `${a.name || 'человек'}${me && id && id !== me ? ', другой компьютер' : ''}`;
  if (a.kind === 'ai') return a.name ? `ИИ: ${a.name}` : AI_UNNAMED;
  if (a.kind === 'program') return `программа: ${a.name || 'без имени'}`;
  return 'автор неизвестен';
}
export const dayText = (iso: string): string => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}.${d.getFullYear()}`; };

/** Shown and ordered by the program itself: who touched them says nothing about the tree. */
export const HIDDEN: ReadonlySet<string> = new Set(['c:maskfull', 'c:maskshort', 'c:ord', 'c:et_ord', 'c:group', 'fav', 'c:er_id']);
/** Slots an AI has set and a human can judge. A role comes with its participation; changed alone, it is a statement too. */
export const toConfirm = (slots: Readonly<Record<string, { kind: string }>>): string[] => Object.keys(slots).filter((s) => slots[s]!.kind === 'ai' && (!HIDDEN.has(s) || (s === 'c:er_id' && slots.x?.kind !== 'ai')));
