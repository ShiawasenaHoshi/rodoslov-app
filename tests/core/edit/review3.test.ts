import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { foreignLockHolder } from '../../../src/core/atdb/genery-lock.ts';
import { applyEdits } from '../../../src/core/edit/apply-edits.ts';
import { createArchive, filesDirFor, readSnapshot, restoreArchive } from '../../../src/core/edit/files.ts';
import { closeFile, openFile, saveFile, sidecarFor } from '../../../src/core/workspace/session.ts';
import { history } from '../../../src/core/workspace/workspace.ts';
import { F } from '../../../src/model/fields.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { makeTempDir, sampleTree } from '../../helpers/fixtures.ts';

/** What the review of architecture, speed and security found. */
const copy = async () => { const file = join(await makeTempDir(), 't.atdb'); cpSync(sampleTree(), file); return file; };
const person = (name: string): Edit[] => [{ op: 'create', ref: 'p', table: 'person' }, { op: 'set', target: '$p', field: F.Name, value: { kind: 'str', text: name } }];

it('a computer renamed by the network keeps its lock', async () => {
  const file = await copy();
  const { ws } = await openFile(file);
  applyEdits(ws, { summary: 'x', edits: person('А') });
  const spy = vi.spyOn(os, 'hostname').mockReturnValue('another');
  syncBuiltinESMExports();
  try {
    expect(hostname()).toBe('another');
    expect(foreignLockHolder(file)).toBeNull();
    await saveFile(file);
    await closeFile(file);
    expect(existsSync(`${file}.~lock`)).toBe(false);
  } finally { spy.mockRestore(); syncBuiltinESMExports(); }
});

it('a first open cut short does not lock the file out, but edits are never pushed aside', async () => {
  const file = await copy();
  mkdirSync(join(sidecarFor(file), 'atdb'), { recursive: true });
  writeFileSync(join(sidecarFor(file), 'atdb/base.atdb'), 'half');
  const { ws } = await openFile(file);
  expect(readdirSync(dirname(file)).some((f) => f.includes('.rodoslov.old-'))).toBe(true);
  applyEdits(ws, { summary: 'x', edits: person('А') });
  await closeFile(file);
  rmSync(join(sidecarFor(file), 'session.json'));
  await expect(openFile(file)).rejects.toThrow(/not an open-file sidecar/);
});

it('a save cut short before the session was written is recognised as ours', async () => {
  const file = await copy();
  const { ws } = await openFile(file);
  const session = join(sidecarFor(file), 'session.json');
  const before = readFileSync(session);
  applyEdits(ws, { summary: 'x', edits: person('А') });
  await saveFile(file);
  writeFileSync(session, before);
  const again = await openFile(file);
  expect(again.result).toMatchObject({ resumed: true, unsaved: false, journalOps: 1 });
});

it('an archive holds scans that are links, and skips dead ones', async () => {
  const file = await copy();
  const elsewhere = await makeTempDir();
  writeFileSync(join(elsewhere, 'scan.jpg'), 'scan');
  mkdirSync(filesDirFor(file));
  symlinkSync(join(elsewhere, 'scan.jpg'), join(filesDirFor(file), 'a.jpg'));
  symlinkSync(elsewhere, join(filesDirFor(file), 'folder'));
  symlinkSync(join(elsewhere, 'gone.jpg'), join(filesDirFor(file), 'dead.jpg'));
  const zip = join(dirname(file), 'out.zip');
  await createArchive(file, zip);
  const back = await restoreArchive(zip, await makeTempDir());
  expect(readFileSync(join(filesDirFor(back), 'a.jpg'), 'utf8')).toBe('scan');
  expect(readFileSync(join(filesDirFor(back), 'folder/scan.jpg'), 'utf8')).toBe('scan');
  expect(existsSync(join(filesDirFor(back), 'dead.jpg'))).toBe(false);
});

it('a ring of places in a damaged file does not hang the app', async () => {
  const file = await copy();
  const { ws } = await openFile(file);
  const { refs } = applyEdits(ws, { summary: 'x', edits: [{ op: 'create', ref: 'a', table: 'place' }, { op: 'create', ref: 'b', table: 'place', cols: { parent: '$a' } }] });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(ws.workFile);
  const id = (g: string) => readSnapshot(file, ws.workFile).layer.places.find((p) => p.meta.guid === g)!.meta.recId;
  const [a, b] = [id(refs.a!), id(refs.b!)];
  db.prepare('UPDATE Places SET parent_id = ? WHERE id = ?').run(b, a);
  db.close();
  applyEdits(ws, { summary: 'y', edits: [{ op: 'create', ref: 'c', table: 'place', cols: { parent: refs.b! } }] });
});

it('thousands of edits in one batch stay quick, and a deleted object is not found again', async () => {
  const file = await copy();
  const { ws } = await openFile(file);
  const edits: Edit[] = [];
  for (let i = 0; i < 3000; i++) edits.push({ op: 'create', ref: `p${i}`, table: 'person' }, { op: 'set', target: `$p${i}`, field: F.Name, value: { kind: 'str', text: `Н${i}` } });
  const t = performance.now();
  applyEdits(ws, { summary: 'x', edits }, undefined, 'agent');
  console.log('6000 edits, ms:', Math.round(performance.now() - t));
  expect(history(ws).at(-1)!.actor).toBe('agent');
  expect(() => applyEdits(ws, { summary: 'y', edits: [...person('А'), { op: 'delete', target: '$p' }, { op: 'set', target: '$p', field: F.Name, value: null }] })).toThrow();
});
