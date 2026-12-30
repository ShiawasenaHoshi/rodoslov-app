import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { OpenDocument } from '../../src/app/main/document.ts';
import { filesDirFor } from '../../src/core/edit/files.ts';
import { socketFor } from '../../src/assistant/socket-path.ts';
import type { Signature } from '../../src/core/rodo/sign.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F, T } from '../../src/model/fields.ts';
import { crash, removeDir } from '../helpers/kill.ts';
import { inventedTree } from '../helpers/invented.ts';
import { AI, HUMAN, jpeg, OTHER, put } from '../helpers/rich.ts';

// The .rodo file, signatures and merging, in the real window. Native dialogs are answered from here.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rodoslov-rich-'));
const SHOTS = process.env.RODOSLOV_SHOTS;
let app: ElectronApplication;
let w: Page;
let ids: Record<string, string>;
let atdb: string;
const problems: string[] = [];
const [rodo, cousin, merged, back] = ['Лукошкины.rodo', 'От Петра.rodo', 'Вместе.rodo', 'Обратно.atdb'].map((n) => join(dir, n)) as [string, string, string, string];
const text = (target: string, field: number, s: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text: s } });
const menu = (id: string) => app.evaluate(({ BrowserWindow }, x) => BrowserWindow.getAllWindows()[0]!.webContents.send('menu', x), id);
/** Paths for the next file dialogs, in turn, and the button for message boxes. */
const answer = (...paths: string[]) => app.evaluate(({ dialog }, p) => {
  const list = [...p];
  dialog.showSaveDialog = (async () => ({ canceled: false, filePath: list.shift() })) as never;
  dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [list.shift()] })) as never;
  dialog.showMessageBox = (async () => ({ response: 0 })) as never;
}, paths);
const shot = async (name: string) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await w.waitForTimeout(250); await w.screenshot({ path: join(SHOTS, `${name}.png`) }); } };
async function edit(file: string, ...work: [Signature, Edit[]][]): Promise<void> {
  const d = await OpenDocument.open(file, { fresh: true });
  for (const [by, edits] of work) await d.apply({ summary: 'x', edits }, by.kind === 'ai' ? 'agent' : 'owner', by);
  await d.save();
  await d.close(false);
}
const person = async (name: string) => {
  await w.locator('.sidebar button', { hasText: 'Люди' }).first().click();
  await w.locator('.table .cell-name', { hasText: name }).first().click();
  await w.locator('.inspector').waitFor();
};

beforeAll(async () => {
  const t = await inventedTree(dir);
  ids = t.ids;
  atdb = t.file;
  put(filesDirFor(atdb), 'метрика.jpg', jpeg(1));
  put(filesDirFor(atdb), 'письма/письмо.jpg', jpeg(2));
  await t.d.apply({ summary: 'x', edits: ['метрика.jpg', 'письма\\письмо.jpg'].flatMap((p, i): Edit[] => [{ op: 'create', ref: `d${i}`, table: 'document', cols: { path: p } }, { op: 'link', kind: 'document', from: `$d${i}`, to: ids.kuzma! }]) }, 'owner', HUMAN);
  await t.d.save();
  await t.d.close(false);
  put(join(dir, 'user'), 'settings.json', Buffer.from(JSON.stringify({ recent: [], values: { signature: 'Василиса', assistant: 'edit' } })));
  app = await _electron.launch({ args: [REPO, atdb], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') } as Record<string, string> });
  w = await app.firstWindow();
  // a click waits for drawn frames, and the virtual display of a build server may give none for seconds after the start
  w.setDefaultTimeout(process.env.CI ? 20_000 : 4000);
  w.on('pageerror', (e) => problems.push(e.message));
  w.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await w.locator('.shell').waitFor();
}, 60000);
afterAll(async () => { await shot('last').catch(() => {}); if (SHOTS) console.log(problems); crash(app.process().pid!); removeDir(dir); });

test('an .atdb becomes one file, no name is asked for', async () => {
  const before = readFileSync(atdb);
  await answer(rodo);
  await menu('toRodo');
  await w.getByText(/подписываются именем «Василиса»/).waitFor();
  expect(await w.locator('dialog').count()).toBe(0);
  await expect.poll(() => w.locator('.file strong').innerText()).toContain('Лукошкины');
  expect(existsSync(rodo)).toBe(true);
  expect(readFileSync(atdb).equals(before)).toBe(true);
  // scans are read from inside the file by the built program
  await person('Лукошкин Кузьма Фомич');
  await expect.poll(() => w.locator('.inspector img').evaluateAll((l) => l.length > 0 && l.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
}, 60000);

test('what an AI has set is marked until a human confirms it', async () => {
  await menu('closeFile');
  await w.locator('.welcome').waitFor();
  await w.locator('.recent', { hasText: 'Лукошкины.rodo' }).waitFor();
  cpSync(rodo, cousin);
  await edit(rodo, [AI, [text(ids.petr!, F.Occupation, 'плотник')]], [HUMAN, [text(ids.kuzma!, F.Occupation, 'мельник'), text(ids.fekla!, F.PersonComment, 'Жила в Синеборске.')]]);
  await edit(cousin, [OTHER, [text(ids.petr!, F.Occupation, 'столяр'), text(ids.kuzma!, F.Occupation, 'пекарь'), text(ids.fekla!, F.PersonComment, 'Уехала в 1910 году.'), text(ids.vasilisa!, F.Occupation, 'учительница')]]);
  await answer(rodo);
  await menu('open');
  await w.locator('.shell').waitFor();
  await person('Лукошкин Пётр Иванович');
  await expect.poll(() => w.locator('.inspector .ai-mark').count()).toBe(1);
  await w.locator('.authors').scrollIntoViewIfNeeded();
  await shot('2-authors');
  await w.getByRole('button', { name: 'Все правки' }).click();
  const changes = w.getByRole('dialog', { name: /^Правки/ });
  await changes.getByText('плотник').first().waitFor();
  await shot('3-changes');
  await w.keyboard.press('Escape');
  await w.getByRole('button', { name: 'Подтвердить всё' }).click();
  await expect.poll(() => w.locator('.inspector .ai-mark').count()).toBe(0);
  await menu('save');
  await expect.poll(() => w.locator('.file small').innerText()).toBe('сохранено');
}, 60000);

test('two files are merged into a third; conflicts wait for a choice', async () => {
  const before = [readFileSync(rodo), readFileSync(cousin)];
  await answer(cousin, merged);
  await menu('mergeFiles');
  const pick = w.getByRole('dialog', { name: 'Объединить два файла' });
  await pick.getByRole('button', { name: 'Выбрать…' }).nth(1).click();
  await pick.getByText('От Петра.rodo').waitFor();
  await shot('4-pick');
  await pick.getByRole('button', { name: 'Сравнить' }).click();
  const d = w.getByRole('dialog', { name: 'Объединение файлов' });
  await d.getByText('Осталось решить: 3').waitFor();
  const make = d.getByRole('button', { name: 'Создать файл…' });
  expect(await make.isDisabled()).toBe(true);
  await d.locator('nav button', { hasText: 'Кузьма' }).click();
  await shot('5-merge');
  await d.getByRole('radio', { name: /Лукошкины\.rodo/ }).first().check();
  await d.getByText('Осталось решить: 2').waitFor();
  // decisions are not thrown away by one key
  await w.keyboard.press('Escape');
  const leaving = w.getByRole('dialog', { name: 'Бросить объединение?' });
  await leaving.getByRole('button', { name: 'Отмена' }).click();
  await d.getByText('Осталось решить: 2').waitFor();
  await d.locator('nav button', { hasText: 'Фёкла' }).click();
  await d.getByText('Оставить оба текста').click();
  await d.getByText('Осталось решить: 1').waitFor();
  await shot('6-both');
  await d.getByRole('button', { name: 'Решить оставшиеся' }).click();
  await shot('6-rest');
  await w.getByRole('menuitem', { name: 'Везде взять из «От Петра.rodo»' }).click();
  await d.getByText('Вопросов не осталось').waitFor();
  await d.getByRole('button', { name: 'Вернуть' }).click();
  await d.getByText('Осталось решить: 1').waitFor();
  await d.getByRole('button', { name: 'Решить оставшиеся' }).click();
  await w.getByRole('menuitem', { name: 'Везде взять из «От Петра.rodo»' }).click();
  await make.click();
  const done = w.getByRole('dialog', { name: 'Файлы объединены' });
  await done.waitFor();
  await shot('7-done');
  expect([readFileSync(rodo), readFileSync(cousin)].every((b, i) => b.equals(before[i]!))).toBe(true);
  await done.getByRole('button', { name: 'Открыть результат' }).click();
  await expect.poll(() => w.locator('.file strong').innerText()).toContain('Вместе');
  await menu('closeFile');
  await w.locator('.welcome').waitFor();
  const o = await OpenDocument.open(merged, { fresh: true });
  try {
    const m = o.model();
    const job = (k: string) => m.str(T.Person, m.meta(ids[k]!)!.recId, F.Occupation);
    expect([job('kuzma'), job('petr'), job('vasilisa')]).toEqual(['мельник', 'столяр', 'учительница']);
    expect(m.str(T.Person, m.meta(ids.fekla!)!.recId, F.PersonComment)).toMatch(/Синеборске[\s\S]*1910/);
  } finally { await o.close(false); }
}, 90000);

test('what comes through MCP is an AI’s whatever it calls itself; what is typed here is this human’s', async () => {
  await answer(rodo);
  await menu('open');
  await w.locator('.shell').waitFor();
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1 })) as never; });
  const talk = async (clientInfo: object, env: Record<string, string>, id: string, occupation: string) => {
    const p = spawn(process.execPath, [join(REPO, 'dist-app/mcp/server.cjs')], { env: { ...process.env, RODOSLOV_SOCKET: socketFor(join(dir, 'user')), ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const last = new Promise<any>((ok) => { createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); if (m.id === 2) ok(m); }); });
      p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo } })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'update_person', arguments: { id, occupation } } })}\n`);
      expect((await last).result.isError).toBe(false);
    } finally { p.kill(); }
  };
  const lines = async () => { await w.locator('.authors details').evaluate((d) => { (d as HTMLDetailsElement).open = true; }); return w.locator('.authors').innerText(); };
  const by = async (name: string) => { await person(name); return lines(); };
  await talk({ name: 'claude-ai', version: '1' }, {}, ids.vasilisa!, 'доярка');
  await expect.poll(() => by('Лукошкина Василиса Петровна')).toContain('ИИ: Claude,');
  await talk({}, { RODOSLOV_CLIENT: 'Gemini' }, ids.vasilisa!, 'пекарь');
  await expect.poll(() => by('Лукошкина Василиса Петровна')).toContain('ИИ: Gemini,');
  // an AI under the name of the human
  await talk({ name: 'Василиса', version: '1' }, {}, ids.vasilisa!, 'швея');
  await expect.poll(() => by('Лукошкина Василиса Петровна')).toContain('ИИ: Василиса,');
  expect(await w.locator('.inspector .ai-mark').count()).toBe(1);
  await w.getByRole('button', { name: 'Подтвердить всё' }).click();
  await expect.poll(() => w.locator('.inspector .ai-mark').count()).toBe(0);
  const own = await lines();
  expect(own).toContain('Василиса,');
  expect(own).not.toContain('другой компьютер');
  // the test's own signature has the same name and another code
  expect(await by('Лукошкин Кузьма Фомич')).toContain('Василиса, другой компьютер');
  await shot('1-signature');
  await menu('save');
  await expect.poll(() => w.locator('.file small').first().innerText()).toBe('сохранено');
  await menu('closeFile');
  await w.locator('.welcome').waitFor();
}, 60000);

test('marriages and divorces are in the card of either spouse', async () => {
  await answer(merged);
  await menu('open');
  await w.locator('.shell').waitFor();
  await person('Лукошкина (Репкина) Агафья Саввична');
  await w.locator('.inspector').getByRole('button', { name: 'Изменить', exact: true }).click();
  const card = w.locator('dialog');
  const block = card.locator('.marriage');
  await block.getByText('Лукошкин Кузьма Фомич').waitFor();
  await block.getByRole('checkbox', { name: 'Развод' }).check();
  await block.locator('.date-input input').nth(1).fill('1879');
  await block.scrollIntoViewIfNeeded();
  await shot('8-marriage');
  await card.getByRole('button', { name: 'Сохранить' }).click();
  await card.waitFor({ state: 'detached' });
  await person('Лукошкин Кузьма Фомич');
  await w.locator('.inspector').getByText(/развод 1879/).waitFor();
  await shot('9-divorce');
  await menu('save');
  await expect.poll(() => w.locator('.file small').first().innerText()).toBe('сохранено');
}, 60000);

test('and back to .atdb with the documents beside it', async () => {
  await answer(back);
  await menu('exportAtdb');
  await expect.poll(() => existsSync(back) && existsSync(join(filesDirFor(back), 'письма', 'письмо.jpg'))).toBe(true);
  expect(readFileSync(join(filesDirFor(back), 'метрика.jpg')).equals(jpeg(1))).toBe(true);
  expect(problems).toEqual([]);
}, 60000);
