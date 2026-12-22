import { DatabaseSync } from 'node:sqlite';
import { WorkspaceError } from './errors.ts';

export type Actor = 'owner' | 'agent';

/**
 * Effect chains: an op with `undoes = null` starts a chain; an op with `undoes = X` (undo or redo;
 * a redo is an undo of an undo) joins X's chain. Within a chain ops are ordered by id and only the
 * last one is live: `undoneBy` is the id of the next op in the chain.
 * `undoneBy === null` <=> X is the latest action on its effect chain (for a normal op or redo:
 * the effect is in place; for an undo: the removal is in place).
 */
export interface OpRecord {
  id: number;
  at: string;
  actor: Actor;
  kind: string;
  summary: string;
  undoes: number | null;
  undoneBy: number | null;
  /** Structured operation arguments (JSON); never user-entered text, to keep history free of personal data. */
  params: unknown | null;
}

/** Journal schema version, stored in PRAGMA user_version. */
export const JOURNAL_VERSION = 1;

/** `p` is a schema prefix: '' for a standalone journal connection, 'journal.' when attached. */
export const schemaSql = (p: string): string => `CREATE TABLE IF NOT EXISTS ${p}ops (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('owner', 'agent')),
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  changeset BLOB NOT NULL,
  undoes INTEGER REFERENCES ops(id),
  undone_by INTEGER REFERENCES ops(id),
  params TEXT
)`;

/**
 * Creates the ops table if needed and upgrades older journals. Version 0 journals were written by
 * early builds without `ops.params`.
 */
export function ensureJournalSchema(db: DatabaseSync, p: string): void {
  db.exec(schemaSql(p));
  const version = (db.prepare(`PRAGMA ${p}user_version`).get() as { user_version: number }).user_version;
  if (version > JOURNAL_VERSION) {
    throw new WorkspaceError(`journal schema version ${version} is newer than supported ${JOURNAL_VERSION}`);
  }
  if (version === JOURNAL_VERSION) return;
  const cols = db.prepare(`PRAGMA ${p}table_info(ops)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === 'params')) db.exec(`ALTER TABLE ${p}ops ADD COLUMN params TEXT`);
  db.exec(`PRAGMA ${p}user_version = ${JOURNAL_VERSION}`);
}

type Row = {
  id: number;
  at: string;
  actor: Actor;
  kind: string;
  summary: string;
  undoes: number | null;
  undone_by: number | null;
  params: string | null;
};

const toRecord = (r: Row): OpRecord => ({
  id: r.id,
  at: r.at,
  actor: r.actor,
  kind: r.kind,
  summary: r.summary,
  undoes: r.undoes,
  undoneBy: r.undone_by,
  params: r.params === null ? null : (JSON.parse(r.params) as unknown),
});

const COLS = 'id, at, actor, kind, summary, undoes, undone_by, params';

export function openJournal(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    ensureJournalSchema(db, '');
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export function insertOp(
  db: DatabaseSync,
  p: string,
  op: {
    at: string;
    actor: Actor;
    kind: string;
    summary: string;
    changeset: Uint8Array;
    undoes: number | null;
    params?: unknown;
  },
): OpRecord {
  const params = op.params === undefined ? null : JSON.stringify(op.params);
  const res = db
    .prepare(`INSERT INTO ${p}ops (at, actor, kind, summary, changeset, undoes, params) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(op.at, op.actor, op.kind, op.summary, op.changeset, op.undoes, params);
  return getOp(db, p, Number(res.lastInsertRowid))!;
}

export function getOp(db: DatabaseSync, p: string, id: number): OpRecord | undefined {
  const r = db.prepare(`SELECT ${COLS} FROM ${p}ops WHERE id = ?`).get(id) as Row | undefined;
  return r && toRecord(r);
}

export function getChangeset(db: DatabaseSync, p: string, id: number): Uint8Array {
  const r = db.prepare(`SELECT changeset FROM ${p}ops WHERE id = ?`).get(id) as { changeset: Uint8Array } | undefined;
  if (!r) throw new Error(`no op ${id}`);
  return r.changeset;
}

export function setUndoneBy(db: DatabaseSync, p: string, id: number, by: number | null): void {
  db.prepare(`UPDATE ${p}ops SET undone_by = ? WHERE id = ?`).run(by, id);
}

export function listOps(db: DatabaseSync, p: string): OpRecord[] {
  return (db.prepare(`SELECT ${COLS} FROM ${p}ops ORDER BY id`).all() as Row[]).map(toRecord);
}

export function countOps(db: DatabaseSync, p: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${p}ops`).get() as { n: number }).n;
}

/** The live (last) op of the effect chain containing `opId`. */
export function liveOfChain(db: DatabaseSync, p: string, opId: number): number {
  let id = opId;
  for (let next = getOp(db, p, id)?.undoneBy ?? null; next !== null; next = getOp(db, p, id)?.undoneBy ?? null) id = next;
  return id;
}

/** Recomputes `undone_by` for the effect chain containing `opId` (next op in the chain, or null). */
export function recomputeChain(db: DatabaseSync, p: string, opId: number): void {
  const rows = db.prepare(`SELECT id, undoes, undone_by FROM ${p}ops ORDER BY id`).all() as {
    id: number;
    undoes: number | null;
    undone_by: number | null;
  }[];
  const root = new Map<number, number>();
  for (const r of rows) root.set(r.id, r.undoes === null ? r.id : root.get(r.undoes)!);
  const chainRoot = root.get(opId);
  const chain = rows.filter((r) => root.get(r.id) === chainRoot);
  chain.forEach((r, i) => {
    const want = chain[i + 1]?.id ?? null;
    if (want !== r.undone_by) setUndoneBy(db, p, r.id, want);
  });
}

/** Number of journaled operations in a journal file. */
export function countOpsInJournal(path: string): number {
  const db = openJournal(path);
  try {
    return countOps(db, '');
  } finally {
    db.close();
  }
}
