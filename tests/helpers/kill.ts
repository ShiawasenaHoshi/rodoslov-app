import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

/** Kills at once, as a crash would. On Windows Playwright starts Electron through a shell, so the whole tree has to go. */
export function crash(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
  else process.kill(pid, 'SIGKILL');
}

/** Windows lets go of the files of a killed program a moment later. */
export const removeDir = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
