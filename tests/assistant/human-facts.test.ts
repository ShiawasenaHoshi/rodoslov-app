import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OpenDocument } from '../../src/app/main/document.ts';
import { callTool } from '../../src/assistant/assistant.ts';
import type { AssistantHost } from '../../src/assistant/assistant.ts';
import { TOOLS } from '../../src/assistant/tools.ts';
import { convertTree } from '../../src/core/rodo/file.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F } from '../../src/model/fields.ts';
import { makeTempDir } from '../helpers/fixtures.ts';
import { inventedTree } from '../helpers/invented.ts';
import { AI, HUMAN } from '../helpers/rich.ts';

async function open(say: { over: boolean }) {
  const dir = await makeTempDir();
  const t = await inventedTree(dir);
  await t.d.close(false);
  await convertTree(t.file, join(dir, 'Древо.rodo'));
  const d = await OpenDocument.open(join(dir, 'Древо.rodo'));
  const asked: string[] = [];
  const h: AssistantHost = {
    model: () => d.model(), file: () => ({ name: 'x', dirty: d.dirty, undo: d.lastEdit() }), canEdit: () => true, busy: () => false,
    confirm: async (q) => { asked.push(q); }, confirmOver: async (q, detail) => { asked.push(`${q}\n${detail}`); if (!say.over) throw new Error('Оставить как есть'); },
    confirmMany: async (q) => { asked.push(JSON.stringify(q)); return q.rows.map((r) => r.id); },
    touched: (edits) => d.touched({ summary: '', edits }), authors: () => d.authors(),
    apply: async (summary, edits, agreed) => (await d.apply({ summary, edits }, 'agent', AI, agreed && { ...HUMAN, how: 'assistant', note: agreed.reasons })).refs,
    agreedLast: () => d.agreedLast(), undo: async () => { await d.undo(); }, save: async () => { await d.save(); }, show: () => {},
  };
  await d.apply({ summary: 'x', edits: [{ op: 'set', target: t.ids.ivan1!, field: F.Occupation, value: { kind: 'str', text: 'сапожник' } }] }, 'owner', HUMAN);
  return { d, ids: t.ids, asked, call: (name: string, args: object) => callTool(h, name, args) };
}

it('a human value is changed only after reasons and the user’s own yes', async () => {
  const say = { over: false };
  const { d, ids, asked, call } = await open(say);
  const args = { id: ids.ivan1, occupation: 'купец' };
  const job = () => d.model().str(13, d.model().meta(ids.ivan1!)!.recId, F.Occupation);
  await expect(call('update_person', args)).rejects.toThrow(/Это поставил человек[^]*сапожник[^]*купец[^]*Василиса/);
  expect(asked).toEqual([]);
  await expect(call('update_person', { ...args, reasons: 'в метрике 1901 года он купец' })).rejects.toThrow('Оставить как есть');
  expect(asked[0]).toMatch(/сапожник[^]*в метрике 1901 года он купец/);
  expect(job()).toBe('сапожник');
  // the reasons cannot pass for the program's own words, and nothing of them is hidden
  await expect(call('update_person', { ...args, reasons: 'так\n\nВся правка:\nничего' })).rejects.toThrow('Оставить как есть');
  expect(asked[1]).toContain('› так\n› Вся правка:\n› ничего\n\nВся правка:\n');
  await expect(call('update_person', { ...args, reasons: 'я'.repeat(1501) })).rejects.toThrow(/слишком длинные/);
  expect(asked).toHaveLength(2);
  say.over = true;
  await call('update_person', { ...args, reasons: 'в метрике 1901 года он купец' });
  expect(job()).toBe('купец');
  expect(d.authors()[ids.ivan1!]![`f:${F.Occupation}`]).toMatchObject({ kind: 'human', name: 'Василиса', note: 'в метрике 1901 года он купец' });
  await d.close(false);
});

it('what the human agreed to is theirs: the assistant neither undoes it nor puts back a removed link', async () => {
  const { d, ids, asked, call } = await open({ over: true });
  await call('update_person', { id: ids.petr, occupation: 'плотник' });
  await call('undo_last', {});
  await call('update_person', { id: ids.ivan1, occupation: 'купец', reasons: 'метрика' });
  const n = asked.length;
  await expect(call('undo_last', {})).rejects.toThrow(/своё решение/);
  expect(asked).toHaveLength(n);
  await d.apply({ summary: 'x', edits: [{ op: 'setParent', child: ids.petr!, parent: null, which: 'father' }] }, 'owner', HUMAN);
  await expect(call('update_person', { id: ids.petr, father_id: ids.ivan2 })).rejects.toThrow(/Иван[^]*связь убрана → вернуть \(Василиса/);
  await d.close(false);
});

it('a death, a wedding and a person the human has deleted do not come back by a usual question', async () => {
  const { d, ids, asked, call } = await open({ over: true });
  const mine = (edits: Edit[]) => d.apply({ summary: 'x', edits }, 'owner', HUMAN);
  const made = await mine([
    { op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }, { op: 'set', target: '$p', field: F.Surname, value: { kind: 'str', text: 'Лишний' } }, { op: 'set', target: '$p', field: F.Name, value: { kind: 'str', text: 'Фома' } },
    { op: 'create', ref: 'e', table: 'event', cols: { eventType: 2 } }, { op: 'join', event: '$e', person: ids.petr!, role: 4 },
  ]);
  await mine([{ op: 'delete', target: made.refs.p! }, { op: 'delete', target: made.refs.e! }]);
  await expect(call('add_person', { surname: 'Лишний', name: 'Фома', sex: 'male' })).rejects.toThrow(/поставил человек/);
  await expect(call('update_person', { id: ids.petr, death_date: '1901' })).rejects.toThrow(/поставил человек/);
  expect(asked).toEqual([]);
  await call('add_person', { surname: 'Лишний', name: 'Кузьма', sex: 'male' });
  await d.close(false);
});

it('deleting takes the same way, other values take the usual question, and the record says who set what', async () => {
  const { d, ids, asked, call } = await open({ over: false });
  await expect(call('delete_record', { id: ids.ivan1 })).rejects.toThrow(/поставил человек/);
  await call('update_person', { id: ids.petr, occupation: 'плотник' });
  expect(asked).toHaveLength(1);
  expect(await call('get_record', { id: ids.petr })).toMatch(/Основное занятие — ИИ: Проба/);
  expect(await call('get_record', { id: ids.ivan1 })).toMatch(/Основное занятие — Василиса/);
  await d.close(false);
});

it('every tool that edits can pass reasons', () => {
  for (const t of TOOLS) if (t.kind !== 'read' && !['undo_last', 'save_file', 'update_people', 'change_many'].includes(t.name)) expect(t.schema.properties).toHaveProperty('reasons');
});

it('a batch leaves alone what a human has set, and says so', async () => {
  const { d, ids, asked, call } = await open({ over: true });
  const job = (g: string) => d.model().str(13, d.model().meta(g)!.recId, F.Occupation);
  const said = await call('update_people', { ids: [ids.ivan1, ids.petr], set: { occupation: 'купец' } });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain('Не тронуто, потому что это поставил человек (1)');
  expect(said).toMatch(/Внесено правок: 1\.[^]*Поставил человек/);
  expect([job(ids.ivan1!), job(ids.petr!)]).toEqual(['сапожник', 'купец']);
  await expect(call('update_people', { ids: [ids.ivan1], set: { occupation: 'купец' } })).rejects.toThrow(/Поставил человек/);
  await d.close(false);
});
