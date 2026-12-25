import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Electron's userData folder of the installed app. */
export function defaultUserData(home = homedir(), env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string {
  if (platform === 'win32') return join(env.APPDATA ?? join(home, 'AppData/Roaming'), 'Родослов');
  if (platform === 'darwin') return join(home, 'Library/Application Support/Родослов');
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Родослов');
}

/** Where the window listens for the assistant: a socket file, on Windows a named pipe. */
export const socketFor = (userData: string): string =>
  process.platform === 'win32' ? `\\\\.\\pipe\\rodoslov-${createHash('sha256').update(userData.toLowerCase()).digest('hex').slice(0, 24)}` : join(userData, 'assistant.sock');
/** Lies next to the socket while the app is being replaced by a new version: starting it then would stop the replacement. */
export const updatingMark = (socket: string): string => `${socket}.updating`;
const UPDATING_WITHIN = 60_000;
/** The new version either starts by itself, or nobody starts it: then the mark tells which executable has to change. */
export const leaveMark = (socket: string, startsItself: boolean, exe = process.execPath): void =>
  writeFileSync(updatingMark(socket), startsItself ? '' : JSON.stringify({ exe, ino: statSync(exe).ino }));
export function updating(socket: string): boolean {
  const mark = updatingMark(socket);
  try {
    if (Date.now() - statSync(mark).mtimeMs >= UPDATING_WITHIN) return false;
    const text = readFileSync(mark, 'utf8');
    if (!text) return true;
    const { exe, ino } = JSON.parse(text) as { exe: string; ino: number };
    // for a moment there is none at all
    try { return statSync(exe).ino === ino; } catch { return true; }
  } catch { return false; }
}
