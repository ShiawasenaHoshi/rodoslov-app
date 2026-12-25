import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { inventedTree } from '../helpers/invented.ts';
import { crash, removeDir } from '../helpers/kill.ts';
import { release, updateServer } from '../helpers/update-server.ts';
import type { UpdateServer } from '../helpers/update-server.ts';

const REPO = resolve(import.meta.dirname, '../..');
const FILE = Buffer.alloc(3_000_000, 'invented');
// run from sources a Mac takes the way of an installed app, the rest go through the browser
const installs = process.platform === 'darwin';
const SHOTS = process.env.RODOSLOV_SHOTS;
let dir: string;
let user: string;
let file: string;
let server: UpdateServer;
let app: ElectronApplication;
let w: Page;
const settings = (): Record<string, unknown> => (JSON.parse(readFileSync(join(user, 'settings.json'), 'utf8')) as { values: Record<string, unknown> }).values;
const card = () => w.locator('.update-card');
const shot = async (name: string): Promise<void> => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await w.screenshot({ path: join(SHOTS, `${name}.png`) }); } };
const menu = (id: string) => app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', x), id);
async function launch(): Promise<void> {
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: user, RODOSLOV_UPDATE_SERVER: server.url } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(8000);
  await w.locator('.shell').waitFor();
}
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'rodoslov-updates-'));
  user = join(dir, 'user');
  const t = await inventedTree(dir);
  await t.d.save();
  await t.d.close(false);
  file = t.file;
  server = await updateServer();
  server.offer(release('99.0.0', FILE), FILE);
  await launch();
}, 60000);
afterAll(() => { crash(app.process().pid!); server.close(); removeDir(dir); });

test('the first start asks nothing, the second asks once, and only a yes brings a request', async () => {
  await w.waitForTimeout(1500);
  expect(await card().count()).toBe(0);
  // the next one quits at once while this one still holds the lock of the only instance
  const gone = new Promise((r) => { app.process().once('exit', r); });
  crash(app.process().pid!);
  await gone;
  await launch();
  await card().getByText('Сообщать о новых версиях?').waitFor();
  await shot('1-ask');
  expect(server.seen).toEqual([]);
  await card().getByRole('button', { name: 'Да, сообщать' }).click();
  await card().getByText('Вышел Родослов 99.0.0').waitFor();
  await shot('2-available');
  expect(settings().updates).toBe(true);
  // nothing about the person, the version or the system
  const { headers } = server.seen[0]!;
  expect(headers['user-agent']).toBe('Rodoslov');
  expect(JSON.stringify(headers)).not.toMatch(/electron|chrome|mac|windows|linux|cookie/i);
}, 60000);

test('the notes are text, whatever is written in them; a dialog keeps the card away', async () => {
  await card().getByRole('button', { name: 'Что нового' }).click();
  await w.locator('dialog .release-notes li').nth(1).waitFor();
  expect(await card().count()).toBe(0);
  expect(await w.locator('dialog .release-notes img, dialog .release-notes a').count()).toBe(0);
  expect(await w.locator('dialog .release-notes').innerText()).toContain('<img src=x');
  expect(await w.locator('dialog .release-notes').innerText()).not.toContain('перетащите');
  await shot('3-news');
  await w.locator('dialog').getByRole('button', { name: 'Пропустить эту версию' }).click();
  await card().waitFor({ state: 'detached' });
  await expect.poll(() => (settings().updateMemo as { skipped?: string }).skipped).toBe('99.0.0');
}, 60000);

test('settings switch it off and check by hand; the window itself stays offline', async () => {
  await menu('settings');
  const box = w.locator('dialog').getByRole('checkbox', { name: /Сообщать, когда/ });
  expect(await box.isChecked()).toBe(true);
  await box.uncheck();
  await expect.poll(() => settings().updates).toBe(false);
  await shot('4-settings');
  await w.locator('dialog').getByRole('button', { name: 'Проверить обновления' }).click();
  await card().getByText('Вышел Родослов 99.0.0').waitFor();
  expect(await w.evaluate((u) => fetch(u).then(() => 'open', () => 'blocked'), server.url)).toBe('blocked');
  const { latest } = server;
  server.latest = (_q, r) => { r.writeHead(429).end(); };
  await menu('checkUpdates');
  await w.locator('.toasts').getByText('GitHub просит подождать').waitFor();
  server.latest = latest;
}, 60000);

test('unsaved work is asked about before a restart, and staying keeps it', async () => {
  await app.evaluate(({ shell, autoUpdater, dialog }) => {
    const g = globalThis as unknown as { opened: string[]; feed: string[]; quits: number; asked: string[]; answer: number };
    Object.assign(g, { opened: [], feed: [], quits: 0, asked: [], answer: 1 });
    shell.openExternal = async (u) => { g.opened.push(u); };
    autoUpdater.setFeedURL = (o) => { g.feed.push(o.url); };
    autoUpdater.checkForUpdates = () => { setTimeout(() => (autoUpdater as unknown as { emit(e: string): void }).emit('update-downloaded'), 50); };
    autoUpdater.quitAndInstall = () => { g.quits++; };
    dialog.showMessageBox = (async (_w: unknown, o: { message: string }) => { g.asked.push(o.message); return { response: g.answer, checkboxChecked: false }; }) as unknown as typeof dialog.showMessageBox;
  });
  const main = () => app.evaluate(() => { const g = globalThis as unknown as { opened: string[]; feed: string[]; quits: number; asked: string[] }; return { opened: g.opened, feed: g.feed, quits: g.quits, asked: g.asked }; });
  await menu('addPerson');
  await w.locator('dialog .row').filter({ hasText: 'Имя' }).locator('input').first().fill('Проба');
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  await card().getByRole('button', { name: installs ? 'Обновить' : 'Скачать' }).click();
  if (!installs) {
    await card().getByText('скачивается в браузере').waitFor();
    expect((await main()).opened[0]).toContain('/releases/download/v99.0.0/');
    return;
  }
  await card().getByText('Версия 99.0.0 готова').waitFor();
  await shot('5-ready');
  expect((await main()).feed).toEqual([]);
  await card().getByRole('button', { name: 'Перезапустить и обновить' }).click();
  await card().getByText('когда вы закроете Родослов').waitFor();
  expect(await main()).toMatchObject({ quits: 0, asked: [expect.stringContaining('Сохранить изменения') as string] });
  expect(await w.locator('.file small').innerText()).toContain('несохранённые');
  // a save that fails is told about, and nothing is closed
  await app.evaluate(() => { (globalThis as unknown as { answer: number }).answer = 0; });
  const before = readFileSync(file);
  writeFileSync(file, Buffer.concat([before, Buffer.from('changed by another program')]));
  await card().getByRole('button', { name: 'Перезапустить сейчас' }).click();
  await expect.poll(async () => (await main()).asked.length).toBe(3);
  await card().getByText('когда вы закроете Родослов').waitFor();
  expect((await main()).quits).toBe(0);
  expect(await w.locator('.file small').innerText()).toContain('несохранённые');
  writeFileSync(file, before);
  await card().getByRole('button', { name: 'Перезапустить сейчас' }).click();
  await expect.poll(async () => (await main()).quits).toBe(1);
  expect(readFileSync(file).equals(before)).toBe(false);
  expect((await main()).feed).toHaveLength(1);
}, 60000);

// the way of a release build, with every host led to this computer; the certificate is made for one run
test.runIf(installs)('the real addresses: https all the way, through a redirect and never to plain http', async () => {
  const [key, cert] = [join(dir, 'key.pem'), join(dir, 'cert.pem')];
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  let to = `${server.url}/plain.zip`;
  const hosts: string[] = [];
  const https = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (q, r) => {
    hosts.push(q.headers.host ?? '');
    if (q.url!.endsWith('/latest')) r.end(JSON.stringify(release('99.0.0', FILE)));
    else if (q.url!.includes('/download/')) r.writeHead(302, { Location: to }).end();
    else r.end(FILE);
  });
  await new Promise<void>((ok) => { https.listen(0, '127.0.0.1', ok); });
  const own = mkdtempSync(join(dir, 'user-'));
  const { RODOSLOV_UPDATE_SERVER: _, ...env } = process.env;
  const seen = server.seen.length;
  const a = await _electron.launch({ args: [`--host-resolver-rules=MAP * 127.0.0.1:${(https.address() as AddressInfo).port}, EXCLUDE 127.0.0.1`, '--ignore-certificate-errors', REPO], env: { ...env, RODOSLOV_USER_DATA: own } as Record<string, string> });
  try {
    const p = await a.firstWindow();
    p.setDefaultTimeout(8000);
    const c = p.locator('.update-card');
    await p.locator('button').first().waitFor();
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', 'checkUpdates'));
    await c.getByRole('button', { name: 'Обновить' }).click();
    await c.getByText('Не получилось скачать').waitFor();
    expect(server.seen.length).toBe(seen);
    to = 'https://files.example/real.zip';
    await c.getByRole('button', { name: 'Обновить' }).click();
    await c.getByText('Версия 99.0.0 готова').waitFor();
    expect(hosts).toEqual(['api.github.com', 'github.com', 'github.com', 'files.example']);
  } finally { crash(a.process().pid!); https.close(); https.closeAllConnections(); }
}, 60000);
