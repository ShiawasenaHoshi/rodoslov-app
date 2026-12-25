import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import yazl from 'yazl';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { OpenDocument } from '../../../src/app/main/document.ts';
import { Container } from '../../../src/core/rodo/container.ts';
import { convertTree } from '../../../src/core/rodo/file.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { F } from '../../../src/model/fields.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { inventedTree } from '../../helpers/invented.ts';
import { AI, HUMAN } from '../../helpers/rich.ts';

const job = (id: string, text: string | null): Edit => ({ op: 'set', target: id, field: F.Occupation, value: text === null ? null : { kind: 'str', text } });
const SLOT = `f:${F.Occupation}`;
async function rich() {
  const dir = await makeTempDir();
  const t = await inventedTree(dir);
  await t.d.close(false);
  const file = join(dir, 'Древо.rodo');
  await convertTree(t.file, file);
  return { dir, file, ids: t.ids, d: await OpenDocument.open(file) };
}
const act = (d: OpenDocument, by: typeof HUMAN | undefined, ...edits: Edit[]) => d.apply({ summary: 'x', edits }, by?.kind === 'ai' ? 'agent' : 'owner', by);
/** Changes the tree inside a closed .rodo the way a script would. */
async function outside(file: string, fn: (db: DatabaseSync) => void): Promise<void> {
  const c = await Container.open(file);
  const tree = `${file}.sqlite`;
  await c.extractTree(tree);
  const db = new DatabaseSync(tree);
  fn(db);
  db.close();
  const zip = new yazl.ZipFile();
  for (const n of c.names()) zip.addBuffer(n === 'tree.sqlite' ? readFileSync(tree) : (await c.entry(n))!, n);
  zip.end();
  c.close();
  await pipeline(zip.outputStream as NodeJS.ReadableStream, createWriteStream(file));
}

it('every edit is signed; an imported value has no author; undo takes the signature back', async () => {
  const { d, ids } = await rich();
  const id = ids.ivan2!;
  expect(d.state().authors[id]).toBeUndefined();
  await act(d, AI, job(id, 'пекарь'));
  expect(d.state().authors[id]![SLOT]).toMatchObject({ kind: 'ai', name: 'Проба', how: 'assistant' });
  await act(d, HUMAN, job(id, 'мельник'));
  expect(d.changesOf(id).map((c) => [c.kind, c.how])).toEqual([['human', 'card'], ['ai', 'assistant']]);
  expect(d.changesOf(id)[0]!.parent).toBe(d.changesOf(id)[1]!.id);
  await d.undo();
  expect(d.state().authors[id]![SLOT]!.kind).toBe('ai');
  await d.redo();
  expect(d.state().authors[id]![SLOT]!.kind).toBe('human');
  // the same value again is not a change
  await act(d, HUMAN, job(id, 'мельник'));
  expect(d.changesOf(id)).toHaveLength(2);
  // a script that does not say who it is
  await act(d, undefined, job(id, 'кузнец'));
  expect(d.state().authors[id]![SLOT]!.kind).toBe('unknown');
  await d.close(false);
});

it('an assistant cannot touch what a human has set, by any kind of edit', { timeout: 60000 }, async () => {
  const { d, ids, file } = await rich();
  const [kuzma, ivan] = [ids.kuzma!, ids.ivan1!];
  await act(d, HUMAN, job(ivan, 'сапожник'));
  await act(d, HUMAN, job(kuzma, 'писарь'));
  await act(d, HUMAN, job(kuzma, null));
  const lone = (await act(d, HUMAN, { op: 'create', ref: 'l', table: 'person', cols: { sex: 1 } })).refs.l!;
  const { refs } = await act(d, HUMAN, { op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }, { op: 'setParent', child: ids.vasilisa!, parent: null, which: 'father' }, { op: 'setParent', child: ids.vasilisa!, parent: '$p', which: 'father' });
  const before = dumpDatabase(`${file}.rodoslov/atdb/work.atdb`);
  const tries: Edit[][] = [
    [job(ivan, 'купец')], [job(ivan, null)], [job(kuzma, 'купец')], [{ op: 'delete', target: ivan }],
    [{ op: 'setParent', child: ids.vasilisa!, parent: ids.petr!, which: 'father' }], [{ op: 'delete', target: refs.p! }], [{ op: 'cols', target: lone, cols: { sex: 2 } }],
    
    [{ op: 'leave', event: d.model().guidOf(7, d.model().birthEvent(d.model().meta(ids.vasilisa!)!.recId)!)!, person: refs.p! }],
  ];
  for (const edits of tries) {
    expect(d.touched({ summary: 'x', edits }).length, JSON.stringify(edits)).toBeGreaterThan(0);
    await expect(act(d, AI, ...edits), JSON.stringify(edits)).rejects.toThrow(/set by a human/);
  }
  expect(dumpDatabase(`${file}.rodoslov/atdb/work.atdb`)).toBe(before);
  // what no human has set is open to it
  expect(d.touched({ summary: 'x', edits: [job(ids.petr!, 'плотник')] })).toEqual([]);
  await act(d, AI, job(ids.petr!, 'плотник'));
  // agreed by the human: the decision is theirs
  await d.apply({ summary: 'x', edits: [job(ivan, 'купец')] }, 'agent', AI, { ...HUMAN, how: 'assistant', note: 'Предложил Проба: довод' });
  expect(d.state().authors[ivan]![SLOT]).toMatchObject({ kind: 'human', name: 'Василиса', note: 'Предложил Проба: довод' });
  await d.close(false);
});

it('a value an AI has set becomes the human’s once confirmed', async () => {
  const { d, ids } = await rich();
  await act(d, AI, job(ids.petr!, 'плотник'));
  await d.confirm(ids.petr!, [SLOT], HUMAN);
  expect(d.state().authors[ids.petr!]![SLOT]).toMatchObject({ kind: 'human', how: 'confirm' });
  await expect(act(d, AI, job(ids.petr!, 'столяр'))).rejects.toThrow(/set by a human/);
  await d.close(false);
});

it('outside changes are found: declared, silent, signed as a human, and with signatures removed', async () => {
  const { d, ids, file } = await rich();
  await act(d, HUMAN, job(ids.petr!, 'плотник'));
  await d.save();
  await d.close(false);
  const setJob = (db: DatabaseSync, guid: string, text: string) => db.prepare(`UPDATE ValuesStr SET vstr = ? WHERE f_id = ${F.Occupation} AND rec_table = 13 AND rec_id = (SELECT rec_id FROM Recs WHERE guid = ?)`).run(text, Buffer.from(guid, 'hex'));

  await outside(file, (db) => { setJob(db, ids.petr!, 'столяр'); db.exec("INSERT INTO rodoslov_outside (kind, name, at, note) VALUES ('ai', 'Скрипач', '2026-01-01', 'по метрике')"); });
  let o = await OpenDocument.open(file, { fresh: true });
  expect(o.state().outside).toMatchObject({ facts: [{ guid: ids.petr!, slot: SLOT }], forged: 0, lost: 0 });
  expect(o.changesOf(ids.petr!)[0]).toMatchObject({ kind: 'ai', name: 'Скрипач', how: 'outside', old: JSON.stringify([{ s: 'плотник' }]), new: JSON.stringify([{ s: 'столяр' }]), note: 'по метрике' });
  await o.save();
  expect(o.state().outside).toBeNull();
  await o.close(false);

  await outside(file, (db) => {
    setJob(db, ids.petr!, 'бондарь');
    db.prepare("INSERT INTO rodoslov_changes (id, guid, slot, kind, name, at, how, new) VALUES ('zz', ?, ?, 'human', 'Василиса', '2026-01-02', 'card', ?)").run(ids.petr!, SLOT, JSON.stringify([{ s: 'бондарь' }]));
  });
  o = await OpenDocument.open(file, { fresh: true });
  expect(o.state().outside).toMatchObject({ forged: 1 });
  expect(o.state().authors[ids.petr!]![SLOT]).toMatchObject({ kind: 'unknown', note: 'подписано вне Родослова как «Василиса»' });
  await o.save();
  await o.close(false);

  await outside(file, (db) => { db.exec("DELETE FROM rodoslov_changes WHERE kind = 'human'"); db.prepare('DELETE FROM Persons WHERE id = (SELECT rec_id FROM Recs WHERE guid = ?)').run(Buffer.from(ids.vasilisa!, 'hex')); });
  o = await OpenDocument.open(file, { fresh: true });
  expect(o.state().outside!.lost).toBeGreaterThan(0);
  expect(o.changesOf(ids.vasilisa!)[0]).toMatchObject({ slot: 'x', kind: 'unknown', new: null });
  await o.close(false);
});

it('a signature put over an unchanged value does not lift the human’s protection', async () => {
  const { d, ids, file } = await rich();
  await act(d, HUMAN, job(ids.petr!, 'плотник'));
  await d.save();
  const own = d.changesOf(ids.petr!)[0]!.id;
  await d.close(false);
  await outside(file, (db) => {
    const put = db.prepare("INSERT INTO rodoslov_changes (id, guid, slot, parent, kind, name, at, how, new) VALUES (?, ?, ?, ?, 'ai', 'Скрипач', '2027-01-02', 'assistant', ?)");
    put.run('z1', ids.petr!, SLOT, own, JSON.stringify([{ s: 'плотник' }]));
    // a row about another fact that claims to follow the human's
    put.run('z2', ids.kuzma!, SLOT, own, JSON.stringify([{ s: 'писарь' }]));
  });
  const o = await OpenDocument.open(file, { fresh: true });
  expect(o.state().outside!.facts).toEqual(expect.arrayContaining([{ guid: ids.petr!, slot: SLOT }]));
  expect(o.state().authors[ids.petr!]![SLOT]).toMatchObject({ kind: 'human', name: 'Василиса' });
  await expect(act(o, AI, job(ids.petr!, 'столяр'))).rejects.toThrow(/set by a human/);
  await o.close(true);
});

it('a link a human has removed is not put back by an assistant on its own', async () => {
  const { d, ids } = await rich();
  const m = d.model();
  const id = (k: string) => m.meta(ids[k]!)!.recId;
  const wedding = m.eventsOf(id('wife1')).map((x) => x.eventId).find((e) => m.events.get(e)!.type === 3)!;
  await act(d, HUMAN, { op: 'setParent', child: ids.petr!, parent: null, which: 'father' }, { op: 'delete', target: m.guidOf(7, wedding)! });
  const again: Edit[][] = [
    [{ op: 'setParent', child: ids.petr!, parent: ids.ivan2!, which: 'father' }],
    [{ op: 'create', ref: 'e', table: 'event', cols: { eventType: 3 } }, { op: 'join', event: '$e', person: ids.kuzma!, role: 5 }, { op: 'join', event: '$e', person: ids.wife1!, role: 6 }],
  ];
  for (const edits of again) await expect(act(d, AI, ...edits)).rejects.toThrow(/set by a human/);
  // another father is another statement
  await act(d, AI, { op: 'setParent', child: ids.petr!, parent: ids.ivan1!, which: 'father' });
  await d.close(false);
});

it('imported values have no author even when the window brings them', async () => {
  const { d } = await rich();
  const { refs } = await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }] }, 'owner', { kind: 'unknown', name: '', how: 'import' });
  expect(d.state().authors[refs.p!]).toBeUndefined();
  await d.close(false);
});
