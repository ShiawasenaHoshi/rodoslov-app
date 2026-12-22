import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Electron's userData folder of the installed app. */
export const defaultUserData = (): string =>
  process.platform === 'win32' ? join(process.env.APPDATA ?? join(homedir(), 'AppData/Roaming'), 'Родослов') : join(homedir(), 'Library/Application Support/Родослов');

/** Where the window listens for the assistant: a socket file, on Windows a named pipe. */
export const socketFor = (userData: string): string =>
  process.platform === 'win32' ? `\\\\.\\pipe\\rodoslov-${createHash('sha256').update(userData.toLowerCase()).digest('hex').slice(0, 24)}` : join(userData, 'assistant.sock');
