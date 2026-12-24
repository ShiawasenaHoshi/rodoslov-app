import { formatGeneryDate } from '../atdb/dates.ts';
import { certainDays, yearsOf } from '../../model/dates-util.ts';
import type { DayRange } from '../../model/dates-util.ts';
import { F, FIRST_USER_ID, T } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { pathKey } from '../../model/paths.ts';
import { canonicalName, canonicalPatronymic, canonicalSurname, normalize } from '../../model/search.ts';
import type { Facts } from './facts.ts';

/** Which records of two trees are the same. By guid where they share one, else by content where it leaves no doubt. */
export interface Paired { model: Model; facts: Facts; /** Document guid → SHA-256 of its file. */ hashes: ReadonlyMap<string, string> }
/** Probably one person; the user decides. */
export interface Guess { left: string; right: string; why: string[] }
export interface Pairing { /** Guid on the right → guid on the left. */ map: Map<string, string>; guesses: Guess[] }

interface Profile { id: number; guid: string; sex: number | null; surnames: string[]; name: string; patronymic: string; birth: DayRange; death: DayRange; born: number | null; died: number | null }
function profile(m: Model, id: number): Profile {
  const date = (e: number | null) => (e === null ? null : m.eventDate(e));
  const [b, d] = [date(m.birthEvent(id)), date(m.deathEvent(id))];
  const year = (x: typeof b): number | null => { if (!x) return null; const y = yearsOf(x); return y.min !== null && y.min === y.max ? y.min : null; };
  const sex = m.persons.get(id)!.sex;
  return {
    id, guid: m.persons.get(id)!.guid, sex: sex === 1 || sex === 2 ? sex : null, surnames: [...new Set([m.surname(id), m.birthSurname(id)].map(canonicalSurname).filter(Boolean))],
    name: canonicalName(m.givenName(id)), patronymic: canonicalPatronymic(m.patronymic(id)), birth: certainDays(b), death: certainDays(d), born: year(b), died: year(d),
  };
}
const disjoint = (x: DayRange, y: DayRange): boolean => (x.max !== null && y.min !== null && x.max < y.min) || (y.max !== null && x.min !== null && y.max < x.min);
const datesClash = (a: Profile, b: Profile): boolean => disjoint(a.birth, b.birth) || disjoint(a.death, b.death);
/** Nothing in the names speaks against one person, and the given names agree. */
const alike = (a: Profile, b: Profile): boolean => a.name !== '' && a.name === b.name && (a.sex === null || b.sex === null || a.sex === b.sex)
  && (a.patronymic === '' || b.patronymic === '' || a.patronymic === b.patronymic) && (a.surnames.length === 0 || b.surnames.length === 0 || a.surnames.some((s) => b.surnames.includes(s)));

/** Events a person or a couple has once: a second record of it is the same event, whatever its date says. */
const ONCE: ReadonlySet<number> = new Set([1, 2, 3, 4, 7, 9, 31, 34, 35, 36, 37]);

export function pairTrees(left: Paired, right: Paired, answers: Readonly<Record<string, string | null>> = {}): Pairing {
  const [a, b] = [left.model, right.model];
  const map = new Map<string, string>();
  const taken = new Set<string>();
  const join = (r: string, l: string): void => { map.set(r, l); taken.add(l); };
  for (const [guid, slots] of right.facts) {
    const mine = left.facts.get(guid);
    // the same number of the table: guids of two trees never meet by chance
    if (mine && tableOf(mine.get('x')) === tableOf(slots.get('x'))) join(guid, guid);
  }
  /** Pairs what has the same key when nothing else on either side has it. */
  const unique = <X, Y>(xs: Iterable<X>, ys: Iterable<Y>, kx: (x: X) => string | null, ky: (y: Y) => string | null, gx: (x: X) => string, gy: (y: Y) => string, unlike: (l: string, r: string) => boolean = () => false): void => {
    const group = <Z>(list: Iterable<Z>, key: (z: Z) => string | null, guid: (z: Z) => string, done: (g: string) => boolean): Map<string, string[]> => {
      const out = new Map<string, string[]>();
      for (const z of list) { const g = guid(z), k = done(g) ? null : key(z); if (k) out.set(k, [...(out.get(k) ?? []), g]); }
      return out;
    };
    const la = group(xs, kx, gx, (g) => taken.has(g)), lb = group(ys, ky, gy, (g) => map.has(g));
    for (const [k, r] of lb) { const l = la.get(k); if (l?.length === 1 && r.length === 1 && !unlike(l[0]!, r[0]!)) join(r[0]!, l[0]!); }
  };
  const own = <X extends { ref: { recId: number }; meta: { guid: string } | null }>(list: readonly X[]): X[] => list.filter((x) => x.meta && x.ref.recId >= FIRST_USER_ID);

  // own types, roles and fields by name
  const typeName = (m: Model, id: number | null): string => (id === null ? '' : id < FIRST_USER_ID ? String(id) : normalize(m.eventTypeName(id)));
  unique(own(a.layer.eventTypes), own(b.layer.eventTypes), (x) => typeName(a, x.ref.recId), (x) => typeName(b, x.ref.recId), (x) => x.meta!.guid, (x) => x.meta!.guid);
  const role = (m: Model) => (r: Model['layer']['eventRoles'][number]): string => `${typeName(m, r.eventTypeId)}|${normalize(m.str(T.EventRole, r.ref.recId, F.RoleMale))}|${normalize(m.str(T.EventRole, r.ref.recId, F.RoleFemale))}`;
  unique(own(a.layer.eventRoles), own(b.layer.eventRoles), role(a), role(b), (x) => x.meta!.guid, (x) => x.meta!.guid);
  const field = (m: Model) => (f: Model['layer']['fields'][number]): string => `${f.tableCode}|${f.dataType}|${typeName(m, f.eventTypeId)}|${normalize(m.str(T.Field, f.ref.recId, F.FieldName))}`;
  unique(own(a.layer.fields), own(b.layer.fields), field(a), field(b), (x) => x.meta!.guid, (x) => x.meta!.guid);

  // a scan is the best evidence there is
  type Doc = Model['layer']['documents'][number];
  const g = (x: { meta: { guid: string } }): string => x.meta.guid;
  unique(a.layer.documents, b.layer.documents, (d: Doc) => left.hashes.get(g(d)) ?? null, (d: Doc) => right.hashes.get(g(d)) ?? null, g, g);
  const lost = (s: Paired) => (d: Doc): string | null => (s.hashes.has(g(d)) ? null : pathKey(d.path));
  // by name alone only when one of the files is missing: different scans may well be called scan1.jpg
  unique(a.layer.documents, b.layer.documents, lost(left), (d) => pathKey(d.path), g, g);
  unique(a.layer.documents, b.layer.documents, (d) => pathKey(d.path), lost(right), g, g);

  const named = (m: Model, t: number) => (x: { meta: { guid: string; recId: number } }): string | null => normalize(t === T.Place ? m.placeName(x.meta.recId) : m.str(t, x.meta.recId, t === T.Source ? F.SourceTitle : t === T.Task ? F.TaskTitle : F.ClanName)) || null;
  unique(a.layer.places, b.layer.places, named(a, T.Place), named(b, T.Place), g, g);
  unique(a.layer.sources, b.layer.sources, named(a, T.Source), named(b, T.Source), g, g);
  unique(a.layer.clans, b.layer.clans, named(a, T.Clan), named(b, T.Clan), g, g);
  unique(a.layer.tasks, b.layer.tasks, named(a, T.Task), named(b, T.Task), g, g);

  // the same card word for word: with a name of its own, or a scan of its own, there is nothing left to doubt
  const textOf = (f: Facts, to: ReadonlyMap<string, string>, guid: string): string => JSON.stringify([...f.get(guid)!].filter(([s]) => s !== 'fav').map(([s, v]) => [renamed(s, to), renamed(v, to)]).sort());
  const card = (s: Paired, to: ReadonlyMap<string, string>) => (d: { meta: { guid: string } }): string => textOf(s.facts, to, d.meta.guid);
  const nobody = new Map<string, string>();
  const scan = (s: Paired, to: ReadonlyMap<string, string>) => (d: Doc): string | null => { const h = s.hashes.get(g(d)); return h ? `${h} ${card(s, to)(d)}` : null; };
  unique(a.layer.documents, b.layer.documents, scan(left, nobody), scan(right, map), g, g);

  // ── people ──
  const pa = new Map([...a.persons.keys()].map((id) => [id, profile(a, id)])), pb = new Map([...b.persons.keys()].map((id) => [id, profile(b, id)]));
  for (const [r, l] of Object.entries(answers)) if (l !== null && !map.has(r) && !taken.has(l) && b.meta(r) && a.meta(l)) join(r, l);
  const refused = (r: string, l: string): boolean => r in answers && answers[r] !== l;
  const free = (): [Profile[], Profile[]] => [[...pa.values()].filter((p) => !taken.has(p.guid)), [...pb.values()].filter((p) => !map.has(p.guid))];
  /** Those of the two lists that fit each other and nobody else. */
  const match = (xs: readonly Profile[], ys: readonly Profile[], fit: (x: Profile, y: Profile) => boolean): [Profile, Profile][] => {
    const byName = new Map<string, Profile[]>();
    for (const x of xs) byName.set(x.name, [...(byName.get(x.name) ?? []), x]);
    const hits = ys.map((y) => [y, (byName.get(y.name) ?? []).filter((x) => !refused(y.guid, x.guid) && fit(x, y))] as const);
    const count = new Map<string, number>();
    for (const [, l] of hits) for (const x of l) count.set(x.guid, (count.get(x.guid) ?? 0) + 1);
    return hits.flatMap(([y, l]) => (l.length === 1 && count.get(l[0]!.guid) === 1 ? [[l[0]!, y] as [Profile, Profile]] : []));
  };
  /** Both have a father, or both a mother, and it is not one person: namesakes are common in one village. */
  const parentsDiffer = (x: Profile, y: Profile): boolean => ([[a.father(x.id), b.father(y.id)], [a.mother(x.id), b.mother(y.id)]] as const).some(([l, r]) => {
    if (l === null || r === null) return false;
    const [p, q] = [pa.get(l)!, pb.get(r)!];
    if (map.has(q.guid)) return map.get(q.guid) !== p.guid;
    return (p.name !== '' && q.name !== '' && !alike(p, q)) || datesClash(p, q);
  });
  const evident = (x: Profile, y: Profile): boolean => alike(x, y) && !datesClash(x, y) && x.patronymic !== '' && x.patronymic === y.patronymic && x.surnames.length > 0 && y.surnames.length > 0
    && ((x.born !== null && x.born === y.born) || (x.died !== null && x.died === y.died));
  const sure = (x: Profile, y: Profile): boolean => evident(x, y) && !parentsDiffer(x, y);
  for (const [x, y] of match(...free(), sure)) join(y.guid, x.guid);
  const whole = (s: Paired, all: ReadonlyMap<number, Profile>, to: ReadonlyMap<string, string>) => (p: { meta: { recId: number; guid: string } }): string | null => {
    const q = all.get(p.meta.recId)!;
    return q.name && q.patronymic && q.surnames.length > 0 && !(p.meta.guid in answers) ? card(s, to)(p) : null;
  };
  const clash = (l: string, r: string): boolean => { const [x, y] = [pa.get(a.meta(l)!.recId)!, pb.get(b.meta(r)!.recId)!]; return datesClash(x, y) || parentsDiffer(x, y); };
  unique(a.layer.persons, b.layer.persons, whole(left, pa, nobody), whole(right, pb, map), g, g, clash);
  // then along the families: the wife of the same man with the same name is the same wife
  const queue = [...pb.values()].filter((p) => map.has(p.guid));
  for (const y of queue) {
    const xid = a.meta(map.get(y.guid)!)?.recId;
    if (xid === undefined) continue;
    const circles: [number[], number[]][] = [
      [[a.father(xid)], [b.father(y.id)]], [[a.mother(xid)], [b.mother(y.id)]], [a.spouses(xid).map((s) => s.person), b.spouses(y.id).map((s) => s.person)], [a.children(xid), b.children(y.id)],
    ].map(([l, r]) => [l!.filter((i): i is number => i !== null), r!.filter((i): i is number => i !== null)]);
    for (const [l, r] of circles) {
      const near = match(l.map((i) => pa.get(i)!).filter((p) => !taken.has(p.guid)), r.map((i) => pb.get(i)!).filter((p) => !map.has(p.guid)), (x, z) => alike(x, z) && !datesClash(x, z) && !parentsDiffer(x, z));
      for (const [x, z] of near) { join(z.guid, x.guid); queue.push(z); }
    }
  }
  const guesses: Guess[] = [];
  const parentsClash = (x: Profile, y: Profile): boolean => ([[a.father(x.id), b.father(y.id)], [a.mother(x.id), b.mother(y.id)]] as const)
    .some(([l, r]) => l !== null && r !== null && map.has(b.guidOf(T.Person, r)!) && map.get(b.guidOf(T.Person, r)!) !== a.guidOf(T.Person, l));
  const [restA, restB] = free();
  for (const [x, y] of match(restA, restB.filter((p) => answers[p.guid] !== null), (x, y) => alike(x, y) && x.surnames.length > 0 && y.surnames.length > 0 && (!parentsClash(x, y) || evident(x, y)) && !(datesClash(x, y) && x.patronymic === ''))) {
    const why = ['совпадают фамилия и имя'];
    if (x.patronymic && x.patronymic === y.patronymic) why.push('совпадает отчество');
    if (x.born !== null && x.born === y.born) why.push('один год рождения');
    if (datesClash(x, y)) why.push('даты расходятся');
    if (parentsDiffer(x, y)) why.push('родители разные');
    guesses.push({ left: x.guid, right: y.guid, why });
  }

  // ── events ──
  const eventKey = (m: Model, e: Model['layer']['events'][number], toLeft: (g: string) => string): { key: string; date: string } => {
    const all = m.participants(e.meta.recId);
    const main = all.filter((p) => m.roles.get(p.roleId)?.isMain);
    const who = (main.length ? main : all).map((p) => toLeft(m.guidOf(T.Person, p.personId)!)).sort().join(',');
    const d = m.eventDate(e.meta.recId);
    const type = e.eventTypeId < FIRST_USER_ID ? String(e.eventTypeId) : toLeft(m.guidOf(T.EventType, e.eventTypeId) ?? '?');
    return { key: `${type}|${who}`, date: d ? formatGeneryDate(d) : '' };
  };
  const events = new Map<string, { l: { guid: string; date: string }[]; r: { guid: string; date: string }[]; once: boolean; lone: boolean }>();
  const sort = (m: Model, side: 'l' | 'r', done: (g: string) => boolean, toLeft: (g: string) => string): void => {
    for (const e of m.layer.events) {
      if (done(g(e))) continue;
      const { key, date } = eventKey(m, e, toLeft);
      const o = events.get(key) ?? { l: [], r: [], once: ONCE.has(e.eventTypeId), lone: key.endsWith('|') };
      o[side].push({ guid: g(e), date });
      events.set(key, o);
    }
  };
  sort(a, 'l', (x) => taken.has(x), (x) => x);
  sort(b, 'r', (x) => map.has(x), (x) => map.get(x) ?? x);
  for (const { l, r, once, lone } of events.values()) {
    for (const y of [...r]) {
      const same = l.filter((x) => x.date === y.date);
      if (same.length !== 1 || r.filter((z) => z.date === y.date).length !== 1 || (lone && y.date === '')) continue;
      join(y.guid, same[0]!.guid);
      l.splice(l.indexOf(same[0]!), 1);
      r.splice(r.indexOf(y), 1);
    }
    if (l.length === 1 && r.length === 1 && !lone && (once || l[0]!.date === '' || r[0]!.date === '')) join(r[0]!.guid, l[0]!.guid);
  }

  // ── links: by what they tie together ──
  const links = new Map<string, { l: string[]; r: string[] }>();
  const LINKS: ReadonlySet<number> = new Set([T.Participation, T.Citation, T.DocumentLink, T.TaskLink]);
  for (const [side, facts] of [['l', left.facts], ['r', right.facts]] as const) {
    for (const [guid, slots] of facts) {
      const x = slots.get('x')!;
      if (!LINKS.has(tableOf(x)) || (side === 'l' ? taken.has(guid) : map.has(guid))) continue;
      const key = side === 'l' ? x : renamed(x, map);
      const o = links.get(key) ?? { l: [], r: [] };
      o[side].push(guid);
      links.set(key, o);
    }
  }
  const said = (f: Facts, guid: string, to: ReadonlyMap<string, string>): string => JSON.stringify([...f.get(guid)!].filter(([s]) => s !== 'x').map(([s, v]) => [renamed(s, to), renamed(v, to)]).sort());
  const none = new Map<string, string>();
  for (const { l, r } of links.values()) {
    for (const y of [...r]) { const t = said(right.facts, y, map); const x = l.find((z) => said(left.facts, z, none) === t); if (x) { join(y, x); l.splice(l.indexOf(x), 1); r.splice(r.indexOf(y), 1); } }
    if (l.length === 1 && r.length === 1) join(r[0]!, l[0]!);
  }
  return { map, guesses };
}

export const tableOf = (x: string | undefined): number => (x === undefined ? 0 : Number(/^\[(\d+)/.exec(x)?.[1] ?? 0));
/** The same text with guids replaced. */
export const renamed = (text: string, map: ReadonlyMap<string, string>): string => (map.size === 0 ? text : text.replace(/(?<="@":"|^f:)[0-9a-f]{32}/g, (x) => map.get(x) ?? x));
