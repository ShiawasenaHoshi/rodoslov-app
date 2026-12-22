import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../../../src/core/hash.ts';
import { ProjectError } from '../../../src/core/project/errors.ts';
import {
  BASE_FILE,
  BASE_INFO,
  createProjectFromAtdb,
  exportAtdb,
  openProject,
} from '../../../src/core/project/project.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

const PUSHKIN_SHA = 'c39736c6bcea7119152659c1d39846b7ec3c0a50a8ee82db5ac71829a890bb4a';

describe('project and copy exchange', () => {
  it('sha256File hashes the fixture', async () => {
    expect(await sha256File(sampleTree())).toBe(PUSHKIN_SHA);
  });

  it('creates a project with an immutable base and provenance', async () => {
    const dir = join(await makeTempDir(), 'pushkin.rodoslov');
    const now = new Date('2026-12-18T10:00:00Z');
    const p = await createProjectFromAtdb(sampleTree(), dir, now);
    expect(p.base.sha256).toBe(PUSHKIN_SHA);
    expect(p.base.importedAt).toBe('2026-12-18T10:00:00.000Z');
    expect(p.base.filesDirPresent).toBe(false);
    expect(await sha256File(join(dir, BASE_FILE))).toBe(PUSHKIN_SHA);
    expect((await stat(join(dir, BASE_FILE))).mode & 0o222).toBe(0);
    const info = JSON.parse(await readFile(join(dir, BASE_INFO), 'utf8'));
    expect(info.sha256).toBe(PUSHKIN_SHA);
    expect(await sha256File(sampleTree())).toBe(PUSHKIN_SHA); // source untouched
  });

  it('round-trips with zero operations to the identical SHA-256', async () => {
    const tmp = await makeTempDir();
    await createProjectFromAtdb(sampleTree(), join(tmp, 'p.rodoslov'));
    const p = await openProject(join(tmp, 'p.rodoslov'));
    const out = join(tmp, 'out.atdb');
    const res = await exportAtdb(p, out);
    expect(res).toEqual({ outPath: out, sha256: PUSHKIN_SHA, unchanged: true });
    expect(await sha256File(out)).toBe(PUSHKIN_SHA);
  });

  it('notices a .files folder next to the source', async () => {
    const tmp = await makeTempDir();
    const src = join(tmp, 'Sample.atdb');
    await writeFile(src, await readFile(sampleTree()));
    await mkdir(join(tmp, 'Sample.files'));
    const p = await createProjectFromAtdb(src, join(tmp, 's.rodoslov'));
    expect(p.base.filesDirPresent).toBe(true);
  });

  it('refuses a non-empty project dir', async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, 'something'), 'x');
    await expect(createProjectFromAtdb(sampleTree(), dir)).rejects.toThrow(ProjectError);
  });

  it('detects a tampered base on open', async () => {
    const dir = join(await makeTempDir(), 't.rodoslov');
    await createProjectFromAtdb(sampleTree(), dir);
    const base = join(dir, BASE_FILE);
    await chmod(base, 0o644);
    await writeFile(base, 'tampered');
    await expect(openProject(dir)).rejects.toThrow(/base exchange file was modified/);
  });

  it('will not overwrite an existing file without force, nor the base itself', async () => {
    const tmp = await makeTempDir();
    const p = await createProjectFromAtdb(sampleTree(), join(tmp, 'f.rodoslov'));
    const out = join(tmp, 'exists.atdb');
    await writeFile(out, 'old');
    await expect(exportAtdb(p, out)).rejects.toThrow(/already exists/);
    await expect(exportAtdb(p, out, { force: true })).resolves.toMatchObject({ sha256: PUSHKIN_SHA });
    await expect(exportAtdb(p, p.baseFile, { force: true })).rejects.toThrow(/exchange base/);
  });

  it('does not export when the base was tampered after open, and leaves no partial file', async () => {
    const tmp = await makeTempDir();
    await createProjectFromAtdb(sampleTree(), join(tmp, 'p.rodoslov'));
    const p = await openProject(join(tmp, 'p.rodoslov'));
    await chmod(p.baseFile, 0o644);
    await writeFile(p.baseFile, 'tampered');
    const out = join(tmp, 'o.atdb');
    await expect(exportAtdb(p, out)).rejects.toThrow(/modified/);
    expect(existsSync(out)).toBe(false);
    expect((await readdir(tmp)).filter((f) => f.includes('.tmp-'))).toEqual([]);
  });

  it('forced export over an existing file keeps that file when the base is tampered', async () => {
    const tmp = await makeTempDir();
    await createProjectFromAtdb(sampleTree(), join(tmp, 'p.rodoslov'));
    const p = await openProject(join(tmp, 'p.rodoslov'));
    const out = join(tmp, 'existing.atdb');
    await writeFile(out, 'old');
    await chmod(p.baseFile, 0o644);
    await writeFile(p.baseFile, 'tampered');
    await expect(exportAtdb(p, out, { force: true })).rejects.toThrow(/modified/);
    expect(await readFile(out, 'utf8')).toBe('old');
  });
});
