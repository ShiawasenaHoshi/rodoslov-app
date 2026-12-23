import { createHash } from 'node:crypto';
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
