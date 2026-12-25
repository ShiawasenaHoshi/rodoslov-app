import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yazl from 'yazl';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { isNewer, macFits, notesOf, readRelease, targetFor } from '../../src/app/main/release.ts';
import { minimumMac } from '../../src/app/main/mac-zip.ts';
import { Failure, Forged, Updates } from '../../src/app/main/updates.ts';
import type { Memo, UpdateHost } from '../../src/app/main/updates.ts';
import type { UpdateState } from '../../src/app/bridge.ts';
import { removeDir } from '../helpers/kill.ts';
import { BODY, NAMES, release, updateServer } from '../helpers/update-server.ts';
import type { UpdateServer } from '../helpers/update-server.ts';

const HOUR = 3_600_000;
const FILE = Buffer.alloc(300_000, 'invented');
const mac = targetFor('darwin', { writable: true, appImage: false });
let server: UpdateServer;
let dir: string;
let now: number;
let memo: Memo;
let consent: boolean;
let states: UpdateState[];
let opened: string[];
let prepared: string[];
let stays: boolean;
let broken: Error | null;
beforeEach(async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  server = await updateServer();
  dir = mkdtempSync(join(tmpdir(), 'rodoslov-update-'));
  [now, memo, consent, states, opened, prepared, stays, broken] = [1_800_000_000_000, {}, true, [], [], [], false, null];
});
afterEach(() => { server.close(); removeDir(dir); vi.restoreAllMocks(); });
const make = (more: Partial<UpdateHost> = {}): Updates => new Updates({
  version: '0.3.0', target: mac, dir: join(dir, 'update'), server: server.url, fetch: (u, i) => fetch(u, i), consent: () => consent, memo: () => memo, remember: (m) => { memo = m; },
  tell: (s) => { states.push(s); }, openExternal: async (u) => { opened.push(u); }, prepare: async (f) => { if (broken) throw broken; prepared.push(f); }, restart: async () => !stays, now: () => now, ...more,
});

test('versions compare as numbers', () => {
  expect(isNewer('0.10.0', '0.9.9')).toBe(true);
  expect(isNewer('0.3.0', '0.3.0')).toBe(false);
  expect(isNewer('0.2.9', '0.3.0')).toBe(false);
  expect(isNewer('1.0.0-beta', '0.3.0')).toBe(false);
});

test('each system waits for its own file', () => {
  const files = [mac, targetFor('darwin', { writable: false, appImage: false }), targetFor('win32', { writable: true, appImage: false }), targetFor('linux', { writable: true, appImage: false }), targetFor('linux', { writable: true, appImage: true })];
  expect(files.map((t) => t.file('1.2.3'))).toEqual(NAMES('1.2.3'));
  expect(files.map((t) => t.way)).toEqual(['install', 'browser', 'browser', 'browser', 'browser']);
  for (const t of files) {
    expect(readRelease(release('0.4.0', FILE), '0.3.0', t)).toMatchObject({ version: '0.4.0', file: t.file('0.4.0') });
    const r = release('0.4.0', FILE);
    r.assets = (r.assets as { name: string }[]).filter((a) => a.name !== t.file('0.4.0'));
    expect(readRelease(r, '0.3.0', t)).toBe('incomplete');
  }
  expect(readRelease(release('0.4.0', FILE, {}, { state: 'starter' }), '0.3.0', mac)).toBe('incomplete');
  expect(readRelease(release('0.4.0', FILE, {}, { digest: null }), '0.3.0', mac)).toBe('incomplete');
  expect(readRelease(release('0.4.0', FILE, { draft: true }), '0.3.0', mac)).toBe('none');
  expect(readRelease(release('0.4.0', FILE, { prerelease: true }), '0.3.0', mac)).toBe('none');
});

test('notes become plain lines without markup and installation instructions', () => {
  expect(notesOf(BODY)).toEqual([
    { kind: 'text', text: 'Древо печатается на одном листе.' }, { kind: 'head', text: 'Что нового' },
    { kind: 'item', text: 'Печать крупнее, подробнее.' }, { kind: 'item', text: `<img src=x onerror="document.title='broken'">` },
  ]);
  expect(notesOf('x\n'.repeat(5000)).length).toBe(60);
  expect(notesOf('- Mac и Windows открывают файл быстрее')).toHaveLength(1);
});

test('nothing is asked without consent; with it once a day', async () => {
  server.offer(release('0.3.0', FILE));
  const u = make();
  consent = false;
  await u.tick();
  expect(server.asked()).toBe(0);
  consent = true;
  await u.tick();
  await u.tick();
  now += 23 * HOUR;
  await u.tick();
  expect(server.asked()).toBe(1);
  now += HOUR;
  await u.tick();
  expect(server.asked()).toBe(2);
  // the clock was a year ahead
  now -= 365 * 24 * HOUR;
  await u.tick();
  expect(server.asked()).toBe(3);
  expect(states.some((s) => s.shown)).toBe(false);
  expect(await u.act('check')).toBe('У вас последняя версия, 0.3.0.');
});

test('a lower version is no news', async () => {
  server.offer(release('0.2.9', FILE));
  expect(await make().act('check')).toContain('последняя');
});

test('put off for three days, skipped for good; a manual check shows it anyway', async () => {
  server.offer(release('0.4.0', FILE));
  const u = make();
  await u.tick();
  expect(u.current()).toMatchObject({ phase: 'available', shown: true, version: '0.4.0' });
  await u.act('later');
  now += 48 * HOUR;
  await u.tick();
  expect(u.current().shown).toBe(false);
  now += 25 * HOUR;
  await u.tick();
  expect(u.current().shown).toBe(true);
  await u.act('skip');
  now += 30 * 24 * HOUR;
  const again = make();
  await again.tick();
  expect(again.current().shown).toBe(false);
  await again.act('check');
  expect(again.current().shown).toBe(true);
  await again.act('later');
  server.offer(release('0.4.1', FILE));
  now += 25 * HOUR;
  await again.tick();
  expect(again.current()).toMatchObject({ shown: true, version: '0.4.1' });
});

test('failures are silent by themselves and explained when asked', async () => {
  const u = make({ answerWithin: 300 });
  const cases: [() => void, RegExp, number][] = [
    [() => { server.latest = (_q, r) => { r.writeHead(403, { 'x-ratelimit-remaining': '0' }).end('{}'); }; }, /подождать/, 24],
    [() => { server.latest = (_q, r) => { r.writeHead(429).end(); }; }, /подождать/, 24],
    [() => { server.latest = (_q, r) => { r.writeHead(502).end(); }; }, /не может ответить/, 1],
    [() => { server.offer('<html>login</html>'); }, /непонятное/, 1],
    [() => { server.offer({ tag_name: 'v9' }); }, /непонятное/, 1],
    [() => { server.offer(release('0.4.0', FILE, { tag_name: 'nightly' })); }, /непонятное/, 1],
    [() => { server.offer(' '.repeat(1_100_000)); }, /непонятное/, 1],
    [() => { server.latest = () => {}; }, /интернет/, 1],
    // cut off in the middle, and gone silent there
    [() => { server.latest = (_q, r) => { r.writeHead(200, { 'Content-Length': 5000 }).write('{', () => r.destroy()); }; }, /интернет/, 1],
    [() => { server.latest = (_q, r) => { r.writeHead(200, { 'Content-Length': 5000 }).write('{'); }; }, /интернет/, 1],
  ];
  for (const [set, text, hours] of cases) {
    set();
    memo = {};
    await u.tick();
    expect(memo.next).toBe(now + hours * HOUR);
    await expect(u.act('check')).rejects.toThrow(text);
  }
  server.close();
  await expect(u.act('check')).rejects.toThrow(/интернет/);
  expect(states.some((s) => s.shown || s.error)).toBe(false);
});

test('a release without our file is not offered', async () => {
  server.offer(release('0.4.0', FILE, { assets: [] }));
  const u = make();
  await u.tick();
  expect(u.current().shown).toBe(false);
  expect(await u.act('check')).toContain('ещё не готов');
});

test('downloaded, checked, handed over only after a press, restarted', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.tick();
  await u.act('update');
  expect(u.current().phase).toBe('ready');
  expect(states.some((s) => s.phase === 'downloading' && s.done > 0)).toBe(true);
  expect(prepared).toEqual([]);
  await u.act('install');
  expect(readFileSync(prepared[0]!).equals(FILE)).toBe(true);
  expect(u.current().phase).toBe('installing');
  expect(server.seen.at(-1)!.url).toContain('/releases/download/v0.4.0/Rodoslov-0.4.0-arm64-mac.zip');
});

test('unsaved work: the user stays, the version waits for the app to close and is handed over once', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  stays = true;
  await u.act('install');
  expect(u.current().phase).toBe('onquit');
  stays = false;
  await u.act('install');
  expect(prepared).toHaveLength(1);
});

test('a file that does not match is deleted and never handed over', async () => {
  const other = Buffer.from(FILE);
  other[5] = 1;
  for (const bytes of [other, FILE.subarray(0, 1000), Buffer.concat([FILE, FILE])]) {
    server.offer(release('0.4.0', FILE), bytes);
    const u = make();
    await u.act('check');
    await u.act('update');
    expect(u.current()).toMatchObject({ phase: 'available', shown: true });
    expect(u.current().error).toMatch(/удалил/);
    expect(readdirSync(join(dir, 'update'))).toEqual([]);
    await u.act('install');
  }
  expect(prepared).toEqual([]);
});

test('changed on the disk after the download, or refused by the system: nothing is installed', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  writeFileSync(join(dir, 'update/Rodoslov-0.4.0-arm64-mac.zip'), Buffer.alloc(FILE.length));
  await u.act('install');
  expect(u.current().error).toMatch(/не прошла проверку/);
  expect(prepared).toEqual([]);
  broken = new Forged('signature');
  await u.act('update');
  await u.act('install');
  expect(u.current()).toMatchObject({ phase: 'available', error: expect.stringMatching(/не прошла проверку/) as string });
});

test('cancelled and stalled downloads leave nothing behind', async () => {
  server.offer(release('0.4.0', FILE));
  server.file = (_q, r) => { r.writeHead(200, { 'Content-Length': FILE.length }); r.write(FILE.subarray(0, 1000)); };
  const u = make({ stalled: 300 });
  await u.act('check');
  const going = u.act('update');
  await expect.poll(() => server.seen.length).toBe(2);
  await u.act('cancel');
  await going;
  expect(u.current()).toMatchObject({ phase: 'available', error: null });
  await u.act('update');
  expect(u.current().error).toMatch(/остановилась/);
  expect(readdirSync(join(dir, 'update'))).toEqual([]);
});

test('put off when ready: not downloaded twice, and cleaned once installed', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  await u.act('later');
  expect(u.current().shown).toBe(false);
  const next = make();
  next.tidy();
  await next.act('check');
  const n = server.seen.length;
  await next.act('update');
  expect(next.current().phase).toBe('ready');
  expect(server.seen.length).toBe(n);
  make({ version: '0.4.0' }).tidy();
  expect(existsSync(join(dir, 'update'))).toBe(false);
  mkdirSync(join(dir, 'update'));
  writeFileSync(join(dir, 'update/Rodoslov-0.5.0-arm64-mac.zip.part'), 'x');
  make().tidy();
  expect(existsSync(join(dir, 'update'))).toBe(false);
});

test('the real addresses: an answer of Electron has no address of its own', async () => {
  const asked: string[] = [];
  const u = make({ server: null, fetch: async (url) => { asked.push(url); return new Response(url.endsWith('/latest') ? JSON.stringify(release('0.4.0', FILE)) : FILE); } });
  await u.act('check');
  await u.act('update');
  expect(u.current()).toMatchObject({ phase: 'ready', error: null });
  expect(asked).toEqual(['https://api.github.com/repos/ShiawasenaHoshi/rodoslov-app/releases/latest', 'https://github.com/ShiawasenaHoshi/rodoslov-app/releases/download/v0.4.0/Rodoslov-0.4.0-arm64-mac.zip']);
});

test('an answer that comes during a download does not touch it', async () => {
  for (const late of [release('0.5.0', FILE), release('0.5.0', FILE, { assets: [] })]) {
    prepared = [];
    server.offer(release('0.4.0', FILE), FILE);
    const u = make();
    await u.act('check');
    let answer = (): void => {};
    server.latest = (_q, r) => { answer = () => r.end(JSON.stringify(late)); };
    const n = server.seen.length;
    const checking = u.act('check');
    await expect.poll(() => server.seen.length).toBe(n + 1);
    const going = u.act('update');
    answer();
    await Promise.all([checking, going]);
    await u.act('install');
    expect(prepared[0]).toContain('0.4.0');
    expect(u.current()).toMatchObject({ phase: 'installing', version: '0.4.0' });
  }
});

test('downloaded and put off: reminded of in three days', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  await u.act('later');
  now += 71 * HOUR;
  await u.tick();
  expect(u.current().shown).toBe(false);
  now += HOUR;
  await u.tick();
  expect(u.current()).toMatchObject({ phase: 'ready', shown: true });
});

test('Windows and Linux: the browser gets our own address, not the one in the answer', async () => {
  server.offer(release('0.4.0', FILE));
  const u = make({ target: targetFor('win32', { writable: true, appImage: false }) });
  await u.tick();
  await Promise.all([u.act('update'), u.act('update')]);
  expect(opened).toEqual([`${server.url}/ShiawasenaHoshi/rodoslov-app/releases/download/v0.4.0/Rodoslov-Setup-0.4.0-x64.exe`]);
  expect(u.current().steps).toContain('Rodoslov-Setup-0.4.0-x64.exe');
  await u.act('later');
  expect(u.current().shown).toBe(false);
});

test('the installer fails for another reason: the good file is kept and not downloaded again', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  broken = new Error('ditto: No space left on device');
  await u.act('install');
  expect(u.current()).toMatchObject({ phase: 'available', error: expect.stringMatching(/места на диске/) as string });
  const n = server.seen.length;
  broken = null;
  await u.act('update');
  expect(u.current()).toMatchObject({ phase: 'ready', error: null });
  expect(server.seen.length).toBe(n);
  await u.act('install');
  expect(prepared).toHaveLength(1);
});

const rename = (r: Record<string, unknown>, mac: string): Record<string, unknown> => ({ ...r, assets: (r.assets as { name: string }[]).map((a) => ({ ...a, name: a.name.replace('-arm64', `-${mac}-arm64`) })) });
test('a version for a newer macOS is not offered, and said about when asked', async () => {
  expect([['13.7.2', '13'], ['14', '14.0'], ['26.1', '15']].every(([a, b]) => macFits(a!, b!))).toBe(true);
  expect([['13.7.2', '14'], ['14.1', '14.1.1'], ['9', '13']].some(([a, b]) => macFits(a!, b!))).toBe(false);
  server.offer(rename(release('0.4.0', FILE), 'macos15'), FILE);
  const old = make({ target: targetFor('darwin', { writable: true, appImage: false, system: '14.6' }) });
  await old.tick();
  expect(old.current()).toMatchObject({ phase: 'none', shown: false });
  expect(await old.act('check')).toMatch(/0\.4\.0 нужна macOS 15 .*0\.3\.0/);
  const fits = make({ target: targetFor('darwin', { writable: true, appImage: false, system: '15.0' }) });
  await fits.act('check');
  await fits.act('update');
  await fits.act('install');
  expect(prepared[0]).toContain('Rodoslov-0.4.0-macos15-arm64-mac.zip');
  for (const writable of [true, false]) {
    const t = targetFor('darwin', { writable, appImage: false, system: '15.0' });
    expect(readRelease(rename(release('0.4.0', FILE), 'macos15'), '0.3.0', t)).toMatchObject({ file: t.file('0.4.0').replace('-arm64', '-macos15-arm64') });
  }
  expect(readRelease(rename(release('0.4.0', FILE), 'macos15/../x'), '0.3.0', mac)).toBe('incomplete');
  // what 0.3.0 does with such a release: it does not know such names
  expect(readRelease(rename(release('0.4.0', FILE), 'macos15'), '0.3.0', mac)).toBe('incomplete');
});

test('a name that forgot to say it: refused before the installer, in words', async () => {
  server.offer(release('0.4.0', FILE), FILE);
  const u = make();
  await u.act('check');
  await u.act('update');
  broken = new Failure('Версии 0.4.0 нужна macOS 15');
  await u.act('install');
  expect(u.current()).toMatchObject({ phase: 'available', error: 'Версии 0.4.0 нужна macOS 15' });
  expect(prepared).toEqual([]);
});

test('the oldest macOS is read from the app inside the zip', async () => {
  const zip = async (name: string, text: string): Promise<string> => {
    const z = new yazl.ZipFile();
    z.addBuffer(Buffer.from('x'), 'Родослов.app/Contents/Frameworks/A.framework/Resources/Info.plist');
    z.addBuffer(Buffer.from(text), name);
    z.end();
    const f = join(dir, 'a.zip');
    await pipeline(z.outputStream, createWriteStream(f));
    return f;
  };
  const plist = (v: string): string => `<plist><dict><key>CFBundleName</key><string>1</string>\n<key>LSMinimumSystemVersion</key>\n\t<string>${v}</string></dict></plist>`;
  expect(await minimumMac(await zip('Родослов.app/Contents/Info.plist', plist('15.0')))).toBe('15.0');
  expect(await minimumMac(await zip('Родослов.app/Contents/Info.plist', '<plist></plist>'))).toBe(null);
  expect(await minimumMac(await zip('other.txt', plist('15.0')))).toBe(null);
  writeFileSync(join(dir, 'a.zip'), 'no zip');
  expect(await minimumMac(join(dir, 'a.zip'))).toBe(null);
});
