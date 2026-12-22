import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crash, removeDir } from '../helpers/kill.ts';
import { openAtdb } from '../../src/core/atdb/open.ts';
import { readGeneryLayer } from '../../src/core/atdb/read-layer.ts';
import { buildModel } from '../../src/model/model.ts';

// Everything that reads or writes files besides the open one. Native dialogs are answered from here.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rodoslov-files-'));
const file = join(dir, 'Pushkin.atdb');
const out = (n: string) => join(dir, 'out', n);
let app: ElectronApplication;
let w: Page;
const problems: string[] = [];
const read = (f: string) => { const h = openAtdb(f); try { return buildModel(readGeneryLayer(h)); } finally { h.close(); } };
const menu = (id: string) => app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', x), id);
const answer = (path: string) => app.evaluate(({ dialog }, p) => {
  dialog.showSaveDialog = (async () => ({ canceled: false, filePath: p })) as never;
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as never;
}, path);
const arrived = (f: string) => expect.poll(() => existsSync(f) && readFileSync(f).length > 0, { timeout: 15000 }).toBe(true);
const section = (name: string) => w.locator('.sidebar button', { hasText: name }).first().click();

beforeAll(async () => {
  mkdirSync(join(dir, 'out'));
  cpSync(join(REPO, 'tests/fixtures/genery/Pushkin.atdb'), file);
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(6000);
  w.on('pageerror', (e) => problems.push(e.message));
  w.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await w.locator('.shell').waitFor();
}, 60000);
afterAll(() => { crash(app.process().pid!); removeDir(dir); });

test('reports: PDF, HTML, CSV', async () => {
  await section('Отчёты');
  await w.locator('.report').waitFor();
  for (const [item, name, start] of [['PDF', 'r.pdf', '%PDF'], ['HTML', 'r.html', '<!doctype']] as const) {
    await answer(out(name));
    await w.locator('.toolbar').getByRole('button', { name: 'Сохранить' }).click();
    await w.getByRole('menuitem', { name: item }).click();
    await arrived(out(name));
    expect(readFileSync(out(name), 'latin1').startsWith(start)).toBe(true);
  }
  await w.getByRole('radio', { name: 'Список людей' }).click();
  await answer(out('r.csv'));
  await w.locator('.toolbar').getByRole('button', { name: 'Сохранить' }).click();
  await w.getByRole('menuitem', { name: 'CSV' }).click();
  await arrived(out('r.csv'));
  expect(readFileSync(out('r.csv'), 'utf8').trim().split('\r\n')).toHaveLength(54);
}, 60000);

test('the tree goes to SVG, PNG and a PDF of several sheets', async () => {
  await section('Древо');
  for (const [item, name] of [['SVG', 't.svg'], ['PNG', 't.png']] as const) {
    await answer(out(name));
    await w.locator('.toolbar').getByRole('button', { name: 'Печать и сохранение' }).click();
    await w.getByRole('menuitem', { name: item }).click();
    await arrived(out(name));
  }
  expect(readFileSync(out('t.svg'), 'utf8')).toContain('Пушкин');
  const png = readFileSync(out('t.png'));
  const width = Number(/<svg[^>]* width="(\d+)/.exec(readFileSync(out('t.svg'), 'utf8'))![1]);
  expect([png.readUInt32BE(16) / width, png.length > 20000]).toEqual([expect.closeTo(2, 1), true]);
  await menu('print');
  await w.getByRole('radio', { name: 'На несколько листов' }).click();
  await answer(out('t.pdf'));
  await w.getByRole('button', { name: 'Сохранить PDF' }).click();
  await arrived(out('t.pdf'));
  expect((readFileSync(out('t.pdf'), 'latin1').match(/\/Type\s*\/Page\b/g) ?? []).length).toBeGreaterThan(1);
  await w.locator('dialog').waitFor({ state: 'detached' });
}, 60000);

test('documents: a file is attached, framed, and shown', async () => {
  const pic = join(dir, 'скан.png');
  writeFileSync(pic, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP4z8CAB+GTG8HSALfKY52fTcuYAAAAAElFTkSuQmCC', 'base64'));
  await section('Люди');
  await w.locator('.tr:not(.th)').first().click();
  await answer(pic);
  await menu('addDocument');
  await w.getByRole('button', { name: 'Выбрать файлы' }).click();
  await arrived(join(dir, 'Pushkin.files', 'скан.png'));
  await w.keyboard.press('Escape');
  await w.locator('dialog').waitFor({ state: 'detached' });
  await section('Документы');
  await expect.poll(() => w.locator('.tile').count()).toBe(19);
  await w.locator('.tile .thumb').first().click();
  await w.locator('.viewer').waitFor();
  await w.keyboard.press('Escape');
}, 60000);

test('GEDCOM goes out and comes back', async () => {
  await answer(out('x.ged'));
  await menu('exportGedcom');
  await w.locator('dialog button[type=submit]').click();
  await arrived(out('x.ged'));
  await w.locator('dialog').waitFor({ state: 'detached' });
  await menu('importGedcom');
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached', timeout: 15000 });
  await section('Люди');
  await expect.poll(() => w.locator('.toolbar h1 small').innerText()).toBe('106');
  await menu('undo');
  await expect.poll(() => w.locator('.toolbar h1 small').innerText()).toBe('53');
}, 60000);

test('a filter decides who goes into a new file', async () => {
  await w.locator('.toolbar').getByRole('button', { name: 'Фильтр' }).click();
  await w.getByRole('menuitem', { name: 'Без фото' }).click();
  const n = Number((await w.locator('.toolbar h1 small').innerText()).split(' ')[0]);
  expect(n).toBeLessThan(53);
  await answer(out('part.atdb'));
  await menu('saveFiltered');
  await w.locator('dialog button[type=submit]').click();
  await arrived(out('part.atdb'));
  await w.locator('dialog').waitFor({ state: 'detached' });
  expect(read(out('part.atdb')).persons.size).toBe(n);
}, 60000);

test('an archive is made', async () => {
  await answer(out('a.zip'));
  await menu('archive');
  await arrived(out('a.zip'));
}, 60000);

test('nothing went wrong in the console', () => { expect(problems).toEqual([]); });
