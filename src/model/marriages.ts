import type { GDate } from '../core/atdb/dates.ts';
import { toDays } from './dates-util.ts';
import type { Draft, Pick } from './draft.ts';
import type { Target } from './edits.ts';
import { F, T } from './fields.ts';
import type { Model } from './model.ts';

/** Marriage event type → its husband and wife roles, and the divorce that ends it. */
const KINDS = { 3: { roles: [5, 6], end: 4 }, 37: { roles: [40, 41], end: 4 }, 31: { roles: [28, 29], end: 36 } } as const;
const ENDS = { 4: [7, 8], 36: [38, 39] } as const;
export type MarriageKind = keyof typeof KINDS;
/** What the card shows of one event: the event itself when the file has it. */
export interface MarriageEvent { event: number | null; date: GDate | null; place: Pick }
export interface Marriage {
  key: string;
  spouse: Pick;
  /** null: the file knows the couple, by a divorce or by children, but no marriage event. */
  kind: MarriageKind | null;
  wedding: MarriageEvent;
  divorced: boolean;
  divorce: MarriageEvent;
}
export const NO_EVENT: MarriageEvent = { event: null, date: null, place: null };
export const isBlank = (r: Marriage): boolean => r.spouse === null && !r.divorced && r.wedding.event === null && r.wedding.date === null && r.wedding.place === null;

interface Found { id: number; type: number; spouse: number | null; /** Earliest and latest possible day. */ from: number | null; to: number | null }

/** Marriages of a person as the card edits them: every divorce stands with the last marriage of the same couple before it. */
export function marriagesOf(m: Model, person: number): Marriage[] {
  const found = (types: Readonly<Record<number, readonly number[]>>): Found[] => [...new Set(m.eventsOf(person).map((x) => x.eventId))].flatMap((id) => {
    const type = m.events.get(id)!.type;
    const roles = types[type];
    const people = m.participants(id).filter((x) => roles?.includes(x.roleId));
    if (!people.some((x) => x.personId === person)) return [];
    const date = m.eventDate(id);
    const days = date && toDays(date);
    return [{ id, type, spouse: people.find((x) => x.personId !== person)?.personId ?? null, from: days?.min ?? null, to: days?.max ?? null }];
  });
  const weddings = found(Object.fromEntries(Object.entries(KINDS).map(([t, k]) => [t, k.roles])));
  const as = (e: number): MarriageEvent => { const place = m.eventPlace(e); return { event: e, date: m.eventDate(e), place: place === null ? null : { id: place } }; };
  const pick = (id: number | null): Pick => (id === null ? null : { id });
  const rows = weddings.map((w): Marriage => ({ key: `e${w.id}`, spouse: pick(w.spouse), kind: w.type as MarriageKind, wedding: as(w.id), divorced: false, divorce: NO_EVENT }));
  const free = new Set(weddings.keys());
  for (const d of found(ENDS)) {
    const own = [...free].filter((i) => weddings[i]!.spouse === d.spouse);
    const last = d.to ?? d.from;
    const best = (list: readonly number[]): number | undefined => {
      const before = last === null ? [] : list.filter((i) => weddings[i]!.from !== null && weddings[i]!.from <= last).sort((a, b) => weddings[b]!.from! - weddings[a]!.from!);
      // a marriage dated after the divorce is another one
      return before[0] ?? list.find((x) => last === null || weddings[x]!.from === null);
    };
    // an official divorce ends an official marriage, when there is one to end
    const i = best(own.filter((x) => KINDS[weddings[x]!.type as MarriageKind].end === d.type)) ?? best(own);
    if (i === undefined) rows.push({ key: `e${d.id}`, spouse: pick(d.spouse), kind: null, wedding: NO_EVENT, divorced: true, divorce: as(d.id) });
    else { free.delete(i); Object.assign(rows[i]!, { divorced: true, divorce: as(d.id) }); }
  }
  for (const { person: s } of m.spouses(person)) if (!rows.some((r) => r.spouse && 'id' in r.spouse && r.spouse.id === s)) rows.push({ key: `p${s}`, spouse: { id: s }, kind: null, wedding: NO_EVENT, divorced: false, divorce: NO_EVENT });
  return rows;
}

/** What would go away together with an event, in words for a question; empty when it holds nothing but a date and a place. */
export function heldBy(m: Model, event: number): string {
  const main: readonly number[] = [F.EventDate, F.EventPlace];
  const noted = m.participants(event).some((x) => m.str(T.Participation, x.meta.recId, F.PartText) !== '');
  const others = m.participants(event).filter((x) => !['husband', 'wife'].includes(m.roleKind(x.roleId))).length;
  return [
    m.citationsOf(T.Event, event).length > 0 && 'источники', m.documentsOf(T.Event, event).length > 0 && 'документы', m.tasksOf(T.Event, event).length > 0 && 'задачи',
    (noted || m.fieldsOf(T.Event, m.events.get(event)!.type).some((f) => !main.includes(f.id) && m.fieldText(T.Event, event, f) !== '')) && 'комментарий или другие поля', others > 0 && 'другие участники',
  ].filter(Boolean).join(', ');
}

/** Edits from the rows as they were to the rows as they are now. */
export function marriageEdits(m: Model, d: Draft, target: Target, sex: number, was: readonly Marriage[], now: readonly Marriage[]): void {
  const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
  const drop = (e: number | null): void => { if (e !== null) d.edits.push({ op: 'delete', target: m.guidOf(T.Event, e)! }); };
  for (const r of was) if (!now.some((x) => x.key === r.key)) { drop(r.wedding.event); drop(r.divorce.event); }
  for (const r of now) {
    const old = was.find((x) => x.key === r.key);
    if (old ? same(old, r) : isBlank(r)) continue;
    const spouseSex = r.spouse && 'id' in r.spouse ? m.persons.get(r.spouse.id)?.sex : undefined;
    // who stands as the husband in the file already stays the husband, whatever the sex says
    const own = m.meta(target)?.recId;
    const stands = [r.wedding.event, r.divorce.event].flatMap((e) => (e === null ? [] : m.participants(e).filter((x) => x.personId === own).map((x) => m.roleKind(x.roleId)))).find((k) => k === 'husband' || k === 'wife');
    const wife = stands ? stands === 'wife' : sex === 2 || (sex !== 1 && spouseSex === 1);
    const put = (type: number, [husbandRole, wifeRole]: readonly [number, number], e: MarriageEvent, before: MarriageEvent): void => {
      let t: Target;
      const spouse = d.target(T.Person, r.spouse, wife ? 1 : 2);
      if (e.event === null) {
        t = d.create('event', { eventType: type });
        d.edits.push({ op: 'join', event: t, person: target, role: wife ? wifeRole : husbandRole });
      } else t = m.guidOf(T.Event, e.event)!;
      if (spouse && (e.event === null || old!.spouse === null)) d.edits.push({ op: 'join', event: t, person: spouse, role: wife ? husbandRole : wifeRole });
      if (!same(e.date, before.date)) d.value(t, F.EventDate, e.date ? { kind: 'date', date: e.date } : null);
      if (!same(e.place, before.place)) { const to = d.target(T.Place, e.place); d.value(t, F.EventPlace, to ? { kind: 'link', to } : null); }
    };
    if (r.kind !== null) put(r.kind, KINDS[r.kind].roles, r.wedding, old?.wedding ?? NO_EVENT);
    if (r.divorced) { const type = r.divorce.event !== null ? (m.events.get(r.divorce.event)!.type as keyof typeof ENDS) : r.kind === null ? 4 : KINDS[r.kind].end; put(type, ENDS[type], r.divorce, old?.divorce ?? NO_EVENT); } else drop(old?.divorce.event ?? null);
  }
}
