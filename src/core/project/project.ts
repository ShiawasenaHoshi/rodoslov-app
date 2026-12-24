import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, parse, resolve } from 'node:path';
import { openAtdb } from '../atdb/open.ts';
import { sha256File } from '../hash.ts';
import { move } from '../platform.ts';
import { ProjectError } from './errors.ts';

export const BASE_FILE = 'atdb/base.atdb';
export const BASE_INFO = 'atdb/base.json';

export interface BaseInfo {
  sourcePath: string;
  sha256: string;
  sizeBytes: number;
  importedAt: string;
  /** Whether a Genery documents folder `<name>.files` sat next to the source. */
  filesDirPresent: boolean;
}

export interface Project {
  dir: string;
  baseFile: string;
  base: BaseInfo;
}

export interface ExportResult {
  outPath: string;
  sha256: string;
  unchanged: true;
}

async function ensureEmptyDir(dir: string): Promise<void> {
  if (existsSync(dir)) {
    if (!(await stat(dir)).isDirectory()) throw new ProjectError(`${dir} is not a directory`);
    if ((await readdir(dir)).length > 0) throw new ProjectError(`project dir ${dir} is not empty`);
  }
  await mkdir(join(dir, 'atdb'), { recursive: true });
}

/** Import a Genery file: validate it, copy it as the immutable exchange base, record provenance. */
export async function createProjectFromAtdb(
  atdbPath: string,
  projectDir: string,
  now: Date = new Date(),
  /** The file the user knows, when `atdbPath` is a copy taken out of it. */
  from: string = atdbPath,
): Promise<Project> {
  const source = resolve(atdbPath);
  openAtdb(source).close(); // validates format and schema version
  const dir = resolve(projectDir);
  await ensureEmptyDir(dir);
  const baseFile = join(dir, BASE_FILE);
  await copyFile(source, baseFile, constants.COPYFILE_EXCL);
  await chmod(baseFile, 0o444);
  const [srcSha, baseSha] = await Promise.all([sha256File(source), sha256File(baseFile)]);
  if (srcSha !== baseSha) throw new ProjectError('copy of the source differs from the source');
  const { dir: srcDir, name } = parse(resolve(from));
  const base: BaseInfo = {
    sourcePath: resolve(from),
    sha256: baseSha,
    sizeBytes: (await stat(baseFile)).size,
    importedAt: now.toISOString(),
    filesDirPresent: existsSync(join(srcDir, `${name}.files`)),
  };
  await writeFile(join(dir, BASE_INFO), `${JSON.stringify(base, null, 2)}\n`);
  return { dir, baseFile, base };
}

export async function openProject(projectDir: string): Promise<Project> {
  const dir = resolve(projectDir);
  const infoPath = join(dir, BASE_INFO);
  if (!existsSync(infoPath)) throw new ProjectError(`${dir} is not a project: ${BASE_INFO} missing`);
  const base = JSON.parse(await readFile(infoPath, 'utf8')) as BaseInfo;
  const baseFile = join(dir, BASE_FILE);
  if ((await sha256File(baseFile)) !== base.sha256) {
    throw new ProjectError('base exchange file was modified since import');
  }
  return { dir, baseFile, base };
}

/**
 * Export is a verified byte copy of the base file.
 * The copy goes to a temp file next to `out` and is renamed into place only after it
 * hashes correctly, so a failed export never leaves a partial file or destroys `out`.
 */
export async function exportAtdb(
  project: Project,
  outPath: string,
  opts: { force?: boolean } = {},
): Promise<ExportResult> {
  const out = resolve(outPath);
  if (out === resolve(project.baseFile)) throw new ProjectError('refusing to overwrite the exchange base');
  if (existsSync(out) && !opts.force) throw new ProjectError(`${out} already exists (use force)`);
  if ((await sha256File(project.baseFile)) !== project.base.sha256) {
    throw new ProjectError('base exchange file was modified since import');
  }
  await mkdir(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await copyFile(project.baseFile, tmp);
    await chmod(tmp, 0o644);
    const sha256 = await sha256File(tmp);
    if (sha256 !== project.base.sha256) throw new ProjectError('exported file differs from the exchange base');
    await move(tmp, out);
    return { outPath: out, sha256, unchanged: true };
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
