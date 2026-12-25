import { spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, expect, it } from 'vitest';
import { listenForAssistant } from '../../src/app/main/assistant-socket.ts';
import type { Answer } from '../../src/app/main/assistant-socket.ts';
import { leaveMark, socketFor, updating, updatingMark } from '../../src/assistant/socket-path.ts';
import { TOOLS } from '../../src/assistant/tools.ts';
import { INJECTION, inventedTree } from '../helpers/invented.ts';
import { makeTempDir } from '../helpers/fixtures.ts';

const clean: (() => void)[] = [];
afterEach(() => { for (const f of clean.splice(0)) f(); });

/** The real stdio server talking to `handle` through a real socket. */
async function wire(handle: (tool: string, args: unknown, gone: AbortSignal) => Promise<Answer>, late = 0) {
  const path = socketFor(await makeTempDir());
  if (late) writeFileSync(updatingMark(path), '');
  let socket: ReturnType<typeof listenForAssistant> | undefined;
  const listen = () => (socket = listenForAssistant(path, handle));
  if (late) setTimeout(listen, late); else await new Promise((r) => listen().once('listening', r));
  const p = spawn(process.execPath, ['src/mcp/server.ts'], { env: { ...process.env, RODOSLOV_SOCKET: path }, stdio: ['pipe', 'pipe', 'inherit'] });
  clean.push(() => { p.kill(); socket?.close(); });
  const got: any[] = [];
  const waiting = new Map<unknown, (m: any) => void>();
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); got.push(m); waiting.get(m.id)?.(m); });
  const raw = (s: string): void => { p.stdin.write(`${s}\n`); };
  let n = 0;
  const rpc = (method: string, params?: object, id: string | number = ++n) => new Promise<any>((ok) => { waiting.set(id, ok); raw(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })); });
  return { got, raw, rpc, tool: async (name: string, args?: object) => { const r = (await rpc('tools/call', { name, ...(args ? { arguments: args } : {}) })).result; return { text: r.content[0].text as string, error: r.isError as boolean }; } };
}
async function tree() {
  const t = await inventedTree(await makeTempDir());
  const w = await wire(async (tool, args) => { try { return { ok: true, text: await t.call(tool, args as object) }; } catch (e) { return { ok: false, text: (e as Error).message }; } });
  return { ...t, ...w };
}

describe('protocol', () => {
  it.skipIf(process.platform === 'win32')('waits for the app while it is being replaced by a new version', async () => {
    const w = await wire(async () => ({ ok: true, text: 'the new version' }), 1500);
    expect(await w.tool('tree_info')).toEqual({ text: 'the new version', error: false });
  });
  it.skipIf(process.platform === 'win32')('knows when the app nobody restarts has been replaced', async () => {
    const dir = await makeTempDir();
    const [socket, exe] = [join(dir, 'a.sock'), join(dir, 'app')];
    expect(updating(socket)).toBe(false);
    writeFileSync(exe, 'old');
    leaveMark(socket, false, exe);
    expect(updating(socket)).toBe(true);
    renameSync(exe, `${exe}.old`);
    expect(updating(socket)).toBe(true);
    writeFileSync(exe, 'new');
    expect(updating(socket)).toBe(false);
  });
  it('greets old, new and unknown versions, lists every tool, survives rubbish', async () => {
    const w = await wire(async () => ({ ok: true, text: 'ok' }));
    for (const [asked, given] of [['2024-11-05', '2024-11-05'], ['2025-11-25', '2025-11-25'], ['1999-01-01', '2025-11-25']]) expect((await w.rpc('initialize', { protocolVersion: asked })).result.protocolVersion).toBe(given);
    w.raw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
    w.raw('not json');
    w.raw('');
    w.raw('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":999}}');
    expect((await w.rpc('ping', undefined, 'a string id')).result).toEqual({});
    expect((await w.rpc('resources/list')).error.code).toBe(-32601);
    const { tools } = (await w.rpc('tools/list')).result;
    expect(tools.map((t: any) => t.name)).toEqual(TOOLS.map((t) => t.name));
    for (const t of tools) expect(t.annotations.readOnlyHint, t.name).toBe(TOOLS.find((x) => x.name === t.name)!.kind === 'read');
    expect(w.got.filter((m) => m.error?.code === -32700).length).toBeGreaterThan(0);
    // the notifications got no reply
    expect(w.got.filter((m) => m.id === undefined)).toEqual([]);
  });
  it('answers null, arrays and other non-messages instead of dying', async () => {
    const w = await wire(async () => ({ ok: true, text: 'ok' }));
    for (const s of ['null', '1', '"x"', '[]', '{}', '{"id":5}']) w.raw(s);
    expect((await w.rpc('ping')).result).toEqual({});
    // a crash comes a moment later than the answers
    await new Promise((r) => setTimeout(r, 200));
    expect((await Promise.race([w.rpc('ping'), new Promise<any>((r) => setTimeout(() => r({ result: 'dead' }), 2000))])).result).toEqual({});
  });
  it('keeps many calls at once apart', async () => {
    const w = await wire(async (_t, a) => { const { query } = a as { query: string }; await new Promise((r) => setTimeout(r, Math.random() * 40)); return { ok: true, text: query }; });
    const all = await Promise.all(Array.from({ length: 40 }, (_, i) => w.tool('search_tree', { query: `№${i} ё "«»\n` })));
    expect(all.map((x) => x.text)).toEqual(Array.from({ length: 40 }, (_, i) => `№${i} ё "«»\n`));
  });
  it('a cancelled call hangs up, so that the question leaves the screen', async () => {
    let [asked, gone] = [false, false];
    const w = await wire((_t, _a, signal) => new Promise((ok) => { asked = true; signal.addEventListener('abort', () => { gone = true; ok({ ok: false, text: '' }); }); }));
    void w.rpc('tools/call', { name: 'save_file' }, 'slow');
    // a busy machine takes its time to start the server
    await expect.poll(() => asked, { timeout: 10_000 }).toBe(true);
    expect(gone).toBe(false);
    w.raw('{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":"slow"}}');
    await expect.poll(() => gone).toBe(true);
    expect((await w.rpc('ping')).result).toEqual({});
    expect(w.got.some((m) => m.id === 'slow')).toBe(false);
  });
});

describe('every change is asked about', () => {
  const changes = (ids: Record<string, string>): [string, object, RegExp][] => [
    ['add_person', { surname: 'Пробный', name: 'Макар', birth_date: '1 марта 1845', birth_place: 'Новая губерния, Село' }, /Новый человек: Пробный Макар[^]*Новая губерния, Село/],
    ['update_person', { id: ids.ivan2, occupation: 'пекарь' }, /Иван Кузьмич[^]*«мельник» → «пекарь»/],
    ['update_person', { id: ids.petr, birth_date: '1911' }, /^Рождение, 12\.03\.1910: Лукошкин Пётр Иванович\n  • Дата: 12\.03\.1910 → 1911$/],
    ['update_person', { id: ids.petr, father_id: ids.ivan1 }, /Отец: .*1884.* → .*1876/],
    ['update_person', { id: ids.fekla, comment: null }, /«ВАЖНО[^»]*» → пусто/],
    ['add_event', { type: 'Свадьба', participants: [{ person_id: ids.petr }], date: '1935' }, /Новое событие: Свадьба[^]*Муж: Лукошкин Пётр[^]*1935/],
    ['add_source', { to_id: ids.petr, source: 'Новая книга', position: 'л. 1', quote: 'Пётр' }, /Источник: Новая книга[^]*«л\. 1»[^]*«Пётр»/],
    ['delete_record', { id: ids.ivan2 }, /Удалить эту запись[^]*Вместе с ней: Рождение, 1884[^]*Вместе с ней: Служба в армии/],
  ];
  it('a no leaves the file as it was', async () => {
    const t = await tree();
    const before = readFileSync(t.file);
    t.state.say = 'no';
    const list = changes(t.ids);
    for (const [name, args, shown] of list) {
      const n = t.asked.length;
      expect(await t.tool(name, args), name).toMatchObject({ error: true, text: expect.stringContaining('«Нет»') });
      expect(t.asked.length, name).toBe(n + 1);
      expect(t.asked.at(-1)!.detail).toMatch(shown);
    }
    expect(t.d.dirty).toBe(false);
    expect(t.people()).toBe(8);
    expect(readFileSync(t.file).equals(before)).toBe(true);
  });
  it('a yes makes exactly what was shown, one question a change; undo and save are asked about too', async () => {
    const t = await tree();
    for (const [name, args] of changes(t.ids)) {
      const n = t.asked.length;
      expect(await t.tool(name, args), name).toMatchObject({ error: false });
      expect(t.asked.length, name).toBe(n + 1);
    }
    t.state.say = 'no';
    const people = t.people();
    expect((await t.tool('undo_last')).error).toBe(true);
    expect((await t.tool('save_file')).error).toBe(true);
    expect([t.people(), t.d.dirty]).toEqual([people, true]);
    t.state.say = 'yes';
    expect((await t.tool('undo_last')).error).toBe(false);
    expect(t.people()).toBe(people + 1);
    expect((await t.tool('save_file')).error).toBe(false);
    expect(t.d.dirty).toBe(false);
  });
  it('the events named in the question are the ones that go', async () => {
    const t = await tree();
    for (const who of ['kuzma', 'fekla', 'wife1', 'ivan2']) {
      const was = t.d.model().events.size;
      await t.tool('delete_record', { id: t.ids[who] });
      expect(was - t.d.model().events.size, who).toBe(t.asked.at(-1)!.detail.match(/Вместе с ней/g)?.length ?? 0);
      await t.tool('undo_last');
    }
  });
  it('reading and mistakes ask nothing', async () => {
    const t = await tree();
    for (const [name, args] of [['tree_info', {}], ['get_record', { id: t.ids.fekla }], ['find_problems', {}], ['anniversaries', { days: 366 }]] as const) expect(await t.tool(name, args)).toMatchObject({ error: false });
    for (const [name, args] of [
      ['add_person', { name: 'А', birth_date: '31.02.1900' }], ['add_person', { relative_id: t.ids.kuzma, relation: 'son', name: 'А' }], ['update_person', { id: 'x' }],
      ['update_person', { id: t.ids.kuzma, father_id: t.ids.petr }], ['delete_record', {}], ['nope', {}], ['undo_last', { a: 1 }],
    ] as const) expect(await t.tool(name, args), `${name} ${JSON.stringify(args)}`).toMatchObject({ error: true });
    t.state.edit = false;
    expect((await t.tool('delete_record', { id: t.ids.petr })).text).toContain('не разрешены');
    expect(t.asked).toEqual([]);
    expect(t.d.dirty).toBe(false);
    // a father cannot become a woman: known only to the core, so after the question
    t.state.edit = true;
    expect((await t.tool('update_person', { id: t.ids.petr, sex: 'female' })).error).toBe(true);
    expect(t.d.dirty).toBe(false);
  });
  it('a text cannot draw its own lines in the question', async () => {
    const t = await tree();
    await t.tool('update_person', { id: t.ids.petr, comment: `раз\n  • Пол: женский\r\nдва ${'я'.repeat(500)}` });
    const { detail } = t.asked.at(-1)!;
    expect(detail.split('\n')).toHaveLength(2);
    expect(detail).toContain('всего знаков');
    expect((await t.tool('get_record', { id: t.ids.fekla })).text).toContain(INJECTION);
  });
});
