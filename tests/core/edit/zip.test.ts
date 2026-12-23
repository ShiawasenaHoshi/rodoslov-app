import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { expect, it } from 'vitest';
import yazl from 'yazl';
import { claudeConfigs } from '../../../src/app/main/assistant-clients.ts';
import { defaultUserData } from '../../../src/assistant/socket-path.ts';
import { pack, unpack } from '../../../src/core/edit/zip.ts';
import { diskName } from '../../../src/core/platform.ts';
import { sameFile } from '../../../src/core/workspace/export.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';

const write = async (path: string, names: readonly string[]): Promise<void> => {
  const z = new yazl.ZipFile();
  for (const n of names) z.addBuffer(Buffer.from(n), n);
  z.end();
  await pipeline(z.outputStream, createWriteStream(path));
};
/** Changes bytes of a finished archive, both in the entry and in the directory. */
const patch = (path: string, from: Buffer, to: Buffer): void => {
  const b = readFileSync(path);
  for (let i = b.indexOf(from); i >= 0; i = b.indexOf(from, i + 1)) to.copy(b, i);
  writeFileSync(path, b);
};

it('packs a folder and gets the same bytes back', async () => {
  const dir = await makeTempDir();
  mkdirSync(join(dir, 'из/ГАВО, ф. 1'), { recursive: true });
  const scan = Buffer.alloc(300_000, 7);
  writeFileSync(join(dir, 'из/ГАВО, ф. 1/скан №1.jpg'), scan);
  writeFileSync(join(dir, 'из/пусто.txt'), '');
  await pack(join(dir, 'a.zip'), [{ path: join(dir, 'из'), name: 'в' }, { path: join(dir, 'нет'), name: 'нет' }]);
  await unpack(join(dir, 'a.zip'), join(dir, 'out'));
  expect(readdirSync(join(dir, 'out'))).toEqual(['в']);
  expect(readFileSync(join(dir, 'out/в/ГАВО, ф. 1/скан №1.jpg')).equals(scan)).toBe(true);
  expect(readFileSync(join(dir, 'out/в/пусто.txt'), 'utf8')).toBe('');
});

it('reads names in the old Russian encoding', async () => {
  const dir = await makeTempDir();
  await write(join(dir, 'a.zip'), ['xxxx.txt']);
  // «Скан» in cp866
  patch(join(dir, 'a.zip'), Buffer.from('xxxx.txt'), Buffer.from([0x91, 0xaa, 0xa0, 0xad, 0x2e, 0x74, 0x78, 0x74]));
  await unpack(join(dir, 'a.zip'), join(dir, 'out'));
  expect(readdirSync(join(dir, 'out'))).toEqual(['Скан.txt']);
});

it('leaves out names that lead outside', async () => {
  const dir = await makeTempDir();
  await write(join(dir, 'a.zip'), ['xx/evil.txt', 'yy/evil.txt', 'good.txt', '__MACOSX/._good.txt']);
  patch(join(dir, 'a.zip'), Buffer.from('xx/evil'), Buffer.from('../evil'));
  patch(join(dir, 'a.zip'), Buffer.from('yy/evil'), Buffer.from('..\\evil'));
  await unpack(join(dir, 'a.zip'), join(dir, 'out/in'));
  expect(readdirSync(join(dir, 'out/in'))).toEqual(['good.txt']);
  expect(existsSync(join(dir, 'out/evil.txt'))).toBe(false);
});

it('gives names Windows can hold', () => {
  expect(diskName('Фонд 1/что: где?.jpg', true)).toBe('Фонд 1/что_ где_.jpg');
  expect(diskName('папка./имя .', true)).toBe('папка_/имя__');
  expect(diskName('../a', true)).toBe('../a');
  expect(diskName('что: где?.jpg', false)).toBe('что: где?.jpg');
});

it('files made one after another are different files', async () => {
  const dir = await makeTempDir();
  const files = Array.from({ length: 40 }, (_, i) => join(dir, `${i}.atdb`));
  for (const f of files) writeFileSync(f, '');
  for (let i = 1; i < files.length; i++) expect(await sameFile(files[0]!, files[i]!)).toBe(false);
  expect(await sameFile(files[0]!, join(dir, '.', '0.atdb'))).toBe(true);
});

it('finds the settings of both kinds of Claude on Windows', async () => {
  const dir = await makeTempDir();
  const env = { APPDATA: join(dir, 'Roaming'), LOCALAPPDATA: join(dir, 'Local') };
  const plain = join(dir, 'Roaming/Claude/claude_desktop_config.json');
  const packaged = join(dir, 'Local/Packages/Claude_abc/LocalCache/Roaming/Claude/claude_desktop_config.json');
  expect(claudeConfigs(dir, env, 'win32')).toEqual([plain]);
  mkdirSync(join(dir, 'Local/Packages/Claude_abc'), { recursive: true });
  expect(claudeConfigs(dir, env, 'win32')).toEqual([packaged]);
  mkdirSync(dirname(plain), { recursive: true });
  expect(claudeConfigs(dir, env, 'win32')).toEqual([plain, packaged]);
});

it('keeps to the settings folder of the system', () => {
  expect(claudeConfigs('/h', {}, 'linux')).toEqual([join('/h', '.config/Claude/claude_desktop_config.json')]);
  expect(claudeConfigs('/h', { XDG_CONFIG_HOME: '/x' }, 'linux')).toEqual([join('/x', 'Claude/claude_desktop_config.json')]);
  expect(claudeConfigs('/h', {}, 'darwin')).toEqual([join('/h', 'Library/Application Support/Claude/claude_desktop_config.json')]);
  expect(defaultUserData('/h', {}, 'linux')).toBe(join('/h', '.config/Родослов'));
  expect(defaultUserData('/h', { XDG_CONFIG_HOME: '/x' }, 'linux')).toBe(join('/x', 'Родослов'));
  expect(defaultUserData('/h', {}, 'darwin')).toBe(join('/h', 'Library/Application Support/Родослов'));
});
