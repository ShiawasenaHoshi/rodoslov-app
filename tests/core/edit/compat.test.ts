import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { applyEdits } from '../../../src/core/edit/apply-edits.ts';
import { createEmptyFile, documentPath, filesDirFor, importDocumentFile, readSnapshot, setAsideSidecar, undoLast } from '../../../src/core/edit/files.ts';
import { addFromFile } from '../../../src/core/edit/transfer.ts';
import { closeFile, openFile, saveFile } from '../../../src/core/workspace/session.ts';
import type { Workspace } from '../../../src/core/workspace/workspace.ts';
import type { Edit, Target } from '../../../src/model/edits.ts';
import { F, T } from '../../../src/model/fields.ts';
import { Model } from '../../../src/model/model.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { rows, year } from '../workspace/ops-helpers.ts';

/** Places where a file edited here used to differ from one edited in Genery. */
const EMPTY = join(import.meta.dirname, '../../../assets/empty.atdb');
async function empty(): Promise<{ ws: Workspace; file: string }> {
  const file = join(await makeTempDir(), 'new.atdb');
  await createEmptyFile(EMPTY, file);
  return { ws: (await openFile(file)).ws, file };
}
const str = (target: Target, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });
const act = (ws: Workspace, ...edits: Edit[]) => applyEdits(ws, { summary: 'x', edits }).refs;
const place = (ref: string, parent?: Target): Edit[] => [{ op: 'create', ref, table: 'place', ...(parent ? { cols: { parent } } : {}) }, str(`$${ref}`, F.PlaceName, ref)];
const names = (ws: Workspace, field: number) => rows(ws, `SELECT vstr FROM ValuesStr WHERE rec_table = ${T.Place} AND f_id = ${field} ORDER BY rec_id`).map((r) => (r as { vstr: string }).vstr);
const masks = (ws: Workspace) => rows(ws, 'SELECT maskfull FROM Places ORDER BY id').map((r) => (r as { maskfull: number }).maskfull);

it('the short name of a place follows its name until it is written by hand', async () => {
  const { ws } = await empty();
  const r = act(ws, ...place('А'), ...place('Б', '$А'));
  expect(names(ws, F.PlaceShort)).toEqual(['А', 'Б']);
  act(ws, str(r.А!, F.PlaceName, 'В'));
  expect(names(ws, F.PlaceShort)).toEqual(['В', 'Б']);
  act(ws, str(r.Б!, F.PlaceShort, 'б.'));
  act(ws, str(r.Б!, F.PlaceName, 'Г'));
  expect(names(ws, F.PlaceShort)).toEqual(['В', 'б.']);
});

it('a place put inside another shows the new level, and so do the places inside it', async () => {
  const { ws } = await empty();
  const r = act(ws, ...place('село'), ...place('улица', '$село'), ...place('дом', '$улица'), ...place('край'), ...place('уезд', '$край'),
    { op: 'cols', target: '$дом', cols: { maskFull: 1 } });
  expect(masks(ws)).toEqual([1, 3, 1, 1, 3]);
  act(ws, { op: 'cols', target: r.село!, cols: { parent: r.уезд! } });
  // the house was told to show itself only
  expect(masks(ws)).toEqual([7, 15, 1, 1, 3]);
  act(ws, { op: 'cols', target: r.село!, cols: { parent: null } });
  expect(masks(ws)).toEqual([1, 3, 1, 1, 3]);
  act(ws, { op: 'cols', target: r.село!, cols: { parent: r.край!, maskFull: 1 } });
  expect(masks(ws)).toEqual([1, 7, 1, 1, 3]);
});

it('sources stand by the date of their first document, undated ones where they were added', async () => {
  const { ws } = await empty();
  const source = (ref: string, y?: number): Edit[] => [
    { op: 'create', ref, table: 'source' }, str(`$${ref}`, F.SourceTitle, ref),
    ...(y ? [{ op: 'create', ref: `d${ref}`, table: 'document', cols: { path: `${ref}.jpg` } }, { op: 'set', target: `$d${ref}`, field: F.DocDate, value: { kind: 'date', date: year(y) } }, { op: 'link', kind: 'document', from: `$d${ref}`, to: `$${ref}` }] as Edit[] : []),
    { op: 'link', kind: 'source', from: `$${ref}`, to: '$p' },
  ];
  act(ws, { op: 'create', ref: 'p', table: 'person' }, ...source('c', 1900), ...source('a', 1850), ...source('none'), ...source('b', 1870));
  const order = rows(ws, `SELECT v.vstr FROM SourceDetails s JOIN ValuesStr v ON v.rec_table = ${T.Source} AND v.rec_id = s.s_id AND v.f_id = ${F.SourceTitle} ORDER BY s.s_ord`);
  expect(order.map((r) => (r as { vstr: string }).vstr)).toEqual(['a', 'b', 'c', 'none']);
});

it.runIf(process.platform !== 'win32')('finds a scan whose path is written in another case or with another «й»', async () => {
  const file = join(await makeTempDir(), 't.atdb');
  mkdirSync(join(filesDirFor(file), 'Scans'), { recursive: true });
  writeFileSync(join(filesDirFor(file), 'Scans', 'край.JPG'.normalize('NFD')), 'scan');
  for (const p of ['Scans/край.JPG', 'scans\\Край.jpg', 'SCANS/край.jpg'.normalize('NFD')]) expect(readFileSync(documentPath(file, p)!, 'utf8')).toBe('scan');
  expect(existsSync(documentPath(file, 'scans/другой.jpg')!)).toBe(false);
  expect(documentPath(file, '../t.atdb')).toBeNull();
});

it.runIf(process.platform === 'linux')('looks into every folder of a fitting name and adds files to the one that is there', async () => {
  const dir = await makeTempDir();
  const file = join(dir, 'край.atdb');
  const files = join(dir, 'край.files'.normalize('NFD'));
  mkdirSync(join(files, 'Scans'), { recursive: true });
  writeFileSync(join(files, 'Scans', 'old.JPG'), 'old');
  const source = join(dir, 'OLD.jpg');
  writeFileSync(source, 'new');
  expect(await importDocumentFile(file, source, 'scans')).toBe('Scans/OLD (2).jpg');
  mkdirSync(join(files, 'scans'));
  expect(readFileSync(documentPath(file, 'scans/old.jpg')!, 'utf8')).toBe('old');
});

it.runIf(process.platform === 'linux')('thousands of lost scans do not make it read the folder thousands of times', async () => {
  const file = join(await makeTempDir(), 't.atdb');
  mkdirSync(filesDirFor(file));
  for (let i = 0; i < 3000; i++) writeFileSync(join(filesDirFor(file), `${i}.jpg`), '');
  const seen = new Map();
  const start = Date.now();
  for (let i = 0; i < 3000; i++) documentPath(file, `lost${i}.jpg`, seen);
  expect(Date.now() - start).toBeLessThan(2000);
}, 20000);

it('lines end as Genery ends them, and nobody above the file sees it', async () => {
  const { ws, file } = await empty();
  const { p } = act(ws, { op: 'create', ref: 'p', table: 'person' }, str('$p', F.PersonComment, 'раз\nдва\r\nтри'));
  expect(rows(ws, `SELECT vstr FROM ValuesStr WHERE f_id = ${F.PersonComment}`)).toEqual([{ vstr: 'раз\r\nдва\r\nтри' }]);
  const m = new Model(readSnapshot(file, ws.workFile).layer);
  expect(m.str(T.Person, m.meta(p!)!.recId, F.PersonComment)).toBe('раз\nдва\nтри');
  // the same text again is no edit
  expect(applyEdits(ws, { summary: 'x', edits: [str(p!, F.PersonComment, 'раз\nдва\nтри')] }).opId).toBeNull();
});

it('a text marked with a language is changed, not doubled', async () => {
  const { ws, file } = await empty();
  const { p } = act(ws, { op: 'create', ref: 'p', table: 'person' }, str('$p', F.Name, 'Иван'));
  await saveFile(file);
  await closeFile(file);
  const db = new DatabaseSync(file);
  db.exec("UPDATE ValuesStr SET lang = 'ru'");
  db.close();
  const again = (await openFile(file, { fresh: true })).ws;
  act(again, str(p!, F.Name, 'Пётр'));
  expect(rows(again, `SELECT vstr, lang FROM ValuesStr WHERE f_id = ${F.Name}`)).toEqual([{ vstr: 'Пётр', lang: 'ru' }]);
});

it('a new role keeps what hangs on the participation; two people may swap', async () => {
  const { ws } = await empty();
  const roles = () => rows(ws, 'SELECT id, p_id, er_id FROM EventDetails ORDER BY id') as { id: number; p_id: number; er_id: number }[];
  const r = act(ws, { op: 'create', ref: 'a', table: 'person' }, { op: 'create', ref: 'b', table: 'person' }, { op: 'create', ref: 'e', table: 'event', cols: { eventType: 3 } },
    { op: 'join', ref: 'pa', event: '$e', person: '$a', role: 5 }, { op: 'join', event: '$e', person: '$b', role: 6 },
    { op: 'create', ref: 's', table: 'source' }, { op: 'link', kind: 'source', from: '$s', to: '$pa' });
  const [a, b] = roles();
  act(ws, { op: 'roles', event: r.e!, set: [{ person: r.a!, role: 6 }, { person: r.b!, role: 5 }] });
  expect(roles()).toEqual([{ ...a, er_id: 6 }, { ...b, er_id: 5 }]);
  expect(rows(ws, 'SELECT rec_id FROM SourceDetails')).toEqual([{ rec_id: a!.id }]);
  expect(() => act(ws, { op: 'roles', event: r.e!, set: [{ person: r.a!, role: 5 }] })).toThrow(/allows 1/);
  expect(roles()[0]!.er_id).toBe(6);
  undoLast(ws);
  expect(roles()).toEqual([a, b]);
});

it('places of one group stay in one group when only some of them are new', async () => {
  const one = await empty();
  const r = act(one.ws, ...place('А'), ...place('Б'), { op: 'cols', target: '$Б', cols: { sameAs: '$А' } });
  await saveFile(one.file);
  const two = await empty();
  act(two.ws, ...place('x'), ...place('y'), { op: 'cols', target: '$y', cols: { sameAs: '$x' } });
  await addFromFile(two.ws, two.file, one.file);
  act(one.ws, ...place('В'), { op: 'cols', target: '$В', cols: { sameAs: r.А! } });
  await saveFile(one.file);
  await addFromFile(two.ws, two.file, one.file);
  const groups = rows(two.ws, 'SELECT group_id FROM Places ORDER BY id').map((x) => (x as { group_id: number }).group_id);
  expect(groups).toHaveLength(5);
  expect(new Set(groups.slice(2)).size).toBe(1);
  expect(groups[2]).not.toBe(groups[0]);
});

it('a .bak somebody else made is put aside, ours is replaced', async () => {
  const { ws, file } = await empty();
  const person: Edit = { op: 'create', ref: 'p', table: 'person' };
  writeFileSync(`${file}.bak`, 'my own copy');
  const aside = () => readdirSync(dirname(file)).filter((f) => f.startsWith(`${basename(file)}.bak.old-`));
  act(ws, person);
  await saveFile(file);
  expect(aside().map((f) => readFileSync(join(dirname(file), f), 'utf8'))).toEqual(['my own copy']);
  for (let i = 0; i < 2; i++) {
    await closeFile(file);
    act((await openFile(file)).ws, person);
    await saveFile(file);
  }
  expect(aside()).toHaveLength(1);
});

it('our own .bak is known after unsaved edits were dropped', async () => {
  const { ws, file } = await empty();
  const person: Edit = { op: 'create', ref: 'p', table: 'person' };
  act(ws, person);
  await saveFile(file);
  for (let i = 0; i < 3; i++) {
    await closeFile(file);
    await setAsideSidecar(file, new Date(2020, 0, i + 1));
    act((await openFile(file)).ws, person);
    await saveFile(file);
  }
  expect(readdirSync(dirname(file)).filter((f) => f.includes('.bak.old-'))).toEqual([]);
});

it('a new role leaves the event where it stood, unless birth or death is in the way', async () => {
  const { ws } = await empty();
  const event = (ref: string, type: number, role: number): Edit[] => [{ op: 'create', ref, table: 'event', cols: { eventType: type } }, { op: 'join', event: `$${ref}`, person: '$p', role }];
  const r = act(ws, { op: 'create', ref: 'p', table: 'person' }, ...event('a', 3, 26), ...event('b', 3, 26), ...event('c', 3, 26));
  const order = () => rows(ws, 'SELECT e_id FROM EventDetails ORDER BY e_ord').map((x) => (x as { e_id: number }).e_id);
  const was = order();
  act(ws, { op: 'roles', event: r.a!, set: [{ person: r.p!, role: 27 }] });
  expect(order()).toEqual(was);
});

it('merging takes one text for the same whatever its line ends', async () => {
  const { ws } = await empty();
  const r = act(ws, { op: 'create', ref: 'a', table: 'person' }, { op: 'create', ref: 'b', table: 'person' }, str('$a', F.PersonComment, 'раз\nдва'), str('$b', F.PersonComment, 'раз\nдва'));
  const db = new DatabaseSync(ws.workFile);
  db.exec(`UPDATE ValuesStr SET vstr = replace(vstr, char(13), '') WHERE id = (SELECT min(id) FROM ValuesStr WHERE f_id = ${F.PersonComment})`);
  db.close();
  act(ws, { op: 'mergePersons', keep: r.a!, drop: r.b!, take: [] });
  expect(rows(ws, `SELECT vstr FROM ValuesStr WHERE f_id = ${F.PersonComment}`)).toEqual([{ vstr: 'раз\nдва' }]);
});
