import { renameSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { extname } from 'node:path';

export const isWindows = process.platform === 'win32';

/** On Windows an antivirus or an indexer may hold a file it has just seen for a moment. */
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const isBusy = (e: unknown): boolean => isWindows && BUSY.has((e as NodeJS.ErrnoException).code ?? '');
const TRIES = 12;

/** `rename` that waits out a passing hold on the file, about three seconds at most. */
export async function move(from: string, to: string): Promise<void> {
  for (let n = 1; ; n++) {
    try { return await rename(from, to); } catch (e) {
      if (!isBusy(e) || n === TRIES) throw e;
      await new Promise((r) => setTimeout(r, 40 * n));
    }
  }
}
/** Clears away what is no longer needed; what cannot go now does not spoil the work that is done. */
export const sweep = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
export function moveSync(from: string, to: string): void {
  for (let n = 1; ; n++) {
    try { return renameSync(from, to); } catch (e) {
      if (!isBusy(e) || n === TRIES) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * n);
    }
  }
}

/** Trees keep paths with "/", whatever the system. */
export const toStored = (path: string): string => (isWindows ? path.replaceAll('\\', '/') : path);

/** A name given on a Mac may be impossible on Windows: "a:b?.jpg" lies there as "a_b_.jpg". */
export function diskName(stored: string, windows = isWindows): string {
  if (!windows) return stored;
  return stored.split('/').map((s) => (s === '.' || s === '..' ? s : s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, (t) => '_'.repeat(t.length)))).join('/');
}

/** A tree with its scans in one file; anything else is an `.atdb` with a folder beside it. */
export const isRodo = (path: string): boolean => extname(path).toLowerCase() === '.rodo';
