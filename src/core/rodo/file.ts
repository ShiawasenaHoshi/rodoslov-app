import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { foreignLockHolder } from '../atdb/genery-lock.ts';
import { openAtdb } from '../atdb/open.ts';
import { documentPath, filesDirFor, setAside, setAsideSidecar } from '../edit/files.ts';
import type { Listings } from '../edit/files.ts';
import { sha256File } from '../hash.ts';
import { cleanPath, pathKey } from '../../model/paths.ts';
import { diskName, isRodo, move, sweep } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { fkViolations, lockedCopy, sameFile, verify } from '../workspace/export.ts';
import type { Workspace } from '../workspace/workspace.ts';
import { Container, DamagedError, each, writeContainer } from './container.ts';
import type { NewFile } from './container.ts';
import { readFacts, stateId } from './facts.ts';
import { addRichTables, dropRichTables, isRich } from './schema.ts';
import { acceptOutside, makeSeal } from './seal.ts';
import type { Outside } from './seal.ts';
import { storeFor } from './store.ts';
import type { ScanStore } from './store.ts';

/** Moves trees in and out of `.rodo` files. */

const inTemp = async <T>(fn: (dir: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'rodoslov-tree-'));
  try { return await fn(dir); } finally { await sweep(dir); }
};
function withDb<T>(file: string, fn: (db: DatabaseSync) => T, readOnly = false): T {
  const db = new DatabaseSync(file, { readOnly });
  try { return fn(db); } finally { db.close(); }
}
const pathsIn = (dbFile: string): string[] => withDb(dbFile, (db) => (db.prepare('SELECT DISTINCT path FROM Documents ORDER BY id').all() as { path: string }[]).map((r) => r.path), true);

export async function treeShaOf(rodo: string): Promise<string> {
  const c = await Container.open(rodo);
  // asked of the tree itself: whoever changed it outside need not have told the manifest
  try { return createHash('sha256').update((await c.entry(c.manifest.tree.entry))!).digest('hex'); } finally { c.close(); }
}

/** Takes the tree out for editing. What was changed outside is written down before anybody edits. */
export async function takeTree<T>(rodo: string, now: Date, use: (tree: string) => Promise<T>): Promise<{ result: T; sha256: string; outside: Outside }> {
  return inTemp(async (dir) => {
    const tree = join(dir, 'tree.sqlite');
    const c = await Container.open(rodo);
    let got: { sha256: string; seal: string | null };
    try { got = await c.extractTree(tree); } finally { c.close(); }
    openAtdb(tree).close();
    const outside = withDb(tree, (db) => {
      if (!isRich(db)) throw new ProjectError(`${basename(rodo)} is not a whole .rodo file: no signatures`);
      db.exec('BEGIN IMMEDIATE');
      const o = acceptOutside(db, got.seal, now);
      db.exec('COMMIT');
      return o;
    });
    return { result: await use(tree), sha256: got.sha256, outside };
  });
}

/** A document may name a folder; that is no scan. */
const isFile = (p: string): boolean => statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

/** Scans waiting in the sidecar that a document names; the others wait on, an undone document may come back. */
function waiting(dbFile: string, rodo: string, inside: (path: string) => boolean): NewFile[] {
  const seen: Listings = new Map();
  return pathsIn(dbFile).flatMap((path) => {
    if (inside(path)) return [];
    const from = documentPath(rodo, path, seen);
    return from && isFile(from) ? [{ path: path.replaceAll('\\', '/'), from }] : [];
  });
}

/** Writes the working copy of the open `rodo` and all scans into `target`. */
export async function writeRodo(ws: Workspace, rodo: string, target: string, progress?: (done: number, all: number) => void): Promise<void> {
  await inTemp(async (dir) => {
    const tree = join(dir, 'tree.sqlite');
    await lockedCopy(ws.workFile, tree);
    verify(tree, fkViolations(ws.project.baseFile));
    const container = await Container.open(rodo);
    try {
      await writeContainer(target, {
        tree, seal: withDb(tree, makeSeal, true), fileId: container.manifest.fileId,
        old: [{ container, keep: (f) => [f.path], whole: true }], add: waiting(tree, rodo, (p) => container.has(p)), ...(progress ? { progress } : {}),
      });
    } finally {
      container.close();
    }
  });
}

/** After a save: the scans that are inside the file now need not wait beside it. */
export async function dropSaved(rodo: string): Promise<void> {
  const c = await Container.open(rodo);
  try {
    for (const f of c.manifest.files) {
      const p = documentPath(rodo, f.path);
      // gone only when the file gives the very same bytes back
      if (p && existsSync(p) && (await sha256File(p)) === f.sha256 && await c.intact(f.path)) await rm(p, { force: true, maxRetries: 5, retryDelay: 100 });
    }
  } finally {
    c.close();
  }
}

export interface Lost { /** Signatures and the history behind them. */ signatures: number; missing: string[]; renamed: { from: string; to: string }[] }
export interface Take { store: ScanStore; from: string; to: string }
export interface CopyOptions {
  replace?: boolean;
  /** Edits the copy before it appears; then only the scans its documents name go along. */
  prepare?: (tree: string) => void;
  /** The scans to take, for a tree put together from several; `store` is then only the one whose unknown entries go along. */
  take?: readonly Take[];
  progress?: (done: number, all: number) => void;
}
/**
 * Writes a tree to a new file of either kind, whatever kind it is now. What the target's name held before is set aside, not deleted.
 * `dbFile` is the database to take, `store` its scans.
 */
export async function writeTreeAs(dbFile: string, store: ScanStore, target: string, opts: CopyOptions = {}): Promise<Lost> {
  const to = resolve(target);
  if (existsSync(to) && !opts.replace) throw new ProjectError(`${basename(to)} already exists`);
  const holder = foreignLockHolder(to);
  if (holder !== null) throw new ProjectError(`${basename(to)} is being edited by "${holder}"`);
  const tmp = join(dirname(to), `.${basename(to)}.rodoslov-saveas-${process.pid}`);
  const tmpFiles = `${tmp}.files`;
  const lost: Lost = { signatures: 0, missing: [], renamed: [] };
  try {
    await inTemp(async (dir) => {
      const tree = join(dir, 'tree.sqlite');
      await lockedCopy(dbFile, tree);
      await chmod(tree, 0o644);
      opts.prepare?.(tree);
      const rich = isRodo(to);
      withDb(tree, (db) => {
        if (rich) { if (!isRich(db)) addRichTables(db, stateId(readFacts(db))); return; }
        if (!isRich(db)) return;
        lost.signatures = Number((db.prepare('SELECT COUNT(*) AS n FROM rodoslov_changes').get() as { n: number }).n);
        dropRichTables(db);
        db.exec('VACUUM');
      });
      verify(tree, fkViolations(dbFile));
      const named = pathsIn(tree);
      let take: readonly Take[];
      if (opts.take) {
        take = opts.take;
        const have = new Set(take.map((t) => pathKey(t.to)));
        lost.missing = named.filter((p) => !have.has(pathKey(p)));
      } else {
        const missing = new Set(store.missing(named));
        lost.missing = [...missing];
        const there = named.filter((p) => !missing.has(p));
        take = (opts.prepare ? there : [...new Set([...there, ...(await store.list())])]).map((p) => ({ store, from: p, to: p }));
      }
      // «Scan.png» and «scan.png» are two files on some disks and one name here
      const names = new Map<string, Take>();
      for (const t of take) {
        const to = t.to.replaceAll('\\', '/');
        const k = pathKey(rich ? to : diskName(to));
        const first = names.get(k);
        if (!first) names.set(k, t);
        else if (first.to !== t.to && (await first.store.sha256(first.from)) !== (await t.store.sha256(t.from))) lost.missing.push(t.to);
      }
      take = [...names.values()];
      if (!rich) {
        const one = take;
        await each(one, 6, async (t) => {
          const file = resolve(tmpFiles, diskName(cleanPath(t.to)));
          if (!file.startsWith(resolve(tmpFiles) + sep)) throw new ProjectError(`${t.to} leads outside the files folder`);
          if (!t.store.packed()?.has(t.from) && !isFile((await t.store.onDisk(t.from)) ?? '')) { lost.missing.push(t.to); return; }
          // one damaged scan does not hold the others back
          try { await t.store.copyTo(t.from, file); } catch (e) { if (!(e instanceof DamagedError)) throw e; lost.missing.push(t.to); }
        });
        await lockedCopy(tree, tmp);
        return;
      }
      const seal = withDb(tree, makeSeal, true);
      const packed = new Map<Container, Map<string, string[]>>();
      const add: NewFile[] = [];
      const own = store.packed();
      if (own) packed.set(own, new Map());
      for (const t of take) {
        const c = t.store.packed();
        const f = c?.has(t.from) ? c.file(t.from) : undefined;
        const path = t.to.replaceAll('\\', '/');
        if (c && f) {
          const kept = packed.get(c) ?? new Map<string, string[]>();
          packed.set(c, kept.set(f.path, [...(kept.get(f.path) ?? []), path]));
          continue;
        }
        const from = await t.store.onDisk(t.from);
        if (from && isFile(from)) add.push({ path, from }); else lost.missing.push(t.to);
      }
      await writeContainer(tmp, {
        tree, seal, fileId: randomUUID(), add, ...(opts.progress ? { progress: opts.progress } : {}),
        old: [...packed].map(([container, names]) => ({ container, keep: (f) => names.get(f.path) ?? [], whole: container === own && !opts.prepare })),
      });
    });
    const dir = filesDirFor(to);
    if (!isRodo(to)) {
      await setAside(dir);
      if (existsSync(tmpFiles)) await move(tmpFiles, dir);
    }
    await setAside(to);
    await setAsideSidecar(to);
    await move(tmp, to);
    return lost;
  } finally {
    await sweep(tmp);
    await sweep(tmpFiles);
  }
}

/** Converts a closed file; the source is only read. */
export async function convertTree(source: string, target: string, opts: CopyOptions = {}): Promise<Lost> {
  if (await sameFile(source, target)) throw new ProjectError('the target is the source');
  const store = await storeFor(source);
  try {
    if (!isRodo(source)) { openAtdb(source).close(); return await writeTreeAs(source, store, target, opts); }
    return (await takeTree(source, new Date(), (tree) => writeTreeAs(tree, store, target, opts))).result;
  } finally {
    await store.close();
  }
}
