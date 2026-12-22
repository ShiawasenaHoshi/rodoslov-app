import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';

/**
 * The lock both programs keep next to an open tree, `<file>.~lock`:
 * - its text is `<32 hex characters naming the machine>/<OS user name>`;
 * - a program that finds a lock with another text treats the file as open elsewhere, and Genery then opens it
 *   for reading only, naming the user;
 * - the lock goes away when the file is closed; a killed program leaves it behind.
 *
 * Ours has the same form but its own id, on purpose: with Genery's id Genery would take a file open here for its own
 * and open it for writing.
 */

export function lockPathFor(file: string): string {
  return `${file}.~lock`;
}

function userName(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER ?? 'user';
  }
}

let ourId: string | undefined;
/**
 * Our lock text: 32 upper-case hex characters, "/", the OS user name. Computed once: macOS may rename
 * the computer when the network changes, and a file opened before that must stay ours.
 */
export function ourLockId(): string {
  if (ourId !== undefined) return ourId;
  const user = userName();
  const id = createHash('md5').update(`rodoslov|${hostname()}|${user}`).digest('hex').toUpperCase();
  return (ourId = `${id}/${user}`);
}

/** The lock text, or null when there is no lock (an unreadable lock counts as absent). */
export function readLock(file: string): string | null {
  const path = lockPathFor(file);
  if (!existsSync(path)) return null;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** User name shown for a lock: the part after the last "/". */
export function lockHolder(text: string): string {
  return text.split('/').at(-1) ?? '';
}

/** The holder of somebody else's lock on `file`, or null when the file is free or locked by us. */
export function foreignLockHolder(file: string): string | null {
  const text = readLock(file);
  if (text === null || text === ourLockId()) return null;
  return lockHolder(text);
}

export function writeOurLock(file: string): void {
  writeFileSync(lockPathFor(file), ourLockId());
}

/** Removes the lock only when it is ours. */
export function removeOurLock(file: string): void {
  if (readLock(file) === ourLockId()) rmSync(lockPathFor(file), { force: true });
}
