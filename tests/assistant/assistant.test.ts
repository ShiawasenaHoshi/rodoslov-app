import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { socketFor } from '../../src/assistant/socket-path.ts';
import { addServer, geminiLauncher, prepareGemini } from '../../src/app/main/assistant-clients.ts';
import { listenForAssistant } from '../../src/app/main/assistant-socket.ts';
import { OpenDocument } from '../../src/app/main/document.ts';
import { callTool } from '../../src/assistant/assistant.ts';
import type { AssistantHost } from '../../src/assistant/assistant.ts';
import { jsonSchema, misfit, TOOLS } from '../../src/assistant/tools.ts';
import { verify } from '../../src/core/workspace/export.ts';
import { F, T } from '../../src/model/fields.ts';
import { makeTempDir, sampleTree } from '../helpers/fixtures.ts';

async function open(opts: { edit?: boolean; busy?: boolean } = {}) {
  const file = join(await makeTempDir(), 'Pushkin.atdb');
  cpSync(sampleTree(), file);
  const d = await OpenDocument.open(file);
  const shown: string[] = [];
  const h: AssistantHost = {
    model: () => d.model(), file: () => ({ name: 'Pushkin.atdb', dirty: d.dirty, undo: d.lastEdit() }), canEdit: () => opts.edit ?? true, busy: () => opts.busy ?? false, confirm: async () => {},
    apply: async (summary, edits) => (await d.apply({ summary, edits })).refs, undo: async () => { await d.undo(); }, save: async () => { await d.save(); }, show: (_t, g) => { shown.push(g); },
  };
  const call = (name: string, args: object = {}) => callTool(h, name, args);
  const id = (name: string): string => { const m = d.model(); const p = [...m.persons.keys()].filter((x) => m.fullName(x).replaceAll(/\s+/g, ' ') === name); expect(p, name).toHaveLength(1); return m.guidOf(T.Person, p[0]!)!; };
  const rec = (guid: string): number => d.model().meta(guid)!.recId;
  return { d, file, call, id, rec, shown };
}
const LEV = 'Пушкин Лев Сергеевич';

describe('reading', () => {
  it('answers about the tree without touching it', async () => {
    const { d, call, id, shown } = await open({ edit: false });
    expect(await call('tree_info')).toMatch(/Людей 53.*\n[^]*только для чтения/);
    const lev = id(LEV);
    expect(await call('search_tree', { query: 'Лев Сергеевич' })).toContain(lev);
    const card = await call('get_record', { id: lev });
    expect(card).toMatch(/Отец: .*Сергей Львович/);
    expect(card).toContain('События:');
    expect(await call('list_people', { surname: 'Пушкина', sex: 'male', limit: 200 })).toContain(lev);
    expect(await call('list_people', { surname: 'Пушкин', sex: 'female', limit: 200 })).not.toContain(lev);
    expect(await call('list_people', { limit: 5 })).toContain('offset 5');
    expect(await call('list_people', { born_from: 1799, born_to: 1799 })).toMatch(/Александр Сергеевич/);
    expect(await call('list_events', { type: 'свадьба', limit: 200 })).toMatch(/^Всего: 15/);
    const father = d.model().guidOf(T.Person, d.model().father(d.model().meta(lev)!.recId)!)!;
    expect(await call('kinship', { from_id: lev, to_id: father })).toContain('отец');
    expect(await call('list_relatives', { id: lev, direction: 'ancestors', generations: 1 })).toContain(father);
    for (const t of ['find_problems', 'anniversaries']) expect(await call(t)).toBeTruthy();
    await call('show_in_app', { id: lev });
    expect(shown).toEqual([lev]);
    expect(d.dirty).toBe(false);
  });
  it('gives every record of every kind', async () => {
    const { d, call } = await open();
    const L = d.model().layer;
    for (const list of [L.persons, L.events, L.places, L.sources, L.documents, L.clans, L.tasks]) for (const x of list) expect(await call('get_record', { id: x.meta.guid })).toContain(x.meta.guid);
  });
  it('refuses to edit when only reading is allowed or a card is half filled', async () => {
    const a = await open({ edit: false });
    for (const t of TOOLS.filter((x) => x.kind !== 'read')) await expect(a.call(t.name, t.name === 'add_event' ? { type: 'Свадьба', participants: [] } : t.name === 'add_source' ? { to_id: 'x', source: 'x' } : t.schema.required?.length ? { id: 'x' } : {}), t.name).rejects.toThrow(/не разрешены/);
    const b = await open({ busy: true });
    await expect(b.call('add_person', { name: 'Тест' })).rejects.toThrow(/недописанным/);
    expect(a.d.dirty || b.d.dirty).toBe(false);
  });
});

describe('writing', () => {
  it('adds a child with names after the father, then undoes only its own edit', async () => {
    const { d, call, id, rec, file } = await open();
    const lev = id(LEV);
    const spouses = d.model().spouses(rec(lev)).length;
    const said = await call('add_person', { relative_id: lev, relation: 'daughter', name: 'Проба', birth_date: '1 марта 1845', old_style: true, birth_place: 'Новая губерния, Село' });
    expect(said).toMatch(/Пушкина Проба Львовна/);
    const m = d.model();
    const p = [...m.persons.keys()].find((x) => m.givenName(x) === 'Проба')!;
    expect(m.father(p)).toBe(rec(lev));
    expect(m.mother(p) !== null).toBe(spouses === 1);
    expect(m.eventDate(m.birthEvent(p)!)).toMatchObject({ calendar: 1, first: { d: 1, m: 3, y: 1845 } });
    expect(m.placeName(m.eventPlace(m.birthEvent(p)!)!)).toBe('Новая губерния, Село');
    const guid = m.guidOf(T.Person, p)!;
    await call('update_person', { id: guid, birth_place: 'Село', death_reason: 'холера', add_to_comment: 'раз', fields: { вероисповедание: 'православная' } });
    await call('update_person', { id: guid, add_to_comment: 'два' });
    const n = d.model();
    expect(n.layer.places.length).toBe(m.layer.places.length);
    expect(n.str(T.Person, p, F.PersonComment)).toBe('раз\nдва');
    expect(n.isAlive(p)).toBe(false);
    expect(n.str(T.Person, p, 155)).toBe('православная');
    await call('update_person', { id: guid, dead: false, birth_date: null, father_id: null });
    expect([d.model().isAlive(p), d.model().eventDate(d.model().birthEvent(p)!), d.model().father(p)]).toEqual([true, null, null]);
    expect(await call('save_file')).toContain('сохранён');
    expect(existsSync(`${file}.bak`)).toBe(true);
    verify(file, 0);
    for (let i = 0; i < 4; i++) await call('undo_last');
    expect(d.model().persons.size).toBe(53);
    await d.apply({ summary: 'Правка пользователя', edits: [{ op: 'set', target: lev, field: F.Occupation, value: { kind: 'str', text: 'x' } }] });
    await expect(call('undo_last')).rejects.toThrow(/не помощником/);
  });
  it('adds a spouse with a wedding, an event with roles and a source', async () => {
    const { d, call, id, rec } = await open();
    await call('add_person', { relative_id: id(LEV), relation: 'wife', unofficial: true, name: 'Проба' });
    expect(d.model().pairsOf(rec(id(LEV))).some((p) => p.status === 7)).toBe(true);
    const olga = d.model().guidOf(T.Person, [...d.model().persons.values()].find((x) => x.sex === 2)!.id)!;
    await call('add_person', { surname: 'Пробный', name: 'Иван', relative_id: olga, relation: 'husband', wedding_date: 'около 1830' });
    const m = d.model();
    const ivan = [...m.persons.keys()].find((x) => m.surname(x) === 'Пробный')!;
    expect(m.spouses(ivan).map((s) => s.person)).toEqual([rec(olga)]);
    const g = m.guidOf(T.Person, ivan)!;
    const said = await call('add_event', { type: 'Служба в армии', participants: [{ person_id: g }], date: 'с 1812 по 1814', fields: { 'Воинское звание': 'рядовой' } });
    const ev = /Событие: .*\[([0-9a-f]{32})\]/.exec(said)![1]!;
    expect(said).toContain('Воинское звание: рядовой');
    await call('update_event', { id: ev, add_participants: [{ person_id: olga, role: 'Свидетельница' }] });
    expect(d.model().participants(rec(ev)).map((p) => p.roleId)).toContain(27);
    await call('update_event', { id: ev, remove_participants: [olga] });
    await expect(call('update_event', { id: ev, remove_participants: [g] })).rejects.toThrow(/не останется участников/);
    expect(await call('add_source', { to_id: ev, source: 'Пробная книга', position: 'л. 5' })).toMatch(/Источники:\n- Пробная книга \[.*л\. 5/);
    const sources = d.model().layer.sources.length;
    await call('add_source', { to_id: g, source: 'пробная книга' });
    expect(d.model().layer.sources.length).toBe(sources);
    expect(await call('delete_record', { id: g })).toContain('Удалено: человек');
    await call('undo_last');
    expect(d.model().meta(g)).toBeDefined();
    await expect(call('add_event', { type: 'Свадьба', participants: [{ person_id: id(LEV), role: 'Жена' }] })).rejects.toThrow(/не подходит/);
  });
  it('refuses what it cannot be sure of and changes nothing', async () => {
    const { d, call, id } = await open();
    const lev = id(LEV);
    for (const [name, args, why] of [
      ['add_person', { name: 'А', birth_date: 'когда-то' }, /Не понял дату/], ['add_person', { name: 'А', relation: 'son' }, /вместе/], ['add_person', { name: 'А', relative_id: lev, relation: 'father' }, /Отец уже есть/],
      ['add_person', { name: 'А', relative_id: lev, relation: 'son', sex: 'female' }, /Пол/], ['add_person', {}, /имя или фамилия/], ['add_person', { nme: 'А' }, /unknown argument nme/],
      ['update_person', { id: lev }, /что менять/], ['update_person', { id: 'f'.repeat(32), name: 'А' }, /нет/], ['update_person', { id: lev, fields: { Чепуха: '1' } }, /Поля «Чепуха»/], ['update_person', { id: lev, father_id: lev }, /./],
      ['add_event', { type: 'Рождение', participants: [{ person_id: lev }] }, /add_person/], ['add_event', { type: 'Пир', participants: [{ person_id: lev }] }, /Типа события/], ['delete_record', { id: d.model().layer.places[0]!.meta.guid }, /только в самом/], ['drop_all', {}, /Нет такого/],
    ] as const) await expect(call(name, args), `${name} ${JSON.stringify(args)}`).rejects.toThrow(why);
    expect(d.dirty).toBe(false);
  });
});

it('schemas are valid and arguments are checked', () => {
  for (const t of TOOLS) { const j = jsonSchema(t.schema) as { required: string[]; properties: object }; for (const r of j.required) expect(Object.keys(j.properties)).toContain(r); }
  const s = TOOLS.find((t) => t.name === 'add_event')!.schema;
  expect(misfit(s, { type: 'x', participants: [{}] })).toContain('person_id');
  expect(misfit(s, { type: 'x', participants: 'y' })).toContain('array');
  expect(misfit(s, { type: 'x', participants: [], constructor: 1 })).toContain('unknown');
});

it('adds itself to the settings of Claude and keeps the rest', async () => {
  const f = join(await makeTempDir(), 'c.json');
  const e = { command: '/x', args: ['y'], env: {} };
  addServer(f, e, 'Claude');
  writeFileSync(f, JSON.stringify({ preferences: { a: 1 }, mcpServers: { other: { command: 'z' } } }));
  addServer(f, e, 'Claude');
  expect(JSON.parse(readFileSync(f, 'utf8'))).toEqual({ preferences: { a: 1 }, mcpServers: { other: { command: 'z' }, rodoslov: e } });
  addServer(f, e, 'Claude');
  expect(JSON.parse(readFileSync(`${f}.before-rodoslov`, 'utf8')).mcpServers).toEqual({ other: { command: 'z' } });
  writeFileSync(f, '{broken');
  expect(() => addServer(f, e, 'Claude')).toThrow(/не трогаю/);
  expect(readFileSync(f, 'utf8')).toBe('{broken');
});

it.runIf(process.platform === 'darwin')('gives Gemini its own copy of the app, renewed after an update', async () => {
  const root = await makeTempDir();
  const home = join(root, "ho'me");
  const bundle = join(root, 'Родослов.app');
  mkdirSync(join(bundle, 'Contents'), { recursive: true });
  const exe = join(bundle, 'Contents/run');
  const make = (text: string): void => writeFileSync(exe, `#!/bin/sh\necho "${text} $1 $ELECTRON_RUN_AS_NODE $RODOSLOV_SOCKET"\n`, { mode: 0o755 });
  const app = { bundle, exe, server: join(bundle, 'Contents/s.cjs'), socket: '/a b/s.sock' };
  const run = (): string => execFileSync(geminiLauncher(home), { encoding: 'utf8' }).trim();
  const copied = join(home, '.local/share/rodoslov/runtime/Contents/s.cjs');
  make('one');
  await prepareGemini(home, { ...app, version: '1' });
  expect(run()).toBe(`one ${copied} 1 /a b/s.sock`);
  make('two');
  await prepareGemini(home, { ...app, version: '1' });
  expect(run()).toContain('one');
  await prepareGemini(home, { ...app, version: '2' });
  expect(run()).toContain('two');
});

it('the socket is private and survives rubbish', async () => {
  const path = socketFor(await makeTempDir());
  const pipe = process.platform === 'win32';
  if (!pipe) writeFileSync(path, '');
  const server = listenForAssistant(path, async (tool) => ({ ok: true, text: tool }));
  await new Promise((r) => server.once('listening', r));
  if (!pipe) expect(statSync(path).mode & 0o777).toBe(0o600);
  const say = (text: string) => new Promise<string>((ok) => { const s = connect(path); let got = ''; s.on('data', (d) => { got += String(d); }); s.on('close', () => ok(got)); s.write(text); });
  expect(await say('rubbish\n')).toContain('Непонятный');
  expect(JSON.parse(await say('{"tool":"a"}\n'))).toEqual({ ok: true, text: 'a' });
  server.close();
});
