import { join } from 'node:path';
import { expect, it } from 'vitest';
import { OpenDocument } from '../../src/app/main/document.ts';
import { createEmptyFile } from '../../src/core/edit/files.ts';
import { Draft } from '../../src/model/draft.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F, T } from '../../src/model/fields.ts';
import { heldBy, marriageEdits, marriagesOf, NO_EVENT } from '../../src/model/marriages.ts';
import type { Marriage } from '../../src/model/marriages.ts';
import type { Model } from '../../src/model/model.ts';
import { makeTempDir } from '../helpers/fixtures.ts';
import { HUMAN } from '../helpers/rich.ts';

const none = { d: null, m: null, y: null };
const year = (y: number) => ({ type: 0, first: { d: null, m: null, y }, second: none, calendar: 0, calendar2: 0 }) as Marriage['wedding']['date'];
const fresh = (key: string, more: Partial<Marriage>): Marriage => ({ key, spouse: null, kind: 3, wedding: NO_EVENT, divorced: false, divorce: NO_EVENT, ...more });
const person = (ref: string, name: string, sex: 1 | 2): Edit[] => [{ op: 'create', ref, table: 'person', cols: { sex } }, { op: 'set', target: `$${ref}`, field: F.Name, value: { kind: 'str', text: name } }];
type Who = 'foma' | 'praskovya' | 'lukerya';

/** An .atdb with people; every `edit` is saved and read back from the closed and reopened file. */
async function tree() {
  const file = join(await makeTempDir(), 'Браки.atdb');
  await createEmptyFile(join(import.meta.dirname, '../../assets/empty.atdb'), file);
  const once = async <R>(fn: (d: OpenDocument) => Promise<R>): Promise<R> => {
    const d = await OpenDocument.open(file, { fresh: true });
    try { const r = await fn(d); await d.save(); return r; } finally { await d.close(false); }
  };
  const { refs } = await once((d) => d.apply({ summary: 'x', edits: [...person('foma', 'Фома', 1), ...person('praskovya', 'Прасковья', 2), ...person('lukerya', 'Лукерья', 2)] }, 'owner', HUMAN));
  const idIn = (m: Model) => (n: Who): number => m.meta(refs[n]!)!.recId;
  const read = <R>(fn: (m: Model, id: (n: Who) => number) => R): Promise<R> => once(async (d) => { const m = d.model(); return fn(m, idIn(m)); });
  const edit = (who: Who, change: (rows: Marriage[], id: (n: Who) => number) => Marriage[]) => once(async (d) => {
    const m = d.model();
    const id = idIn(m);
    const was = marriagesOf(m, id(who));
    const dr = new Draft(m);
    marriageEdits(m, dr, refs[who]!, m.persons.get(id(who))!.sex!, was, change(was, id));
    if (dr.edits.length) await d.apply({ summary: 'x', edits: dr.edits }, 'owner', HUMAN);
    return dr.edits.length;
  });
  /** «spouse kind year / divorce year», the way the card would show it. */
  const card = (who: Who) => read((m, id) => marriagesOf(m, id(who)).map((r) => {
    const spouse = r.spouse && 'id' in r.spouse ? m.givenName(r.spouse.id) : '?';
    return [spouse, r.kind ?? '-', r.wedding.date?.first.y, r.divorced ? '/' : undefined, r.divorce.date?.first.y].filter((x) => x !== undefined).join(' ');
  }).sort());
  const events = () => read((m) => m.layer.events.map((e) => e.eventTypeId).sort((a, b) => a - b));
  return { edit, card, events, once, read, refs };
}

it('entered for the wife, seen for the husband, and the other way round', async () => {
  const t = await tree();
  await t.edit('praskovya', (rows, id) => [...rows, fresh('n1', { spouse: { id: id('foma') }, wedding: { event: null, date: year(1890), place: { create: 'Синеборск' } }, divorced: true, divorce: { ...NO_EVENT, date: year(1899) } })]);
  expect(await t.card('foma')).toEqual(['Прасковья 3 1890 / 1899']);
  expect(await t.card('praskovya')).toEqual(['Фома 3 1890 / 1899']);
  expect(await t.events()).toEqual([3, 4]);
  // the same events are edited, no doubles
  await t.edit('foma', ([r]) => [{ ...r!, wedding: { ...r!.wedding, date: year(1891) } }]);
  expect(await t.card('praskovya')).toEqual(['Фома 3 1891 / 1899']);
  expect(await t.events()).toEqual([3, 4]);
  expect(await t.edit('foma', (rows) => rows)).toBe(0);
});

it('several marriages, one couple twice, an undated divorce', async () => {
  const t = await tree();
  await t.edit('foma', (_, id) => [
    fresh('n1', { spouse: { id: id('praskovya') }, wedding: { ...NO_EVENT, date: year(1890) }, divorced: true, divorce: { ...NO_EVENT, date: year(1895) } }),
    fresh('n2', { spouse: { id: id('lukerya') }, kind: 31, divorced: true }),
    fresh('n3', { spouse: { id: id('praskovya') }, kind: 37, wedding: { ...NO_EVENT, date: year(1900) }, divorced: true, divorce: { ...NO_EVENT, date: year(1910) } }),
  ]);
  expect(await t.card('foma')).toEqual(['Лукерья 31 /', 'Прасковья 3 1890 / 1895', 'Прасковья 37 1900 / 1910']);
  expect(await t.events()).toEqual([3, 4, 4, 31, 36, 37]);
  expect(await t.card('lukerya')).toEqual(['Фома 31 /']);
  // the tick is cleared: only that divorce goes
  await t.edit('lukerya', ([r]) => [{ ...r!, divorced: false, divorce: NO_EVENT }]);
  expect(await t.card('lukerya')).toEqual(['Фома 31']);
  // the whole marriage is taken away
  await t.edit('praskovya', (rows) => rows.filter((r) => r.wedding.date?.first.y !== 1890));
  expect(await t.card('praskovya')).toEqual(['Фома 37 1900 / 1910']);
});

it('a divorce without a wedding, a spouse nobody knows and who is found later', async () => {
  const t = await tree();
  await t.edit('lukerya', (_, id) => [fresh('n1', { spouse: { id: id('foma') }, kind: null, divorced: true }), fresh('n2', { wedding: { ...NO_EVENT, date: year(1880) }, divorced: true })]);
  expect(await t.card('lukerya')).toEqual(['? 3 1880 /', 'Фома - /']);
  // blank rows add nothing
  await t.edit('praskovya', () => [fresh('n1', {})]);
  expect(await t.card('praskovya')).toEqual([]);
  await t.edit('lukerya', (rows) => rows.map((r) => (r.spouse ? r : { ...r, spouse: { create: 'Репкин Савва' } })));
  expect(await t.card('lukerya')).toEqual(['Савва 3 1880 /', 'Фома - /']);
  expect(await t.events()).toEqual([3, 4, 4]);
});

it('says what a divorce holds before it goes', async () => {
  const t = await tree();
  await t.edit('foma', (_, id) => [fresh('n1', { spouse: { id: id('praskovya') }, divorced: true, divorce: { ...NO_EVENT, date: year(1899) } })]);
  const held = () => t.read((m, id) => heldBy(m, marriagesOf(m, id('foma'))[0]!.divorce.event!));
  expect(await held()).toBe('');
  await t.once(async (d) => {
    const m = d.model();
    const event = marriagesOf(m, m.meta(t.refs.foma!)!.recId)[0]!.divorce.event!;
    await d.apply({ summary: 'x', edits: [{ op: 'set', target: m.guidOf(T.Event, event)!, field: F.EventComment, value: { kind: 'str', text: 'по решению консистории' } }] }, 'owner', HUMAN);
  });
  expect(await held()).toBe('комментарий или другие поля');
});

it('a divorce in the year of the wedding, and of its own kind, finds its marriage', async () => {
  const t = await tree();
  const day = (d: number, m: number, y: number) => ({ ...year(y)!, first: { d, m, y } });
  await t.edit('foma', (_, id) => [
    fresh('n1', { spouse: { id: id('praskovya') }, wedding: { ...NO_EVENT, date: day(12, 5, 1900) }, divorced: true, divorce: { ...NO_EVENT, date: year(1900) } }),
    fresh('n2', { spouse: { id: id('lukerya') }, kind: 31, wedding: { ...NO_EVENT, date: year(1890) } }),
    fresh('n3', { spouse: { id: id('lukerya') }, kind: 3, wedding: { ...NO_EVENT, date: year(1895) }, divorced: true }),
  ]);
  expect(await t.card('foma')).toEqual(['Лукерья 3 1895 /', 'Лукерья 31 1890', 'Прасковья 3 1900 / 1900']);
});

it('people of unknown sex keep the places they have', async () => {
  const t = await tree();
  await t.once((d) => d.apply({ summary: 'x', edits: [{ op: 'cols', target: t.refs.foma!, cols: { sex: null } }, { op: 'cols', target: t.refs.praskovya!, cols: { sex: null } },
    { op: 'create', ref: 'w', table: 'event', cols: { eventType: 3 } }, { op: 'join', event: '$w', person: t.refs.praskovya!, role: 6 }, { op: 'join', event: '$w', person: t.refs.foma!, role: 5 }] }, 'owner', HUMAN));
  await t.edit('praskovya', ([r]) => [{ ...r!, divorced: true }]);
  expect(await t.read((m, id) => m.participants(marriagesOf(m, id('foma'))[0]!.divorce.event!).map((x) => [m.givenName(x.personId), x.roleId]).sort())).toEqual([['Прасковья', 8], ['Фома', 7]]);
  expect(await t.card('foma')).toEqual(['Прасковья 3 /']);
});
