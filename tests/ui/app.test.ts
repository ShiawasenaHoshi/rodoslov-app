import { cpSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crash, removeDir } from '../helpers/kill.ts';
import { openAtdb } from '../../src/core/atdb/open.ts';
import { readGeneryLayer } from '../../src/core/atdb/read-layer.ts';
import { buildModel } from '../../src/model/model.ts';

// Drives the built app; run `npm run test:ui`, which builds it first.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rodoslov-ui-'));
const file = join(dir, 'Pushkin.atdb');
let app: ElectronApplication;
let w: Page;
const problems: string[] = [];

const model = () => { const h = openAtdb(file); try { return buildModel(readGeneryLayer(h)); } finally { h.close(); } };
const find = (name: string) => { const m = model(); const id = [...m.persons.keys()].find((p) => m.fullName(p).replaceAll(/\s+/g, ' ') === name); return { m, id }; };
const section = (name: string) => w.locator('.sidebar button', { hasText: name }).first().click();
const row = (label: string) => w.locator('dialog .row').filter({ has: w.locator('.row-label', { hasText: new RegExp(`^${label}$`) }) }).locator('input, textarea').first();
const pickPerson = async (name: string) => { await section('Люди'); await w.locator('.search input').fill(name); await w.locator('.tr:not(.th)', { hasText: name }).first().click(); };

async function launch(): Promise<void> {
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(6000);
  w.on('pageerror', (e) => problems.push(e.message));
  w.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await w.locator('.shell').waitFor();
}
beforeAll(async () => { cpSync(join(REPO, 'tests/fixtures/genery/Pushkin.atdb'), file); await launch(); }, 60000);
// unsaved edits would bring up a native question that nobody answers here
afterAll(() => { crash(app.process().pid!); removeDir(dir); });

test('a relative is added, edited, undone, redone and saved into the same file', async () => {
  await pickPerson('Пушкин Лев Сергеевич');
  await w.locator('.inspector').getByRole('button', { name: 'Добавить' }).click();
  await w.getByRole('menuitem', { name: 'Сын', exact: true }).click();
  await row('Имя').fill('Тест');
  await row('Дата').fill('12.03.1840');
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  await expect.poll(() => w.locator('.insp-head h2').innerText()).toContain('Тест');
  expect(await w.locator('.insp-head h2').innerText()).toMatch(/^Пушкин Тест Львович/);
  expect(await w.locator('.file small').innerText()).toContain('несохранённые');
  await w.locator('.side-foot').getByRole('button', { name: /^Отменить/ }).click();
  await expect.poll(() => w.locator('.toolbar h1 small').innerText()).not.toContain('54');
  await w.locator('.side-foot').getByRole('button', { name: /^Повторить/ }).click();
  await w.locator('.side-foot').getByRole('button', { name: /^Сохранить/ }).click();
  await expect.poll(() => w.locator('.file small').innerText()).toBe('сохранено');
  const { m, id } = find('Пушкин Тест Львович');
  expect(id).toBeDefined();
  expect(m.fullName(m.father(id!)!)).toContain('Лев Сергеевич');
  expect(m.lifeYears(id!)).toContain('1840');
  expect(m.persons.size).toBe(54);
  expect(existsSync(`${file}.bak`)).toBe(true);
}, 60000);

test('every section opens', async () => {
  for (const s of ['Древо', 'События', 'Документы', 'Места', 'Источники', 'Роды', 'Задачи', 'Отчёты', 'Памятные даты', 'Статистика', 'Замечания', 'Дубли', 'Люди']) {
    await section(s);
    await expect.poll(() => w.locator('.section .toolbar h1').innerText()).toContain(s);
  }
}, 60000);

test('the tree adds a parent from a node and shows every view', async () => {
  await pickPerson('Пушкин Тест');
  await w.locator('.inspector').getByRole('button', { name: /Действия|Ещё/ }).first().click();
  await w.getByRole('menuitem', { name: 'Показать на древе' }).click();
  await w.locator('.node-add button').first().click();
  await w.getByRole('menuitem', { name: 'Мать' }).click();
  await row('Имя').fill('Мария');
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  await expect.poll(() => w.locator('.canvas svg text', { hasText: 'Мария' }).count()).toBeGreaterThan(0);
  const view = w.locator('.toolbar select');
  for (const v of await view.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))) {
    await view.selectOption(v);
    await expect.poll(() => w.locator('.canvas .svg > svg').count()).toBe(1);
  }
  await view.selectOption('direct');
}, 60000);

test('the panel goes back to the person before and closes, giving its room away', async () => {
  const head = () => w.locator('.insp-head h2').innerText();
  await pickPerson('Пушкин Лев Сергеевич');
  await w.locator('.inspector .plink').first().waitFor();
  const [was, name] = [await head(), await w.locator('.inspector .plink').first().evaluate((e) => e.firstChild!.textContent)];
  expect((await w.locator('.inspector .insp h3').allInnerTexts()).slice(0, 2).map((x) => x.toLowerCase())).toEqual(['даты', 'родители']);
  await w.locator('.inspector .plink').first().click();
  await expect.poll(head).toBe(name);
  await w.locator('.insp-top').getByRole('button', { name: 'Назад' }).click();
  await expect.poll(head).toBe(was);
  const width = () => w.locator('.section').evaluate((e) => e.getBoundingClientRect().width);
  const narrow = await width();
  await w.locator('.insp-head h2').click();
  await w.keyboard.press('Escape');
  await w.locator('.inspector').waitFor({ state: 'detached' });
  expect(await width()).toBeGreaterThan(narrow + 300);
}, 60000);

test('side branches unfold under the pointer and fold back; search unfolds the way', async () => {
  const drawn = () => w.locator('.canvas g[data-node]').count();
  await pickPerson('Пушкин Александр Сергеевич');
  await w.locator('.inspector').getByRole('button', { name: /Действия|Ещё/ }).first().click();
  await w.getByRole('menuitem', { name: 'Показать на древе' }).click();
  await w.locator('.toolbar select').selectOption('all');
  const all = w.getByRole('button', { name: 'Развернуть всё' });
  const fold = w.getByRole('button', { name: 'Свернуть всё' });
  const start = await drawn();
  const chip = w.locator('.branch.closed', { hasText: /брат|сестр/ }).first();
  await expect.poll(() => chip.innerText()).toMatch(/^\+\d+ (брат|сестр)/);
  const place = async () => { const b = (await w.locator('.branch').filter({ hasText: 'свернуть' }).first().boundingBox())!; return [b.x + b.width / 2, b.y]; };
  const box = (await chip.boundingBox())!;
  await chip.click();
  await expect.poll(drawn).toBeGreaterThan(start);
  await w.waitForTimeout(500);
  const open = w.locator('.branch').filter({ hasText: 'свернуть' });
  const spots = await Promise.all((await open.all()).map((o) => o.boundingBox()));
  expect(spots.some((b) => Math.abs(b!.x + b!.width / 2 - box.x - box.width / 2) < 2 && Math.abs(b!.y - box.y) < 2), JSON.stringify([box, spots, await place()])).toBe(true);
  await fold.click();
  await expect.poll(drawn).toBe(start);
  await all.click();
  await expect.poll(drawn).toBeGreaterThan(start + 10);
  await fold.click();
  await expect.poll(drawn).toBe(start);
  // the nephew is in a folded branch until he is looked up
  expect(await w.locator('.canvas svg text', { hasText: 'Тест' }).count()).toBe(0);
  await pickPerson('Пушкин Тест Львович');
  await section('Древо');
  await expect.poll(() => w.locator('.canvas svg text', { hasText: 'Тест' }).count()).toBeGreaterThan(0);
  await expect.poll(() => w.locator('.picked').count()).toBe(1);
  const view = w.locator('.toolbar select');
  // from a wide picture to a small one: somebody must be on the screen
  const inSight = () => w.evaluate(() => { const c = document.querySelector('.canvas')!.getBoundingClientRect(); return [...document.querySelectorAll('.canvas g[data-node]')].filter((g) => { const r = g.getBoundingClientRect(); return r.left >= c.left - 1 && r.right <= c.right + 1 && r.top >= c.top - 1 && r.bottom <= c.bottom + 1; }).length; });
  for (const v of await view.locator('option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))) {
    await view.selectOption('all');
    if (await all.isEnabled()) await all.click();
    await view.selectOption(v);
    await w.waitForTimeout(80);
    if (await w.locator('.canvas g[data-node]').count()) expect(await inSight(), v).toBeGreaterThan(0);
  }
  await view.selectOption('all');
  if (await fold.isEnabled()) await fold.click();
}, 60000);

test('a card with typed text asks before it closes', async () => {
  await pickPerson('Пушкин Тест Львович');
  await w.locator('.tr:not(.th)', { hasText: 'Тест' }).first().dblclick();
  await row('Имя').fill('Другой');
  // however often Escape is pressed, the card stays on the screen
  for (let i = 0; i < 7; i++) { await w.keyboard.press('Escape'); await w.waitForTimeout(60); expect(await w.locator('dialog').first().evaluate((d) => (d as HTMLDialogElement).open)).toBe(true); }
  if (await w.locator('dialog').count() === 1) await w.keyboard.press('Escape');
  await w.locator('dialog', { hasText: 'Закрыть карточку?' }).getByRole('button', { name: 'Отмена' }).click();
  expect(await row('Имя').inputValue()).toBe('Другой');
  await w.locator('dialog').first().getByRole('button', { name: 'Отмена' }).click();
  await w.locator('dialog', { hasText: 'Закрыть карточку?' }).locator('button[type=submit]').click();
  await expect.poll(() => w.locator('dialog').count()).toBe(0);
  // untouched: closes at once
  await w.locator('.tr:not(.th)', { hasText: 'Тест' }).first().dblclick();
  await row('Имя').waitFor();
  await w.keyboard.press('Escape');
  await expect.poll(() => w.locator('dialog').count()).toBe(0);
}, 60000);

test('a spouse comes with the wedding; an event added to a person leaves the person open', async () => {
  await pickPerson('Пушкин Тест Львович');
  await w.locator('.inspector').getByRole('button', { name: 'Добавить' }).click();
  await w.getByRole('menuitem', { name: 'Жена', exact: true }).click();
  await row('Имя').fill('Невеста');
  await row('Дата').fill('5 мая 1865');
  await row('Место').fill('Новое Село');
  await w.keyboard.press('Enter');
  await w.locator('dialog button[type=submit]').click();
  await expect.poll(() => w.locator('.insp-head h2').innerText()).toContain('Невеста');
  await expect.poll(() => w.locator('.inspector').innerText()).toMatch(/05\.05\.1865[\s\S]*/);
  await w.locator('.inspector').getByRole('button', { name: 'Добавить' }).click();
  await w.getByRole('menuitem', { name: 'Событие…' }).click();
  const types = await w.getByLabel('Тип события').locator('option').allInnerTexts();
  expect(types.length).toBeGreaterThan(20);
  expect(types.filter((t) => /^Тип \d/.test(t))).toEqual([]);
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  await w.waitForTimeout(300);
  expect(await w.locator('.insp-head h2').innerText()).toContain('Невеста');
  expect(await w.locator('.section .toolbar h1').innerText()).toContain('Люди');
  await w.locator('.side-foot').getByRole('button', { name: /^Сохранить/ }).click();
  await expect.poll(() => w.locator('.file small').innerText()).toBe('сохранено');
  const { m, id } = find('Пушкин Тест Львович');
  const e = m.eventsOf(id!).map((x) => x.eventId).find((x) => m.events.get(x)!.type === 3)!;
  expect(m.eventDate(e)!.first).toEqual({ d: 5, m: 5, y: 1865 });
  expect(m.placeName(m.eventPlace(e)!)).toBe('Новое Село');
}, 60000);

test('new scans are shown at once, a scan that is already here is not added again', async () => {
  const pick = async (names: string[]) => {
    await app.evaluate(({ dialog }, filePaths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths }); }, names.map((n) => join(dir, n)));
    await w.getByRole('button', { name: 'Выбрать файлы…' }).click();
    await w.locator('dialog').waitFor({ state: 'detached' });
  };
  for (const n of ['a.jpg', 'b.jpg']) writeFileSync(join(dir, n), `scan ${n}`);
  writeFileSync(join(dir, 'again.jpg'), 'scan a.jpg');
  await section('Документы');
  const count = () => w.locator('.toolbar h1 small').innerText().then(Number);
  const n = await count();
  await w.locator('.toolbar .btn.primary').click();
  await pick(['a.jpg', 'b.jpg']);
  await expect.poll(count).toBe(n + 2);
  await expect.poll(() => w.evaluate(() => { const [b, t] = [document.querySelector('.gallery')!, document.querySelector('.tile.on')].map((x) => x?.getBoundingClientRect()); return !!t && t.top >= b!.top - 1 && t.bottom <= b!.bottom + 1; })).toBe(true);
  expect(await w.locator('.tile.on').innerText()).toContain('a');
  await w.locator('.toolbar .btn.primary').click();
  await pick(['again.jpg']);
  await expect.poll(() => w.locator('.toasts').innerText()).toContain('Уже есть в древе');
  expect(await count()).toBe(n + 2);
  // attached to a person it is linked, not copied
  await pickPerson('Пушкин Тест Львович');
  await w.locator('.inspector').getByRole('button', { name: 'Добавить' }).click();
  await w.getByRole('menuitem', { name: 'Документ…' }).click();
  await w.getByRole('button', { name: 'Загрузить новые файлы…' }).click();
  await pick(['again.jpg']);
  await expect.poll(() => w.locator('.toasts').innerText()).toContain('Прикреплён имеющийся');
  await section('Документы');
  expect(await count()).toBe(n + 2);
  await w.locator('.side-foot').getByRole('button', { name: /^Сохранить/ }).click();
  await expect.poll(() => w.locator('.file small').innerText()).toBe('сохранено');
  const { m, id } = find('Пушкин Тест Львович');
  expect(m.documentsOf(13, id!)).toHaveLength(1);
}, 60000);

test('an open menu keeps the colour of a main button', async () => {
  await section('Отчёты');
  const b = w.getByRole('button', { name: 'Сохранить', exact: true }).last();
  const colour = () => b.evaluate((e) => getComputedStyle(e).backgroundColor);
  const was = await colour();
  await b.click();
  await w.mouse.move(5, 5);
  expect(await b.getAttribute('class')).toContain('active');
  expect(await colour()).toBe(was);
  await w.keyboard.press('Escape');
}, 60000);

test('unsaved edits survive a crash', async () => {
  await pickPerson('Пушкин Тест Львович');
  await w.locator('.tr:not(.th)', { hasText: 'Пушкин Тест' }).first().dblclick();
  await row('Причина').or(row('Основное занятие')).first().fill('писарь');
  await w.locator('dialog button[type=submit]').click();
  await w.locator('dialog').waitFor({ state: 'detached' });
  const pid = app.process().pid!;
  crash(pid);
  await new Promise((r) => setTimeout(r, 1500));
  await launch();
  await expect.poll(() => w.locator('.file small').innerText()).toContain('несохранённые');
  await pickPerson('Пушкин Тест');
  await expect.poll(() => w.locator('.inspector').innerText()).toContain('Мария');
}, 60000);

test('nothing went wrong in the console', () => { expect(problems).toEqual([]); });
