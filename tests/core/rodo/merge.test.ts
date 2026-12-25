import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { OpenDocument } from '../../../src/app/main/document.ts';
import { createEmptyFile, filesDirFor } from '../../../src/core/edit/files.ts';
import { Container } from '../../../src/core/rodo/container.ts';
import { convertTree } from '../../../src/core/rodo/file.ts';
import { MergeSession } from '../../../src/core/rodo/merge-files.ts';
import type { Answers } from '../../../src/core/rodo/merge-files.ts';
import { sideOf } from '../../../src/core/rodo/merge.ts';
import type { Choice, Choices, Item, Plan } from '../../../src/core/rodo/merge.ts';
import type { Signature } from '../../../src/core/rodo/sign.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { F, T } from '../../../src/model/fields.ts';
import type { Model } from '../../../src/model/model.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { inventedTree } from '../../helpers/invented.ts';
import { AI, HUMAN, jpeg, OTHER, put } from '../../helpers/rich.ts';

const JUDGE: Signature = { kind: 'human', name: 'Судья', id: 'u9', how: 'merge' };
const SLOT = `f:${F.Occupation}`;
const job = (id: string, text: string | null): Edit => ({ op: 'set', target: id, field: F.Occupation, value: text === null ? null : { kind: 'str', text } });
const txt = (s: string): string => JSON.stringify([{ s }]);

type Ids = Record<string, string>;
type Work = (d: OpenDocument, ids: Ids) => Promise<unknown>;
const as = (by: Signature, ...edits: Edit[]): Work => (d) => d.apply({ summary: 'x', edits }, by.kind === 'ai' ? 'agent' : 'owner', by);
async function edit(file: string, ids: Ids, ...work: Work[]): Promise<void> {
  const d = await OpenDocument.open(file, { fresh: true });
  for (const w of work) await w(d, ids);
  await d.save();
  await d.close(false);
}
/** One tree and two copies of it, ready to go apart. */
async function fork(ext: 'atdb' | 'rodo', before: (file: string, ids: Ids) => Promise<void> = async () => {}) {
  const dir = await makeTempDir();
  const t = await inventedTree(dir);
  await t.d.close(false);
  await before(t.file, t.ids);
  const base = ext === 'atdb' ? t.file : join(dir, 'Начало.rodo');
  if (ext === 'rodo') await convertTree(t.file, base);
  const [l, r, out] = ['Левый', 'Правый', 'Итог'].map((n) => join(dir, `${n}.${ext}`)) as [string, string, string];
  for (const f of [l, r]) { cpSync(base, f); if (existsSync(filesDirFor(t.file)) && ext === 'atdb') cpSync(filesDirFor(t.file), filesDirFor(f), { recursive: true }); }
  return { dir, base, l, r, out, ids: t.ids };
}
async function planOf<R>(l: string, r: string, fn: (p: Plan, s: MergeSession) => R | Promise<R>, base?: string, answers?: Answers): Promise<R> {
  const s = await MergeSession.open(l, r, base);
  try { return await fn(s.plan(answers), s); } finally { await s.close(); }
}
const conflicts = (p: Plan): Item[] => p.items.filter((i) => i.conflict !== null);
const everywhere = (p: Plan, side: Choice): Choices => Object.fromEntries(conflicts(p).map((i) => [i.id, side]));
async function look<R>(file: string, fn: (m: Model, d: OpenDocument) => R): Promise<R> {
  const d = await OpenDocument.open(file, { fresh: true });
  try { expect(d.state().outside === null || d.state().outside!.facts.length === 0).toBe(true); return fn(d.model(), d); } finally { await d.close(true); }
}
const jobOf = (m: Model, guid: string): string | null => { const p = m.meta(guid); return p ? m.str(T.Person, p.recId, F.Occupation) : null; };
const create = (target: string, choose: (p: Plan) => Choices = () => ({})) => (p: Plan, s: MergeSession) => s.create(target, p, choose(p), JUDGE);

it('what only one side changed goes in by itself, and merging again asks nothing', async () => {
  const { l, r, out, ids, dir } = await fork('rodo');
  await edit(l, ids, as(HUMAN, job(ids.petr!, 'плотник')));
  await edit(r, ids, as(OTHER, job(ids.kuzma!, 'писарь')), as(OTHER, { op: 'create', ref: 'n', table: 'person', cols: { sex: 2 } }, { op: 'set', target: '$n', field: F.Name, value: { kind: 'str', text: 'Нюра' } }));
  const before = [readFileSync(l), readFileSync(r)];
  await planOf(l, r, async (p, s) => {
    expect(conflicts(p)).toEqual([]);
    expect(p.guesses).toEqual([]);
    expect(p.items.filter((i) => i.side === 'right').map((i) => [i.kind, i.slot]).sort()).toEqual([['add', 'x'], ['value', SLOT]]);
    await create(out)(p, s);
  });
  expect([readFileSync(l), readFileSync(r)].every((b, i) => b.equals(before[i]!))).toBe(true);
  await look(out, (m, d) => {
    expect([jobOf(m, ids.petr!), jobOf(m, ids.kuzma!)]).toEqual(['плотник', 'писарь']);
    expect(m.persons.size).toBe(9);
    expect(d.state().authors[ids.kuzma!]![SLOT]).toMatchObject({ kind: 'human', name: 'Пётр' });
    expect(d.state().authors[ids.petr!]![SLOT]).toMatchObject({ kind: 'human', name: 'Василиса' });
  });
  for (const [x, y] of [[out, r], [r, out], [out, l], [l, out]] as const) await planOf(x, y, (p) => { expect(conflicts(p)).toEqual([]); });
  // the other way round the tree says the same
  const back = join(dir, 'Обратно.rodo');
  await planOf(r, l, create(back));
  await planOf(out, back, (p) => { expect(p.items).toEqual([]); });
});

it('both changed one value: the human chooses, signs, and is not asked again', async () => {
  const { l, r, out, ids, dir } = await fork('rodo');
  await edit(l, ids, as(HUMAN, job(ids.ivan2!, 'пекарь')));
  await edit(r, ids, as(OTHER, job(ids.ivan2!, 'кузнец')));
  await planOf(l, r, async (p, s) => {
    const [c, ...rest] = conflicts(p);
    expect(rest).toEqual([]);
    expect(c).toMatchObject({ guid: ids.ivan2, slot: SLOT, conflict: 'both', side: null, left: txt('пекарь'), right: txt('кузнец'), base: txt('мельник') });
    expect([c!.leftBy!.name, c!.rightBy!.name]).toEqual(['Василиса', 'Пётр']);
    await expect(s.create(out, p, {}, JUDGE)).rejects.toThrow(/not resolved/);
    expect(existsSync(out)).toBe(false);
    await s.create(out, p, { [c!.id]: 'right' }, JUDGE);
    await s.create(join(dir, 'Оба.rodo'), p, { [c!.id]: 'both' }, JUDGE);
  });
  await look(out, (m, d) => {
    expect(jobOf(m, ids.ivan2!)).toBe('кузнец');
    expect(d.changesOf(ids.ivan2!)[0]).toMatchObject({ name: 'Судья', how: 'merge' });
    expect(d.changesOf(ids.ivan2!)[0]!.parent2).not.toBeNull();
    expect(d.changesOf(ids.ivan2!)).toHaveLength(3);
  });
  await look(join(dir, 'Оба.rodo'), (m) => { expect(jobOf(m, ids.ivan2!)).toBe('пекарь\n\nкузнец'); });
  for (const f of [l, r]) await planOf(f, out, (p) => { expect(conflicts(p)).toEqual([]); expect(sideOf(p.items.find((i) => i.slot === SLOT) ?? { side: 'right' } as Item, {})).toBe('right'); });
  // the one who lost goes on editing: now it is a new question
  await edit(l, ids, as(HUMAN, job(ids.ivan2!, 'булочник')));
  await planOf(l, out, (p) => { expect(conflicts(p).map((i) => i.conflict)).toEqual(['both']); });
});

it('clocks decide nothing', async () => {
  const { l, r, ids } = await fork('rodo');
  await edit(l, ids, as(HUMAN, job(ids.ivan2!, 'пекарь')));
  cpSync(l, r);
  await edit(r, ids, as(OTHER, job(ids.ivan2!, 'кузнец')));
  // the later change says it was made long ago, as with a computer whose battery is dead
  const s = await MergeSession.open(l, r);
  const right = (s.sides.right.changes as unknown as { name: string; at: string }[]).find((c) => c.name === 'Пётр')!;
  right.at = '1999-01-01T00:00:00.000Z';
  const p = s.plan();
  await s.close();
  expect(p.items).toHaveLength(1);
  expect(p.items[0]).toMatchObject({ conflict: null, side: 'right' });
});

it('an AI’s change does not outweigh a human’s value, even when only the AI’s side changed', async () => {
  const { l, r, out, ids } = await fork('rodo');
  await edit(l, ids, as(HUMAN, job(ids.petr!, 'плотник')), as(AI, job(ids.kuzma!, 'писарь')));
  cpSync(l, r);
  // agreed in the other copy by nobody here: the row itself is an AI's
  const d = await OpenDocument.open(r, { fresh: true });
  await d.apply({ summary: 'x', edits: [job(ids.kuzma!, 'дьяк')] }, 'agent', AI);
  await d.apply({ summary: 'x', edits: [job(ids.petr!, 'столяр')] }, 'agent', AI, { ...AI });
  await d.save();
  await d.close(false);
  await planOf(l, r, async (p, s) => {
    expect(conflicts(p).map((i) => [i.guid, i.conflict])).toEqual([[ids.petr, 'ai']]);
    expect(p.items.find((i) => i.guid === ids.kuzma)).toMatchObject({ conflict: null, side: 'right' });
    await s.create(out, p, everywhere(p, 'left'), JUDGE);
  });
  await look(out, (m, x) => { expect([jobOf(m, ids.petr!), jobOf(m, ids.kuzma!)]).toEqual(['плотник', 'дьяк']); expect(x.state().authors[ids.petr!]![SLOT]!.name).toBe('Судья'); });
  await planOf(out, r, (p) => { expect(conflicts(p)).toEqual([]); });
});

it('deleted here: untouched there goes, changed there is a question, also through a new link', async () => {
  const { l, r, out, ids, dir } = await fork('rodo');
  await edit(l, ids, as(HUMAN, { op: 'delete', target: ids.fekla! }), as(HUMAN, { op: 'delete', target: ids.vasilisa! }), as(HUMAN, { op: 'delete', target: ids.ivan1! }));
  await edit(r, ids, as(OTHER, job(ids.vasilisa!, 'швея')), as(OTHER, { op: 'create', ref: 'e', table: 'event', cols: { eventType: 5 } }, { op: 'join', event: '$e', person: ids.ivan1!, role: 26 }));
  await planOf(l, r, async (p, s) => {
    expect(new Map(p.items.filter((i) => i.kind === 'delete').map((i) => [i.guid, i.conflict]))).toMatchObject(new Map([[ids.fekla!, null], [ids.vasilisa!, 'deleted'], [ids.ivan1!, 'deleted']]));
    const keep = everywhere(p, 'right');
    await s.create(out, p, keep, JUDGE);
    await s.create(join(dir, 'Без них.rodo'), p, everywhere(p, 'left'), JUDGE);
  });
  await look(out, (m) => {
    expect(m.meta(ids.fekla!)).toBeUndefined();
    expect(jobOf(m, ids.vasilisa!)).toBe('швея');
    const v = m.meta(ids.vasilisa!)!.recId;
    expect(m.father(v)).toBe(m.meta(ids.petr!)!.recId);
    expect(m.eventsOf(m.meta(ids.ivan1!)!.recId).length).toBe(2);
  });
  await look(join(dir, 'Без них.rodo'), (m) => { for (const k of ['fekla', 'vasilisa', 'ivan1']) expect(m.meta(ids[k]!), k).toBeUndefined(); });
  for (const f of [out, join(dir, 'Без них.rodo')]) for (const [x, y] of [[f, r], [l, f], [f, l], [r, f]] as const) await planOf(x, y, (p) => { expect(conflicts(p).map((i) => i.id)).toEqual([]); });
});

it('two fathers: the role takes one', async () => {
  const { l, r, out, ids } = await fork('rodo');
  const father = (name: string, by: Signature) => as(by, { op: 'create', ref: 'p', table: 'person', cols: { sex: 1 } }, { op: 'set', target: '$p', field: F.Name, value: { kind: 'str', text: name } }, { op: 'setParent', child: ids.kuzma!, parent: '$p', which: 'father' });
  await edit(l, ids, father('Фома', HUMAN));
  await edit(r, ids, father('Фрол', OTHER));
  for (const [side, name] of [['left', 'Фома'], ['right', 'Фрол']] as const) {
    await planOf(l, r, async (p, s) => {
      expect(conflicts(p).map((i) => i.kind)).toEqual(['role']);
      await s.create(out, p, everywhere(p, side), JUDGE, { replace: true });
    });
    await look(out, (m) => { expect(m.givenName(m.father(m.meta(ids.kuzma!)!.recId)!)).toBe(name); });
    for (const f of [l, r]) await planOf(out, f, (p) => { expect(conflicts(p)).toEqual([]); });
  }
});

it('.atdb: without a common version every difference is a question; the backup answers them', async () => {
  const { l, r, base, out, ids } = await fork('atdb');
  await edit(l, ids, as(HUMAN, job(ids.petr!, 'плотник'), job(ids.ivan2!, 'пекарь')));
  await edit(r, ids, as(OTHER, job(ids.kuzma!, 'писарь'), job(ids.ivan2!, 'кузнец')), as(OTHER, { op: 'delete', target: ids.fekla! }));
  // the backups of both files are the same version
  await planOf(l, r, async (p, s) => {
    expect(s.base).not.toBeNull();
    expect(conflicts(p).map((i) => [i.guid, i.base])).toEqual([[ids.ivan2, txt('мельник')]]);
    await s.create(out, p, everywhere(p, 'right'), JUDGE);
  });
  await look(out, (m) => {
    expect([ids.petr!, ids.kuzma!, ids.ivan2!].map((g) => jobOf(m, g))).toEqual(['плотник', 'писарь', 'кузнец']);
    expect(m.meta(ids.fekla!)).toBeUndefined();
  });
  const [x, y] = [`${l}.x.atdb`, `${r}.y.atdb`];
  cpSync(l, x);
  cpSync(r, y);
  await planOf(x, y, (p, s) => {
    expect(s.base).toBeNull();
    expect(new Set(conflicts(p).map((i) => i.guid))).toEqual(new Set([ids.petr, ids.kuzma, ids.ivan2]));
    expect(conflicts(p).every((i) => i.conflict === 'unknown')).toBe(true);
  });
  await planOf(x, y, (p) => { expect(conflicts(p).map((i) => i.guid)).toEqual([ids.ivan2]); }, base);
});

it('a backup younger than the parting is not taken for the common version', async () => {
  const { l, r, ids } = await fork('atdb');
  await edit(l, ids, as(HUMAN, job(ids.petr!, 'плотник')));
  await edit(l, ids, as(HUMAN, job(ids.kuzma!, 'писарь')));
  await edit(r, ids, as(OTHER, job(ids.vasilisa!, 'швея')));
  // left: only the backup of the second session, which has the first edit in it already
  for (const f of [`${l}.rodoslov`, `${r}.rodoslov`, `${r}.bak`]) rmSync(f, { recursive: true });
  await planOf(l, r, (p, s) => { expect(s.base).toBeNull(); expect(conflicts(p).length).toBe(3); });
});

it('two people convert the same .atdb: both know the beginning, and an untouched .atdb asks nothing', async () => {
  const { dir, l, r, base, out, ids } = await fork('atdb');
  const [a, b] = [join(dir, 'А.rodo'), join(dir, 'Б.rodo')];
  await convertTree(l, a);
  await convertTree(r, b);
  await edit(a, ids, as(HUMAN, job(ids.petr!, 'плотник')));
  await edit(b, ids, as(OTHER, job(ids.kuzma!, 'писарь')));
  await planOf(a, b, (p) => { expect(conflicts(p)).toEqual([]); expect(p.items).toHaveLength(2); });
  await planOf(a, base, async (p, s) => { expect(conflicts(p)).toEqual([]); await s.create(out, p, {}, JUDGE); });
  await look(out, (m) => { expect(jobOf(m, ids.petr!)).toBe('плотник'); });
});

it('trees with nothing in common but content are paired by it', async () => {
  const { dir, l, r, ids, out } = await fork('atdb');
  // a script that builds the tree anew gives every record a new guid
  const db = new DatabaseSync(r);
  db.exec('UPDATE Recs SET guid = randomblob(16) WHERE NOT (rec_table IN (6, 8, 10) AND rec_id < 1000)');
  db.close();
  await planOf(l, r, async (p, s) => {
    expect(p.guesses).toEqual([]);
    expect(p.items).toEqual([]);
    await s.create(out, p, {}, JUDGE);
  });
  await planOf(out, l, (p) => { expect(p.items).toEqual([]); });
  // a name that differs in the date is only a guess: yes joins, no keeps two people
  const o = new DatabaseSync(r);
  o.exec(`UPDATE ValuesDates SET y = 1899 WHERE rec_table = 7 AND f_id = 29 AND y = 1851`);
  o.close();
  await planOf(l, r, async (p, s) => {
    const g = p.guesses.find((x) => x.left === ids.kuzma)!;
    expect(g.why).toContain('даты расходятся');
    const no = s.plan({ [g.right]: null });
    expect(no.items.some((i) => i.kind === 'add' && i.guid === g.right)).toBe(true);
    const yes = s.plan({ [g.right]: g.left });
    expect(yes.map.get(g.right)).toBe(g.left);
    await s.create(join(dir, 'Двое.atdb'), no, everywhere(no, 'left'), JUDGE);
  });
});

it('different scans under one name are both kept, equal ones once, in either format', { timeout: 60000 }, async () => {
  for (const ext of ['atdb', 'rodo'] as const) {
    const { l, r, out, ids, dir } = await fork(ext);
    const scan = (name: string, bytes: Buffer, to: string, by: Signature): Work => async (d) => {
      const path = await d.scans.add(put(join(dir, `src-${by.name}`), name, bytes), '', d.model().layer.documents.map((x) => x.path));
      await as(by, { op: 'create', ref: 'd', table: 'document', cols: { path } }, { op: 'link', kind: 'document', from: '$d', to })(d, ids);
    };
    await edit(l, ids, scan('скан.jpg', jpeg(1), ids.kuzma!, HUMAN), scan('общий.jpg', jpeg(5), ids.petr!, HUMAN));
    await edit(r, ids, scan('скан.jpg', jpeg(2), ids.kuzma!, OTHER), scan('тот же.jpg', jpeg(5), ids.petr!, OTHER));
    await planOf(l, r, async (p, s) => {
      expect(conflicts(p)).toEqual([]);
      const res = await s.create(out, p, {}, JUDGE);
      expect(res).toMatchObject({ missing: [], renamed: [{ from: 'скан.jpg', to: 'скан (2).jpg' }] });
    });
    const bytes = async (n: string): Promise<Buffer | null> => { if (ext === 'atdb') return readFileSync(join(filesDirFor(out), n)); const c = await Container.open(out); try { return await c.original(n); } finally { c.close(); } };
    expect((await bytes('скан.jpg'))!.equals(jpeg(1))).toBe(true);
    expect((await bytes('скан (2).jpg'))!.equals(jpeg(2))).toBe(true);
    await look(out, (m, d) => { expect(m.layer.documents.map((x) => x.path).sort()).toEqual(['общий.jpg', 'скан (2).jpg', 'скан.jpg']); expect(d.state().missingFiles).toEqual([]); });
    await planOf(out, r, (p) => { expect(p.items.filter((i) => i.side !== 'left' && i.slot !== 'c:path')).toEqual([]); });
  }
});

it('one document whose file was replaced on one side becomes two', async () => {
  const { l, r, out } = await fork('atdb', async (file, ids) => {
    put(filesDirFor(file), 'скан.jpg', jpeg(1));
    await edit(file, ids, as(HUMAN, { op: 'create', ref: 'd', table: 'document', cols: { path: 'скан.jpg' } }, { op: 'link', kind: 'document', from: '$d', to: ids.kuzma! }));
  });
  put(filesDirFor(r), 'скан.jpg', jpeg(7));
  await planOf(l, r, create(out));
  expect(readFileSync(join(filesDirFor(out), 'скан.jpg')).equals(jpeg(1))).toBe(true);
  expect(readFileSync(join(filesDirFor(out), 'скан (2).jpg')).equals(jpeg(7))).toBe(true);
  await planOf(out, r, (p) => { expect(p.items.filter((i) => i.kind !== 'value')).toEqual([]); });
});

it('places moved into one another are a question', async () => {
  const { l, r, ids, out } = await fork('rodo', async (file, ids) => edit(file, ids, as(HUMAN, { op: 'create', ref: 'a', table: 'place' }, { op: 'set', target: '$a', field: F.PlaceName, value: { kind: 'str', text: 'Альфа' } }, { op: 'create', ref: 'b', table: 'place' }, { op: 'set', target: '$b', field: F.PlaceName, value: { kind: 'str', text: 'Бета' } })));
  const at = (d: OpenDocument, name: string): string => d.model().layer.places.find((p) => d.model().str(T.Place, p.meta.recId, F.PlaceName) === name)!.meta.guid;
  await edit(l, ids, (d) => as(HUMAN, { op: 'cols', target: at(d, 'Альфа'), cols: { parent: at(d, 'Бета') } })(d, ids));
  await edit(r, ids, (d) => as(OTHER, { op: 'cols', target: at(d, 'Бета'), cols: { parent: at(d, 'Альфа') } })(d, ids));
  await planOf(l, r, async (p, s) => {
    expect(conflicts(p).map((i) => i.conflict)).toContain('cycle');
    // each alone is fine, both together are not
    const both = Object.fromEntries(conflicts(p).map((i) => [i.id, i.left === null ? 'right' : 'left'] as const));
    await expect(s.create(out, p, both, JUDGE)).rejects.toThrow(/contradict/);
    await s.create(out, p, everywhere(p, 'left'), JUDGE);
  });
});

it('the target may not be one of the sources; a closed session leaves nothing behind', async () => {
  const { l, r } = await fork('rodo');
  await planOf(l, r, async (p, s) => { await expect(s.create(r, p, {}, JUDGE, { replace: true })).rejects.toThrow(/one of the merged/); });
  await expect(MergeSession.open(l, l)).rejects.toThrow(/same file/);
});

const place = (ref: string, name: string): Edit[] => [{ op: 'create', ref, table: 'place' }, { op: 'set', target: `$${ref}`, field: F.PlaceName, value: { kind: 'str', text: name } }];
const placeId = (m: Model, name: string): string => m.layer.places.find((p) => m.str(T.Place, p.meta.recId, F.PlaceName) === name)!.meta.guid;
const birthOf = (m: Model, guid: string): string => m.guidOf(T.Event, m.birthEvent(m.meta(guid)!.recId)!)!;
const bornAt = (guid: string, to: (m: Model) => string, by: Signature): Work => (d) => as(by, { op: 'set', target: birthOf(d.model(), guid), field: F.EventPlace, value: { kind: 'link', to: to(d.model()) } })(d, {});
const birthPlace = (m: Model, guid: string): string | null => { const p = m.eventPlace(m.birthEvent(m.meta(guid)!.recId)!); return p === null ? null : m.str(T.Place, p, F.PlaceName); };

it('a value that has come to name a record deleted on the other side is a question, either way round', async () => {
  const { l, r, out, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(HUMAN, ...place('a', 'Альфа')), bornAt(ids.kuzma!, (m) => placeId(m, 'Альфа'), HUMAN)));
  await edit(l, ids, bornAt(ids.petr!, (m) => placeId(m, 'Альфа'), HUMAN));
  await edit(r, ids, (d) => as(OTHER, { op: 'delete', target: placeId(d.model(), 'Альфа') })(d, ids));
  for (const [x, y, keep] of [[l, r, 'left'], [r, l, 'right']] as const) {
    await planOf(x, y, async (p, s) => {
      expect(conflicts(p).map((i) => [i.kind, i.conflict])).toEqual([['delete', 'deleted']]);
      await s.create(out, p, everywhere(p, keep), JUDGE, { replace: true });
    });
    await look(out, (m) => { expect(birthPlace(m, ids.petr!)).toBe('Альфа'); });
  }
});

it('a deletion nobody minds stays a deletion, though values named the record', async () => {
  const { l, r, out, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(HUMAN, ...place('a', 'Альфа')), bornAt(ids.petr!, (m) => placeId(m, 'Альфа'), HUMAN)));
  await edit(l, ids, as(HUMAN, job(ids.petr!, 'плотник')));
  await edit(r, ids, (d) => as(OTHER, { op: 'delete', target: placeId(d.model(), 'Альфа') })(d, ids));
  await planOf(l, r, async (p, s) => { expect(conflicts(p)).toEqual([]); await create(out)(p, s); });
  await look(out, (m) => { expect(birthPlace(m, ids.petr!)).toBeNull(); });
});

it('declining a new record keeps the value it would have replaced', async () => {
  const { l, r, out, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(HUMAN, ...place('a', 'Альфа')), bornAt(ids.petr!, (m) => placeId(m, 'Альфа'), HUMAN)));
  await edit(r, ids, as(OTHER, ...place('b', 'Бета')), bornAt(ids.petr!, (m) => placeId(m, 'Бета'), OTHER));
  await planOf(l, r, async (p, s) => {
    const added = p.items.find((i) => i.kind === 'add')!;
    await s.create(out, p, { [added.id]: 'left' }, JUDGE);
  });
  await look(out, (m) => { expect(birthPlace(m, ids.petr!)).toBe('Альфа'); });
});

it('a deleted place does not take along the places moved out of it', async () => {
  const { l, r, out, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(HUMAN, ...place('a', 'Альфа'), ...place('b', 'Бета'), { op: 'cols', target: '$b', cols: { parent: '$a' } })));
  await edit(r, ids, (d) => as(OTHER, { op: 'cols', target: placeId(d.model(), 'Бета'), cols: { parent: null } }, { op: 'delete', target: placeId(d.model(), 'Альфа') })(d, ids));
  await planOf(l, r, create(out));
  await look(out, (m) => { expect(m.layer.places.map((p) => m.str(T.Place, p.meta.recId, F.PlaceName))).toEqual(expect.arrayContaining(['Бета'])); expect(m.layer.places.some((p) => m.str(T.Place, p.meta.recId, F.PlaceName) === 'Альфа')).toBe(false); });
});

it('namesakes with different fathers are asked about, not joined', async () => {
  const dir = await makeTempDir();
  const files: string[] = [];
  for (const [n, father] of [['Один', 'Кузьма'], ['Два', 'Фома']] as const) {
    const file = join(dir, `${n}.atdb`);
    await createEmptyFile('assets/empty.atdb', file);
    const say = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });
    await edit(file, {}, as(HUMAN,
      { op: 'create', ref: 's', table: 'person', cols: { sex: 1 } }, say('$s', F.Surname, 'Сидоров'), say('$s', F.Name, 'Иван'), say('$s', F.Patronymic, 'Иванович'),
      { op: 'create', ref: 'f', table: 'person', cols: { sex: 1 } }, say('$f', F.Surname, 'Сидоров'), say('$f', F.Name, father), { op: 'setParent', child: '$s', parent: '$f', which: 'father' }));
    files.push(file);
  }
  await planOf(files[0]!, files[1]!, (p) => {
    expect(p.guesses.map((g) => g.why)).toEqual([expect.arrayContaining(['родители разные'])]);
    expect(conflicts(p)).toEqual([]);
  });
});

it('an edited participation and a replaced one make one question whichever file is first', async () => {
  const { l, r, ids } = await fork('rodo');
  const part = (m: Model): string => { const e = m.birthEvent(m.meta(ids.petr!)!.recId)!; return m.participants(e).find((x) => m.roleKind(x.roleId) === 'husband')!.meta.guid; };
  await edit(l, ids, (d) => as(HUMAN, { op: 'set', target: part(d.model()), field: F.PartText, value: { kind: 'str', text: 'записан со слов' } })(d, ids));
  await edit(r, ids, as(OTHER, { op: 'setParent', child: ids.petr!, parent: null, which: 'father' }, { op: 'setParent', child: ids.petr!, parent: ids.ivan1!, which: 'father' }));
  for (const [x, y] of [[l, r], [r, l]] as const) await planOf(x, y, (p) => { expect(conflicts(p).length).toBeGreaterThan(0); });
});

it('against a deletion stands the last edit, not who once added the record', async () => {
  const { l, r, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(AI, job(ids.petr!, 'писарь'))));
  await edit(l, ids, as(HUMAN, { op: 'delete', target: ids.vasilisa! }));
  await edit(r, ids, as(AI, job(ids.vasilisa!, 'швея')), as(OTHER, job(ids.vasilisa!, 'учительница')));
  await planOf(l, r, (p) => { expect(conflicts(p)[0]).toMatchObject({ kind: 'delete', rightBy: { kind: 'human', name: 'Пётр' } }); });
});

it('two people put into one role by different means are a question', async () => {
  const { l, r, out, ids } = await fork('rodo', (file, ids) => edit(file, ids, as(HUMAN, { op: 'cols', target: ids.ivan2!, cols: { sex: null } })));
  await edit(l, ids, as(HUMAN, { op: 'create', ref: 'n', table: 'person', cols: { sex: 2 } }, { op: 'set', target: '$n', field: F.Name, value: { kind: 'str', text: 'Нюра' } }, { op: 'setParent', child: ids.petr!, parent: '$n', which: 'mother' }));
  // the father was entered in the wrong place
  await edit(r, ids, (d) => as(OTHER, { op: 'roles', event: birthOf(d.model(), ids.petr!), set: [{ person: ids.ivan2!, role: 3 }] })(d, ids));
  await planOf(l, r, async (p, s) => {
    expect(conflicts(p).map((i) => i.kind)).toEqual(['role']);
    for (const [side, name, father] of [['left', 'Нюра', 'Иван'], ['right', 'Иван', null]] as const) {
      await s.create(out, p, everywhere(p, side), JUDGE, { replace: true });
      await look(out, (m) => { const id = m.meta(ids.petr!)!.recId; expect([m.mother(id), m.father(id)].map((x) => (x === null ? null : m.givenName(x)))).toEqual([name, father]); });
      for (const f of [l, r]) await planOf(out, f, (q) => { expect(conflicts(q)).toEqual([]); });
    }
  });
});

it('a scan damaged in one file is taken from the other', async () => {
  const { l, r, out, ids, dir } = await fork('rodo', (file, ids) => edit(file, ids, async (d) => {
    const path = await d.scans.add(put(dirname(file), 'письмо.png', Buffer.from('not really a picture, but nobody asks')), '', []);
    await as(HUMAN, { op: 'create', ref: 'd', table: 'document', cols: { path } }, { op: 'link', kind: 'document', from: '$d', to: ids.petr! })(d, ids);
  }));
  const bytes = readFileSync(l);
  bytes[bytes.indexOf('not really a picture')] = 0x4e;
  writeFileSync(l, bytes);
  await planOf(l, r, create(out));
  const back = join(dir, 'Обратно.atdb');
  expect((await convertTree(out, back)).missing).toEqual([]);
  expect(readFileSync(join(filesDirFor(back), 'письмо.png'), 'utf8')).toMatch(/^not really/);
});
