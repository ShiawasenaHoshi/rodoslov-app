import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import type { ElectronApplication, Locator, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crash, removeDir } from '../helpers/kill.ts';
import { OpenDocument } from '../../src/app/main/document.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F } from '../../src/model/fields.ts';

// Folding of the tree on an invented family whose file begins with the oldest ancestor and has nobody starred.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rodoslov-fold-'));
const file = join(dir, 'Выдуманные.atdb');
let app: ElectronApplication;
let w: Page;
const problems: string[] = [];

/** father, mother, children; whoever is named second is a woman. */
const FAMILIES: [string, string, string[]][] = [
  ['Пращур', 'Пращурка', ['Прадед', 'Двоюродный']],
  ['Прадед', 'Прабабка', ['Дед', 'Внучатый', 'Третий']],
  ['Внучатый', 'Свояченица', ['Кузен', 'Кузнец', 'Кучер']],
  ['Дед', 'Бабка', ['Отец', 'Дядя']],
  ['Дядя', 'Тётка', ['Братан']],
  ['Сват', 'Сватья', ['Мать', 'Шурин']],
  ['Отец', 'Мать', ['Герой', 'Младший']],
  ['Кум', 'Кума', ['Жена']],
  ['Герой', 'Жена', ['Сын']],
];
async function build(): Promise<number> {
  cpSync(join(REPO, 'assets/empty.atdb'), file);
  const names = [...new Set(FAMILIES.flatMap(([f, m, kids]) => [f, m, ...kids]))];
  const women = new Set(FAMILIES.map((f) => f[1]));
  const edits: Edit[] = names.flatMap((n): Edit[] => [{ op: 'create', ref: n, table: 'person', cols: { sex: women.has(n) ? 2 : 1 } }, { op: 'set', target: `$${n}`, field: F.Name, value: { kind: 'str', text: n } }]);
  FAMILIES.forEach(([f, m, kids]) => kids.forEach((k) => {
    edits.push({ op: 'create', ref: `b${k}`, table: 'event', cols: { eventType: 1 } });
    ([[k, 1], [f, 2], [m, 3]] as const).forEach(([p, role]) => edits.push({ op: 'join', event: `$b${k}`, person: `$${p}`, role }));
  }));
  const d = await OpenDocument.open(file);
  await d.apply({ summary: 'family', edits }, 'owner');
  await d.save();
  await d.close(false);
  return names.length;
}
const cards = () => w.locator('.canvas g[data-node]:not(.leaving)');
const card = (name: string) => cards().filter({ has: w.locator('text', { hasText: new RegExp(`^${name}$`) }) }).first();
const chip = (text: string | RegExp) => w.locator('.branch', { hasText: text });
const button = (name: string) => w.locator('.zoomer').getByRole('button', { name });
const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return [b.x + b.width / 2, b.y + b.height / 2] as const; };
const settled = () => w.waitForTimeout(550);
const menu = (label: string) => app.evaluate(({ Menu }, l) => { const i = Menu.getApplicationMenu()!.items.flatMap((x) => x.submenu?.items ?? []).find((x) => x.label === l)!; i.click(); }, label);
/** The hero, two parents, four grandparents, two couples above, the wife and the son. */
const DIRECT = 13;
let people = 0;

beforeAll(async () => {
  people = await build();
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user'), RODOSLOV_SOCKET: join(dir, 's.sock') } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(6000);
  w.on('pageerror', (e) => problems.push(e.message));
  w.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  await w.locator('.shell').waitFor();
  // as small as the window gets: the side panel covers part of the tree here
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(1024, 720));
  await w.locator('.sidebar button', { hasText: 'Древо' }).first().click();
}, 60000);
afterAll(() => { crash(app.process().pid!); removeDir(dir); });

test('a file that begins with the oldest ancestor opens on the direct line of a descendant', async () => {
  await expect.poll(() => cards().count()).toBeGreaterThan(0);
  expect(await w.locator('.tree-note').innerText()).toContain('Сын');
  await w.locator('.tree-note').getByRole('button', { name: 'Выбрать другого' }).click();
  await w.locator('.wide-pick input').fill('Герой');
  await w.locator('.options > *', { hasText: 'Герой' }).first().click();
  await expect.poll(() => w.locator('.tree-note').count()).toBe(0);
  await expect.poll(() => cards().count()).toBe(DIRECT);
  for (const n of ['Герой', 'Мать', 'Дед', 'Прабабка', 'Пращур', 'Жена', 'Сын']) expect(await card(n).count(), n).toBe(1);
  for (const n of ['Младший', 'Дядя', 'Кум', 'Кузен']) expect(await card(n).count(), n).toBe(0);
  expect((await w.locator('.branch.closed').allInnerTexts()).sort()).toEqual(['+1 брат', '+1 брат', '+1 брат', '+1 брат · 3 чел.', '+2 брата · 6 чел.', '↑ её родители']);
}, 60000);

test('both buttons are always in sight; the one with nothing to do is off', async () => {
  for (const n of ['Свернуть всё', 'Развернуть всё']) expect(await button(n).isVisible()).toBe(true);
  expect([await button('Свернуть всё').isEnabled(), await button('Развернуть всё').isEnabled()]).toEqual([false, true]);
}, 60000);

test('a branch opens and closes in place, step by step', async () => {
  const before = await cards().count();
  const at = await middle(card('Дед'));
  await chip('+2 брата · 6 чел.').click();
  await expect.poll(() => card('Внучатый').count()).toBe(1);
  await settled();
  const after = await middle(card('Дед'));
  expect(Math.hypot(after[0] - at[0], after[1] - at[1])).toBeLessThan(2);
  // the cousins wait behind the next handle
  expect(await card('Кузен').count()).toBe(0);
  await chip('+3 ребёнка').click();
  await expect.poll(() => card('Кузен').count()).toBe(1);
  await settled();
  // closing the outer branch takes the inner one along, and the card stays under the pointer again
  const own = await middle(card('Дед'));
  const close = await Promise.all((await chip('свернуть').all()).map(async (c) => ({ c, x: (await middle(c))[0] })));
  await close.sort((a, b) => Math.abs(a.x - own[0]) - Math.abs(b.x - own[0]))[0]!.c.click();
  await expect.poll(() => cards().count()).toBe(before);
  await settled();
  expect(await w.locator('.leaving').count()).toBe(0);
  const back = await middle(card('Дед'));
  expect(Math.hypot(back[0] - own[0], back[1] - own[1])).toBeLessThan(2);
}, 60000);

test('a card the side panel would cover comes back into sight', async () => {
  await w.locator('.canvas').focus();
  await w.keyboard.press('Escape');
  await w.locator('.inspector').waitFor({ state: 'detached' });
  const area = (await w.locator('.canvas').boundingBox())!;
  const [x, y] = await middle(card('Герой'));
  // pull it to the right edge by an empty spot
  const spot = await w.evaluate(([l, t, r, b]) => { for (let py = t! + 20; py < b! - 80; py += 15) for (let px = l! + 20; px < r! - 20; px += 15) { const e = document.elementFromPoint(px, py); if (e && !e.closest('[data-node], button')) return [px, py]; } return null; }, [area.x, area.y, area.x + area.width, area.y + area.height]);
  await w.mouse.move(spot![0]!, spot![1]!);
  await w.mouse.down();
  await w.mouse.move(spot![0]! + area.x + area.width - 60 - x, spot![1]! + area.y + area.height / 2 - y, { steps: 5 });
  await w.mouse.up();
  const [cx, cy] = await middle(card('Герой'));
  await w.mouse.click(cx, cy);
  await w.locator('.inspector').waitFor();
  await expect.poll(async () => { const c = (await w.locator('.canvas').boundingBox())!, b = (await card('Герой').boundingBox())!; return b.x >= c.x && b.x + b.width <= c.x + c.width; }).toBe(true);
}, 60000);

test('everything unfolds and folds from the buttons and from the menu', async () => {
  const start = await cards().count();
  await button('Развернуть всё').click();
  await expect.poll(() => cards().count()).toBeGreaterThanOrEqual(people);
  await settled();
  expect([await button('Свернуть всё').isEnabled(), await button('Развернуть всё').isEnabled()]).toEqual([true, false]);
  // each side branch is in a colour of its own
  const stroke = (n: string) => card(n).locator('rect').first().getAttribute('stroke');
  expect(new Set(await Promise.all(['Дядя', 'Младший', 'Кум', 'Внучатый'].map(stroke))).size).toBe(4);
  expect(await stroke('Братан')).toBe(await stroke('Дядя'));
  await button('Свернуть всё').click();
  await expect.poll(() => cards().count()).toBe(start);
  await settled();
  const area = (await w.locator('.canvas').boundingBox())!;
  const [x, y] = await middle(card('Герой'));
  expect(x > area.x && x < area.x + area.width && y > area.y && y < area.y + area.height).toBe(true);
  await menu('Развернуть всё древо');
  await expect.poll(() => cards().count()).toBeGreaterThanOrEqual(people);
  // from another section the menu brings the tree up first
  await w.locator('.sidebar button', { hasText: 'События' }).first().click();
  await menu('Свернуть всё древо');
  await expect.poll(() => cards().count()).toBe(start);
}, 60000);

test('somebody in a closed branch is shown when chosen, and again after the branch was closed', async () => {
  const find = async (name: string) => {
    await w.locator('.nav-search').click();
    await w.locator('.palette input').fill(name);
    await w.locator('.results button', { hasText: name }).first().click();
    // the search opens people in the list; the tree keeps the choice
    await w.locator('.sidebar button', { hasText: 'Древо' }).first().click();
  };
  await find('Кучер');
  await expect.poll(() => card('Кучер').count()).toBe(1);
  await expect.poll(() => w.locator('.picked').count()).toBe(1);
  await button('Свернуть всё').click();
  await expect.poll(() => card('Кучер').count()).toBe(0);
  await find('Кучер');
  await expect.poll(() => card('Кучер').count()).toBe(1);
  await settled();
  const area = (await w.locator('.canvas').boundingBox())!;
  const [x, y] = await middle(card('Кучер'));
  expect(Math.abs(x - area.x - area.width / 2) + Math.abs(y - area.y - area.height / 2)).toBeLessThan(4);
}, 60000);

test('coming back to the tree leaves folded what was folded', async () => {
  await button('Свернуть всё').click();
  await expect.poll(() => card('Кучер').count()).toBe(0);
  await w.locator('.sidebar button', { hasText: 'События' }).first().click();
  await w.locator('.sidebar button', { hasText: 'Древо' }).first().click();
  await expect.poll(() => cards().count()).toBe(DIRECT);
  await settled();
  expect(await card('Кучер').count()).toBe(0);
}, 60000);

test('quick clicks on the bar do not open the card that lies under it', async () => {
  const plus = w.locator('.zoomer button[title^="Крупнее"]');
  // bring a card right under the button
  const [[x, y], [cx, cy]] = [await middle(plus), await middle(card('Герой'))];
  await w.mouse.move(cx, cy);
  await w.mouse.wheel(cx - x, cy - y);
  await settled();
  const [nx, ny] = await middle(card('Герой'));
  expect(Math.hypot(nx - x, ny - y)).toBeLessThan(4);
  await plus.dblclick();
  await settled();
  expect(await w.getByRole('dialog').count()).toBe(0);
}, 60000);

test('nothing went wrong in the console', () => { expect(problems).toEqual([]); });
