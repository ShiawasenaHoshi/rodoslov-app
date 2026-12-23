import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import type { ElectronApplication, Page } from 'playwright';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crash, removeDir } from '../helpers/kill.ts';
import { DateType } from '../../src/core/atdb/dates.ts';
import { openAtdb } from '../../src/core/atdb/open.ts';
import { readGeneryLayer } from '../../src/core/atdb/read-layer.ts';
import { OpenDocument } from '../../src/app/main/document.ts';
import { F, T } from '../../src/model/fields.ts';
import { buildModel } from '../../src/model/model.ts';

// A card gives back what it does not show: here the calendar of the second date and what hangs on a participation.
const REPO = resolve(import.meta.dirname, '../..');
const dir = mkdtempSync(join(tmpdir(), 'rodoslov-cards-'));
const file = join(dir, 'Карточки.atdb');
let app: ElectronApplication;
let w: Page;
const read = () => { const h = openAtdb(file); try { return buildModel(readGeneryLayer(h)); } finally { h.close(); } };

beforeAll(async () => {
  cpSync(join(REPO, 'assets/empty.atdb'), file);
  const d = await OpenDocument.open(file);
  await d.apply({ summary: 'x', edits: [
    { op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }, { op: 'set', target: '$p', field: F.Name, value: { kind: 'str', text: 'Гость' } },
    { op: 'create', ref: 'e', table: 'event', cols: { eventType: 3 } }, { op: 'join', ref: 'part', event: '$e', person: '$p', role: 26 },
    { op: 'set', target: '$e', field: F.EventDate, value: { kind: 'date', date: { type: DateType.FromTo, first: { d: 1, m: 1, y: 1917 }, second: { d: null, m: null, y: 1920 }, calendar: 1, calendar2: 0 } } },
    { op: 'create', ref: 's', table: 'source' }, { op: 'link', kind: 'source', from: '$s', to: '$part' },
  ] }, 'owner');
  await d.save();
  await d.close(false);
  app = await _electron.launch({ args: [REPO, file], env: { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') } as Record<string, string> });
  w = await app.firstWindow();
  w.setDefaultTimeout(6000);
  await w.locator('.shell').waitFor();
}, 60000);
afterAll(() => { crash(app.process().pid!); removeDir(dir); });

test('an event keeps the second calendar and the sources of a participant whose role changed', async () => {
  const before = read();
  const e = [...before.events.keys()][0]!;
  const was = before.eventDate(e)!;
  expect([was.calendar, was.calendar2]).toEqual([1, 0]);
  await w.locator('.sidebar button', { hasText: 'События' }).first().click();
  await w.locator('.list, table, [role=grid]').first().getByText('Гость').first().click();
  await w.locator('.inspector, aside').last().getByRole('button', { name: /Изменить|Править/ }).first().click();
  const card = w.locator('dialog');
  await expect.poll(() => card.getByLabel('Календарь второй даты').inputValue()).toBe('0');
  await card.getByLabel('Вторая дата').fill('1921');
  const role = card.getByLabel(/^Роль/).first();
  await role.selectOption('5');
  await card.locator('button[type=submit]').click();
  await card.waitFor({ state: 'detached' });
  await w.locator('.side-foot').getByRole('button', { name: /^Сохранить/ }).click();
  await w.getByText('сохранено', { exact: true }).waitFor();
  const m = read();
  const d = m.eventDate(e)!;
  expect([d.first, d.second.y, d.calendar, d.calendar2]).toEqual([was.first, 1921, 1, 0]);
  const [part] = m.participants(e);
  expect(part!.roleId).toBe(5);
  expect(m.layer.citations.map((c) => c.target)).toEqual([{ recTable: T.Participation, recId: part!.meta.recId }]);
}, 60000);
