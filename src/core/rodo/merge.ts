import { RecTable } from '../atdb/rec-tables.ts';
import type { GeneryLayer } from '../atdb/genery-layer.ts';
import { F, FIRST_USER_ID } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { ref, refsIn } from './facts.ts';
import type { Facts, Slots } from './facts.ts';
import { pairTrees, renamed, tableOf } from './pair.ts';
import type { Guess, Paired } from './pair.ts';
import { headsOf } from './sign.ts';
import type { ChangeRow, Heads } from './sign.ts';

/**
 * Compares two trees and says what differs, what follows by itself and what only a human can decide. No files and no
 * database here: see merge-files.ts. The left tree is the one the result starts from; guids of the right one are
 * replaced with those of their pairs on the left.
 */
export interface Side extends Paired { changes: readonly ChangeRow[]; /** Common beginnings this tree is known to contain. */ lineages: ReadonlySet<string> }

export type Choice = 'left' | 'right' | 'both';
export type Reason =
  | 'both' // changed on both sides, differently
  | 'unknown' // the common state is not known
  | 'deleted' // deleted on one side, changed on the other
  | 'role' // a place for one person is taken by two
  | 'ai' // an AI's change against a human's value
  | 'cycle'; // two moves of places that put each inside the other
export interface Item {
  id: string;
  guid: string;
  slot: string;
  kind: 'value' | 'add' | 'delete' | 'role';
  /** Set: a human has to choose. Null: `side` follows from what is known. */
  conflict: Reason | null;
  side: Choice | null;
  /** Values as facts hold them; for a role the guids of the two participations; for a record «x» or null. */
  left: string | null;
  right: string | null;
  /** The common value, when known. */
  base: string | null;
  leftBy: ChangeRow | null;
  rightBy: ChangeRow | null;
  /** Follows by itself and is about how things are shown; not worth a line in the window. */
  quiet?: true;
}
export interface Plan {
  items: Item[];
  guesses: Guess[];
  /** Right guid → left guid. */
  map: Map<string, string>;
  paired: number;
  left: Facts;
  right: Facts;
  heads: { left: Heads; right: Heads };
  rightChanges: ChangeRow[];
  /** Records that go with another one: deleted or added together with it. */
  follows: Map<string, string>;
  limits: Limits;
  /** Changed on the left only, records and values: nothing to do for them. */
  leftOnly: number;
}
type Limits = (role: string) => number | null;

const LINKS: ReadonlySet<number> = new Set([RecTable.Participation, RecTable.Citation, RecTable.DocumentLink, RecTable.TaskLink]);
/** How things are shown and sorted: nobody is asked about these. */
const QUIET: ReadonlySet<string> = new Set(['c:maskfull', 'c:maskshort', 'c:ord', 'c:et_ord', 'c:group', 'c:global_id', 'c:icon', 'c:defval', 'c:area', 'c:noautofill', 'fav', `f:${F.PlaceShort}`]);
/** Line ends differ between programs and mean nothing. */
const plain = (v: string | null): string | null => (v === null ? null : v.replaceAll('\\r\\n', '\\n'));
export const same = (a: string | null | undefined, b: string | null | undefined): boolean => plain(a ?? null) === plain(b ?? null);

export function renameFacts(facts: Facts, map: ReadonlyMap<string, string>): Facts {
  return new Map([...facts].map(([g, slots]) => [map.get(g) ?? g, new Map([...slots].map(([s, v]) => [renamed(s, map), renamed(v, map)]))]));
}
export const renameChange = (r: ChangeRow, map: ReadonlyMap<string, string>): ChangeRow => ({ ...r, guid: map.get(r.guid) ?? r.guid, slot: renamed(r.slot, map), old: r.old && renamed(r.old, map), new: r.new && renamed(r.new, map) });

function limitsOf(...layers: GeneryLayer[]): Limits {
  const out = new Map<string, number | null>();
  for (const l of layers) for (const r of l.eventRoles) out.set(r.ref.recId < FIRST_USER_ID ? String(r.ref.recId) : JSON.stringify(ref(r.meta!.guid)), r.maxCount);
  return (role) => out.get(role) ?? null;
}
/** The two ends of a participation. */
const ends = (x: string): [string, string] => refsIn(x) as [string, string];

/** `base` is an earlier version both trees come from, when the user has one. */
export function planMerge(a: Side, b: Side, base: Paired | null = null, answers: Readonly<Record<string, string | null>> = {}): Plan {
  const { map, guesses } = pairTrees(a, b, answers);
  const left = a.facts, right = renameFacts(b.facts, map);
  const rightChanges = b.changes.map((r) => renameChange(r, map));
  const heads = { left: headsOf(a.changes), right: headsOf(rightChanges) };
  const known = { left: new Set(a.changes.map((r) => r.id)), right: new Set(b.changes.map((r) => r.id)) };
  let before: Facts | null = null;
  if (base) {
    const toA = pairTrees(a, base).map, toB = pairTrees(b, base).map;
    for (const [g, r] of toB) if (!toA.has(g)) toA.set(g, map.get(r) ?? r);
    before = renameFacts(base.facts, toA);
  }
  const contains = (x: Side, y: Side): boolean => [...y.lineages].some((l) => x.lineages.has(l));
  const [aHasB, bHasA] = [contains(a, b), contains(b, a)];
  const head = (h: Heads, guid: string, slot: string): ChangeRow | null => h.get(guid)?.get(slot) ?? null;
  /** Which side has moved on from the common state; `value` is that state. */
  const ahead = (guid: string, slot: string, va: string | null, vb: string | null): { who: 'left' | 'right' | null; value: string | null; why: Reason } => {
    const ha = head(heads.left, guid, slot), hb = head(heads.right, guid, slot);
    const seenA = hb ? known.left.has(hb.id) : aHasB, seenB = ha ? known.right.has(ha.id) : bHasA;
    if (seenA && !seenB) return { who: 'left', value: vb, why: 'both' };
    if (seenB && !seenA) return { who: 'right', value: va, why: 'both' };
    if (before?.has(guid)) {
      const v = before.get(guid)!.get(slot) ?? null;
      return { who: same(v, va) ? 'right' : same(v, vb) ? 'left' : null, value: v, why: 'both' };
    }
    if (!seenA && !seenB && ha && hb) {
      // back from the left change to one the right side knows
      const byId = new Map(a.changes.map((r) => [r.id, r]));
      for (let r: ChangeRow | undefined = ha; r; r = r.parent ? byId.get(r.parent) : undefined) {
        if (known.right.has(r.id)) return { who: null, value: r.new, why: 'both' };
        if (!r.parent && aHasB) return { who: null, value: r.how === 'merge' ? null : r.old, why: 'both' };
      }
    }
    return { who: null, value: null, why: 'unknown' };
  };
  /** An AI's or a program's word does not outweigh a human's. */
  const overHuman = (winner: ChangeRow | null, loser: ChangeRow | null): boolean => winner?.kind === 'ai' && loser?.kind === 'human';

  const items: Item[] = [];
  const add = (x: Omit<Item, 'id' | 'leftBy' | 'rightBy'>): Item => {
    const item = { ...x, id: `${x.guid} ${x.slot}`, leftBy: head(heads.left, x.guid, x.slot), rightBy: head(heads.right, x.guid, x.slot) };
    items.push(item);
    return item;
  };
  let leftOnly = 0;
  const value = (guid: string, slot: string, va: string | null, vb: string | null): void => {
    if (same(va, vb)) return;
    const w = ahead(guid, slot, va, vb);
    if (QUIET.has(slot) || (slot === 'c:path' && a.hashes.get(guid) !== undefined && a.hashes.get(guid) === rightHash.get(guid))) {
      add({ guid, slot, kind: 'value', conflict: null, side: w.who ?? (va === null ? 'right' : 'left'), left: va, right: vb, base: w.value, quiet: true });
      return;
    }
    const ai = w.who === 'left' ? overHuman(head(heads.left, guid, slot), head(heads.right, guid, slot)) : w.who === 'right' && overHuman(head(heads.right, guid, slot), head(heads.left, guid, slot));
    if (w.who === 'left' && !ai) leftOnly++;
    add({ guid, slot, kind: 'value', conflict: ai ? 'ai' : w.who === null ? w.why : null, side: ai ? null : w.who, left: va, right: vb, base: w.value });
  };
  const rightHash = new Map([...b.hashes].map(([g, h]) => [map.get(g) ?? g, h]));

  // ── records on one side only ──
  const onlyLeft = [...left.keys()].filter((g) => !right.has(g)), onlyRight = [...right.keys()].filter((g) => !left.has(g));
  /** Whether `side` had the record and deleted it, and what it was then. Undefined: it never had it. */
  const gone = (side: 'left' | 'right', guid: string): { was: Slots | null; seen: boolean } | undefined => {
    const row = head(heads[side], guid, 'x');
    if (row && row.new === null) {
      const was = row.old?.startsWith('{') ? new Map(Object.entries(JSON.parse(row.old) as Record<string, string>)) : null;
      return { was, seen: known[side === 'left' ? 'right' : 'left'].has(row.id) };
    }
    // a merge that kept it has settled the question
    return before?.has(guid) ? { was: before.get(guid)!, seen: head(heads[side === 'left' ? 'right' : 'left'], guid, 'x')?.how === 'merge' } : undefined;
  };
  const lostLeft = new Map(onlyRight.flatMap((g) => { const x = gone('left', g); return x ? [[g, x] as const] : []; }));
  const lostRight = new Map(onlyLeft.flatMap((g) => { const x = gone('right', g); return x ? [[g, x] as const] : []; }));
  const follows = new Map<string, string>();
  const isMain = mainRoles(a.model, b.model);
  /** The record a missing one goes with: its owner, or for an event the person it is about. */
  const leader = (guid: string, slots: Slots, facts: Facts, missing: { has(g: string): boolean }): string | null => {
    const x = slots.get('x')!;
    const t = tableOf(x);
    if (LINKS.has(t)) return refsIn(x).find((g) => missing.has(g)) ?? null;
    if (t === RecTable.Event) {
      const main = (partsBy(facts).get(guid) ?? []).filter((p) => isMain(facts.get(p)!.get('c:er_id') ?? ''));
      const people = main.map((p) => ends(facts.get(p)!.get('x')!)[1]);
      return people.length > 0 && people.every((p) => missing.has(p)) ? people[0]! : null;
    }
    if (t === RecTable.EventRole || t === RecTable.Field) return refsIn(x).find((g) => missing.has(g)) ?? null;
    return null;
  };
  const cache = new Map<Facts, Map<string, string[]>>();
  /** Event → its participations. */
  function partsBy(facts: Facts): Map<string, string[]> {
    let m = cache.get(facts);
    if (!m) {
      cache.set(facts, m = new Map());
      for (const [g, s] of facts) if (tableOf(s.get('x')) === RecTable.Participation) { const e = ends(s.get('x')!)[0]; const l = m.get(e); if (l) l.push(g); else m.set(e, [g]); }
    }
    return m;
  }

  for (const [side, lost, facts, other] of [['right', lostRight, left, right], ['left', lostLeft, right, left]] as const) {
    // `side` deleted these; `facts` is the tree that still has them
    const there = side === 'right' ? 'left' : 'right';
    const news = new Set([...facts].filter(([g]) => !other.has(g) && !lost.has(g)).map(([g]) => g));
    const changed = new Set<string>();
    for (const [g, { was }] of lost) {
      const now = facts.get(g)!;
      const touched = was ? [...new Set([...was.keys(), ...now.keys()])].some((s) => !QUIET.has(s) && !same(was.get(s) ?? null, now.get(s) ?? null)) : head(heads[there], g, 'x') === null && (heads[there].get(g)?.size ?? 0) > 0;
      if (touched) changed.add(g);
    }
    // a new link to a deleted record is a change of it
    for (const g of news) for (const v of facts.get(g)!.values()) for (const r of refsIn(v)) if (lost.has(r)) changed.add(r);
    // so is a value that has come to name it, unless the other side merely let go of it by deleting
    if (lost.size > 0) for (const [g, slots] of facts) {
      const theirs = other.get(g);
      if (theirs) for (const [slot, v] of slots) {
        const hit = QUIET.has(slot) ? [] : [...refsIn(v), slot.slice(2)].filter((r) => lost.has(r));
        if (hit.length === 0 || same(v, theirs.get(slot))) continue;
        if (ahead(g, slot, left.get(g)!.get(slot) ?? null, right.get(g)!.get(slot) ?? null).who !== side) for (const r of hit) changed.add(r);
      }
    }
    for (const g of lost.keys()) { const l = leader(g, facts.get(g)!, facts, lost); if (l !== null && l !== g) follows.set(g, l); }
    for (const g of lost.keys()) {
      if (follows.has(g)) continue;
      const seen = lost.get(g)!.seen;
      const hit = changed.has(g) || [...follows].some(([x, l]) => changed.has(x) && (l === g || follows.get(l) === g));
      const x = facts.get(g)!.get('x')!;
      const keep = there, drop = side;
      const by = head(heads[side], g, 'x');
      const ai = by?.kind === 'ai' && [...(heads[there].get(g)?.values() ?? [])].some((r) => r.kind === 'human');
      // the tree that has it knows of the deletion: it was brought back on purpose
      const conflict = seen ? null : hit ? 'deleted' : ai ? 'ai' : null;
      const item = add({ guid: g, slot: 'x', kind: 'delete', conflict, side: seen ? keep : conflict ? null : drop, left: side === 'right' ? x : null, right: side === 'right' ? null : x, base: x });
      // against a deletion stands the last thing done to the record, not its beginning
      const team = [g, ...[...follows].filter(([, l]) => l === g || follows.get(l) === g).map(([y]) => y)];
      const lastWord = team.flatMap((y) => [...(heads[there].get(y)?.values() ?? [])]).reduce<ChangeRow | null>((m, r) => (m === null || r.at > m.at ? r : m), null);
      if (side === 'right') item.leftBy = lastWord; else item.rightBy = lastWord;
    }
  }

  // ── new on the right ──
  const fresh = new Set(onlyRight.filter((g) => !lostLeft.has(g)));
  const limits = limitsOf(a.model.layer, b.model.layer);
  const leftParts = partsBy(left);
  const answered = new Set<string>();
  for (const g of fresh) {
    const slots = right.get(g)!;
    const x = slots.get('x')!;
    const t = tableOf(x);
    if (t === RecTable.Participation) {
      const role = slots.get('c:er_id')!;
      const max = limits(role);
      const [event] = ends(x);
      const rivals = (leftParts.get(event) ?? []).filter((p) => left.get(p)!.get('c:er_id') === role && !(right.has(p) && right.get(p)!.get('c:er_id') !== role && ahead(p, 'c:er_id', role, right.get(p)!.get('c:er_id') ?? null).who !== 'left'));
      if (max !== null && rivals.length >= max) {
        const rival = rivals.find((p) => !answered.has(p)) ?? rivals[0]!;
        answered.add(rival);
        const dropped = lostRight.get(rival);
        // the right side took one person out and put another in: one change, not two
        const swapped = dropped !== undefined && !dropped.seen;
        const i = items.findIndex((q) => q.guid === rival && q.slot === 'x');
        const touched = swapped && i >= 0 ? items[i]!.conflict : null;
        if (swapped && i >= 0) items.splice(i, 1);
        const item = add({ guid: g, slot: 'role', kind: 'role', conflict: swapped ? touched : before?.has(event) || (aHasB && bHasA) ? 'both' : 'unknown', side: swapped && !touched ? 'right' : null, left: rival, right: g, base: null });
        item.leftBy = head(heads.left, rival, 'x');
        item.rightBy = head(heads.right, g, 'x');
        if (swapped && overHuman(item.rightBy, item.leftBy)) { item.conflict = 'ai'; item.side = null; }
        continue;
      }
    }
    // only after the roles: a newcomer does not bring along a place that is taken
    const l = leader(g, slots, right, { has: (r) => fresh.has(r) || (lostLeft.has(r) && !left.has(r)) });
    if (l !== null) { follows.set(g, l); continue; }
    add({ guid: g, slot: 'x', kind: 'add', conflict: null, side: 'right', left: null, right: x, base: null });
  }
  leftOnly += onlyLeft.filter((g) => !lostRight.has(g)).length;

  for (const [guid, slots] of left) {
    const theirs = right.get(guid);
    if (theirs) for (const slot of new Set([...slots.keys(), ...theirs.keys()])) value(guid, slot, slots.get(slot) ?? null, theirs.get(slot) ?? null);
  }
  const plan: Plan = { items, guesses, map, paired: [...right.keys()].filter((g) => left.has(g)).length, left, right, heads, rightChanges, follows, limits, leftOnly };
  // a role for one given to somebody on the right, while the left has put another person into it
  const now = settle(plan, {}).facts;
  for (const i of [...items]) {
    if (i.slot !== 'c:er_id' || i.kind !== 'value' || i.conflict !== null || i.side !== 'right' || i.right === null) continue;
    const max = limits(i.right);
    const x = now.get(i.guid)?.get('x');
    if (max === null || !x) continue;
    const others = (partsBy(now).get(ends(x)[0]) ?? []).filter((p) => p !== i.guid && now.get(p)!.get('c:er_id') === i.right);
    const rival = others.find((p) => left.has(p));
    if (others.length < max || !rival || tooManyBefore(plan, ends(x)[0], i.right, max)) continue;
    items.splice(items.indexOf(i), 1);
    const item = add({ guid: i.guid, slot: 'role', kind: 'role', conflict: 'both', side: null, left: rival, right: i.guid, base: null });
    item.leftBy = head(heads.left, rival, 'x');
    item.rightBy = i.rightBy;
  }
  // «A into B» here and «B into A» there: each is fine alone
  for (const g of cycles(settle(plan, {}).facts)) { const i = items.find((q) => q.guid === g && q.slot === 'c:parent_id'); if (i && i.conflict === null) { i.conflict = 'cycle'; i.side = null; } }
  return plan;
}

function mainRoles(...models: Model[]): (role: string) => boolean {
  const out = new Set<string>();
  for (const m of models) for (const r of m.layer.eventRoles) if (r.isMain) out.add(r.ref.recId < FIRST_USER_ID ? String(r.ref.recId) : JSON.stringify(ref(r.meta!.guid)));
  return (role) => out.has(role);
}
function cycles(facts: Facts): string[] {
  const up = (g: string): string | undefined => { const v = facts.get(g)?.get('c:parent_id'); return v ? refsIn(v)[0] : undefined; };
  return [...facts.keys()].filter((g) => { let at = up(g); for (let n = 0; at !== undefined && n < 100; n++) { if (at === g) return true; at = up(at); } return false; });
}

/** Two texts one under the other; null when the fact is not a single text. */
export function bothTexts(l: string | null, r: string | null): string | null {
  const text = (v: string | null): Record<string, unknown> | null => { const x = v === null ? null : (JSON.parse(v) as unknown); return Array.isArray(x) && x.length === 1 && typeof (x[0] as { s?: unknown } | null)?.s === 'string' ? (x[0] as Record<string, unknown>) : null; };
  const [a, b] = [text(l), text(r)];
  return a && b ? JSON.stringify([{ ...a, s: `${String(a.s)}\r\n\r\n${String(b.s)}` }]) : null;
}

export type Choices = Readonly<Record<string, Choice>>;
export const sideOf = (i: Item, choices: Choices): Choice | null => choices[i.id] ?? i.side;
export interface Settled { facts: Facts; open: Item[]; /** What still stands in the way, in the user's words. */ problems: { guid: string; text: string }[] }

/** The tree the choices lead to. While conflicts are open the left side stands in for them. */
export function settle(plan: Plan, choices: Choices): Settled {
  const out: Facts = new Map([...plan.left].map(([g, s]) => [g, new Map(s)]));
  const open: Item[] = [];
  const team = new Map<string, string[]>();
  for (const [g, l] of plan.follows) team.set(l, [...(team.get(l) ?? []), g]);
  const withTeam = (g: string, seen = new Set<string>()): string[] => { if (seen.has(g)) return []; seen.add(g); return [g, ...(team.get(g) ?? []).flatMap((x) => withTeam(x, seen))]; };
  const bring = (g: string): void => { for (const x of withTeam(g)) if (!out.has(x) && plan.right.has(x)) out.set(x, new Map(plan.right.get(x)!)); };
  const drop = (g: string): void => { for (const x of withTeam(g)) out.delete(x); };
  for (const i of plan.items) {
    const side = sideOf(i, choices);
    if (side === null) { open.push(i); continue; }
    if (side === 'left') { if (i.kind === 'delete' && i.left === null) drop(i.guid); continue; }
    if (i.kind === 'role') {
      // who is in the event on both sides only changes roles
      const roleOf = (g: string): string | undefined => plan.right.get(g)?.get('c:er_id');
      if (roleOf(i.left!) !== undefined && roleOf(i.left!) !== plan.left.get(i.left!)?.get('c:er_id') && out.has(i.left!)) out.get(i.left!)!.set('c:er_id', roleOf(i.left!)!); else drop(i.left!);
      if (roleOf(i.right!) !== undefined && out.has(i.right!)) out.get(i.right!)!.set('c:er_id', roleOf(i.right!)!); else bring(i.right!);
    } else if (i.slot === 'x' && i.kind !== 'value') { if (i.right === null) drop(i.guid); else bring(i.guid); } else {
      const v = side === 'both' ? bothTexts(i.left, i.right) ?? i.right : i.right;
      const slots = out.get(i.guid);
      if (!slots) continue;
      if (v === null) slots.delete(i.slot); else slots.set(i.slot, v);
    }
  }
  tidy(out, plan);
  return { facts: out, open, problems: problemsOf(plan, out) };
}

/** Nothing may point at a record that is not there: the other side's value steps in when it can. One main photo each; groups of places named the same way. */
function tidy(facts: Facts, plan: Plan): void {
  const whole = (s: string, v: string): boolean => !(s.length === 34 && s.startsWith('f:') && !facts.has(s.slice(2))) && refsIn(v).every((r) => facts.has(r));
  const instead = (g: string, s: string, v: string): string | undefined => [plan.left, plan.right].map((f) => f.get(g)?.get(s)).find((x) => x !== undefined && x !== v && whole(s, x));
  for (let again = true; again;) {
    again = false;
    for (const [g, slots] of facts) {
      const role = tableOf(slots.get('x')) === RecTable.Participation ? slots.get('c:er_id') : undefined;
      if (role !== undefined && !whole('c:er_id', role)) { const v = instead(g, 'c:er_id', role); if (v !== undefined) slots.set('c:er_id', v); }
      const need = [slots.get('x')!, ...(tableOf(slots.get('x')) === RecTable.Participation ? [slots.get('c:er_id') ?? ''] : [])];
      if (need.some((v) => refsIn(v).some((r) => !facts.has(r)))) { facts.delete(g); again = true; continue; }
      for (const [s, v] of slots) if (s !== 'c:group' && !whole(s, v)) { const o = instead(g, s, v); if (o === undefined) slots.delete(s); else slots.set(s, o); }
    }
  }
  const main = new Set<string>();
  const group = new Map<string, string>();
  const root = (g: string): string => { let r = g; while (group.has(r) && group.get(r) !== r) r = group.get(r)!; return r; };
  const grouped: string[] = [];
  for (const [g, slots] of facts) {
    if (tableOf(slots.get('x')) === RecTable.DocumentLink && slots.get('c:ismain') === '1') { const at = refsIn(slots.get('x')!).at(-1)!; if (main.has(at)) slots.delete('c:ismain'); else main.add(at); }
    const v = slots.get('c:group');
    if (v) { grouped.push(g); const [x, y] = [root(g), root(refsIn(v)[0]!)]; if (x !== y) group.set(x, y); }
  }
  const members = new Map<string, string[]>();
  for (const g of grouped) members.set(root(g), [...(members.get(root(g)) ?? []), g]);
  for (const list of members.values()) { const first = [...list].sort()[0]!; for (const g of list) if (list.length < 2) facts.get(g)!.delete('c:group'); else facts.get(g)!.set('c:group', JSON.stringify(ref(first))); }
}

function problemsOf(plan: Plan, facts: Facts): Settled['problems'] {
  const out: Settled['problems'] = cycles(facts).slice(0, 1).map((guid) => ({ guid, text: 'Место оказалось внутри самого себя' }));
  const count = new Map<string, number>();
  const pairs = new Set<string>();
  for (const [g, slots] of facts) {
    const x = slots.get('x')!;
    if (tableOf(x) !== RecTable.Participation) continue;
    const role = slots.get('c:er_id')!;
    const max = plan.limits(role);
    const k = `${ends(x)[0]} ${role}`;
    count.set(k, (count.get(k) ?? 0) + 1);
    if (max !== null && count.get(k)! > max && !tooManyBefore(plan, ends(x)[0], role, max)) out.push({ guid: g, text: 'Роль, рассчитанная на одного, досталась нескольким' });
    if (pairs.has(x)) out.push({ guid: g, text: 'Человек оказался в событии дважды' });
    pairs.add(x);
  }
  return out;
}
/** A tree may have had two fathers at a birth before anybody merged it. */
function tooManyBefore(plan: Plan, event: string, role: string, max: number): boolean {
  let n = 0;
  for (const s of plan.left.values()) if (s.get('c:er_id') === role && ends(s.get('x')!)[0] === event) n++;
  return n > max;
}
