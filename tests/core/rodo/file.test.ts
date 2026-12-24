import { chmodSync, copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';
import yazl from 'yazl';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { OpenDocument } from '../../../src/app/main/document.ts';
import { filesDirFor } from '../../../src/core/edit/files.ts';
import { Container } from '../../../src/core/rodo/container.ts';
import { convertTree } from '../../../src/core/rodo/file.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { F, T } from '../../../src/model/fields.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { inventedTree } from '../../helpers/invented.ts';
import { HUMAN, jpeg, pdf, put } from '../../helpers/rich.ts';

const SCANS: Record<string, Buffer> = {
  'Метрики/й 1.JPG': jpeg(1), 'Метрики/копия.jpg': jpeg(1), 'хвост.jpeg': jpeg(2, 300), 'битый.jpg': jpeg(3).subarray(0, 300), 'не фото.jpg': pdf(1), 'справка.pdf': pdf(2), 'заметка.txt': Buffer.from('слово '.repeat(500)),
};
/** An `.atdb` with scans of every kind, one of them named by nobody. */
async function tree() {
  const dir = await makeTempDir();
  const t = await inventedTree(dir);
  const files = filesDirFor(t.file);
  for (const [n, b] of Object.entries(SCANS)) put(files, n, b);
  put(files, 'ничей.jpg', jpeg(9));
  const edits: Edit[] = Object.keys(SCANS).flatMap((path, i): Edit[] => [{ op: 'create', ref: `d${i}`, table: 'document', cols: { path } }, { op: 'link', kind: 'document', from: `$d${i}`, to: t.ids.kuzma! }]);
  await t.d.apply({ summary: 'Документы', edits });
  await t.d.save();
  await t.d.close(false);
  return { dir, file: t.file, ids: t.ids };
}
const original = async (file: string, name: string): Promise<Buffer | null> => { const c = await Container.open(file); try { return await c.original(name); } finally { c.close(); } };

it('.atdb → .rodo → .atdb gives back every row and every byte', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo'), back = join(dir, 'Назад.atdb');
  const before = readFileSync(file);
  await convertTree(file, rodo);
  expect(readFileSync(file).equals(before)).toBe(true);
  await convertTree(rodo, back);
  expect(dumpDatabase(back)).toBe(dumpDatabase(file));
  for (const [n, b] of Object.entries(SCANS)) expect(readFileSync(join(filesDirFor(back), n)).equals(b), n).toBe(true);
  expect(readFileSync(join(filesDirFor(back), 'ничей.jpg')).equals(jpeg(9))).toBe(true);
  const c = await Container.open(rodo);
  const codec = Object.fromEntries(c.manifest.files.map((f) => [f.path, f.codec]));
  // equal scans lie once; what is not a whole JPEG lies as it is
  expect(c.file('Метрики/й 1.JPG')!.entry).toBe(c.file('Метрики/копия.jpg')!.entry);
  c.close();
  expect(codec).toMatchObject({ 'Метрики/й 1.JPG': 'jxl', 'битый.jpg': 'none', 'не фото.jpg': 'none', 'справка.pdf': 'none' });
});

it('edits, new scans and undo live through saves and reopening', async () => {
  const { dir, file, ids } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  let d = await OpenDocument.open(rodo);
  expect(d.dirty).toBe(false);
  expect(d.state()).toMatchObject({ rich: true, missingFiles: [], outside: null });
  // the name is taken inside the file, the content is new
  const stored = await d.scans.add(put(dir, 'new/й 1.JPG', jpeg(5)), 'Метрики', Object.keys(SCANS));
  expect(stored).toBe('Метрики/й 1 (2).JPG');
  expect(await d.scans.add(put(dir, 'new/другое имя.jpg', jpeg(2, 300)), '', Object.keys(SCANS))).toBe('хвост.jpeg');
  await d.apply({ summary: 'Скан', edits: [{ op: 'create', ref: 'd', table: 'document', cols: { path: stored } }, { op: 'link', kind: 'document', from: '$d', to: ids.kuzma! }] }, 'owner', HUMAN);
  expect(d.state().missingFiles).toEqual([]);
  await d.close(false);
  // not saved: waits in the sidecar
  d = await OpenDocument.open(rodo);
  expect(d.state()).toMatchObject({ dirty: true, resumed: true, missingFiles: [] });
  await d.save();
  expect(d.dirty).toBe(false);
  expect(existsSync(join(filesDirFor(rodo), stored))).toBe(false);
  expect((await original(rodo, stored))!.equals(jpeg(5))).toBe(true);
  expect(readFileSync((await d.scans.onDisk(stored))!).equals(jpeg(5))).toBe(true);
  const docs = d.model().layer.documents.length;
  await d.undo();
  expect(d.model().layer.documents.length).toBe(docs - 1);
  await d.save();
  await d.redo();
  // the scan of an undone document is still in the file
  expect(d.state().missingFiles).toEqual([]);
  await d.save();
  await d.close(false);
  expect(existsSync(`${rodo}.bak`)).toBe(true);
  expect((await original(rodo, 'хвост.jpeg'))!.equals(SCANS['хвост.jpeg']!)).toBe(true);
});

it('a filtered part takes only its scans and no earlier values', async () => {
  const { dir, file, ids } = await tree();
  const rodo = join(dir, 'Древо.rodo'), part = join(dir, 'Часть.rodo');
  await convertTree(file, rodo);
  const d = await OpenDocument.open(rodo);
  const set = (id: string, text: string) => d.apply({ summary: 'x', edits: [{ op: 'set', target: id, field: F.Occupation, value: { kind: 'str', text } }] }, 'owner', HUMAN);
  await set(ids.vasilisa!, 'тайна'); await set(ids.vasilisa!, 'врач'); await set(ids.kuzma!, 'пасечник');
  await d.saveFiltered(part, [ids.vasilisa!]);
  await d.close(false);
  const c = await Container.open(part);
  expect(c.manifest.files).toEqual([]);
  const raw = (await c.entry('tree.sqlite'))!.toString('latin1') + readFileSync(part).toString('latin1');
  c.close();
  expect(raw).not.toContain(Buffer.from('тайна').toString('latin1'));
  const p = await OpenDocument.open(part);
  expect(p.state().authors[ids.vasilisa!]![`f:${F.Occupation}`]).toMatchObject({ kind: 'human', name: 'Василиса' });
  expect(p.state().authors[ids.kuzma!]).toBeUndefined();
  await p.close(false);
});

it('a broken, foreign or newer file is refused, and what a newer one adds is kept', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  const whole = readFileSync(rodo);
  const cut = put(dir, 'cut.rodo', whole.subarray(0, whole.length / 2));
  await expect(OpenDocument.open(cut)).rejects.toThrow(/not a whole/);
  await expect(OpenDocument.open(put(dir, 'text.rodo', Buffer.from('hello')))).rejects.toThrow(/not a whole/);

  const again = async (name: string, change: (m: Record<string, unknown>) => void, extra?: string): Promise<string> => {
    const c = await Container.open(rodo);
    const zip = new yazl.ZipFile();
    for (const n of c.names()) { let b = (await c.entry(n))!; if (n === 'manifest.json') { const m = JSON.parse(b.toString()) as Record<string, unknown>; change(m); b = Buffer.from(JSON.stringify(m)); } zip.addBuffer(b, n); }
    if (extra) zip.addBuffer(Buffer.from('new'), extra);
    zip.end();
    c.close();
    const to = join(dir, name);
    await pipeline(zip.outputStream as NodeJS.ReadableStream, createWriteStream(to));
    return to;
  };
  await expect(OpenDocument.open(await again('newer.rodo', (m) => { m.minReader = 99; }))).rejects.toThrow(/newer version/);
  const next = await again('next.rodo', (m) => { m.version = 7; m.voices = 1; const f = (m.files as { path: string; codec: string }[]).find((x) => x.path === 'хвост.jpeg')!; f.codec = 'jpeg-next'; }, 'voices/1.opus');
  const d = await OpenDocument.open(next);
  // a scan packed in an unknown way is not shown, the rest works
  expect(await d.scans.shown('хвост.jpeg')).toBeNull();
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person' }] });
  await d.save();
  await d.close(false);
  const c = await Container.open(next);
  expect((await c.entry('voices/1.opus'))!.toString()).toBe('new');
  expect(c.manifest).toMatchObject({ voices: 1 });
  expect(c.file('хвост.jpeg')!.codec).toBe('jpeg-next');
  c.close();
});

it('a new tree can start as .rodo, and saving over a changed file is refused', async () => {
  const dir = await makeTempDir();
  const file = join(dir, 'Новое.rodo');
  const d = await OpenDocument.create('assets/empty.atdb', file);
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person' }] }, 'owner', HUMAN);
  const saved = readFileSync(file);
  writeFileSync(file, Buffer.concat([saved, Buffer.from('x')]));
  await expect(d.save()).rejects.toThrow(/changed on disk/);
  writeFileSync(file, saved);
  await d.save();
  expect(d.model().persons.size).toBe(1);
  await d.close(false);
});

it('data can be added from a .rodo into an .atdb and the other way round', async () => {
  const { dir, file, ids } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  for (const [name, from] of [['a.atdb', rodo], ['b.rodo', file]] as const) {
    const d = await OpenDocument.create('assets/empty.atdb', join(dir, name));
    const r = await d.addFrom(from, HUMAN);
    expect(r.missingFiles).toEqual([]);
    expect(d.model().meta(ids.kuzma!)?.recTable).toBe(T.Person);
    await d.save();
    expect((await d.scans.sha256('хвост.jpeg'))).toBe(await (await OpenDocumentStore(from)).sha256('хвост.jpeg'));
    await d.close(false);
  }
});
async function OpenDocumentStore(f: string) { const { storeFor } = await import('../../../src/core/rodo/store.ts'); return storeFor(f); }

it('the tables of .rodo stay out of an .atdb', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo'), back = join(dir, 'Назад.atdb');
  await convertTree(file, rodo);
  await convertTree(rodo, back);
  const db = new DatabaseSync(back, { readOnly: true });
  expect(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'rodoslov%'").get()).toEqual({ n: 0 });
  db.close();
  copyFileSync(back, `${back}.x`); rmSync(`${back}.x`);
});

/** Rewrites a .rodo with another manifest. */
async function remade(from: string, to: string, change: (files: { path: string; sha256: string }[]) => void): Promise<string> {
  const c = await Container.open(from);
  const zip = new yazl.ZipFile();
  for (const n of c.names()) { let b = (await c.entry(n))!; if (n === 'manifest.json') { const m = JSON.parse(b.toString()) as { files: { path: string; sha256: string }[] }; change(m.files); b = Buffer.from(JSON.stringify(m)); } zip.addBuffer(b, n); }
  zip.end();
  c.close();
  await pipeline(zip.outputStream as NodeJS.ReadableStream, createWriteStream(to));
  return to;
}
it('a file from a stranger cannot name places outside its own folder', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  for (const [i, path] of ['../../x.txt', '/etc/x.txt', '..\\x.txt', 'a/../../x.txt', ''].entries()) await expect(Container.open(await remade(rodo, join(dir, `p${i}.rodo`), (f) => { f[0]!.path = path; })), path).rejects.toThrow(/leads outside/);
  await expect(Container.open(await remade(rodo, join(dir, 'h.rodo'), (f) => { f[0]!.sha256 = `../../victim/${'a'.repeat(51)}`; }))).rejects.toThrow(/damaged/);
});

it('one unreadable scan does not keep the tree from being saved or exported', async () => {
  const { dir, file } = await tree();
  put(filesDirFor(file), 'опись.txt', Buffer.from('ревизская сказка '.repeat(200)));
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  const c = await Container.open(rodo);
  const raw: Buffer[] = [];
  for await (const x of await c.raw(c.file('опись.txt')!.entry)) raw.push(x as Buffer);
  const all = c.manifest.files.length;
  c.close();
  const bytes = readFileSync(rodo);
  bytes.fill(0xff, bytes.indexOf(Buffer.concat(raw)), bytes.indexOf(Buffer.concat(raw)) + 12);
  writeFileSync(rodo, bytes);
  const d = await OpenDocument.open(rodo);
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person' }] });
  const people = d.model().persons.size;
  await d.save();
  // and again: what was found damaged stays, and is not taken for good
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person' }] });
  await d.save();
  expect(d.model().persons.size).toBe(people + 1);
  // the good copy, brought again, is really taken in
  const again = await d.scans.add(put(dir, 'снова/опись.txt', Buffer.from('ревизская сказка '.repeat(200))), '', ['опись.txt']);
  expect(again).toBe('опись (2).txt');
  await d.close(true);
  const back = join(dir, 'Обратно.atdb');
  expect((await convertTree(rodo, back)).missing).toEqual(['опись.txt']);
  expect((await readdir(filesDirFor(back), { recursive: true, withFileTypes: true })).filter((x) => x.isFile())).toHaveLength(all - 1);
});

it('odd paths come through, a folder is no scan, and a replaced .rodo is set aside', async () => {
  const { dir, file } = await tree();
  put(filesDirFor(file), 'папка/лист.txt', Buffer.from('раз'));
  put(filesDirFor(file), 'лист.txt', Buffer.from('два'));
  // the program itself would not write such paths, other programs may
  const db = new DatabaseSync(file);
  for (const p of ['./папка//лист.txt', 'папка/../лист.txt', 'папка']) db.prepare('INSERT INTO Documents (path) VALUES (?)').run(p);
  db.close();
  const rodo = join(dir, 'Древо.rodo');
  expect((await convertTree(file, rodo)).missing).toEqual(['папка']);
  const back = join(dir, 'Обратно.atdb');
  await convertTree(rodo, back);
  expect(['папка/лист.txt', 'лист.txt'].map((p) => readFileSync(join(filesDirFor(back), p), 'utf8'))).toEqual(['раз', 'два']);
  const was = readFileSync(rodo);
  await convertTree(file, rodo, { replace: true });
  const aside = (await readdir(dir)).filter((n) => n.startsWith('Древо.rodo.old-'));
  expect(aside).toHaveLength(1);
  expect(readFileSync(join(dir, aside[0]!)).equals(was)).toBe(true);
});

it('a file made to unpack into gigabytes is refused before it is unpacked', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  const bytes = readFileSync(rodo);
  // the central directory's record of the tree: declared size at 24, name at 46
  const at = bytes.lastIndexOf('tree.sqlite') - 46;
  expect(bytes.readUInt32LE(at)).toBe(0x02014b50);
  const bomb = Buffer.from(bytes);
  bomb.writeUInt32LE(0x7fffffff, at + 24);
  const overlapping = Buffer.from(bytes);
  overlapping.writeUInt32LE(bytes.length, at + 20);
  for (const [i, b] of [bomb, overlapping].entries()) { const f = join(dir, `b${i}.rodo`); writeFileSync(f, b); await expect(Container.open(f)).rejects.toThrow(/unpack into far more/); }
});

/** Spoils a stored (not deflated) entry of a closed .rodo in place. */
async function spoil(rodo: string, name: string): Promise<void> {
  const c = await Container.open(rodo);
  const raw: Buffer[] = [];
  for await (const x of await c.raw(c.file(name)!.entry)) raw.push(x as Buffer);
  c.close();
  const bytes = readFileSync(rodo), at = bytes.indexOf(Buffer.concat(raw));
  bytes.fill(0xff, at + 40, at + 60);
  writeFileSync(rodo, bytes);
}

it('a good scan brought in place of a damaged one is kept, and mends the old one', async () => {
  const { dir, file, ids } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  await spoil(rodo, 'хвост.jpeg');
  const d = await OpenDocument.open(rodo);
  expect(await d.scans.intact('хвост.jpeg')).toBe(false);
  const path = await d.scans.add(put(dir, 'снова/хвост.jpeg', SCANS['хвост.jpeg']!), '', ['хвост.jpeg']);
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'd', table: 'document', cols: { path } }, { op: 'link', kind: 'document', from: '$d', to: ids.kuzma! }] });
  await d.save();
  expect([await d.scans.intact(path), await d.scans.intact('хвост.jpeg')]).toEqual([true, true]);
  await d.close(false);
  for (const p of [path, 'хвост.jpeg']) expect((await original(rodo, p))!.equals(SCANS['хвост.jpeg']!)).toBe(true);
});

it('a copy given to another program and edited there is not lost', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  const d = await OpenDocument.open(rodo);
  const told: string[] = [];
  d.scans.onChanged = (f) => told.push(f);
  for (const text of ['раз', 'два']) {
    const copy = (await d.scans.onDisk('заметка.txt'))!;
    expect(readFileSync(copy).equals(SCANS['заметка.txt']!)).toBe(true);
    // a program that puts a new file in place of the old one does not ask whether it is read-only
    rmSync(copy, { force: true });
    writeFileSync(copy, text);
  }
  // «save under another name», which a read-only copy makes a program offer
  const [one, two] = await Promise.all([d.scans.onDisk('справка.pdf'), d.scans.onDisk('справка.pdf')]);
  expect(one).toBe(two);
  put(join(one!, '..'), 'справка с пометками.pdf', Buffer.from('три'));
  await d.close(false);
  expect(told.map((f) => readFileSync(f, 'utf8')).sort()).toEqual(['два', 'раз', 'три']);
  expect(told.every((f) => f.startsWith(join(dir, 'Древо — изменённые документы')))).toBe(true);
});

it('one damaged scan does not stop the rest of an addition, and a filtered part says what it lacks', async () => {
  const { dir, file, ids } = await tree();
  const rodo = join(dir, 'Древо.rodo');
  await convertTree(file, rodo);
  await spoil(rodo, 'хвост.jpeg');
  const d = await OpenDocument.create('assets/empty.atdb', join(dir, 'a.atdb'));
  const r = await d.addFrom(rodo, HUMAN);
  expect(r.missingFiles).toEqual(['хвост.jpeg']);
  expect(r.state.dirty).toBe(true);
  expect((await d.scans.list()).sort()).toEqual(Object.keys(SCANS).filter((n) => n !== 'хвост.jpeg').sort());
  await d.close(true);
  const whole = await OpenDocument.open(rodo);
  expect((await whole.saveFiltered(join(dir, 'часть.atdb'), [ids.kuzma!])).missing).toEqual(['хвост.jpeg']);
  await whole.close(false);
});

it('an .atdb replaced by an export is set aside, and a read-only file is not written over', async () => {
  const { dir, file } = await tree();
  const rodo = join(dir, 'Древо.rodo'), was = readFileSync(file);
  await convertTree(file, rodo);
  await convertTree(rodo, file, { replace: true });
  const aside = (await readdir(dir)).filter((n) => n.startsWith(`${basename(file)}.old-`));
  expect(aside).toHaveLength(1);
  expect(readFileSync(join(dir, aside[0]!)).equals(was)).toBe(true);
  const d = await OpenDocument.open(file);
  await d.apply({ summary: 'x', edits: [{ op: 'create', ref: 'p', table: 'person' }] });
  chmodSync(file, 0o444);
  await expect(d.save()).rejects.toThrow(/read-only/);
  chmodSync(file, 0o644);
  await d.save();
  await d.close(false);
});
