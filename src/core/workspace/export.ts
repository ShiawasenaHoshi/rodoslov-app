import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openAtdb } from '../atdb/open.ts';
import { sha256File } from '../hash.ts';
import { move } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import type { Workspace } from './workspace.ts';

async function canonical(path: string): Promise<string> {
  const dir = await realpath(dirname(resolve(path))).catch(() => resolve(dirname(path)));
  return join(dir, basename(path));
}

export async function sameFile(a: string, b: string): Promise<boolean> {
  if ((await canonical(a)) === (await canonical(b))) return true;
  if (!existsSync(a) || !existsSync(b)) return false;
  const [sa, sb] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
  return sa.dev === sb.dev && sa.ino === sb.ino;
}

export function fkViolations(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare('PRAGMA foreign_key_check').all().length;
  } finally {
    db.close();
  }
}

export function verify(path: string, baseFkViolations: number): void {
  openAtdb(path).close();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const ic = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (ic.length !== 1 || ic[0]!.integrity_check !== 'ok') throw new ProjectError('integrity_check failed on export');
    const fk = db.prepare('PRAGMA foreign_key_check').all().length;
    if (fk > baseFkViolations) {
      throw new ProjectError(`foreign_key_check failed on export: ${fk} violations, base has ${baseFkViolations}`);
    }
  } finally {
    db.close();
  }
}

/**
 * Copy the working file under a SHARED lock. Without it a concurrent writer (app or agent CLI)
 * committing in rollback-journal mode could leave a torn copy that integrity_check may not catch.
 */
export async function lockedCopy(src: string, dest: string): Promise<void> {
  const db = new DatabaseSync(src, { readOnly: true, timeout: 5000 });
  let inTx = false;
  try {
    db.exec('BEGIN');
    inTx = true;
    db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get();
    await copyFile(src, dest);
  } finally {
    try {
      if (inTx) db.exec('ROLLBACK');
    } finally {
      db.close();
    }
  }
}

/** `unchanged` means the exported file is byte-identical to the base (same SHA-256), not merely row-equal. */
export async function exportWorkspace(
  ws: Workspace,
  outPath: string,
  opts: { force?: boolean } = {},
): Promise<{ outPath: string; sha256: string; unchanged: boolean }> {
  const out = resolve(outPath);
  const protectedFiles: [string, string][] = [
    [ws.project.base.sourcePath, 'the source file'],
    [ws.project.baseFile, 'the exchange base'],
    [ws.workFile, 'the working copy'],
    [ws.journalFile, 'the journal'],
  ];
  for (const [file, what] of protectedFiles) {
    if (await sameFile(out, file)) throw new ProjectError(`refusing to overwrite ${what}`);
  }
  if (existsSync(out) && !opts.force) throw new ProjectError(`${out} already exists (use force)`);
  await mkdir(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await lockedCopy(ws.workFile, tmp);
    await chmod(tmp, 0o644);
    verify(tmp, fkViolations(ws.project.baseFile));
    const sha256 = await sha256File(tmp);
    await move(tmp, out);
    return { outPath: out, sha256, unchanged: sha256 === ws.project.base.sha256 };
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
