// Mac only: a signed test build updates itself from a fake server, and refuses an older one, a foreign one and one for a later macOS.
// Builds under another app id into the given folder and never touches the installed app or its settings.
//   node scripts/update-smoke.mjs <folder> [--built]
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { _electron } from 'playwright';

const PORT = 47813;
const [OLD, NEW] = ['90.0.0', '90.1.0'];
if (!process.argv[2]) throw new Error('usage: node scripts/update-smoke.mjs <folder> [--built]');
mkdirSync(process.argv[2], { recursive: true });
const root = realpathSync(resolve(process.argv[2]));
const user = join(tmpdir(), 'rodoslov-update-test');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
if (!process.argv.includes('--built')) {
  sh('env', `RODOSLOV_BUILD_UPDATE_SERVER=http://127.0.0.1:${PORT}`, 'node', 'scripts/build-app.mjs');
  await Promise.all([OLD, NEW].map((v) => promisify(execFile)('npx', ['electron-builder', '--mac', 'zip', '--publish', 'never', '-c.appId=me.rozhnikov.rodoslov.updatetest', `-c.extraMetadata.version=${v}`, `-c.directories.output=${join(root, v)}`, '-c.forceCodeSigning=true'], { maxBuffer: 2 ** 26 })));
  sh('node', 'scripts/build-app.mjs');
}
const zipOf = (v) => join(root, v, `Rodoslov-${v}-arm64-mac.zip`);
const app = join(root, 'installed', 'Родослов.app');
const exe = join(app, 'Contents/MacOS/Родослов');
const install = (v) => { rmSync(join(root, 'installed'), { recursive: true, force: true }); mkdirSync(join(root, 'installed')); sh('ditto', '-x', '-k', zipOf(v), join(root, 'installed')); };
const version = () => { try { return sh('plutil', '-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Contents/Info.plist')).trim(); } catch { return ''; } };
/** Main processes of our copy only; ps spells Cyrillic its own way, so the Latin part of the path decides. */
const running = () => sh('ps', '-axww', '-o', 'pid=,command=').split('\n').map((l) => /^\s*(\d+) (.*)$/.exec(l)).filter((m) => m && m[2].startsWith(`${root}/installed/`) && m[2].includes('.app/Contents/MacOS/') && !m[2].includes('server.cjs')).map((m) => Number(m[1]));
const until = async (what, ok, ms = 30_000) => { for (const end = Date.now() + ms; !(await ok()); await sleep(200)) if (Date.now() > end) throw new Error(`waited too long: ${what}`); };

let offer = null;
const http = createServer((q, r) => {
  if (q.url.endsWith('/releases/latest')) {
    const name = `Rodoslov-${offer.version}-arm64-mac.zip`;
    r.writeHead(200).end(JSON.stringify({ tag_name: `v${offer.version}`, body: 'Проверка обновления.', assets: [{ name, state: 'uploaded', size: statSync(offer.zip).size, digest: `sha256:${createHash('sha256').update(readFileSync(offer.zip)).digest('hex')}` }] }));
  } else createReadStream(offer.zip).pipe(r);
});
await new Promise((ok) => { http.listen(PORT, '127.0.0.1', ok); });

const file = join(root, 'Проба.atdb');
async function start(assistant, stay = false) {
  for (const f of [user, file, `${file}.rodoslov`, `${file}.~lock`, `${file}.bak`]) rmSync(f, { recursive: true, force: true });
  copyFileSync('assets/empty.atdb', file);
  mkdirSync(user, { recursive: true });
  writeFileSync(join(user, 'settings.json'), JSON.stringify({ recent: [file], values: { updates: true, ...(assistant ? { assistant: 'read' } : {}) } }));
  const a = await _electron.launch({ executablePath: exe, args: [file], env: { ...process.env, RODOSLOV_USER_DATA: user } });
  const w = await a.firstWindow();
  w.setDefaultTimeout(60_000);
  if (stay) {
    await w.locator('.shell').waitFor();
    await a.evaluate(({ BrowserWindow, dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); BrowserWindow.getAllWindows()[0].webContents.send('menu', 'addPerson'); });
    await w.locator('dialog .row').filter({ hasText: 'Имя' }).locator('input').first().fill('Проба');
    await w.locator('dialog button[type=submit]').click();
  }
  await w.locator('.update-card').getByRole('button', { name: 'Обновить' }).click();
  await w.locator('.update-card').getByRole('button', { name: 'Перезапустить и обновить' }).click();
  return { a, w };
}
/** The server an assistant has started from our copy and keeps open. */
function mcp() {
  const p = spawn(exe, [join(app, 'Contents/Resources/app.asar/dist-app/mcp/server.cjs')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', RODOSLOV_SOCKET: join(user, 'assistant.sock') }, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  createInterface({ input: p.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let id = 0;
  return { p, ask: (method, params = {}) => new Promise((ok) => { waiting.set(++id, ok); p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); }) };
}
const call = (s) => s.ask('tools/call', { name: 'tree_info', arguments: {} });
const stopAll = async () => { for (const pid of running()) try { process.kill(pid); } catch { /* gone */ } await until('the copy to stop', () => running().length === 0, 15_000); };

try {
  for (const busy of [false, true]) {
    install(OLD);
    offer = { version: NEW, zip: zipOf(NEW) };
    const { a } = await start(true);
    const s = mcp();
    const old = a.process().pid;
    await until('the old app to quit', () => !running().includes(old));
    // the assistant asks at the worst moment
    const early = busy ? call(s) : null;
    await until('the new version in place', () => version() === NEW);
    await until('the new version to start', () => running().length > 0);
    if (early) console.log('asked during the replacement:', JSON.stringify((await early).result).slice(0, 200));
    await until('the tree to open again', () => existsSync(`${file}.~lock`));
    sh('codesign', '--verify', '--deep', '--strict', app);
    const late = await call(s);
    console.log('asked after it:', JSON.stringify(late.result).slice(0, 200));
    assert.ok(!late.result.isError);
    assert.equal(version(), NEW);
    s.p.stdin.end();
    await sleep(1500);
    assert.equal(existsSync(join(user, 'update')), false, 'the download is cleaned up');
    console.log(`ok: ${OLD} became ${NEW}${busy ? ', with an assistant asking meanwhile' : ''}`);
    await stopAll();
  }

  {
    install(OLD);
    offer = { version: NEW, zip: zipOf(NEW) };
    const { a, w } = await start(true, true);
    await w.locator('.update-card').getByText('когда вы закроете Родослов').waitFor();
    const s = mcp();
    const old = a.process().pid;
    await a.evaluate(({ app: x, dialog }) => { dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false }); setTimeout(() => x.quit(), 50); });
    await until('the old app to quit', () => !running().includes(old));
    const r = await call(s);
    assert.ok(!r.result.isError, JSON.stringify(r.result));
    assert.match(r.result.content[0].text, /Людей 1/);
    assert.equal(version(), NEW);
    s.p.stdin.end();
    console.log('ok: stayed at first, updated at an ordinary quit, with an assistant asking meanwhile');
    await stopAll();
  }

  install(NEW);
  const foreign = join(root, 'foreign');
  rmSync(foreign, { recursive: true, force: true });
  sh('ditto', '-x', '-k', zipOf(NEW), foreign);
  sh('codesign', '--force', '--deep', '--sign', '-', join(foreign, 'Родослов.app'));
  sh('ditto', '-c', '-k', '--keepParent', join(foreign, 'Родослов.app'), join(root, 'foreign.zip'));
  sh('plutil', '-replace', 'LSMinimumSystemVersion', '-string', '99.0', join(foreign, 'Родослов.app/Contents/Info.plist'));
  sh('ditto', '-c', '-k', '--keepParent', join(foreign, 'Родослов.app'), join(root, 'later.zip'));
  for (const [what, zip, words] of [['an older version of ours', zipOf(OLD), 'не прошла проверку'], ['a version signed by somebody else', join(root, 'foreign.zip'), 'не прошла проверку'], ['a version for a later macOS', join(root, 'later.zip'), 'нужна macOS 99.0']]) {
    offer = { version: '90.2.0', zip };
    const { a, w } = await start(false);
    await w.locator('.update-card').getByText(words).waitFor();
    const pid = a.process().pid;
    await a.close();
    await until('the app to quit', () => !running().includes(pid));
    await sleep(4000);
    assert.equal(version(), NEW);
    console.log(`ok: refused ${what}`);
  }
} finally {
  http.close();
  http.closeAllConnections();
  await stopAll();
  rmSync(user, { recursive: true, force: true });
}
