import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applyChangeset, ApplyConflictError } from '../journal/apply.ts';
import { invertChangeset, isEmptyChangeset, parseChangeset } from '../journal/changeset.ts';
import type { Changeset } from '../journal/changeset.ts';
import { sha256File } from '../hash.ts';
import { createProjectFromAtdb, openProject } from '../project/project.ts';
import type { Project } from '../project/project.ts';
import { move } from '../platform.ts';
import { WorkspaceError } from './errors.ts';
import { resolveOrderCollisions } from './order-collisions.ts';
import {
  countOps,
  ensureJournalSchema,
  getChangeset,
  getOp,
  insertOp,
  listOps,
  liveOfChain,
  openJournal,
  recomputeChain,
} from './journal-store.ts';
import type { Actor, OpRecord } from './journal-store.ts';

export type { Actor, OpRecord } from './journal-store.ts';

export const WORK_FILE = 'atdb/work.atdb';
export const JOURNAL_FILE = 'journal.sqlite';

export interface OpMeta {
  actor: Actor;
  kind: string;
  summary: string;
  /** Structured arguments stored as JSON in the journal; must not contain user-entered text. */
  params?: unknown;
}

export interface Workspace {
  project: Project;
  workFile: string;
  journalFile: string;
  /** No-op: every function opens and closes its own connections. */
  close(): void;
}

/**
 * A crashed writer can leave a hot rollback journal next to work.atdb. Read-only connections
 * cannot roll it back, so recover it once with a writable connection before anyone reads.
 */
function recoverHotJournal(workFile: string): void {
  if (!existsSync(`${workFile}-journal`)) return;
  const db = new DatabaseSync(workFile, { timeout: 5000 });
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
  } finally {
    db.close();
  }
}

async function attach(project: Project): Promise<Workspace> {
  const workFile = join(project.dir, WORK_FILE);
  const journalFile = join(project.dir, JOURNAL_FILE);
  const journal = openJournal(journalFile);
  try {
    const empty = countOps(journal, '') === 0;
    if (!existsSync(workFile)) {
      if (!empty) {
        throw new WorkspaceError(`${WORK_FILE} is missing but the journal has operations; restore it from backup`);
      }
      const tmp = `${workFile}.tmp-${process.pid}-${randomUUID()}`;
      try {
        await copyFile(project.baseFile, tmp);
        await chmod(tmp, 0o644);
        await move(tmp, workFile);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
    } else {
      recoverHotJournal(workFile);
      if (empty && (await sha256File(workFile)) !== project.base.sha256) {
        throw new WorkspaceError('journal is missing but the working copy has changes; restore journal.sqlite from backup');
      }
    }
  } finally {
    journal.close();
  }
  return { project, workFile, journalFile, close() {} };
}

export async function createWorkspace(atdbPath: string, projectDir: string, now?: Date, from?: string): Promise<Workspace> {
  return attach(await createProjectFromAtdb(atdbPath, projectDir, now, from));
}

export async function openWorkspace(projectDir: string): Promise<Workspace> {
  return attach(await openProject(projectDir));
}

const J = 'journal.';

/**
 * Opens work.atdb with journal.sqlite attached, so one BEGIN IMMEDIATE ... COMMIT covers both
 * files: SQLite commits a multi-file transaction atomically only in rollback-journal mode
 * (not WAL), so both files are required to use it.
 */
function openAttached(ws: Workspace, foreignKeys: boolean): DatabaseSync {
  const db = new DatabaseSync(ws.workFile, { timeout: 5000 });
  try {
    db.prepare('ATTACH DATABASE ? AS journal').run(ws.journalFile);
    ensureJournalSchema(db, J);
    for (const schema of ['main', 'journal']) {
      const mode = (db.prepare(`PRAGMA ${schema}.journal_mode`).get() as { journal_mode: string }).journal_mode;
      if (['wal', 'off', 'memory'].includes(mode.toLowerCase())) {
        throw new WorkspaceError(`${schema} database is in ${mode} journal mode; atomic multi-file commits need a rollback journal`);
      }
    }
    // Must be set before BEGIN: foreign_keys cannot change inside a transaction.
    db.exec(`PRAGMA foreign_keys = ${foreignKeys ? 'ON' : 'OFF'}`);
    // Genery runs with recursive triggers ON; forward operations must behave the same.
    if (foreignKeys) db.exec('PRAGMA recursive_triggers = ON');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

function rollbackQuietly(db: DatabaseSync): void {
  if (db.isTransaction) db.exec('ROLLBACK');
}

export function runOperation<T>(
  ws: Workspace,
  meta: OpMeta,
  fn: (db: DatabaseSync) => T,
  now: Date = new Date(),
): { result: T; op: OpRecord | null } {
  const db = openAttached(ws, true);
  try {
    // Session tracks main only, so journal writes never enter the changeset.
    const session = db.createSession();
    try {
      db.exec('BEGIN IMMEDIATE');
      const result = fn(db);
      if (result !== null && typeof result === 'object' && typeof (result as { then?: unknown }).then === 'function') {
        throw new WorkspaceError('operation functions must be synchronous');
      }
      // A misbehaving fn that already committed (e.g. `UPDATE ...; COMMIT`) can leave an unjournaled
      // change behind; that is a programming error, we can only report it.
      if (!db.isTransaction) throw new WorkspaceError('operation must not end the transaction');
      const bytes = session.changeset();
      if (isEmptyChangeset(parseChangeset(bytes))) {
        db.exec('ROLLBACK');
        return { result, op: null };
      }
      const op = insertOp(db, J, {
        at: now.toISOString(),
        actor: meta.actor,
        kind: meta.kind,
        summary: meta.summary,
        changeset: bytes,
        undoes: null,
        params: meta.params,
      });
      db.exec('COMMIT');
      return { result, op };
    } catch (e) {
      rollbackQuietly(db);
      throw e;
    } finally {
      session.close();
    }
  } finally {
    db.close();
  }
}

/** Applies a recorded changeset and journals it, all in one transaction over both files. */
function applyAndRecord(
  ws: Workspace,
  what: string,
  prepare: (db: DatabaseSync) => { cs: Changeset; record: { kind: string; summary: string; undoes: number }; after: (newId: number) => void },
  actor: Actor,
  now: Date,
): OpRecord {
  const db = openAttached(ws, false);
  try {
    // Journal what actually changed (soft columns may keep newer values), not the computed changeset.
    const session = db.createSession();
    db.exec('BEGIN IMMEDIATE');
    try {
      const { cs, record, after } = prepare(db);
      try {
        applyChangeset(db, cs);
      } catch (e) {
        if (e instanceof ApplyConflictError) {
          throw new WorkspaceError(`${what}: later changes depend on it — undo them first (${e.message})`);
        }
        throw e;
      }
      // Restored positions may be taken by newer rows; resolve while the session still records.
      resolveOrderCollisions(db, cs);
      const broken = db.prepare('PRAGMA main.foreign_key_check').all();
      if (broken.length > 0) throw new WorkspaceError(`${what}: would break ${broken.length} foreign key(s)`);
      const rec = insertOp(db, J, {
        at: now.toISOString(),
        actor,
        kind: record.kind,
        summary: record.summary,
        changeset: session.changeset(),
        undoes: record.undoes,
      });
      after(rec.id);
      const final = getOp(db, J, rec.id)!;
      db.exec('COMMIT');
      return final;
    } catch (e) {
      rollbackQuietly(db);
      throw e;
    } finally {
      session.close();
    }
  } finally {
    db.close();
  }
}

function requireLive(db: DatabaseSync, op: OpRecord | undefined, id: number): OpRecord {
  if (!op) throw new WorkspaceError(`no operation ${id}`);
  if (op.undoneBy !== null) {
    const live = liveOfChain(db, J, id);
    throw new WorkspaceError(`operation ${id} is superseded by #${live}; act on #${live} instead`);
  }
  return op;
}

export function undo(ws: Workspace, opId: number, actor: Actor, now: Date = new Date()): OpRecord {
  return applyAndRecord(
    ws,
    `cannot undo op ${opId}`,
    (db) => {
      const op = requireLive(db, getOp(db, J, opId), opId);
      const cs = invertChangeset(parseChangeset(getChangeset(db, J, opId)));
      return {
        cs,
        record: { kind: 'undo', summary: `undo #${opId}: ${op.summary}`, undoes: opId },
        after: (newId) => recomputeChain(db, J, newId),
      };
    },
    actor,
    now,
  );
}

export function redo(ws: Workspace, undoOpId: number, actor: Actor, now: Date = new Date()): OpRecord {
  return applyAndRecord(
    ws,
    `cannot redo op ${undoOpId}`,
    (db) => {
      const u0 = getOp(db, J, undoOpId);
      if (u0 && u0.kind !== 'undo') throw new WorkspaceError(`operation ${undoOpId} is not an undo`);
      const u = requireLive(db, u0, undoOpId);
      const orig = getOp(db, J, u.undoes!)!;
      // inverse of the undo's changeset equals the original's forward changeset
      const cs = invertChangeset(parseChangeset(getChangeset(db, J, undoOpId)));
      return {
        cs,
        record: { kind: 'redo', summary: `redo #${orig.id}: ${orig.summary}`, undoes: undoOpId },
        after: (newId) => recomputeChain(db, J, newId),
      };
    },
    actor,
    now,
  );
}

export function history(ws: Workspace): OpRecord[] {
  const j = openJournal(ws.journalFile);
  try {
    return listOps(j, '');
  } finally {
    j.close();
  }
}
