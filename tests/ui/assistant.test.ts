import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { crash, removeDir } from '../helpers/kill.ts';
import { socketFor } from '../../src/assistant/socket-path.ts';
import { afterAll, beforeAll, expect, test } from 'vitest';

// The whole way: MCP client → stdio server → socket → the window.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rds-'));
const file = join(dir, 'Pushkin.atdb');
const socket = socketFor(join(dir, 'user'));
let app: ElectronApplication;
let w: Page;
let server: ChildProcess;
let n = 0;
const waiting = new Map<number, (m: { result?: any; error?: any }) => void>();
const rpc = (method: string, params: object = {}) => new Promise<{ result?: any; error?: any }>((ok) => { const id = ++n; waiting.set(id, ok); server.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
const call = async (name: string, args: object = {}) => { const { result } = await rpc('tools/call', { name, arguments: args }); return { text: result.content[0].text as string, error: result.isError as boolean }; };
const access = async (label: string) => {
  await w.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', 'settings'));
  await w.locator('dialog').getByText(label, { exact: true }).click();
  await w.locator('dialog').getByRole('button', { name: 'Готово' }).click();
};

beforeAll(async () => {
  cpSync(join(REPO, 'tests/fixtures/genery/Pushkin.atdb'), file);
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(6000);
  await w.locator('.shell').waitFor();
  server = spawn(process.execPath, [join(REPO, 'dist-app/mcp/server.cjs')], { env: { ...process.env, RODOSLOV_SOCKET: socket }, stdio: ['pipe', 'pipe', 'inherit'] });
  createInterface({ input: server.stdout! }).on('line', (l) => { const m = JSON.parse(l) as { id: number; result?: any; error?: any }; waiting.get(m.id)?.(m); });
}, 60000);
afterAll(() => { server.kill(); crash(app.process().pid!); removeDir(dir); });

test('off by default, then reads, then edits in front of the user', async () => {
  expect((await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'rodoslov' } });
  expect((await rpc('tools/list')).result.tools.find((t: { name: string }) => t.name === 'delete_record').annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
  expect((await rpc('nope')).error.code).toBe(-32601);
  expect(existsSync(socket)).toBe(false);
  expect(await call('tree_info')).toMatchObject({ error: true });

  await access('Отвечает');
  await expect.poll(() => existsSync(socket)).toBe(true);
  expect((await call('tree_info')).text).toContain('Людей 53');
  expect(await call('add_person', { name: 'Проба' })).toMatchObject({ error: true });

  await access('Отвечает и правит');
  const answer = (n: number) => app.evaluate(({ dialog }, r) => { const g = globalThis as any; g.asked ??= []; dialog.showMessageBox = (async (_w: unknown, o: { message: string; detail: string; buttons: string[] }) => { g.asked.push(o); return { response: r, checkboxChecked: false }; }) as never; }, n);
  const asked = () => app.evaluate(() => (globalThis as any).asked as { message: string; detail: string; buttons: string[] }[]);
  await answer(0);
  expect((await call('add_person', { surname: 'Пробный', name: 'Макар' })).text).toContain('«Нет»');
  expect(await w.locator('.toolbar h1 small').innerText()).toContain('53');
  expect(await asked()).toMatchObject([{ detail: 'Новый человек: Пробный Макар', buttons: ['Нет', 'Да'] }]);
  await answer(1);
  const added = await call('add_person', { surname: 'Пробный', name: 'Макар' });
  expect(added).toMatchObject({ error: false });
  await expect.poll(() => w.locator('.toolbar h1 small').innerText()).toContain('54');
  expect(await w.locator('.file small').innerText()).toContain('несохранённые');
  const id = /\[([0-9a-f]{32})\]/.exec(added.text)![1]!;
  await call('show_in_app', { id });
  await expect.poll(() => w.locator('.insp-head h2').innerText()).toContain('Макар');

  // a half-filled card is not overwritten
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', 'addPerson'));
  await w.locator('dialog input').first().fill('Недописанный');
  expect((await call('update_person', { id, occupation: 'мельник' })).text).toContain('недописанным');
  expect(await w.locator('dialog input').first().inputValue()).toBe('Недописанный');
  await w.locator('dialog').last().getByRole('button', { name: 'Отмена' }).click();
  await w.getByRole('button', { name: 'Закрыть', exact: true }).last().click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  await expect.poll(async () => (await call('update_person', { id, occupation: 'мельник' })).error).toBe(false);

  // the same goes for any other form
  await w.locator('.inspector').getByRole('button', { name: 'Добавить' }).click();
  await w.getByRole('menuitem', { name: 'Источник…' }).click();
  await w.locator('dialog textarea').fill('Недописанная цитата');
  await expect.poll(async () => (await call('update_person', { id, occupation: 'пекарь' })).text).toContain('недописанным');
  expect(await w.locator('dialog textarea').inputValue()).toBe('Недописанная цитата');
  await w.locator('dialog').getByRole('button', { name: 'Отмена' }).click();
  await expect.poll(async () => (await call('update_person', { id, occupation: 'пекарь' })).error).toBe(false);

  // many at once: our own window with ticks; closing it is a no
  const many = { where: { sex: 'male' }, set: { occupation: 'мельник' } };
  const box = w.locator('dialog', { hasText: 'Помощник просит внести правок' });
  const refused = call('update_people', many);
  await box.waitFor();
  if (process.env.SHOT) await w.screenshot({ path: process.env.SHOT });
  await w.keyboard.press('Escape');
  expect((await refused).text).toContain('«Нет»');
  const agreed = call('update_people', many);
  await box.locator('.ask-rows .check').nth(1).click();
  await box.getByRole('button', { name: /^Внести/ }).click();
  expect((await agreed).text).toMatch(/Внесено правок: \d+[^]*снял галочки[^]*\(1\)/);
  await box.waitFor({ state: 'detached' });
  expect(await call('undo_last')).toMatchObject({ error: false });

  // after a deletion the file is saved only with the user's word
  await call('delete_record', { id });
  await answer(0);
  expect((await call('save_file')).text).toContain('«Нет»');
  expect((await asked()).at(-1)!.detail).toContain('помощник удалял записи, раз: 1');
  await answer(1);
  expect((await call('save_file')).text).toContain('сохранён');
  await expect.poll(() => w.locator('.file small').innerText()).toBe('сохранено');
  await access('Выключен');
  expect(await call('tree_info')).toMatchObject({ error: true });
}, 60000);
