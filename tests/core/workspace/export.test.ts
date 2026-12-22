import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { exportWorkspace } from '../../../src/core/workspace/export.ts';
import { createWorkspace, runOperation, undo } from '../../../src/core/workspace/workspace.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';

const PUSHKIN_SHA = 'c39736c6bcea7119152659c1d39846b7ec3c0a50a8ee82db5ac71829a890bb4a';
const owner = { actor: 'owner' as const, kind: 'test', summary: 't' };

describe('exportWorkspace', () => {
  it('exports the untouched working copy with the base SHA-256', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    const res = await exportWorkspace(w, join(tmp, 'out.atdb'));
    expect(res.sha256).toBe(PUSHKIN_SHA);
    expect(res.unchanged).toBe(true);
  });

  it('exports an edit, and the edit is readable in the exported file', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'Exported' WHERE id = 1"));
    const out = join(tmp, 'out.atdb');
    const res = await exportWorkspace(w, out);
    expect(res.unchanged).toBe(false);
    const db = new DatabaseSync(out, { readOnly: true });
    expect((db.prepare('SELECT vstr FROM ValuesStr WHERE id = 1').get() as { vstr: string }).vstr).toBe('Exported');
    db.close();
  });

  it('after undo the export equals the base again', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    const { op } = runOperation(w, owner, (db) => db.exec("UPDATE ValuesStr SET vstr = 'Tmp' WHERE id = 1"));
    undo(w, op!.id, 'owner');
    const res = await exportWorkspace(w, join(tmp, 'out.atdb'));
    expect(dumpDatabase(join(tmp, 'out.atdb'))).toBe(dumpDatabase(sampleTree()));
    // Rows equal, but the SQLite header (file change counter etc.) changed after a write transaction,
    // so the bytes differ from the base.
    expect(res.unchanged).toBe(false);
  });

  it('refuses to overwrite the source, the base, the working copy or the journal', async () => {
    const tmp = await makeTempDir();
    const src = join(tmp, 'Src.atdb');
    await writeFile(src, await readFile(sampleTree()));
    const w = await createWorkspace(src, join(tmp, 'p.rodoslov'));
    for (const target of [src, w.project.baseFile, w.workFile, w.journalFile]) {
      await expect(exportWorkspace(w, target, { force: true })).rejects.toThrow(/refusing to overwrite/);
    }
    const caseVariant = join(tmp, 'SRC.ATDB');
    if (existsSync(caseVariant)) {
      await expect(exportWorkspace(w, caseVariant, { force: true })).rejects.toThrow(/refusing to overwrite/);
    }
    expect((await readdir(tmp)).some((n) => n.includes('.tmp-'))).toBe(false);
  });

  it('refuses an existing target without force', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    const out = join(tmp, 'out.atdb');
    await writeFile(out, 'x');
    await expect(exportWorkspace(w, out)).rejects.toThrow(/already exists \(use force\)/);
    expect(await readFile(out, 'utf8')).toBe('x');
  });

  it('creates a missing target directory', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    const out = join(tmp, 'a', 'b', 'out.atdb');
    expect((await exportWorkspace(w, out)).unchanged).toBe(true);
    expect(existsSync(out)).toBe(true);
  });

  it('leaves no temp file when verification fails', async () => {
    const tmp = await makeTempDir();
    const w = await createWorkspace(sampleTree(), join(tmp, 'p.rodoslov'));
    const fh = await open(w.workFile, 'r+');
    const size = (await fh.stat()).size;
    await fh.write(Buffer.alloc(4096, 0), 0, 4096, Math.floor(size / 8192) * 4096);
    await fh.close();
    const out = join(tmp, 'out.atdb');
    await expect(exportWorkspace(w, out)).rejects.toThrow();
    expect(existsSync(out)).toBe(false);
    expect((await readdir(tmp)).some((n) => n.includes('.tmp-'))).toBe(false);
  });
});
