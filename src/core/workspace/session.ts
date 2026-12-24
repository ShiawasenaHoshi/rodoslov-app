import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { access, chmod, copyFile, lstat, open, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { foreignLockHolder, lockPathFor, readLock, removeOurLock, writeOurLock } from '../atdb/genery-lock.ts';
import { sha256File } from '../hash.ts';
import { isRodo, move } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { dropSaved, takeTree, treeShaOf, writeRodo } from '../rodo/file.ts';
import type { Outside } from '../rodo/seal.ts';
import { fkViolations, lockedCopy, verify } from './export.ts';
import { countOpsInJournal } from './journal-store.ts';
import { createWorkspace, JOURNAL_FILE, openWorkspace, WORK_FILE } from './workspace.ts';
import type { Workspace } from './workspace.ts';

/**
 * Open–edit–save of a Genery file in place, the way Genery works with it: `open` takes the
 * file into a sidecar folder `<file>.rodoslov/` (base copy, working copy, journal, session.json)
 * and puts a Genery-format lock next to the file; edits go to the working copy; `save` writes
 * the working copy back to the same path atomically; `close` removes the lock. The journal
 * stays in the sidecar, so undo works across sessions while the file is unchanged on disk.
 */

export const SESSION_FILE = 'session.json';

export interface DiskState {
  size: number;
  mtimeMs: number;
  sha256: string;
}

export interface SessionInfo {
  file: string;
  /** The file on disk as we last saw it (at open or after our save). */
  disk: DiskState;
  open: boolean;
  /** Whether this session already wrote `<file>.bak`. */
  bakWritten: boolean;
  /** The `.bak` we wrote last: any other file of that name is somebody else's and is kept. */
  bakSha?: string;
  openedAt: string;
  /** SHA-256 of the tree inside a `.rodo` as last read or saved. */
  treeSha?: string;
  /** What something else than Rodoslov had changed in a `.rodo` before it was opened; until the next save. */
  outside?: Outside;
}

export function sidecarFor(file: string): string {
  return `${resolve(file)}.rodoslov`;
}

export function bakPathFor(file: string): string {
  return `${resolve(file)}.bak`;
}

async function diskState(file: string): Promise<DiskState> {
  const s = await stat(file);
  return { size: s.size, mtimeMs: s.mtimeMs, sha256: await sha256File(file) };
}

/** By content: a copy, a sync or a touch may change the time and nothing else. */
const sameDisk = (a: DiskState, b: DiskState): boolean => a.size === b.size && a.sha256 === b.sha256;

/** The file a link points to: saving by rename would otherwise turn the link into a second copy. */
async function realFile(file: string): Promise<string> {
  const path = resolve(file);
  return existsSync(path) && (await lstat(path)).isSymbolicLink() ? realpath(path) : path;
}

async function readSession(sidecar: string): Promise<SessionInfo | null> {
  const path = join(sidecar, SESSION_FILE);
  if (!existsSync(path)) return null;
  return JSON.parse(await readFile(path, 'utf8')) as SessionInfo;
}

async function writeSession(sidecar: string, s: SessionInfo): Promise<void> {
  const path = join(sidecar, SESSION_FILE);
  const tmp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  await writeFile(tmp, `${JSON.stringify(s, null, 2)}\n`);
  await move(tmp, path);
}

function lockedMessage(file: string, holder: string): string {
  return (
    `file "${basename(file)}" is being edited by user "${holder}" (lock ${basename(lockPathFor(file))}); ` +
    'close it there first, or pass --force if that program is no longer running'
  );
}

function refuseForeignLock(file: string, force: boolean): void {
  const holder = foreignLockHolder(file);
  if (holder !== null && !force) throw new ProjectError(lockedMessage(file, holder));
}

async function unsavedOf(ws: Workspace, s: SessionInfo): Promise<boolean> {
  return (await sha256File(ws.workFile)) !== (s.treeSha ?? s.disk.sha256);
}

function hasEdits(sidecar: string): boolean {
  const journal = join(sidecar, JOURNAL_FILE);
  if (!existsSync(journal)) return false;
  try { return countOpsInJournal(journal) > 0; } catch { return true; }
}

export interface OpenResult {
  file: string;
  sidecar: string;
  resumed: boolean;
  unsaved: boolean;
  journalOps: number;
  /** SHA-256 the working copy has when nothing is unsaved. */
  savedSha: string;
  outside: Outside | null;
}

/**
 * Opens `file` for editing. A sidecar from an earlier session is resumed (journal and unsaved
 * changes included) when the file on disk is the one we last saw; if the file changed since,
 * `fresh` moves the old sidecar aside to `<sidecar>.old-<time>` and starts over.
 */
export async function openFile(
  file: string,
  opts: { force?: boolean; fresh?: boolean; now?: Date } = {},
): Promise<{ ws: Workspace; result: OpenResult }> {
  const path = await realFile(file);
  if (!existsSync(path)) throw new ProjectError(`${path} does not exist`);
  refuseForeignLock(path, opts.force ?? false);
  const now = opts.now ?? new Date();
  const sidecar = sidecarFor(path);
  const disk = await diskState(path);
  const rich = isRodo(path);
  let ws: Workspace;
  let resumed = false;
  let prev = existsSync(sidecar) ? await readSession(sidecar) : null;
  if (existsSync(sidecar) && prev === null) {
    // a first open that was cut short (no space, power) leaves a folder nobody has edited in
    if (hasEdits(sidecar)) throw new ProjectError(`${sidecar} exists but is not an open-file sidecar (no ${SESSION_FILE}); move it away`);
    await move(sidecar, `${sidecar}.old-${now.toISOString().replaceAll(':', '-')}`);
  }
  // our own save, cut short after the file was replaced and before the session was written
  const work = join(sidecar, WORK_FILE);
  if (prev && !sameDisk(prev.disk, disk) && existsSync(work) && (await sha256File(work)) === (rich ? await treeShaOf(path) : disk.sha256)) prev = { ...prev, disk, ...(rich ? { treeSha: await sha256File(work) } : {}) };
  // sessions of older versions did not note which copy was theirs
  const bakSha = prev?.bakSha ?? (prev?.bakWritten && existsSync(bakPathFor(path)) ? await sha256File(bakPathFor(path)) : undefined);
  if (prev && !sameDisk(prev.disk, disk)) {
    if (!opts.fresh) {
      throw new ProjectError(
        `${basename(path)} changed on disk since Rodoslov last opened or saved it; ` +
          `its sidecar holds edits made against the old version. Pass --fresh to set that sidecar aside and start from the file as it is now`,
      );
    }
    await move(sidecar, `${sidecar}.old-${now.toISOString().replaceAll(':', '-')}`);
    prev = null;
  }
  let tree: Pick<SessionInfo, 'treeSha' | 'outside'> = {};
  if (prev) {
    ws = await openWorkspace(sidecar);
    resumed = true;
    if (rich) tree = { ...(prev.treeSha ? { treeSha: prev.treeSha } : {}), ...(prev.outside ? { outside: prev.outside } : {}) };
  } else if (rich) {
    const taken = await takeTree(path, now, (t) => createWorkspace(t, sidecar, now, path));
    ws = taken.result;
    tree = { treeSha: taken.sha256, ...(taken.outside.facts.length + taken.outside.forged + taken.outside.lost > 0 ? { outside: taken.outside } : {}) };
  } else {
    ws = await createWorkspace(path, sidecar, now);
  }
  const session: SessionInfo = { file: path, disk, open: true, bakWritten: false, ...(bakSha ? { bakSha } : {}), openedAt: now.toISOString(), ...tree };
  await writeSession(sidecar, session);
  writeOurLock(path);
  return {
    ws,
    result: { file: path, sidecar, resumed, unsaved: await unsavedOf(ws, session), journalOps: countOpsInJournal(ws.journalFile), savedSha: session.treeSha ?? disk.sha256, outside: session.outside ?? null },
  };
}

/** «Don't save» sets the sidecar aside together with the note of our last copy, so those are asked too. */
async function isOurBak(sidecar: string, sha: string, session: SessionInfo): Promise<boolean> {
  if (sha === session.bakSha) return true;
  for (const name of await readdir(dirname(sidecar))) {
    if (name.startsWith(`${basename(sidecar)}.old-`) && (await readSession(join(dirname(sidecar), name)).catch(() => null))?.bakSha === sha) return true;
  }
  return false;
}

async function openSession(file: string): Promise<{ path: string; sidecar: string; session: SessionInfo; ws: Workspace }> {
  const path = await realFile(file);
  const sidecar = sidecarFor(path);
  const session = existsSync(sidecar) ? await readSession(sidecar) : null;
  if (!session || !session.open) throw new ProjectError(`${basename(path)} is not open in Rodoslov; run \`rodoslov open\` first`);
  return { path, sidecar, session, ws: await openWorkspace(sidecar) };
}

/** The workspace of an opened file, for edit commands. */
export async function workspaceForFile(file: string): Promise<Workspace> {
  return (await openSession(file)).ws;
}

export interface SaveResult {
  file: string;
  sha256: string;
  /** Path of the backup written by this save, or null when this session already had one. */
  bak: string | null;
  unchanged: boolean;
  /** SHA-256 the working copy has when nothing is unsaved. */
  savedSha: string;
}

async function fsyncFile(path: string): Promise<void> {
  const h = await open(path, 'r+');
  try {
    await h.datasync();
  } finally {
    await h.close();
  }
}

/**
 * Writes the working copy back to the opened file: refuses when someone else holds the lock
 * (unless `force`) or when the file on disk is not the one we opened or last saved (size and
 * SHA-256); copies under a read lock to a temp file in the same folder, checks
 * integrity_check and foreign_key_check (no more violations than the file had), keeps the
 * previous version as `<file>.bak` on the first save of the session, then renames into place.
 */
export async function saveFile(file: string, opts: { force?: boolean; progress?: (done: number, all: number) => void; /** Called when all is ready and the old file is about to go. */ release?: () => void } = {}): Promise<SaveResult> {
  const { path, sidecar, session, ws } = await openSession(file);
  refuseForeignLock(path, opts.force ?? false);
  if (!existsSync(path)) throw new ProjectError(`${path} disappeared since it was opened; nothing was written`);
  const disk = await diskState(path);
  if (!sameDisk(disk, session.disk)) {
    throw new ProjectError(
      `${basename(path)} changed on disk since it was opened (content differs); ` +
        'saving would overwrite those changes, so nothing was written. Close it and open it again with --fresh to start from the new version',
    );
  }
  const workSha = await sha256File(ws.workFile);
  if (workSha !== (session.treeSha ?? disk.sha256)) await access(path, constants.W_OK).catch(() => { throw new ProjectError(`${basename(path)} is read-only; nothing was written`); });
  if (workSha === (session.treeSha ?? disk.sha256)) {
    if (readLock(path) === null) writeOurLock(path);
    return { file: path, sha256: disk.sha256, savedSha: workSha, bak: null, unchanged: true };
  }
  const mode = (await stat(path)).mode & 0o777;
  const tmp = join(dirname(path), `.${basename(path)}.rodoslov-save-${process.pid}-${randomUUID()}`);
  let bak: string | null = null;
  let bakSha = session.bakSha;
  const rich = isRodo(path);
  try {
    if (rich) await writeRodo(ws, path, tmp, opts.progress);
    else {
      await lockedCopy(ws.workFile, tmp);
      verify(tmp, fkViolations(path));
      await fsyncFile(tmp);
    }
    await chmod(tmp, mode);
    if (!session.bakWritten) {
      bak = bakPathFor(path);
      const bakTmp = `${tmp}.bak`;
      try {
        await copyFile(path, bakTmp, constants.COPYFILE_FICLONE);
        if (existsSync(bak) && !(await isOurBak(sidecar, await sha256File(bak), session))) await move(bak, `${bak}.old-${new Date().toISOString().replaceAll(':', '-')}`);
        bakSha = await sha256File(bakTmp);
        await move(bakTmp, bak);
        await writeSession(sidecar, { ...session, bakSha });
      } catch (e) {
        await rm(bakTmp, { force: true });
        throw e;
      }
    }
    // the file must still be what we checked: a writer between check and rename would be lost
    if (!sameDisk(await diskState(path), session.disk)) throw new ProjectError(`${basename(path)} changed on disk during save; nothing was written`);
    opts.release?.();
    await move(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
  const { outside: _seen, ...rest } = session;
  const next: SessionInfo = { ...rest, ...(rich ? { treeSha: workSha } : {}), disk: await diskState(path), bakWritten: true, ...(bakSha ? { bakSha } : {}) };
  await writeSession(sidecar, next);
  if (readLock(path) === null) writeOurLock(path);
  // the file is saved; a scan left waiting beside it does no harm
  if (rich) await dropSaved(path).catch(() => {});
  return { file: path, sha256: next.disk.sha256, savedSha: next.treeSha ?? next.disk.sha256, bak, unchanged: false };
}

/** Ends the session: removes our lock. Unsaved edits stay in the sidecar for the next open. */
export async function closeFile(file: string): Promise<{ file: string; unsaved: boolean }> {
  const { path, sidecar, session, ws } = await openSession(file);
  removeOurLock(path);
  await writeSession(sidecar, { ...session, open: false });
  return { file: path, unsaved: await unsavedOf(ws, session) };
}
