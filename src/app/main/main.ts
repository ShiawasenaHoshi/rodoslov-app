import { MergeSession } from '../../core/rodo/merge-files.ts';
import { mergeView } from '../../core/rodo/merge-view.ts';
import type { Plan } from '../../core/rodo/merge.ts';
import { app, autoUpdater, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, protocol, session, shell } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import { randomUUID } from 'node:crypto';
import { basename, dirname, extname, join, resolve, sep as sepPath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { callTool, Refusal } from '../../assistant/assistant.ts';
import type { AssistantHost, ManyQuestion } from '../../assistant/assistant.ts';
import { leaveMark, socketFor, updatingMark } from '../../assistant/socket-path.ts';
import { createArchive, makeRoomFor, restoreArchive } from '../../core/edit/files.ts';
import { diskName, isRodo, moveSync } from '../../core/platform.ts';
import { sha256File } from '../../core/hash.ts';
import type { Signature } from '../../core/rodo/sign.ts';
import { sameFile } from '../../core/workspace/export.ts';
import type { Api, ApiName, AssistantNews, DocState, PageSize, Reply, UpdateAction } from '../bridge.ts';
import { listenForAssistant } from './assistant-socket.ts';
import type { Answer } from './assistant-socket.ts';
import { addServer, claudeConfigs, GEMINI_CONNECTORS, geminiLauncher, geminiPrepared, hasGemini, prepareGemini } from './assistant-clients.ts';
import { OpenDocument } from './document.ts';
import { errorRu } from './errors-ru.ts';
import { minimumMac } from './mac-zip.ts';
import { macFits, targetFor } from './release.ts';
import { Failure, Forged, needsNewer, Updates } from './updates.ts';
import type { Memo } from './updates.ts';

/** A fake server for tests, built in by scripts/build-app.mjs for a packaged test build; empty in every other. */
declare const BUILT_IN_UPDATE_SERVER: string;
// the installer restarts the app without our environment, and a test build must never touch real settings
if (BUILT_IN_UPDATE_SERVER) process.env.RODOSLOV_USER_DATA ??= join(tmpdir(), 'rodoslov-update-test');
if (process.env.RODOSLOV_USER_DATA) app.setPath('userData', process.env.RODOSLOV_USER_DATA);
app.setName('Родослов');
const isMac = process.platform === 'darwin';
if (!isMac) app.setAppUserModelId('me.rozhnikov.rodoslov');
protocol.registerSchemesAsPrivileged([{ scheme: 'rodoslov-doc', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);

const EMPTY = join(import.meta.dirname, '../assets/empty.atdb');
const MCP = join(import.meta.dirname, '../mcp/server.cjs');
const RENDERER = join(import.meta.dirname, '../renderer/index.html');
const DONATE = 'https://buymeacoffee.com/shiawasenahoshi';

// ── settings ──
interface Settings { recent: string[]; values: Record<string, unknown> }
const settingsPath = (): string => join(app.getPath('userData'), 'settings.json');
function loadSettings(): Settings {
  const plain = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
  try {
    const s = JSON.parse(readFileSync(settingsPath(), 'utf8')) as unknown;
    if (!plain(s)) throw new SyntaxError('not an object');
    return { recent: Array.isArray(s.recent) ? s.recent.filter((f) => typeof f === 'string') : [], values: plain(s.values) ? s.values : {} };
  } catch (e) {
    // a damaged file may still be mended by hand: this computer's signature is in it
    if (e instanceof SyntaxError) try { moveSync(settingsPath(), `${settingsPath()}.damaged-${Date.now()}`); } catch { /* it stays where it is */ }
    return { recent: [], values: {} };
  }
}
let settings: Settings = { recent: [], values: {} };
function storeSettings(): void {
  mkdirSync(app.getPath('userData'), { recursive: true });
  const tmp = `${settingsPath()}.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2));
  moveSync(tmp, settingsPath());
}

/** For what the program notes by itself: a full disk must not stop the user's work. */
function noteSettings(): void { try { storeSettings(); } catch (e) { console.error('settings:', (e as Error).message); } }

let win: BrowserWindow | null = null;
let doc: OpenDocument | null = null;
/** A file asked for (Finder, argv) before the window was ready. */
let pendingFile: string | null = null;
let quitting = false;
/** The window has a card with something typed into it. */
let cardOpen = false;
/** Two files being compared, and the files the user has picked for that. */
let merging: { key: string; s: MergeSession; plan: Plan } | null = null;
const mergeable = new Set<string>();
/** Folder of the .ged picked last. */
let gedcomDir: string | null = null;

function remember(file: string): void {
  settings.recent = [file, ...settings.recent.filter((f) => f !== file)].slice(0, 10);
  noteSettings();
  app.addRecentDocument(file);
  buildMenu();
}
function decorate(): void {
  if (!win) return;
  // a Mac shows the unsaved mark itself
  win.setTitle(isMac ? (doc ? basename(doc.file) : 'Родослов') : `${doc?.dirty ? '• ' : ''}${doc ? `${basename(doc.file)} — ` : ''}Родослов`);
  win.setRepresentedFilename(doc?.file ?? '');
  win.setDocumentEdited(doc?.dirty ?? false);
}
const TREE = [{ name: 'Файл древа', extensions: ['rodo', 'atdb'] }];
const RODO = { name: 'Родослов: древо и документы в одном файле', extensions: ['rodo'] };
const ATDB = { name: 'Файл .atdb с папкой документов', extensions: ['atdb'] };
const stem = (file: string): string => basename(file, extname(file));
/** Name for a tree; an extension that is none of the offered ones is taken for a part of the name. */
async function askTree(defaultPath: string, formats: { name: string; extensions: string[] }[]): Promise<string | null> {
  const r = await dialog.showSaveDialog(win!, { defaultPath: join(dirname(defaultPath), diskName(basename(defaultPath))), filters: formats });
  if (r.canceled || !r.filePath) return null;
  return formats.some((f) => f.extensions.includes(extname(r.filePath).slice(1).toLowerCase())) ? r.filePath : `${r.filePath}.${formats[0]!.extensions[0]}`;
}
const packing = (done: number, all: number): void => { win?.setProgressBar(done < all ? done / all : -1); win?.webContents.send('progress', { done, all }); };
/** The bar must not outlive a save that failed halfway. */
async function withPacking<T>(fn: (progress: typeof packing) => Promise<T>): Promise<T> { try { return await fn(packing); } finally { packing(1, 1); } }

/** The person at the window. */
let fullName = '';
const account = (): string => { if (fullName) return fullName; try { return userInfo().username; } catch { return ''; } };
/** The name people see at login; Windows gives it only through slow means, so there it is the short one. */
async function findFullName(): Promise<void> {
  try {
    if (isMac) fullName = (await promisify(execFile)('/usr/bin/id', ['-F'], { timeout: 2000 })).stdout.trim();
    else if (process.platform === 'linux') fullName = (await readFile('/etc/passwd', 'utf8')).split('\n').map((l) => l.split(':')).find((l) => l[0] === userInfo().username)?.[4]?.split(',')[0]?.trim() ?? '';
  } catch { /* the short name will do */ }
}
const named = findFullName();
function me(): Signature {
  // two people may share a name, the id tells their signatures apart
  if (typeof settings.values.signatureId !== 'string') { settings.values.signatureId = randomUUID(); noteSettings(); }
  const name = typeof settings.values.signature === 'string' ? settings.values.signature.trim() : '';
  return { kind: 'human', name: name || account(), id: settings.values.signatureId as string, how: 'card' };
}

async function askOpen(filters = TREE): Promise<string | null> {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters });
  return r.filePaths[0] ?? null;
}
async function askSave(defaultPath: string, name: string, ext: string): Promise<string | null> {
  const r = await dialog.showSaveDialog(win!, { defaultPath: join(dirname(defaultPath), diskName(basename(defaultPath))), filters: [{ name, extensions: [ext] }] });
  return r.canceled || !r.filePath ? null : r.filePath;
}
async function choose(message: string, detail: string, buttons: string[], cancelId: number, signal?: AbortSignal): Promise<number> {
  return (await dialog.showMessageBox(win!, { type: 'question', message, detail, buttons, defaultId: 0, cancelId, ...(signal ? { signal } : {}) })).response;
}

/** What to do with the open document before leaving it; null when the user decided to stay. Saves if asked to. */
async function askLeave(): Promise<{ discard: boolean } | null> {
  if (cardOpen && (await choose('Закрыть незаконченное окно?', 'То, что в него вписано, ещё не добавлено в древо и пропадёт.', ['Вернуться', 'Закрыть'], 0)) === 0) return null;
  if (!doc) return { discard: false };
  let discard = false;
  if (doc.dirty) {
    const n = await choose(`Сохранить изменения в «${basename(doc.file)}»?`, 'Если не сохранить, правки не попадут в файл.', ['Сохранить', 'Отмена', 'Не сохранять'], 1);
    if (n === 1) return null;
    if (n === 0) { const d = doc; await withPacking((p) => d.save(p)); }
    discard = n === 2;
  }
  return { discard };
}
/** The new document takes the window only once it is open: a failure leaves the old one working. */
async function replaceWith(next: OpenDocument | null, discard: boolean): Promise<void> {
  // a file may open and still not read; the window must not end up between two files
  try { next?.state(); } catch (e) { await next!.close(false); throw e; }
  const old = doc;
  doc = next;
  cardOpen = false;
  if (next) remember(next.file);
  decorate();
  try { await old?.close(discard); } catch (e) { await choose(`«${basename(old!.file)}» не закрылся до конца`, errorRu(e), ['Понятно'], 0); }
}
/** False when the user decided to stay. */
async function closeCurrent(): Promise<boolean> {
  const leave = await askLeave();
  if (!leave) return false;
  await replaceWith(null, leave.discard);
  return true;
}

/** Opens a file, asking about each obstacle; after a crash of the other program there may be two at once. */
async function openAsking(file: string): Promise<OpenDocument | null> {
  const opts = { force: false, fresh: false };
  for (;;) {
    try {
      return await OpenDocument.open(file, opts);
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      if (!opts.fresh && /changed on disk since Rodoslov last/.test(text)) {
        const n = await choose('Файл изменился с прошлого раза', 'Его правили в другой программе. История отмены и несохранённые правки, если они были, относятся к прошлой версии. Они не удалятся, а будут отложены в отдельную папку рядом с файлом.', ['Открыть файл', 'Отмена'], 1);
        if (n === 1) return null;
        opts.fresh = true;
      } else if (!opts.force && /is being edited by user/.test(text)) {
        const who = /user "(.+?)"/.exec(text)?.[1] ?? '';
        const n = await choose(`Файл редактирует пользователь «${who}»`, 'Если файл открыт в другой программе, сначала закройте его там. Открывайте всё равно, только если та программа уже не работает: иначе чьи-то правки пропадут.', ['Отмена', 'Открыть всё равно'], 0);
        if (n === 0) return null;
        opts.force = true;
      } else throw e;
    }
  }
}
async function openPath(file: string): Promise<DocState | null> {
  if (doc && (await sameFile(doc.file, file))) return doc.state();
  const leave = await askLeave();
  if (!leave) return null;
  const next = await openAsking(file);
  if (!next) return null;
  await replaceWith(next, leave.discard);
  return next.state();
}
function need(): OpenDocument {
  if (!doc) throw new Error('Сначала откройте файл.');
  return doc;
}
async function importAll(d: OpenDocument, files: readonly string[], sub: string): Promise<string[]> {
  if (!files.length) return [];
  const known = d.state().layer.documents.map((x) => x.path);
  const out: string[] = [];
  for (const f of files) out.push(await d.scans.add(f, sub, [...known, ...out]));
  return out;
}
async function storedFile(stored: string): Promise<string> {
  const { scans } = need();
  scans.onChanged = (copy) => {
    void dialog.showMessageBox({ type: 'info', message: 'Документ изменили в другой программе', detail: `Внутри файла .rodo он остался прежним. Изменённая копия сохранена здесь:\n${copy}\n\nЧтобы она попала в древо, добавьте её как новый документ.`, buttons: ['Понятно'] });
  };
  const p = await scans.onDisk(stored);
  if (!p) throw new Error('Файл документа не найден.');
  return p;
}

/** Renders our own markup in a hidden, script-less window. */
async function withPage<T>(html: string, size: { width: number; height: number }, fn: (w: WebContents) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'rodoslov-print-'));
  const w = new BrowserWindow({ show: false, ...size, webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: false } });
  try {
    const f = join(dir, 'page.html');
    await writeFile(f, html);
    await w.loadFile(f);
    return await fn(w.webContents);
  } finally {
    w.destroy();
    await rm(dir, { recursive: true, force: true });
  }
}
const MICRON = 25400;
const pdfSize = (p: PageSize) => ({ pageSize: { width: p.width / 25.4, height: p.height / 25.4 }, landscape: p.landscape ?? false, printBackground: true, preferCSSPageSize: false, margins: { top: 0, bottom: 0, left: 0, right: 0 } });

const readyGemini = (): Promise<void> => prepareGemini(homedir(), { bundle: resolve(process.execPath, '../../..'), exe: process.execPath, server: MCP, version: app.getVersion(), socket: socketPath() });

const near = (name: string): string => join(doc ? dirname(doc.file) : app.getPath('documents'), name);

const api: Omit<Api, 'importDropped'> & { importDropped(paths: string[], sub: string): Promise<string[]> } = {
  async info() { me(); await named; return { version: app.getVersion(), recent: settings.recent.filter((f) => existsSync(f)), settings: settings.values, account: account(), updates: updates && { ask: askUpdates } }; },
  async setSetting(key, value) { settings.values[key] = value; storeSettings(); if (key === 'assistant') switchAssistant(); if (key === 'updates') { askUpdates = false; void updates?.tick(); } },
  async connectAssistant(client) {
    if (!app.isPackaged) throw new Error('Подключить можно только собранное приложение.');
    if (/^\/Volumes\/|\/AppTranslocation\//.test(process.execPath)) throw new Error('Сначала перенесите «Родослов» в папку «Программы» и откройте его оттуда.');
    // an AppImage runs from a folder that is gone when it closes, so there is no lasting path to give away
    if (process.env.APPIMAGE) throw new Error('Помощника можно подключить только к установленной программе. Поставьте «Родослов» из файла .deb и нажмите кнопку снова.');
    if (client === 'gemini') {
      if (!isMac || !hasGemini(homedir())) throw new Error('На этом компьютере не нашлась программа Gemini. Установите её с сайта gemini.google, откройте один раз и нажмите кнопку снова.');
      await readyGemini();
      return geminiLauncher(homedir());
    }
    for (const config of claudeConfigs(homedir())) addServer(config, { command: process.execPath, args: [MCP], env: { ELECTRON_RUN_AS_NODE: '1', RODOSLOV_SOCKET: socketPath(), RODOSLOV_CLIENT: 'Claude' } }, 'Claude');
    return null;
  },
  async openGemini() { await shell.openExternal(GEMINI_CONNECTORS); },
  async copyText(text) { clipboard.writeText(text); },
  async current() {
    if (!doc && pendingFile) { const f = pendingFile; pendingFile = null; return openPath(f); }
    return doc?.state() ?? null;
  },
  async open(path) {
    // the page may only reopen files the user has already chosen once
    if (path !== undefined && !settings.recent.includes(path)) throw new Error('Файл не найден.');
    const f = path ?? (await askOpen());
    return f ? openPath(f) : null;
  },
  async create() {
    const f = await askTree(join(app.getPath('documents'), 'Моё древо.rodo'), [RODO, ATDB]);
    if (!f) return null;
    if (doc && (await sameFile(doc.file, f))) throw new Error('Этот файл сейчас открыт. Выберите для нового древа другое имя.');
    const leave = await askLeave();
    if (!leave) return null;
    // the dialog has asked about replacing; the old tree still goes aside, not away
    await makeRoomFor(f);
    const next = await OpenDocument.create(EMPTY, f);
    await replaceWith(next, leave.discard);
    return next.state();
  },
  async save() { const d = need(); const s = await withPacking((p) => d.save(p)); deletions.delete(d); decorate(); return s; },
  async saveAs() {
    const d = need();
    const f = await askTree(d.file, d.rich ? [RODO] : [ATDB, RODO]);
    if (!f) return null;
    if (await sameFile(f, d.file)) return api.save();
    await withPacking((p) => d.saveCopy(f, p));
    // the edits now live in the new file; the old one stays as it was last saved
    const next = await OpenDocument.open(f);
    await replaceWith(next, true);
    return next.state();
  },
  async toRodo() {
    const d = need();
    const f = await askTree(near(`${stem(d.file)}.rodo`), [RODO]);
    if (!f) return null;
    await withPacking((p) => d.saveCopy(f, p));
    const next = await OpenDocument.open(f);
    // unlike after «Сохранить как», the old file goes on being used elsewhere, so its unsaved edits must not vanish quietly
    await replaceWith(next, true);
    return next.state();
  },
  async exportAtdb() {
    const d = need();
    if (!d.rich) throw new Error('Этот файл и так в формате .atdb.');
    if ((await choose('Экспортировать в .atdb?', 'Люди, события, места, источники, даты, рамки и сами документы перейдут полностью, документы лягут рядом в папку .files.\n\nВ .atdb нет места для подписей: пропадёт, кто и когда поставил каждое значение, прежние значения и доводы к решениям. Объединять такие файлы потом труднее.\n\nЭтот файл останется как есть.', ['Экспортировать…', 'Отмена'], 1)) === 1) return null;
    const f = await askTree(near(`${stem(d.file)}.atdb`), [ATDB]);
    if (!f) return null;
    const lost = await withPacking((p) => d.saveCopy(f, p));
    return { file: f, missing: lost?.missing ?? [] };
  },
  async mergePick() { const f = await askOpen(); if (f) mergeable.add(f); return f; },
  async mergeStart(left, right, base, answers) {
    for (const f of [left, right, ...(base ? [base] : [])]) if (f !== doc?.file && !mergeable.has(f)) throw new Error('Файл не найден.');
    if (doc?.dirty && [left, right].includes(doc.file)) throw new Error('В открытом файле есть несохранённые правки. Сохраните его, чтобы они вошли в объединение.');
    const key = JSON.stringify([left, right, base]);
    if (merging?.key !== key) {
      await api.mergeClose();
      const s = await MergeSession.open(left, right, base ?? undefined);
      merging = { key, s, plan: s.plan(answers) };
    } else merging.plan = merging.s.plan(answers);
    return mergeView(merging.s, merging.plan, me().id!);
  },
  async mergeCreate(choices) {
    if (!merging) throw new Error('Сначала выберите два файла.');
    const { s, plan } = merging;
    const f = await askTree(join(dirname(s.left), `${stem(s.left)} и ${stem(s.right)}.${isRodo(s.left) || isRodo(s.right) ? 'rodo' : 'atdb'}`), isRodo(s.left) || isRodo(s.right) ? [RODO, ATDB] : [ATDB, RODO]);
    if (!f) return null;
    if (doc && (await sameFile(doc.file, f))) throw new Error('Этот файл сейчас открыт. Выберите для результата другое имя.');
    const r = await withPacking((progress) => s.create(f, plan, choices, { ...me(), how: 'merge' }, { replace: true, progress }));
    remember(f);
    return { file: f, missing: r.missing, renamed: r.renamed };
  },
  async mergeClose() { const old = merging; merging = null; await old?.s.close(); },
  async saveFiltered(persons) {
    const d = need();
    const f = await askTree(near(`${stem(d.file)} (часть)${extname(d.file)}`), d.rich ? [RODO, ATDB] : [ATDB, RODO]);
    return f ? { file: f, ...(await d.saveFiltered(f, persons)) } : null;
  },
  async addFrom() {
    const d = need();
    const f = await askOpen();
    if (!f) return null;
    if (await sameFile(f, d.file)) throw new Error('Это тот же файл, который уже открыт.');
    const r = await d.addFrom(f, me());
    decorate();
    return r;
  },
  close: () => closeCurrent(),
  async apply(batch, imported = false) { const r = await need().apply(batch, 'owner', imported ? { kind: 'unknown', name: '', how: 'import' } : me()); decorate(); return r; },
  async undo() { const s = await need().undo(); decorate(); return s; },
  async redo() { const s = await need().redo(); decorate(); return s; },
  async history() { return need().history(); },
  async changesOf(guid) { return need().changesOf(guid); },
  async confirm(guid, slots) { const s = await need().confirm(guid, slots, me()); decorate(); return s; },
  async pickDocuments(sub) {
    const d = need();
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
    return importAll(d, r.filePaths, sub);
  },
  async importDropped(paths, sub) { return importAll(need(), paths, sub); },
  async storedFiles() { return need().scans.list(); },
  async setCardOpen(open) { cardOpen = open; },
  async subfolders() { return need().scans.folders(); },
  async openDocument(p) {
    const f = await storedFile(p);
    // a tree received from someone else must not be able to start a program
    if (!/^\.(jpe?g|png|gif|webp|tiff?|bmp|heic|heif|avif|svg|djvu?|pdf|txt|rtf|md|csv|docx?|odt|xlsx?|ods|pptx?|odp|pages|numbers|key|epub|fb2|mp3|m4a|wav|aac|flac|ogg|opus|aiff?|mp4|m4v|mov|avi|mkv|webm|3gp)$/i.test(extname(f))) { shell.showItemInFolder(f); return; }
    const err = await shell.openPath(f);
    if (err) throw new Error('Не нашлось программы, чтобы открыть этот файл.');
  },
  async revealDocument(p) { shell.showItemInFolder(await storedFile(p)); },
  async archive() {
    const d = need();
    if (d.rich) throw new Error('Файл .rodo уже хранит и древо, и документы: чтобы сделать архив, просто скопируйте его.');
    const day = new Date().toISOString().slice(0, 10);
    const f = await askSave(near(`${stem(d.file)} ${day}.zip`), 'Архив', 'zip');
    if (!f) return null;
    if (d.dirty) { await d.save(); decorate(); }
    await createArchive(d.file, f);
    return f;
  },
  async restore() {
    const zip = await askOpen([{ name: 'Архив', extensions: ['zip'] }]);
    if (!zip) return null;
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], message: 'Куда распаковать архив', title: 'Куда распаковать архив', buttonLabel: 'Распаковать' });
    return r.filePaths[0] ? openPath(await restoreArchive(zip, r.filePaths[0])) : null;
  },
  async pickBytes() {
    const f = await askOpen([{ name: 'GEDCOM', extensions: ['ged', 'gedcom'] }]);
    gedcomDir = f ? dirname(f) : null;
    return f ? { name: basename(f), bytes: await readFile(f) } : null;
  },
  async copyGedcomFiles(files) {
    const missing: string[] = [];
    for (const { stored, original } of files) {
      const rel = original.replaceAll('\\', '/');
      // a .ged from a stranger must not pull files from elsewhere on this Mac
      const from = gedcomDir ? resolve(gedcomDir, rel) : null;
      const scans = need().scans;
      if (!from || !from.startsWith(gedcomDir + sepPath) || !existsSync(from) || !(await realpath(from)).startsWith((await realpath(gedcomDir!)) + sepPath)) { missing.push(original); continue; }
      if (scans.has(stored)) { if ((await sha256File(from)) !== (await scans.sha256(stored))) missing.push(original); continue; }
      await scans.put(from, stored).catch(() => { missing.push(original); });
    }
    return missing;
  },
  async exportText(name, ext, text) {
    const f = await askSave(near(`${name}.${ext}`), ext.toUpperCase(), ext);
    if (f) await writeFile(f, text);
    return f;
  },
  async exportPdf(name, html, page) {
    const f = await askSave(near(`${name}.pdf`), 'PDF', 'pdf');
    if (f) await writeFile(f, await withPage(html, { width: 1200, height: 900 }, (w) => w.printToPDF(pdfSize(page))));
    return f;
  },
  async exportPng(name, bytes) {
    const f = await askSave(near(`${name}.png`), 'PNG', 'png');
    if (f) await writeFile(f, bytes);
    return f;
  },
  async print(html, page) {
    await withPage(html, { width: 1200, height: 900 }, (w) => new Promise<void>((ok, fail) => {
      w.print({ printBackground: true, landscape: page.landscape ?? false, pageSize: { width: Math.round((page.width / 25.4) * MICRON), height: Math.round((page.height / 25.4) * MICRON) } },
        (done, why) => (done || /cancel/i.test(why) ? ok() : fail(new Error(`Печать не удалась: ${why}`))));
    }));
  },
  async openExternal(url) {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`);
    if (!['http:', 'https:', 'mailto:'].includes(u.protocol)) throw new Error('Такую ссылку открыть нельзя.');
    await shell.openExternal(u.href);
  },
  async nativeEdit(what) { if (what === 'undo') win?.webContents.undo(); else win?.webContents.redo(); },
};

// one at a time: two edits must never race on the working copy
let queue: Promise<unknown> = Promise.resolve();
ipcMain.handle('call', (e, name: ApiName, args: unknown[]): Promise<Reply> => {
  if (e.sender !== win?.webContents || !Object.hasOwn(api, name)) return Promise.resolve({ ok: false, error: 'Недопустимый вызов' });
  const run = queue.then(async (): Promise<Reply> => {
    try {
      return { ok: true, value: await (api[name] as (...a: unknown[]) => Promise<unknown>)(...args) };
    } catch (err) {
      if (process.env.RODOSLOV_DEBUG) console.error(err);
      return { ok: false, error: errorRu(err) };
    }
  });
  queue = run;
  return run;
});

// ── assistant: off unless the user turns it on; see docs/design/assistant.md ──
const socketPath = (): string => socketFor(app.getPath('userData'));
const access = (): 'off' | 'read' | 'edit' => { const a = settings.values.assistant; return a === 'read' || a === 'edit' ? a : 'off'; };
const started = Date.now();
let assistant: Server | null = null;
function switchAssistant(): void {
  if (access() === 'off') { assistant?.close(); assistant = null; } else assistant ??= listenForAssistant(socketPath(), answerAssistant);
}
const tell = (news: AssistantNews): void => { win?.webContents.send('assistant', news); };
/** The question about many records on the screen now. It has a way of its own back: the queue is held by the call that asks. */
let asking: { id: number; done: (keep: number[] | null) => void } | null = null;
let asks = 0;
ipcMain.handle('ask-answer', (e, id: number, keep: number[] | null) => { if (e.sender === win?.webContents && asking?.id === id) asking.done(keep); });
function askMany(q: ManyQuestion, end: AbortSignal): Promise<number[] | null> {
  return new Promise((ok) => {
    const id = ++asks;
    const w = win;
    const done = (keep: number[] | null): void => {
      if (asking?.id !== id) return;
      asking = null;
      end.removeEventListener('abort', stop);
      w?.off('closed', stop);
      if (w && !w.isDestroyed()) w.webContents.send('ask', null);
      ok(Array.isArray(keep) ? keep : null);
    };
    const stop = (): void => done(null);
    asking = { id, done };
    if (!w || end.aborted) { stop(); return; }
    end.addEventListener('abort', stop);
    w.on('closed', stop);
    w.webContents.send('ask', { ...q, id });
  });
}
function hostFor(d: OpenDocument, gone: AbortSignal, client: string): AssistantHost {
  const after = (state: DocState, text: string): void => { decorate(); tell({ state, text }); };
  const ask = async (question: string, detail: string, no: string, yes: string): Promise<void> => {
    const end = AbortSignal.any([gone, AbortSignal.timeout(CONFIRM_WITHIN)]);
    if (win?.isMinimized()) win.restore();
    win?.show();
    const agreed = (await choose(question, detail, [no, yes], 0, end)) === 1;
    if (end.aborted) throw new Refusal('Пользователь не ответил на вопрос в окне Родослова. Ничего не сделано.');
    if (!agreed) throw new Refusal(`Пользователь ответил «${no}». Ничего не сделано.`);
  };
  return {
    model: () => d.model(),
    file: () => ({ name: basename(d.file), dirty: d.dirty, undo: d.lastEdit() }),
    canEdit: () => access() === 'edit',
    busy: () => cardOpen,
    confirm: (question, detail) => {
      const n = deletions.get(d) ?? 0;
      return ask(question, n > 0 ? `${detail}\n\nС прошлого сохранения помощник удалял записи, раз: ${n}. Что именно, видно в «Правка → История изменений».` : detail, 'Нет', 'Да');
    },
    async confirmMany(q) {
      const end = AbortSignal.any([gone, AbortSignal.timeout(CONFIRM_MANY_WITHIN)]);
      if (win?.isMinimized()) win.restore();
      win?.show();
      const n = deletions.get(d) ?? 0;
      const keep = await askMany(n > 0 ? { ...q, notes: [...q.notes, `С прошлого сохранения помощник удалял записи, раз: ${n}. Что именно, видно в «Правка → История изменений».`] } : q, end);
      if (end.aborted) throw new Refusal('Пользователь не ответил на вопрос в окне Родослова. Ничего не сделано.');
      if (!keep) throw new Refusal('Пользователь ответил «Нет». Ничего не сделано.');
      return keep;
    },
    confirmOver: (question, detail) => ask(question, detail, 'Оставить как есть', 'Изменить'),
    touched: (edits) => d.touched({ summary: '', edits }),
    authors: () => d.authors(),
    agreedLast: () => d.agreedLast(),
    async apply(summary, edits, agreed) {
      const by: Signature = { kind: 'ai', name: client, how: 'assistant' };
      // the decision is the user's; whose idea it was stays in the note
      const human: Signature | undefined = agreed && { ...me(), how: 'assistant', note: `Предложил ${client || 'помощник'}: ${agreed.reasons}` };
      const { state, refs } = await d.apply({ summary, edits }, 'agent', by, human);
      if (edits.some((e) => e.op === 'delete')) deletions.set(d, (deletions.get(d) ?? 0) + 1);
      after(state, summary);
      return refs;
    },
    async undo() { after(await d.undo(), 'Помощник отменил свою правку'); },
    async save() {
      deletions.delete(d);
      after(await withPacking((p) => d.save(p)), 'Помощник сохранил файл');
    },
    show(table, guid) { tell({ show: { table, guid } }); if (win?.isMinimized()) win.restore(); win?.show(); },
  };
}
/** Edits with deletions made by the assistant since the last save. */
const deletions = new WeakMap<OpenDocument, number>();
const ANSWER_WITHIN = 45_000;
/** A question nobody answers must not stay on the screen after the client has given up. */
const CONFIRM_WITHIN = 120_000;
/** A long list takes longer to read; Claude itself gives up after four minutes. */
const CONFIRM_MANY_WITHIN = 210_000;
async function answerAssistant(tool: string, args: unknown, gone: AbortSignal, client: string): Promise<Answer> {
  // just started by the assistant itself: the last file is still being opened
  while (!doc && Date.now() - started < 12_000) await new Promise((r) => setTimeout(r, 200));
  let state: 'waiting' | 'running' | 'late' = 'waiting';
  const run = queue.then(async (): Promise<Answer> => {
    if (state === 'late' || gone.aborted) return { ok: false, text: '' };
    state = 'running';
    try {
      if (access() === 'off') throw new Error('Помощник выключен в настройках Родослова.');
      if (!doc) throw new Error('В Родослове не открыт ни один файл. Попросите пользователя открыть древо.');
      return { ok: true, text: await callTool(hostFor(doc, gone, client), tool, args) };
    } catch (e) {
      if (process.env.RODOSLOV_DEBUG) console.error(e);
      return { ok: false, text: e instanceof Refusal ? e.message : errorRu(e) };
    }
  });
  queue = run;
  // a question on the screen holds the queue; a change must not happen after the assistant was told it did not
  const late = new Promise<Answer>((ok) => { setTimeout(() => { if (state === 'waiting') { state = 'late'; ok({ ok: false, text: 'Родослов ждёт ответа пользователя на вопрос в своём окне. Ничего не сделано, повторите позже.' }); } }, ANSWER_WITHIN); });
  return Promise.race([run, late]);
}

// ── new versions: nothing is asked of the network before the user agrees; see docs/design/updates.md ──
/** Run from sources, the app takes a fake server from the environment; an installed one never does. */
const updateServer = (): string | null => BUILT_IN_UPDATE_SERVER || (app.isPackaged ? null : (process.env.RODOSLOV_UPDATE_SERVER ?? null));
let updates: Updates | null = null;
/** From the second start on, until answered. */
let askUpdates = false;
/** Squirrel may have a new version and installs it as soon as the app quits. */
let handed = false;
function canReplaceItself(): boolean {
  if (/^\/Volumes\/|\/AppTranslocation\//.test(process.execPath)) return false;
  const bundle = resolve(process.execPath, '../../..');
  try { for (const p of [bundle, dirname(bundle)]) accessSync(p, constants.W_OK); return true; } catch { return false; }
}
/** Squirrel's words for a signature that is not ours and for an older version. */
const isForged = (e: Error): boolean => /did not pass validation|lower version|downgrade/i.test(e.message);
/** Squirrel.Mac unpacks the file and compares its signature with ours. What it has accepted is installed at the next quit. */
async function giveToSquirrel(file: string, version: string): Promise<void> {
  // Squirrel does not look at this, and a version that does not start could not repair itself
  const needs = await minimumMac(file);
  if (needs && !macFits(process.getSystemVersion(), needs)) throw new Failure(needsNewer(version, needs, app.getVersion()));
  const feed = `${file}.json`;
  writeFileSync(feed, JSON.stringify({ url: pathToFileURL(file).href, name: version }));
  return new Promise((ok, fail) => {
    const end = (e?: Error): void => {
      clearTimeout(timer);
      autoUpdater.off('update-downloaded', good);
      autoUpdater.off('update-not-available', none);
      autoUpdater.off('error', bad);
      if (e) fail(e); else ok();
    };
    const good = (): void => end();
    // an earlier try that went silent may still be installed
    const before = handed;
    const bad = (e: Error): void => { handed = before; end(isForged(e) ? new Forged(e.message) : e); };
    const none = (): void => bad(new Error('Squirrel sees no update'));
    // silent for so long, it may still finish and install at the quit, so `handed` stays
    const timer = setTimeout(() => end(new Error('Squirrel does not answer')), 300_000);
    autoUpdater.on('update-downloaded', good);
    autoUpdater.on('update-not-available', none);
    autoUpdater.on('error', bad);
    autoUpdater.setFeedURL({ url: pathToFileURL(feed).href });
    handed = true;
    autoUpdater.checkForUpdates();
  });
}
/** An assistant that asks something during the replacement must wait and not start the old version again. */
function markUpdating(startsItself: boolean): void { try { leaveMark(socketPath(), startsItself); } catch (e) { console.error('updates:', (e as Error).message); } }
app.on('will-quit', () => { if (handed) markUpdating(false); });
function restartForUpdate(): Promise<boolean> {
  const job = queue.then(async () => {
    try {
      if (!(await closeCurrent())) return false;
    } catch (e) {
      if (win) await dialog.showMessageBox(win, { type: 'error', message: errorRu(e) });
      return false;
    }
    win?.webContents.send('state', null);
    markUpdating(true);
    handed = false;
    autoUpdater.quitAndInstall();
    return true;
  });
  queue = job.catch(() => {});
  return job;
}
function startUpdates(startedBefore: boolean): void {
  // the store brings new versions itself and forbids any other way
  if (process.mas) return;
  const server = updateServer();
  // its own session, kept in memory: the window's one stays cut off from the network
  const web = session.fromPartition('updates');
  web.setUserAgent('Rodoslov', 'ru');
  // every hop of a redirect passes here; the address of a Response is empty in Electron
  if (!server) web.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith('https://') }));
  // an error that comes when nobody waits for it any more would otherwise stop the app
  if (isMac) autoUpdater.on('error', (e) => console.error('updates:', e.message));
  updates = new Updates({
    version: app.getVersion(), target: targetFor(process.platform, { writable: !isMac || canReplaceItself(), appImage: !!process.env.APPIMAGE, ...(isMac ? { system: process.getSystemVersion() } : {}) }), dir: join(app.getPath('userData'), 'update'), server,
    fetch: (url, init) => web.fetch(url, init),
    consent: () => settings.values.updates === true,
    memo: () => (typeof settings.values.updateMemo === 'object' && settings.values.updateMemo !== null ? (settings.values.updateMemo as Memo) : {}),
    remember: (memo) => { settings.values.updateMemo = memo; noteSettings(); },
    tell: (state) => { win?.webContents.send('update', state); },
    openExternal: (url) => shell.openExternal(url),
    prepare: (file, release) => giveToSquirrel(file, release.version),
    restart: restartForUpdate,
  });
  try {
    updates.tidy();
    const mark = updatingMark(socketPath());
    // when the replacement did not come off, the user need not wait a day to try again
    if (isMac && existsSync(mark)) { rmSync(mark, { force: true }); delete (settings.values.updateMemo as Memo | undefined)?.next; }
  } catch (e) { console.error('updates:', (e as Error).message); }
  askUpdates = startedBefore && typeof settings.values.updates !== 'boolean';
  setTimeout(() => void updates?.tick(), server ? 500 : 30_000);
  setInterval(() => void updates?.tick(), 3_600_000);
}
ipcMain.handle('update', async (e, action: UpdateAction): Promise<Reply> => {
  if (e.sender !== win?.webContents || !updates) return { ok: false, error: 'Недопустимый вызов' };
  try { return { ok: true, value: await updates.act(action) }; } catch (err) { return { ok: false, error: errorRu(err) }; }
});

// ── menu ──
const cmd = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({ label, ...(accelerator ? { accelerator: accelerator.replace('Cmd', 'CmdOrCtrl') } : {}), click: () => win?.webContents.send('menu', id) });
const sep: MenuItemConstructorOptions = { type: 'separator' };
const donate: MenuItemConstructorOptions = { label: 'Поддержать разработчика…', click: () => void shell.openExternal(DONATE) };
const checkItem = (): MenuItemConstructorOptions[] => (updates ? [cmd('Проверить обновления…', 'checkUpdates')] : []);
function buildMenu(): void {
  const recent = settings.recent.filter((f) => existsSync(f)).map((f): MenuItemConstructorOptions => ({ label: basename(f), toolTip: f, click: () => void openAndSend(f) }));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: 'Родослов', submenu: [{ role: 'about', label: 'О программе «Родослов»' }, ...checkItem(), donate, sep, cmd('Настройки…', 'settings', 'Cmd+,'), sep, { role: 'hide', label: 'Скрыть «Родослов»' }, { role: 'hideOthers', label: 'Скрыть остальные' }, { role: 'unhide', label: 'Показать все' }, sep, { role: 'quit', label: 'Завершить «Родослов»' }] } satisfies MenuItemConstructorOptions] : []),
    { label: 'Файл', submenu: [
      cmd('Новый…', 'new', 'Cmd+Shift+N'), cmd('Открыть…', 'open', 'Cmd+O'), { label: 'Недавние', submenu: recent.length ? recent : [{ label: 'Пусто', enabled: false }] }, sep,
      cmd('Сохранить', 'save', 'Cmd+S'), cmd('Сохранить как…', 'saveAs', 'Cmd+Shift+S'), cmd('Сохранить вместе с документами (.rodo)…', 'toRodo'), cmd('Экспорт в .atdb…', 'exportAtdb'), cmd('Сохранить отфильтрованных как…', 'saveFiltered'), sep,
      cmd('Объединить с другим файлом…', 'mergeFiles'), cmd('Добавить данные из файла…', 'addFrom'), cmd('Импорт GEDCOM…', 'importGedcom'), cmd('Экспорт GEDCOM…', 'exportGedcom'), sep,
      cmd('Создать архив…', 'archive'), cmd('Восстановить из архива…', 'restore'), sep, cmd('Печать и PDF…', 'print', 'Cmd+P'), sep, cmd('Закрыть файл', 'closeFile', 'Cmd+Shift+W'),
      ...(isMac ? [{ role: 'close', label: 'Закрыть окно' } as MenuItemConstructorOptions] : [sep, cmd('Настройки…', 'settings', 'Cmd+,'), sep, { role: 'quit', label: 'Выход' } as MenuItemConstructorOptions]),
    ] },
    { label: 'Правка', submenu: [cmd('Отменить', 'undo', 'Cmd+Z'), cmd('Повторить', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'), cmd('История изменений…', 'history'), sep, { role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' }, { role: 'paste', label: 'Вставить' }, { role: 'selectAll', label: 'Выбрать всё' }, sep, cmd('Найти…', 'palette', 'Cmd+K'), cmd('Поиск в списке', 'find', 'Cmd+F')] },
    { label: 'Добавить', submenu: [cmd('Человека…', 'addPerson', 'Cmd+N'), cmd('Событие…', 'addEvent', 'Cmd+E'), cmd('Документ…', 'addDocument', 'Cmd+D'), cmd('Место…', 'addPlace'), cmd('Источник…', 'addSource'), cmd('Род…', 'addClan'), cmd('Задачу…', 'addTask')] },
    { label: 'Вид', submenu: [cmd('Люди', 'go:people', 'Cmd+1'), cmd('Древо', 'go:tree', 'Cmd+2'), cmd('События', 'go:events', 'Cmd+3'), cmd('Документы', 'go:documents', 'Cmd+4'), cmd('Места', 'go:places', 'Cmd+5'), cmd('Источники', 'go:sources', 'Cmd+6'), cmd('Роды', 'go:clans', 'Cmd+7'), cmd('Задачи', 'go:tasks', 'Cmd+8'), cmd('Отчёты', 'go:reports', 'Cmd+9'), cmd('Замечания', 'go:checks', 'Cmd+0'), sep, cmd('Свернуть всё древо', 'treeFold'), cmd('Развернуть всё древо', 'treeUnfold'), sep, cmd('Назад', 'back', 'Cmd+['), cmd('Вперёд', 'forward', 'Cmd+]'), sep, { role: 'togglefullscreen', label: 'Во весь экран' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions])] },
    { label: 'Инструменты', submenu: [cmd('Степень родства…', 'kinship'), cmd('Поиск дублей', 'go:duplicates'), cmd('Типы событий и поля…', 'schema'), cmd('Календарь памятных дат', 'go:calendar')] },
    isMac ? { role: 'windowMenu', label: 'Окно' } : { label: 'Справка', submenu: [{ label: 'О программе «Родослов»', click: () => void dialog.showMessageBox(win!, { type: 'info', message: 'Родослов', detail: `Версия ${app.getVersion()}` }) }, ...checkItem(), donate] },
  ]));
}
async function openAndSend(file: string): Promise<void> {
  const job = queue.then(async () => {
    try {
      const s = await openPath(file);
      if (s) win?.webContents.send('state', s);
    } catch (e) {
      if (win) await dialog.showMessageBox(win, { type: 'error', message: errorRu(e) });
    }
  });
  queue = job;
  await job;
}

// ── window ──
function createWindow(): void {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 940, minHeight: 600, title: 'Родослов', ...(isMac ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 18 } } : {}),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1b19' : '#faf9f6',
    webPreferences: { preload: join(import.meta.dirname, '../preload/preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!doc && !cardOpen) return;
    e.preventDefault();
    queue = queue.then(async () => {
      try {
        if (await closeCurrent()) { win?.destroy(); if (quitting) app.quit(); } else quitting = false;
      } catch (err) {
        quitting = false;
        if (win) await dialog.showMessageBox(win, { type: 'error', message: errorRu(err) });
      }
    });
  });
  win.on('closed', () => { win = null; });
  void win.loadFile(RENDERER);
}

app.on('open-file', (e, path) => {
  e.preventDefault();
  if (win && !win.webContents.isLoading()) void openAndSend(path);
  else pendingFile = path;
});
const treeIn = (args: readonly string[], cwd: string): string | null => {
  const arg = args.find((a) => /\.(atdb|rodo)$/i.test(a));
  if (!arg) return null;
  // file managers on Linux hand over file:// addresses
  let path: string;
  try { path = arg.startsWith('file://') ? fileURLToPath(arg) : resolve(cwd, arg); } catch { return null; }
  return existsSync(path) ? path : null;
};
// Windows and Linux start the program once more for every file opened from a folder
app.on('second-instance', (_e, argv, cwd) => {
  const f = treeIn(argv.slice(1), cwd);
  if (win?.isMinimized()) win.restore();
  win?.show();
  if (!f) return;
  if (win && !win.webContents.isLoading()) void openAndSend(f);
  else pendingFile = f;
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { void api.mergeClose().finally(() => app.quit()); });

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(() => {
  settings = loadSettings();
  const startedBefore = typeof settings.values.signatureId === 'string';
  pendingFile = treeIn(process.argv.slice(1), process.cwd()) ?? pendingFile;
  // the window never talks to the network; only the check for new versions does, in a session of its own
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  protocol.handle('rodoslov-doc', async (req) => {
    const stored = decodeURIComponent(new URL(req.url).pathname.slice(1));
    const open = { 'Access-Control-Allow-Origin': '*' };
    const got = await doc?.scans.shown(stored).catch(() => null);
    if (!got) {
      const small = doc?.preview(stored);
      return small ? new Response(Buffer.from(small), { headers: { ...open, 'Content-Type': 'image/jpeg' } }) : new Response('not found', { status: 404 });
    }
    if ('bytes' in got) return new Response(new Uint8Array(got.bytes), { headers: { ...open, ...(got.type ? { 'Content-Type': got.type } : {}) } });
    const r = await net.fetch(pathToFileURL(got.file).href);
    // the tree draws photos on a canvas, which needs CORS; the scheme exists only inside this app
    const headers = new Headers(r.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(r.body, { status: r.status, headers });
  });
  startUpdates(startedBefore);
  buildMenu();
  createWindow();
  switchAssistant();
  // after an update Gemini's copy of the app must follow
  if (isMac && app.isPackaged && !process.env.RODOSLOV_USER_DATA && geminiPrepared(homedir())) void readyGemini().catch((e: Error) => console.error('gemini:', e.message));
});
