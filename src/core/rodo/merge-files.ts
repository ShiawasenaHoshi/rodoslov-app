import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { openAtdb } from '../atdb/open.ts';
import { readGeneryLayer } from '../atdb/read-layer.ts';
import { RecTable } from '../atdb/rec-tables.ts';
import { Model } from '../../model/model.ts';
import { guidTitle } from '../../model/fact-text.ts';
import { pathKey } from '../../model/paths.ts';
import { isRodo } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { BASE_FILE } from '../project/project.ts';
import { lockedCopy, sameFile } from '../workspace/export.ts';
import { bakPathFor, sidecarFor } from '../workspace/session.ts';
import { each } from './container.ts';
import { readFacts, refsIn, SPECS, stateId } from './facts.ts';
import type { Facts } from './facts.ts';
import { takeTree, writeTreeAs } from './file.ts';
import type { Take } from './file.ts';
import { planMerge, same, settle } from './merge.ts';
import type { Choices, Plan, Settled, Side } from './merge.ts';
import { tableOf } from './pair.ts';
import type { Paired } from './pair.ts';
import { addLineages, addRichTables, isRich, lineagesOf } from './schema.ts';
import { allChanges, insertChange, newId } from './sign.ts';
import type { ChangeRow, Signature } from './sign.ts';
import { storeFor } from './store.ts';
import type { ScanStore } from './store.ts';
import { writeFacts } from './write-facts.ts';
import type { Extra } from './write-facts.ts';

/** Merges two files into a third. The sources are only read: everything happens on copies in a temporary folder. */

interface Opened extends Side { file: string; tree: string; store: ScanStore; /** Document guid → its path in `store`. */ from: Map<string, string> }
export type Answers = Readonly<Record<string, string | null>>;
export interface MergeResult { missing: string[]; renamed: { from: string; to: string }[]; signatures: number }

function edit<T>(tree: string, fn: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(tree);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA recursive_triggers = ON; BEGIN IMMEDIATE');
    const out = fn(db);
    db.exec('COMMIT');
    return out;
  } finally {
    db.close();
  }
}
async function copyTree(file: string, to: string): Promise<void> {
  if (isRodo(file)) { await takeTree(file, new Date(), (tree) => copyFile(tree, to)); return; }
  openAtdb(file).close();
  await lockedCopy(file, to);
}
function read(tree: string): { model: Model; facts: Facts; changes: ChangeRow[]; lineages: Set<string> } {
  const h = openAtdb(tree);
  try {
    const twice = h.db.prepare('SELECT 1 FROM Recs GROUP BY guid HAVING COUNT(*) > 1 LIMIT 1').get();
    if (twice) throw new ProjectError('two records share one guid; such a tree cannot be merged');
    const facts = readFacts(h.db);
    const rich = isRich(h.db);
    // an .atdb is its own beginning: whoever converted or merged exactly this state knows all of it
    return { model: new Model(readGeneryLayer(h)), facts, changes: rich ? allChanges(h.db) : [], lineages: new Set(rich ? lineagesOf(h.db) : [stateId(facts)]) };
  } finally {
    h.close();
  }
}
async function hashAll(store: ScanStore, model: Model): Promise<{ hashes: Map<string, string>; from: Map<string, string> }> {
  const docs = model.layer.documents;
  const byPath = new Map<string, Promise<string | null>>();
  const all = await each(docs, 8, (d) => { let h = byPath.get(d.path); if (!h) byPath.set(d.path, h = store.sha256(d.path)); return h; });
  const hashes = new Map<string, string>(), from = new Map<string, string>();
  docs.forEach((d, i) => { from.set(d.meta.guid, d.path); if (all[i]) hashes.set(d.meta.guid, all[i]); });
  return { hashes, from };
}

export class MergeSession {
  readonly left: string;
  readonly right: string;
  /** The common earlier version in use, a file name to show; null when there is none. */
  readonly base: string | null;
  readonly sides: { readonly left: Side; readonly right: Side };
  private readonly dir: string;
  private readonly a: Opened;
  private readonly b: Opened;
  private readonly common: Paired | null;
  private readonly renamed: { from: string; to: string }[];

  private constructor(dir: string, a: Opened, b: Opened, base: { file: string; tree: Paired } | null, renamed: { from: string; to: string }[]) {
    [this.dir, this.a, this.b, this.common, this.renamed] = [dir, a, b, base?.tree ?? null, renamed];
    [this.left, this.right, this.base, this.sides] = [a.file, b.file, base?.file ?? null, { left: a, right: b }];
  }

  /** `base`: an earlier version both come from; left out, it is looked for beside the two files. */
  static async open(left: string, right: string, base?: string): Promise<MergeSession> {
    if (await sameFile(left, right)) throw new ProjectError('both sides are the same file');
    const dir = await mkdtemp(join(tmpdir(), 'rodoslov-merge-'));
    const stores: ScanStore[] = [];
    try {
      const side = async (file: string, name: string): Promise<{ tree: string; store: ScanStore }> => {
        const tree = join(dir, name);
        await copyTree(file, tree);
        const store = await storeFor(file);
        stores.push(store);
        return { tree, store };
      };
      const l = await side(left, 'left.sqlite'), r = await side(right, 'right.sqlite');
      const one = read(l.tree), first = read(r.tree);
      const ours = await hashAll(l.store, one.model);
      const theirs = await hashAll(r.store, first.model);
      const { split, renamed } = await setApart(r.tree, one.model, ours.hashes, first, theirs, l.store, r.store);
      // the scans keep their old paths in the right store, whatever the documents are called now
      const move = <V>(m: Map<string, V>): Map<string, V> => new Map([...m].map(([g, v]) => [split.get(g) ?? g, v]));
      const two = split.size > 0 || renamed.length > 0 ? read(r.tree) : first;
      const a: Opened = { ...one, ...l, ...ours, file: left };
      const b: Opened = { ...two, ...r, hashes: move(theirs.hashes), from: move(theirs.from), file: right, lineages: first.lineages };
      const baseFile = base ?? await findBase(dir, a, b);
      let common: { file: string; tree: Paired } | null = null;
      if (baseFile) {
        const tree = join(dir, 'base.sqlite');
        await copyTree(baseFile, tree);
        const x = read(tree);
        // two files under one record since then: the base cannot say which is meant
        for (const [g, slots] of x.facts) if (split.has(g) || refsIn(slots.get('x')!).some((d) => split.has(d))) x.facts.delete(g);
        common = { file: baseFile, tree: { model: x.model, facts: x.facts, hashes: new Map() } };
      }
      return new MergeSession(dir, a, b, common, renamed);
    } catch (e) {
      for (const s of stores) await s.close();
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
  async close(): Promise<void> {
    await this.a.store.close();
    await this.b.store.close();
    await rm(this.dir, { recursive: true, force: true });
  }

  plan(answers: Answers = {}): Plan { return planMerge(this.a, this.b, this.common, answers); }

  async create(target: string, plan: Plan, choices: Choices, by: Signature, opts: { replace?: boolean; progress?: (done: number, all: number) => void } = {}): Promise<MergeResult> {
    for (const f of [this.left, this.right]) if (await sameFile(target, f)) throw new ProjectError('the target is one of the merged files');
    const done = settle(plan, choices);
    if (done.open.length > 0) throw new ProjectError(`${done.open.length} conflict(s) are not resolved`);
    if (done.problems.length > 0) throw new ProjectError(`the choices contradict each other: ${done.problems[0]!.text}: ${guidTitle([this.a.model, this.b.model], done.problems[0]!.guid)}`);
    const tree = join(this.dir, 'result.sqlite');
    await rm(tree, { force: true });
    await copyFile(this.a.tree, tree);
    const rich = isRodo(target);
    const src = new DatabaseSync(this.b.tree, { readOnly: true });
    try {
      edit(tree, (db) => {
        writeFacts(db, plan.left, done.facts, extraFrom(src));
        if (!rich) return;
        if (!isRich(db)) addRichTables(db, [...this.a.lineages][0]!);
        addLineages(db, this.b.lineages);
        joinHistories(db, plan, choices, done, by, new Date());
      });
    } finally {
      src.close();
    }
    const lost = await writeTreeAs(tree, this.a.store, target, { ...opts, take: await this.scans(plan, done.facts) });
    const paths = new Set([...done.facts.values()].flatMap((s) => (s.has('c:path') ? [JSON.parse(s.get('c:path')!) as string] : [])));
    return { missing: lost.missing, signatures: lost.signatures, renamed: this.renamed.filter((r) => paths.has(r.to)) };
  }

  /** Which file goes under which path of the result. */
  private async scans(plan: Plan, facts: Facts): Promise<Take[]> {
    const theirs = new Map([...this.b.from].map(([g, p]) => [plan.map.get(g) ?? g, { path: p, sha: this.b.hashes.get(g) }]));
    // the same scan in both files, and ours is damaged: theirs may be whole
    const spoilt = new Set<string>();
    const shared = [...this.a.hashes].filter(([g, sha]) => facts.has(g) && theirs.get(g)?.sha === sha);
    await each(shared, 6, async ([g]) => {
      const [x, y] = [this.a.from.get(g)!, theirs.get(g)!.path];
      if (!(await sameInside(this.a.store, x, this.b.store, y)) && !(await this.a.store.intact(x)) && await this.b.store.intact(y)) spoilt.add(g);
    });
    const out = new Map<string, Take & { sha: string | null }>();
    for (const [guid, slots] of facts) {
      if (tableOf(slots.get('x')) !== RecTable.Document) continue;
      const to = JSON.parse(slots.get('c:path') ?? '""') as string;
      const mine = this.a.hashes.get(guid), other = theirs.get(guid);
      const pick = mine !== undefined && !spoilt.has(guid) ? { store: this.a.store, from: this.a.from.get(guid)!, sha: mine } : other?.sha !== undefined ? { store: this.b.store, from: other.path, sha: other.sha } : null;
      if (!pick) continue;
      const there = out.get(pathKey(to));
      if (there && there.sha !== pick.sha) throw new ProjectError(`two different scans would be called ${to}`);
      if (!there) out.set(pathKey(to), { ...pick, to });
    }
    // files no document names are somebody's too
    for (const p of await this.a.store.list()) if (!out.has(pathKey(p))) out.set(pathKey(p), { store: this.a.store, from: p, to: p, sha: null });
    const named = new Set([...this.b.from.values()].map(pathKey));
    for (const p of await this.b.store.list()) {
      if (named.has(pathKey(p))) continue;
      const there = out.get(pathKey(p));
      if (there && (await there.store.sha256(there.from)) === (await this.b.store.sha256(p))) continue;
      const to = there ? freeName(p, (x) => out.has(pathKey(x))) : p;
      out.set(pathKey(to), { store: this.b.store, from: p, to, sha: null });
    }
    return [...out.values()];
  }
}

/** Packed alike to the last byte: then neither copy is better, and there is no need to unpack them. */
async function sameInside(a: ScanStore, x: string, b: ScanStore, y: string): Promise<boolean> {
  const [p, q] = [a.packed(), b.packed()];
  const [f, g] = [p?.file(x), q?.file(y)];
  if (!p || !q || !f || !g || !p.has(x) || !q.has(y)) return false;
  try { return (await p.entry(f.entry))!.equals((await q.entry(g.entry))!); } catch { return false; }
}

function freeName(path: string, taken: (p: string) => boolean): string {
  const ext = extname(path), stem = path.slice(0, path.length - ext.length);
  for (let n = 2; ; n++) { const p = `${stem} (${n})${ext}`; if (!taken(p)) return p; }
}

/**
 * Different scans must not meet: a name taken on the left by another scan changes in the right copy, and a document that is one record
 * with two different files becomes two records. The new guid follows from the content, so merging again finds the same one.
 */
async function setApart(tree: string, left: Model, leftHash: ReadonlyMap<string, string>, right: { model: Model; facts: Facts }, theirs: { hashes: Map<string, string> }, a: ScanStore, b: ScanStore):
Promise<{ split: Map<string, string>; renamed: { from: string; to: string }[] }> {
  const split = new Map<string, string>();
  const derived = (guid: string, sha: string): string => createHash('sha256').update(`${guid} ${sha}`).digest('hex').slice(0, 32);
  for (const [guid, sha] of theirs.hashes) { const h = leftHash.get(guid); if (h !== undefined && h !== sha) split.set(guid, derived(guid, sha)); }
  if (split.size > 0) {
    const docs = new Map([...split]);
    for (const [g, slots] of right.facts) {
      const x = slots.get('x')!;
      const doc = tableOf(x) === RecTable.Document ? undefined : refsIn(x).find((r) => docs.has(r));
      if (doc !== undefined) split.set(g, derived(g, theirs.hashes.get(doc)!));
    }
  }
  const names = new Map<string, string>();
  const listed = [...left.layer.documents.map((d) => d.path), ...await a.list(), ...right.model.layer.documents.map((d) => d.path), ...await b.list()];
  const taken = new Set(listed.map(pathKey));
  for (const d of right.model.layer.documents) {
    const sha = theirs.hashes.get(d.meta.guid);
    if (sha === undefined || names.has(d.path) || !a.has(d.path) || (await a.sha256(d.path)) === sha) continue;
    const to = freeName(d.path, (p) => taken.has(pathKey(p)));
    taken.add(pathKey(to));
    names.set(d.path, to);
  }
  if (split.size > 0 || names.size > 0) {
    edit(tree, (db) => {
      for (const [from, to] of names) db.prepare('UPDATE Documents SET path = ? WHERE path = ?').run(to, from);
      const guid = db.prepare('UPDATE Recs SET guid = ? WHERE guid = ?');
      for (const [from, to] of split) guid.run(Buffer.from(to, 'hex'), Buffer.from(from, 'hex'));
      if (!isRich(db)) return;
      const rows = db.prepare('UPDATE rodoslov_changes SET guid = ? WHERE guid = ?');
      const text = db.prepare('UPDATE rodoslov_changes SET old = REPLACE(old, ?, ?), new = REPLACE(new, ?, ?) WHERE old LIKE ? OR new LIKE ?');
      for (const [from, to] of split) { rows.run(to, from); text.run(from, to, from, to, `%${from}%`, `%${from}%`); }
    });
  }
  return { split, renamed: [...names].map(([from, to]) => ({ from, to })) };
}

/**
 * A version both files certainly come from: a backup of one of them that says exactly what the other one, its backup or its beginning says.
 * A mere backup will not do: it may be younger than the parting, and would pass one side's edits for the common state.
 */
async function findBase(dir: string, a: Opened, b: Opened): Promise<string | null> {
  if ([...a.lineages].some((l) => b.lineages.has(l))) return null;
  const near = async (s: Opened): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    for (const f of [bakPathFor(s.file), join(sidecarFor(s.file), BASE_FILE)]) {
      if (!existsSync(f)) continue;
      const tmp = join(dir, 'maybe.sqlite');
      try {
        await copyFile(f, tmp);
        // the backup of a .rodo is a .rodo under another name; its history already says more than it could
        const h = openAtdb(tmp);
        try { out.set(stateId(readFacts(h.db)), f); } finally { h.close(); }
      } catch { /* not a tree: no help */ } finally { await rm(tmp, { force: true }); }
    }
    return out;
  };
  const [x, y] = [await near(a), await near(b)];
  for (const [id, f] of x) if (b.lineages.has(id) || y.has(id)) return f;
  for (const [id, f] of y) if (a.lineages.has(id)) return f;
  return null;
}

/** Miniatures, dates and list positions of what comes from the right. */
function extraFrom(src: DatabaseSync): (guid: string) => Extra | null {
  const recs = new Map((src.prepare('SELECT rec_table AS t, rec_id AS id, lower(hex(guid)) AS g, di, de FROM Recs').all() as { t: number; id: number; g: string; di: SQLInputValue; de: SQLInputValue }[]).map((r) => [r.g, r]));
  const more: Readonly<Record<number, string>> = { [RecTable.Document]: 'preview, previewdate, previewprop', [RecTable.DocumentLink]: 'preview, previewdate', [RecTable.Participation]: 'e_ord, p_ord' };
  return (guid) => {
    const r = recs.get(guid);
    if (!r) return null;
    const cols = more[r.t];
    const row = cols ? (src.prepare(`SELECT ${cols} FROM ${SPECS.get(r.t)!.sql} WHERE id = ?`).get(r.id) as Record<string, SQLInputValue>) : {};
    return { row: { ...row }, di: r.di, de: r.de };
  };
}

/** Joins both histories so that every fact again has one last change, which says what the result says. */
function joinHistories(db: DatabaseSync, plan: Plan, choices: Choices, done: Settled, by: Signature, now: Date): void {
  const rows = allChanges(db);
  const known = new Set(rows.map((r) => r.id));
  for (const r of plan.rightChanges) if (!known.has(r.id)) { insertChange(db, r); rows.push(r); }
  const parents = new Set(rows.flatMap((r) => [r.parent, r.parent2]));
  const leaves = new Map<string, ChangeRow[]>();
  for (const r of rows) if (!parents.has(r.id)) { const k = `${r.guid} ${r.slot}`; leaves.set(k, [...(leaves.get(k) ?? []), r]); }

  const asked = new Set<string>();
  for (const i of plan.items) {
    const chosen = choices[i.id];
    if (chosen === undefined || (i.conflict === null && chosen === i.side)) continue;
    if (i.kind === 'role') for (const g of [i.left!, i.right!]) asked.add(plan.left.has(g) && plan.right.has(g) ? `${g} c:er_id` : `${g} x`); else asked.add(`${i.guid} ${i.slot}`);
  }
  // what goes with a record goes by the same decision
  const root = (g: string): string => { let r = g; for (let n = 0; plan.follows.has(r) && n < 100; n++) r = plan.follows.get(r)!; return r; };
  for (const g of plan.follows.keys()) if (asked.has(`${root(g)} x`)) asked.add(`${g} x`);

  const object = (g: string): string | null => { const s = plan.left.get(g) ?? plan.right.get(g); return s ? JSON.stringify(Object.fromEntries(s)) : null; };
  const settleFact = (guid: string, slot: string): void => {
    const key = `${guid} ${slot}`;
    const here = done.facts.get(guid);
    if (!here && slot !== 'x') return;
    const value = here?.get(slot) ?? null;
    const last = leaves.get(key) ?? [];
    const [l, r] = [plan.left.get(guid), plan.right.get(guid)];
    const apart = l && r ? !same(l.get(slot), r.get(slot)) : !here;
    if (!asked.has(key) && last.length <= 1 && (last[0] ? same(last[0].new, value) : !apart)) return;
    const agree = last.filter((x) => same(x.new, value));
    const author = agree.find((x) => x.kind === 'human') ?? agree.at(-1);
    const sign = asked.has(key) ? { kind: by.kind, name: by.name, author: by.id ?? null, at: now.toISOString(), note: by.note ?? null }
      // a value taken by itself stays its author's
      : author ? { kind: author.kind, name: author.name, author: author.author, at: author.at, note: author.note } : { kind: 'unknown' as const, name: '', author: null, at: now.toISOString(), note: null };
    insertChange(db, { id: newId(), guid, slot, parent: last[0]?.id ?? null, parent2: last[1]?.id ?? null, ...sign, how: 'merge', old: slot === 'x' ? (here ? null : object(guid)) : l?.get(slot) ?? null, new: value });
  };
  const all = new Set([...leaves.keys(), ...asked]);
  for (const [g, slots] of plan.left) { const r = plan.right.get(g); if (r) for (const s of new Set([...slots.keys(), ...r.keys()])) all.add(`${g} ${s}`); if (!done.facts.has(g)) all.add(`${g} x`); }
  for (const g of plan.right.keys()) if (!done.facts.has(g)) all.add(`${g} x`);
  for (const k of all) { const at = k.indexOf(' '); settleFact(k.slice(0, at), k.slice(at + 1)); }
}
