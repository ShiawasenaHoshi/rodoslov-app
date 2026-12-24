import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync, readdirSync } from 'node:fs';
import { chmod, copyFile, cp, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openAtdb } from '../atdb/open.ts';
import { readGeneryLayer } from '../atdb/read-layer.ts';
import type { GeneryLayer } from '../atdb/genery-layer.ts';
import { pathKey } from '../../model/paths.ts';
import { diskName, isRodo, move, toStored } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { foreignLockHolder } from '../atdb/genery-lock.ts';
import { lockedCopy, fkViolations, sameFile, verify } from '../workspace/export.ts';
import { history, redo, undo } from '../workspace/workspace.ts';
import type { OpRecord, Workspace } from '../workspace/workspace.ts';
import { sidecarFor } from '../workspace/session.ts';
import { pack, unpack } from './zip.ts';

/** Genery keeps attached files in `<name>.files/` next to `<name>.atdb`; those of a `.rodo` are inside it, and new ones wait here for a save. */
export function filesDirFor(atdb: string, seen: Listings = new Map()): string {
  const p = resolve(atdb);
  if (isRodo(p)) return join(sidecarFor(p), 'files');
  const dir = `${p.slice(0, p.length - extname(p).length)}.files`;
  return LOOSE && !existsSync(dir) ? (find(dirname(dir), [basename(dir)], seen) ?? dir) : dir;
}

// Trees come from systems where «Scans/й.JPG» and «scans/й.jpg» are one file; Linux tells them apart.
const LOOSE = process.platform === 'linux';
/** Folders already read, names by pathKey: for one pass over many documents, never kept for longer. */
export type Listings = Map<string, Map<string, string[]>>;

function namesLike(dir: string, name: string, seen: Listings): string[] {
  let names = seen.get(dir);
  if (!names) {
    seen.set(dir, names = new Map());
    let all: string[] = [];
    try { all = readdirSync(dir); } catch { /* no such folder */ }
    for (const n of all) { const k = pathKey(n), same = names.get(k); if (same) same.push(n); else names.set(k, [n]); }
  }
  const like = names.get(pathKey(name)) ?? [];
  return like.includes(name) ? [name, ...like.filter((n) => n !== name)] : like;
}

/** What lies under `at` by this path; every folder of a fitting name is looked into. */
function find(at: string, parts: string[], seen: Listings): string | null {
  const [name, ...rest] = parts;
  if (name === undefined) return at;
  for (const n of namesLike(at, name, seen)) {
    const found = find(join(at, n), rest, seen);
    if (found !== null) return found;
  }
  return null;
}

/** Absolute path of a document, or null when its stored path would leave the files folder. A new file goes to the folder that is there. */
export function documentPath(atdb: string, stored: string, seen: Listings = new Map()): string | null {
  const dir = filesDirFor(atdb, seen);
  const p = resolve(dir, diskName(stored.replaceAll('\\', '/')));
  if (!p.startsWith(dir + sep)) return null;
  if (!LOOSE || existsSync(p)) return p;
  const parts = p.slice(dir.length + 1).split(sep);
  for (let n = parts.length; n > 0; n--) {
    const found = find(dir, parts.slice(0, n), seen);
    if (found !== null) return join(found, ...parts.slice(n));
  }
  return p;
}

const hashOf = async (f: string): Promise<string> => createHash('sha256').update(await readFile(f)).digest('hex');

/**
 * Copies a file into the files folder (never overwriting) and returns its stored path.
 * When one of the `known` documents holds the same bytes, nothing is copied and its path is returned.
 */
export async function importDocumentFile(atdb: string, source: string, subfolder = '', known: readonly string[] = []): Promise<string> {
  const dir = filesDirFor(atdb);
  const { size } = await stat(source);
  let hash: string | undefined;
  const seen: Listings = new Map();
  for (const stored of known) {
    const p = documentPath(atdb, stored, seen);
    const s = p && await stat(p).catch(() => null);
    if (p && s && s.isFile() && s.size === size && await hashOf(p) === (hash ??= await hashOf(source))) return stored;
  }
  const clean = subfolder.split(/[\\/]/).map((s) => s.trim()).filter((s) => s !== '' && s !== '.' && s !== '..').join('/');
  if (resolve(source).startsWith(dir + sep) && clean === '') return toStored(resolve(source).slice(dir.length + 1));
  const target = clean === '' ? dir : documentPath(atdb, clean)!;
  await mkdir(target, { recursive: true });
  const folder = toStored(target.slice(dir.length + 1));
  // names that differ only in case are one file on other systems
  const taken = new Set((await readdir(target)).map(pathKey));
  const ext = extname(source);
  const stem = basename(source, ext);
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${stem}${ext}` : `${stem} (${n})${ext}`;
    if (taken.has(pathKey(name))) continue;
    try {
      // COPYFILE_EXCL: fails instead of replacing somebody's scan
      await copyFile(source, join(target, name), 1);
      return folder === '' ? name : `${folder}/${name}`;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

export async function listSubfolders(atdb: string): Promise<string[]> {
  const dir = filesDirFor(atdb);
  if (!existsSync(dir)) return [];
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  return all.filter((e) => e.isDirectory()).map((e) => toStored(join(e.parentPath, e.name).slice(dir.length + 1))).sort();
}

export interface Snapshot {
  layer: GeneryLayer;
  global: { guid: string | null };
  /** Stored paths of documents whose file is missing. */
  missingFiles: string[];
  /** Of those, the pictures the database itself keeps a small copy of. */
  previews: string[];
}

export function readSnapshot(atdbForFiles: string, dbFile: string, missing?: (paths: readonly string[]) => string[]): Snapshot {
  const h = openAtdb(dbFile);
  try {
    const layer = readGeneryLayer(h);
    const g = h.db.prepare('SELECT guid FROM Global LIMIT 1').get() as { guid: string | null } | undefined;
    const seen: Listings = new Map();
    const paths = layer.documents.map((d) => d.path);
    const missingFiles = missing ? missing(paths) : paths.filter((p) => {
      const abs = documentPath(atdbForFiles, p, seen);
      return abs === null || !existsSync(abs);
    });
    const small = new Set((h.db.prepare('SELECT path FROM Documents WHERE preview IS NOT NULL AND length(preview) > 0').all() as { path: string }[]).map((r) => r.path));
    return { layer, global: { guid: g?.guid ?? null }, missingFiles, previews: missingFiles.filter((p) => small.has(p)) };
  } finally {
    h.close();
  }
}

/** Genery's stored miniature of a document or of a framed fragment. */
/** Small copy of a picture by its stored path. */
export function previewByPath(dbFile: string, path: string): Uint8Array | null {
  const h = openAtdb(dbFile);
  try {
    return (h.db.prepare('SELECT preview FROM Documents WHERE path = ? AND preview IS NOT NULL').get(path) as { preview: Uint8Array } | undefined)?.preview ?? null;
  } finally {
    h.close();
  }
}

export function readPreview(dbFile: string, table: 'Documents' | 'DocumentDetails', id: number): Uint8Array | null {
  const h = openAtdb(dbFile);
  try {
    const r = h.db.prepare(`SELECT preview FROM ${table} WHERE id = ?`).get(id) as { preview: Uint8Array | null } | undefined;
    return r?.preview ?? null;
  } finally {
    h.close();
  }
}

/** Creates an empty Genery file from the bundled template. */
export async function createEmptyFile(template: string, file: string): Promise<void> {
  if (existsSync(file)) throw new ProjectError(`${basename(file)} already exists`);
  await copyFile(template, file, 1);
  await chmod(file, 0o644);
  const db = new DatabaseSync(file);
  try {
    db.prepare('UPDATE Global SET guid = ?').run(randomUUID());
  } finally {
    db.close();
  }
}

/**
 * Writes the working copy to another file together with the files folder. An existing target is
 * replaced only with `replace` (the save dialog already asked). The new file starts without a
 * sidecar and without the replaced tree's scans: those are set aside. `prepare` edits the copy
 * before it appears under its name; then only the files its documents name are copied.
 */
export async function saveCopyAs(ws: Workspace, currentFile: string, target: string, opts: { replace?: boolean; prepare?: (tmp: string) => void } = {}): Promise<void> {
  const to = resolve(target);
  if (await sameFile(to, currentFile)) throw new ProjectError('the target is the open file; use save');
  if (existsSync(to) && !opts.replace) throw new ProjectError(`${basename(to)} already exists`);
  const holder = foreignLockHolder(to);
  if (holder !== null) throw new ProjectError(`${basename(to)} is being edited by "${holder}"`);
  const tmp = join(dirname(to), `.${basename(to)}.rodoslov-saveas-${process.pid}`);
  const tmpFiles = `${tmp}.files`;
  try {
    await lockedCopy(ws.workFile, tmp);
    await chmod(tmp, 0o644);
    opts.prepare?.(tmp);
    verify(tmp, fkViolations(ws.workFile));
    const from = filesDirFor(currentFile);
    const dir = filesDirFor(to);
    if (!(await sameFile(from, dir))) {
      if (opts.prepare) await copyNamedFiles(tmp, currentFile, tmpFiles);
      else if (existsSync(from)) await cp(from, tmpFiles, { recursive: true, mode: constants.COPYFILE_FICLONE });
      await setAside(dir);
      if (existsSync(tmpFiles)) await move(tmpFiles, dir);
    }
    await setAsideSidecar(to);
    await move(tmp, to);
  } finally {
    await rm(tmp, { force: true });
    await rm(tmpFiles, { recursive: true, force: true });
  }
}

/** Copies the files the documents of `db` name from the folder of `atdb` into `dir`. */
async function copyNamedFiles(db: string, atdb: string, dir: string): Promise<void> {
  const h = openAtdb(db);
  let paths: string[];
  try {
    paths = (h.db.prepare('SELECT DISTINCT path FROM Documents').all() as { path: string }[]).map((r) => r.path);
  } finally {
    h.close();
  }
  for (const p of paths) {
    const from = documentPath(atdb, p);
    if (!from || !existsSync(from)) continue;
    const to = join(dir, from.slice(filesDirFor(atdb).length + 1));
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to, constants.COPYFILE_FICLONE);
  }
}

/** Renames a file or folder out of the way; nothing is deleted. */
export async function setAside(path: string, now = new Date()): Promise<void> {
  if (existsSync(path)) await move(path, `${path}.old-${now.toISOString().replaceAll(':', '-')}`);
}

/** Before a new tree takes the name of an old one: the old file, its scans and its sidecar step aside together. */
export async function makeRoomFor(file: string): Promise<void> {
  const to = resolve(file);
  const holder = foreignLockHolder(to);
  if (holder !== null) throw new ProjectError(`${basename(to)} is being edited by "${holder}"`);
  const now = new Date();
  for (const p of [filesDirFor(to), sidecarFor(to), to]) await setAside(p, now);
}

/** Drops unsaved edits: the sidecar is renamed, not deleted, so nothing is lost for good. */
export async function setAsideSidecar(file: string, now = new Date()): Promise<void> {
  await setAside(sidecarFor(file), now);
}

/** Zip with the .atdb and its files folder, as Genery's «Создать архив». */
export async function createArchive(atdb: string, zip: string): Promise<void> {
  const tmp = join(dirname(resolve(zip)), `.${basename(zip)}.rodoslov-${process.pid}`);
  const root = basename(atdb, extname(atdb));
  const files = filesDirFor(atdb);
  try {
    await rm(tmp, { force: true });
    await pack(tmp, [{ path: atdb, name: `${root}/${basename(atdb)}` }, { path: files, name: `${root}/${basename(files)}` }]);
    await move(tmp, zip);
  } finally {
    await rm(tmp, { force: true });
  }
}

/** Unpacks an archive into a new folder and returns the tree inside it. */
export async function restoreArchive(zip: string, intoDir: string): Promise<string> {
  let target = join(intoDir, basename(zip, extname(zip)));
  for (let n = 2; existsSync(target); n++) target = join(intoDir, `${basename(zip, extname(zip))} (${n})`);
  await mkdir(target);
  await unpack(zip, target);
  const found = (await filesUnder(target)).filter((f) => /\.(atdb|rodo)$/i.test(f))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  if (!found) throw new ProjectError('no tree in the archive');
  return join(target, found);
}

/** Everything under a folder but folders, by paths with "/". */
async function filesUnder(dir: string): Promise<string[]> {
  return (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => !e.isDirectory()).map((e) => toStored(join(e.parentPath, e.name).slice(dir.length + 1)));
}

/** Stored paths of everything in the files folder. */
export async function listFiles(atdb: string): Promise<string[]> {
  const dir = filesDirFor(atdb);
  if (!existsSync(dir)) return [];
  return filesUnder(dir);
}

export interface UndoState { undo: OpRecord | null; redo: OpRecord | null; ops: OpRecord[] }

/** Linear undo/redo stacks from the journal; survives restarts because the journal does. */
export function undoState(ws: Workspace): UndoState {
  const ops = history(ws);
  const byId = new Map(ops.map((o) => [o.id, o]));
  const u: number[] = [];
  let r: number[] = [];
  for (const o of ops) {
    if (o.kind === 'undo') {
      const i = u.lastIndexOf(o.undoes!);
      if (i >= 0) u.splice(i, 1);
      r.push(o.id);
    } else if (o.kind === 'redo') {
      const i = r.lastIndexOf(o.undoes!);
      if (i >= 0) r.splice(i, 1);
      u.push(o.id);
    } else {
      u.push(o.id);
      r = [];
    }
  }
  return { undo: byId.get(u.at(-1) ?? -1) ?? null, redo: byId.get(r.at(-1) ?? -1) ?? null, ops };
}

export function undoLast(ws: Workspace): OpRecord | null {
  const s = undoState(ws).undo;
  return s ? undo(ws, s.id, 'owner') : null;
}
export function redoLast(ws: Workspace): OpRecord | null {
  const s = undoState(ws).redo;
  return s ? redo(ws, s.id, 'owner') : null;
}
