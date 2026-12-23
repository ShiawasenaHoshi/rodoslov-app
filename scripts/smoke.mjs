// Installs the built package on this machine (Windows, Debian or Ubuntu), edits a tree in the installed app and asks it through MCP.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { _electron } from 'playwright';

const isWin = process.platform === 'win32';
const built = (re) => resolve('release', readdirSync('release').find((f) => re.test(f)));

function installOnWindows() {
  execFileSync(built(/^Rodoslov-Setup-.*\.exe$/), ['/S'], { stdio: 'inherit' });
  const reg = (key, ...value) => spawnSync('powershell', ['-NoProfile', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-ItemProperty -LiteralPath 'Registry::HKEY_CURRENT_USER\\Software\\Classes\\${key}').'${value[0] ?? '(default)'}'`], { encoding: 'utf8' }).stdout.trim();
  const command = reg('Rodoslov.atdb\\shell\\open\\command');
  console.log('open command:', command, '| type:', reg('Rodoslov.atdb'), '| .atdb default:', JSON.stringify(reg('.atdb')));
  const path = /^"(.+?)"/.exec(command)[1];
  assert.ok(existsSync(path));
  assert.equal(reg('Rodoslov.atdb'), 'Файл древа');
  assert.equal(reg('.atdb'), '', 'the default program for .atdb must stay as it was');
  return path;
}
function installOnLinux() {
  execFileSync('sudo', ['apt-get', 'install', '-y', built(/\.deb$/)], { stdio: 'inherit' });
  const read = (...args) => execFileSync(args[0], args.slice(1), { encoding: 'utf8' }).trim();
  const entry = read('sh', '-c', 'cat /usr/share/applications/rodoslov.desktop');
  console.log(entry);
  assert.match(entry, /^Name=Родослов$/m);
  assert.match(entry, /^MimeType=application\/x-atdb;$/m);
  return read('readlink', '-f', '/usr/bin/rodoslov');
}
// `--appimage` tries the portable file instead of the installed program
const portable = process.argv.includes('--appimage');
const exe = isWin ? installOnWindows() : portable ? built(/\.AppImage$/) : installOnLinux();
if (portable) execFileSync('chmod', ['+x', exe]);
const shots = portable ? 'smoke/appimage' : 'smoke';

const dir = mkdtempSync(join(tmpdir(), 'родослов '));
const [file, second] = ['Древо.atdb', 'Второе древо.atdb'].map((n) => join(dir, n));
for (const f of [file, second]) copyFileSync('assets/empty.atdb', f);
mkdirSync(shots, { recursive: true });
const env = { ...process.env, RODOSLOV_USER_DATA: join(dir, 'user') };
const app = await _electron.launch({ executablePath: exe, args: [file], env });
const w = await app.firstWindow();
w.setDefaultTimeout(8000);
const step = async (name) => { console.log('ok:', name); await w.screenshot({ path: `${shots}/${name}.png` }); };
await w.locator('.shell').waitFor();
await step('1-opened');
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'addPerson'));
await w.locator('dialog .row').filter({ hasText: 'Имя' }).locator('input').first().fill('Иван');
await w.locator('dialog').screenshot({ path: `${shots}/2-card.png` });
await w.locator('dialog button[type=submit]').click();
await w.locator('dialog').waitFor({ state: 'detached' });
await w.locator('.side-foot').getByRole('button', { name: /^Сохранить/ }).click();
await w.getByText('сохранено', { exact: true }).waitFor();
assert.ok(existsSync(`${file}.bak`));
await step('3-saved');

// the assistant, on the installed program itself, as Claude would start it
if (!portable) {
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu', 'settings'));
  await w.locator('dialog').getByText('Отвечает', { exact: true }).click();
  await step('4-settings');
  await w.locator('dialog').getByRole('button', { name: 'Готово' }).click();
  const { createHash } = await import('node:crypto');
  const pipe = isWin ? `\\\\.\\pipe\\rodoslov-${createHash('sha256').update(env.RODOSLOV_USER_DATA.toLowerCase()).digest('hex').slice(0, 24)}` : join(env.RODOSLOV_USER_DATA, 'assistant.sock');
  const mcp = spawn(exe, [join(exe, '../resources/app.asar/dist-app/mcp/server.cjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RODOSLOV_SOCKET: pipe }, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]();
  const ask = async (method, params) => { mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })}\n`); return JSON.parse((await lines.next()).value).result; };
  assert.equal((await ask('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'rodoslov');
  const tools = (await ask('tools/list', {})).tools.map((t) => t.name);
  const overview = await ask('tools/call', { name: tools[0], arguments: {} });
  console.log('mcp:', tools.length, 'tools;', tools[0], '->', JSON.stringify(overview).slice(0, 300));
  assert.equal(overview.isError, false);
  mcp.stdin.end();
}

// a double click on another file starts the program again; the open window must take the file
// (on Linux the desktop hands over an address, not a path)
spawn(exe, [isWin ? second : pathToFileURL(second).href], { env, stdio: 'ignore' });
await w.locator('.file').getByText('Второе древо').waitFor();
await step('5-second-file');
assert.ok(!existsSync(`${file}.~lock`) && existsSync(`${second}.~lock`));
await app.evaluate(({ app: a }) => a.quit());
await new Promise((r) => setTimeout(r, 1500));
assert.ok(!existsSync(`${second}.~lock`), 'the lock must go away on exit');
console.log('all good');
process.exit(0);
