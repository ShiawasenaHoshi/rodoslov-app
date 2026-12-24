import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { F } from '../../model/fields.ts';
import { RecTable } from '../atdb/rec-tables.ts';
import { diffFacts, readFacts, refsIn } from './facts.ts';
import { isRich } from './schema.ts';
import type { FactChange, Facts } from './facts.ts';

export type AuthorKind = 'human' | 'ai' | 'program' | 'unknown';
/** card: typed in the window; confirm: a human vouched for a value; outside: found on opening. */
export type How = 'card' | 'assistant' | 'confirm' | 'merge' | 'import' | 'outside';
export interface Signature { kind: AuthorKind; name: string; /** Tells namesakes apart. */ id?: string | null; how: How; note?: string | null }
export const UNKNOWN: Signature = { kind: 'unknown', name: '', how: 'outside' };

export interface ChangeRow {
  id: string; guid: string; slot: string; parent: string | null; parent2: string | null;
  kind: AuthorKind; name: string; author: string | null; at: string; how: How; old: string | null; new: string | null; note: string | null;
}
export type Heads = Map<string, Map<string, ChangeRow>>;

export const allChanges = (db: DatabaseSync): ChangeRow[] => db.prepare('SELECT * FROM rodoslov_changes ORDER BY at, rowid').all() as unknown as ChangeRow[];

/** The last change of every fact that has any. */
export function headsOf(rows: readonly ChangeRow[]): Heads {
  const fact = new Map(rows.map((r) => [r.id, `${r.guid} ${r.slot}`]));
  // a parent is an earlier change of the same fact; one row cannot retire another fact's
  const parents = new Set(rows.flatMap((r) => [r.parent, r.parent2].filter((p) => p !== null && fact.get(p) === `${r.guid} ${r.slot}`)));
  const out: Heads = new Map();
  for (const r of rows) {
    if (parents.has(r.id)) continue;
    let slots = out.get(r.guid);
    if (!slots) out.set(r.guid, slots = new Map());
    slots.set(r.slot, r);
  }
  return out;
}

export interface HumanFact { change: FactChange; set: ChangeRow }
/** An assistant's edit would change what a human has set. */
export class HumanFactError extends Error {
  override name = 'HumanFactError';
  readonly facts: readonly HumanFact[];
  constructor(facts: readonly HumanFact[]) {
    super(`${facts.length} value(s) were set by a human`);
    this.facts = facts;
  }
}

/** How a place's levels are shown and where a type stands in a list: these change by themselves with other edits. */
const FOLLOWS: ReadonlySet<string> = new Set(['c:maskfull', 'c:maskshort', 'c:ord', 'c:et_ord', 'c:group']);
/** Of the changes, those that touch a fact last set by a human, with who set it. */
export function humanFacts(changes: readonly FactChange[], heads: Heads): HumanFact[] {
  const removed = removedByHuman(changes, heads);
  return changes.flatMap((change) => {
    if (FOLLOWS.has(change.slot)) return [];
    const back = removed.get(change);
    if (back) return [{ change, set: back }];
    const slots = heads.get(change.guid);
    if (!slots) return [];
    // with a deleted object go all its facts
    const hit = change.slot === 'x' && change.new === null ? [...slots.values()] : [slots.get(change.slot)];
    return hit.filter((r): r is ChangeRow => r?.kind === 'human').map((set) => ({ change, set }));
  });
}

const LINKS: ReadonlySet<number> = new Set([RecTable.Participation, RecTable.Citation, RecTable.DocumentLink, RecTable.TaskLink]);
const ONCE: ReadonlySet<number> = new Set([1, 2]);
const WEDDINGS: ReadonlySet<number> = new Set([3, 37, 31]);
const NAME = [F.Surname, F.Name, F.Patronymic] as const;
/** New links, people and family events that say again what a human has taken out: they have new guids, but it is the same statement. */
function removedByHuman(changes: readonly FactChange[], heads: Heads): Map<FactChange, ChangeRow> {
  const out = new Map<FactChange, ChangeRow>();
  const fresh = changes.filter((c) => c.slot === 'x' && c.old === null && c.new !== null);
  if (fresh.length === 0) return out;
  const table = (x: string): number => (JSON.parse(x) as [number])[0];
  /** Event → who took part. */
  const people = (parts: readonly string[]): Map<string, string[]> => {
    const m = new Map<string, string[]>();
    for (const x of parts) if (table(x) === RecTable.Participation) { const [e, p] = refsIn(x) as [string, string]; m.set(e, [...(m.get(e) ?? []), p]); }
    return m;
  };
  /** One person's events of a type may be many, except a birth and a death; what two people share is named by its type and them. */
  const shared = (x: string, who: readonly string[] | undefined): string | null => {
    const type = (JSON.parse(x) as unknown[])[1] as number;
    if (!who || (who.length < 2 && !ONCE.has(type))) return null;
    return `${WEDDINGS.has(type) ? 'wedding' : x} ${[...who].sort().join(' ')}`;
  };
  /** A person is known by the whole name. */
  const nameOf = (slots: (slot: string) => string | null | undefined): string | null => {
    const parts = NAME.map((f) => { const v = slots(`f:${f}`); return v ? (JSON.parse(v) as { s?: unknown }[]).map((r) => String(r.s ?? '').trim().toLowerCase()).join('|') : ''; });
    return parts.filter(Boolean).length > 1 ? parts.join(' ') : null;
  };
  const gone: { guid: string; x: string; by: ChangeRow }[] = [];
  const persons = new Map<string, ChangeRow>();
  for (const [guid, slots] of heads) {
    const by = slots.get('x');
    if (by?.kind !== 'human' || by.new !== null || !by.old?.startsWith('{')) continue;
    const was = JSON.parse(by.old) as Record<string, string | undefined>;
    if (!was.x) continue;
    gone.push({ guid, x: was.x, by });
    if (table(was.x) === RecTable.Person) { const n = nameOf((s) => was[s]); if (n) persons.set(n, by); }
  }
  const links = new Map<string, ChangeRow>(), events = new Map<string, ChangeRow>();
  const before = people(gone.map((g) => g.x)), now = people(fresh.map((c) => c.new!));
  for (const { guid, x, by } of gone) {
    if (LINKS.has(table(x))) links.set(x, by);
    if (table(x) === RecTable.Event) { const k = shared(x, before.get(guid)); if (k) events.set(k, by); }
  }
  const values = new Map(changes.map((c) => [`${c.guid} ${c.slot}`, c.new]));
  for (const c of fresh) {
    const n = persons.size > 0 && table(c.new!) === RecTable.Person ? nameOf((s) => values.get(`${c.guid} ${s}`)) : null;
    if (n && persons.has(n)) { out.set(c, persons.get(n)!); continue; }
    const k = table(c.new!) === RecTable.Event ? shared(c.new!, now.get(c.guid)) : null;
    const by = links.get(c.new!) ?? (k === null ? undefined : events.get(k));
    if (by) out.set(c, by);
  }
  return out;
}

const INSERT = `INSERT INTO rodoslov_changes (id, guid, slot, parent, parent2, kind, name, author, at, how, old, new, note)
  VALUES (:id, :guid, :slot, :parent, :parent2, :kind, :name, :author, :at, :how, :old, :new, :note)`;
export function insertChange(db: DatabaseSync, r: ChangeRow): void { db.prepare(INSERT).run({ ...r }); }
export const newId = (): string => randomBytes(12).toString('hex');

export interface SignOptions {
  /** The human who agreed to an assistant changing human facts signs those; without it such an edit is refused. */
  agreed?: Signature;
  /** Second parent of a change, for merging. */
  other?: (c: FactChange) => string | null;
  /** Signature of a single change when it differs from the common one; null leaves it unsigned. */
  each?: (c: FactChange) => Signature | null | undefined;
}
/** Writes down who made the difference between two states. Runs inside the edit's own transaction, so undo takes both back. */
export function signChanges(db: DatabaseSync, before: Facts, after: Facts, by: Signature, now: Date, opts: SignOptions = {}): FactChange[] {
  const changes = diffFacts(before, after);
  if (changes.length === 0) return changes;
  const heads = headsOf(allChanges(db));
  const human = by.kind === 'ai' ? humanFacts(changes, heads) : [];
  if (human.length > 0 && !opts.agreed) throw new HumanFactError(human);
  const decided = new Set(human.map((h) => h.change));
  const put = db.prepare(INSERT);
  for (const c of changes) {
    // what an import brings has no known author, and a fact without a change says just that
    if (by.how === 'import' && by.kind === 'unknown' && !before.has(c.guid)) continue;
    const own = opts.each?.(c);
    if (own === null) continue;
    const s = own ?? (decided.has(c) ? opts.agreed! : by);
    put.run({
      id: newId(), guid: c.guid, slot: c.slot, parent: heads.get(c.guid)?.get(c.slot)?.id ?? null, parent2: opts.other?.(c) ?? null,
      kind: s.kind, name: s.name, author: s.id ?? null, at: now.toISOString(), how: s.how, old: c.old, new: c.new, note: s.note ?? null,
    });
  }
  return changes;
}

/** Runs an edit and signs what it changed; in an `.atdb`, which has no place for signatures, just runs it. */
export function signed<R>(db: DatabaseSync, by: Signature, now: Date, opts: SignOptions, fn: () => R): R {
  if (!isRich(db)) return fn();
  const before = readFacts(db);
  const out = fn();
  signChanges(db, before, readFacts(db), by, now, opts);
  return out;
}

export interface Author { kind: AuthorKind; name: string; /** The copy of Rodoslov a human worked in. */ id?: string; at: string; how: How; note?: string }
/** Who set each value: object guid → slot → the last change. A value that is not here came with an import. */
export function authorsIn(file: string): Record<string, Record<string, Author>> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out: Record<string, Record<string, Author>> = {};
    for (const [guid, slots] of headsOf(allChanges(db))) out[guid] = Object.fromEntries([...slots].map(([s, r]) => [s, { kind: r.kind, name: r.name, ...(r.author ? { id: r.author } : {}), at: r.at, how: r.how, ...(r.note ? { note: r.note } : {}) }]));
    return out;
  } finally {
    db.close();
  }
}
/** Rows of one edit share their time. */
export function agreedLastIn(file: string): boolean {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare("SELECT 1 FROM rodoslov_changes WHERE at = (SELECT at FROM rodoslov_changes ORDER BY rowid DESC LIMIT 1) AND kind = 'human' AND how = 'assistant' LIMIT 1").get() !== undefined;
  } finally { db.close(); }
}
/** Every change of one object, newest first. */
export function historyOf(file: string, guid: string): ChangeRow[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare('SELECT * FROM rodoslov_changes WHERE guid = ? ORDER BY at DESC, rowid DESC').all(guid) as unknown as ChangeRow[]; } finally { db.close(); }
}
export const confirmIn = (db: DatabaseSync, guid: string, slots: readonly string[] | null, by: Signature, now: Date): number => (isRich(db) ? confirmFacts(db, readFacts(db), guid, slots, by, now) : 0);

/** A human vouches for values as they are; `slots` left out means every fact of the object. */
export function confirmFacts(db: DatabaseSync, facts: Facts, guid: string, slots: readonly string[] | null, by: Signature, now: Date): number {
  const have = facts.get(guid);
  if (!have) return 0;
  const heads = headsOf(allChanges(db)).get(guid);
  let n = 0;
  for (const slot of slots ?? have.keys()) {
    const v = have.get(slot);
    const head = heads?.get(slot);
    if (v === undefined || head?.kind === 'human') continue;
    insertChange(db, { id: newId(), guid, slot, parent: head?.id ?? null, parent2: null, kind: by.kind, name: by.name, author: by.id ?? null, at: now.toISOString(), how: 'confirm', old: v, new: v, note: by.note ?? null });
    n++;
  }
  return n;
}
