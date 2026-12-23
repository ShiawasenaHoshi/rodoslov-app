import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, protocol, session, shell } from 'electron';
import type { MenuItemConstructorOptions, WebContents } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, join, resolve, sep as sepPath } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callTool, Refusal } from '../../assistant/assistant.ts';
import type { AssistantHost } from '../../assistant/assistant.ts';
import { socketFor } from '../../assistant/socket-path.ts';
import { createArchive, importDocumentFile, listFiles, listSubfolders, makeRoomFor, restoreArchive } from '../../core/edit/files.ts';
import { diskName, moveSync } from '../../core/platform.ts';
import { sameFile } from '../../core/workspace/export.ts';
import type { Api, ApiName, AssistantNews, DocState, PageSize, Reply } from '../bridge.ts';
import { listenForAssistant } from './assistant-socket.ts';
import type { Answer } from './assistant-socket.ts';
import { addServer, claudeConfigs, GEMINI_CONNECTORS, geminiLauncher, geminiPrepared, hasGemini, prepareGemini } from './assistant-clients.ts';
import { OpenDocument } from './document.ts';
import { errorRu } from './errors-ru.ts';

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
  try {
    const s = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<Settings>;
    return { recent: Array.isArray(s.recent) ? s.recent : [], values: s.values ?? {} };
  } catch {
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

let win: BrowserWindow | null = null;
let doc: OpenDocument | null = null;
/** A file asked for (Finder, argv) before the window was ready. */
let pendingFile: string | null = null;
let quitting = false;
/** The window has a card with something typed into it. */
let cardOpen = false;
/** Folder of the .ged picked last. */
let gedcomDir: string | null = null;

function remember(file: string): void {
  settings.recent = [file, ...settings.recent.filter((f) => f !== file)].slice(0, 10);
  storeSettings();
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
const ATDB = [{ name: 'Файл древа', extensions: ['atdb'] }];

async function askOpen(filters = ATDB): Promise<string | null> {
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
    if (n === 0) await doc.save();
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
  for (const f of files) out.push(await importDocumentFile(d.file, f, sub, [...known, ...out]));
  return out;
}
function storedFile(stored: string): string {
  const p = need().filePath(stored);
  if (!p || !existsSync(p)) throw new Error('Файл документа не найден в папке документов.');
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
  async info() { return { version: app.getVersion(), recent: settings.recent.filter((f) => existsSync(f)), settings: settings.values }; },
  async setSetting(key, value) { settings.values[key] = value; storeSettings(); if (key === 'assistant') switchAssistant(); },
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
    for (const config of claudeConfigs(homedir())) addServer(config, { command: process.execPath, args: [MCP], env: { ELECTRON_RUN_AS_NODE: '1', RODOSLOV_SOCKET: socketPath() } }, 'Claude');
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
    const f = await askSave(join(app.getPath('documents'), 'Моё древо.atdb'), 'Файл древа', 'atdb');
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
  async save() { const d = need(); const s = await d.save(); deletions.delete(d); decorate(); return s; },
  async saveAs() {
    const d = need();
    const f = await askSave(d.file, 'Файл древа', 'atdb');
    if (!f) return null;
    if (await sameFile(f, d.file)) return api.save();
    await d.saveCopy(f);
    // the edits now live in the new file; the old one stays as it was last saved
    const next = await OpenDocument.open(f);
    await replaceWith(next, true);
    return next.state();
  },
  async saveFiltered(persons) {
    const d = need();
    const f = await askSave(near(`${basename(d.file, '.atdb')} (часть).atdb`), 'Файл древа', 'atdb');
    return f ? { file: f, ...(await d.saveFiltered(f, persons)) } : null;
  },
  async addFrom() {
    const d = need();
    const f = await askOpen();
    if (!f) return null;
    if (await sameFile(f, d.file)) throw new Error('Это тот же файл, который уже открыт.');
    const r = await d.addFrom(f);
    decorate();
    return r;
  },
  close: () => closeCurrent(),
  async apply(batch) { const r = await need().apply(batch); decorate(); return r; },
  async undo() { const s = await need().undo(); decorate(); return s; },
  async redo() { const s = await need().redo(); decorate(); return s; },
  async history() { return need().history(); },
  async pickDocuments(sub) {
    const d = need();
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
    return importAll(d, r.filePaths, sub);
  },
  async importDropped(paths, sub) { return importAll(need(), paths, sub); },
  async storedFiles() { return listFiles(need().file); },
  async setCardOpen(open) { cardOpen = open; },
  async subfolders() { return listSubfolders(need().file); },
  async openDocument(p) {
    const f = storedFile(p);
    // a tree received from someone else must not be able to start a program
    if (!/^\.(jpe?g|png|gif|webp|tiff?|bmp|heic|heif|avif|svg|djvu?|pdf|txt|rtf|md|csv|docx?|odt|xlsx?|ods|pptx?|odp|pages|numbers|key|epub|fb2|mp3|m4a|wav|aac|flac|ogg|opus|aiff?|mp4|m4v|mov|avi|mkv|webm|3gp)$/i.test(extname(f))) { shell.showItemInFolder(f); return; }
    const err = await shell.openPath(f);
    if (err) throw new Error('Не нашлось программы, чтобы открыть этот файл.');
  },
  async revealDocument(p) { shell.showItemInFolder(storedFile(p)); },
  async archive() {
    const d = need();
    const day = new Date().toISOString().slice(0, 10);
    const f = await askSave(near(`${basename(d.file, '.atdb')} ${day}.zip`), 'Архив', 'zip');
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
      const to = need().filePath(stored);
      if (!from || !to || !from.startsWith(gedcomDir + sepPath) || !existsSync(from) || !(await realpath(from)).startsWith((await realpath(gedcomDir!)) + sepPath)) { missing.push(original); continue; }
      if (existsSync(to)) { if (!(await readFile(from)).equals(await readFile(to))) missing.push(original); continue; }
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to, 1);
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
function hostFor(d: OpenDocument, gone: AbortSignal): AssistantHost {
  const after = (state: DocState, text: string): void => { decorate(); tell({ state, text }); };
  return {
    model: () => d.model(),
    file: () => ({ name: basename(d.file), dirty: d.dirty, undo: d.lastEdit() }),
    canEdit: () => access() === 'edit',
    busy: () => cardOpen,
    async confirm(question, detail) {
      const n = deletions.get(d) ?? 0;
      const end = AbortSignal.any([gone, AbortSignal.timeout(CONFIRM_WITHIN)]);
      if (win?.isMinimized()) win.restore();
      win?.show();
      const yes = (await choose(question, n > 0 ? `${detail}\n\nС прошлого сохранения помощник удалял записи, раз: ${n}. Что именно, видно в «Правка → История изменений».` : detail, ['Нет', 'Да'], 0, end)) === 1;
      if (end.aborted) throw new Refusal('Пользователь не ответил на вопрос в окне Родослова. Ничего не сделано.');
      if (!yes) throw new Refusal('Пользователь ответил «Нет». Ничего не сделано.');
    },
    async apply(summary, edits) { const { state, refs } = await d.apply({ summary, edits }, 'agent'); if (edits.some((e) => e.op === 'delete')) deletions.set(d, (deletions.get(d) ?? 0) + 1); after(state, summary); return refs; },
    async undo() { after(await d.undo(), 'Помощник отменил свою правку'); },
    async save() {
      deletions.delete(d);
      after(await d.save(), 'Помощник сохранил файл');
    },
    show(table, guid) { tell({ show: { table, guid } }); if (win?.isMinimized()) win.restore(); win?.show(); },
  };
}
/** Edits with deletions made by the assistant since the last save. */
const deletions = new WeakMap<OpenDocument, number>();
const ANSWER_WITHIN = 45_000;
/** A question nobody answers must not stay on the screen after the client has given up. */
const CONFIRM_WITHIN = 120_000;
async function answerAssistant(tool: string, args: unknown, gone: AbortSignal): Promise<Answer> {
  // just started by the assistant itself: the last file is still being opened
  while (!doc && Date.now() - started < 12_000) await new Promise((r) => setTimeout(r, 200));
  let state: 'waiting' | 'running' | 'late' = 'waiting';
  const run = queue.then(async (): Promise<Answer> => {
    if (state === 'late' || gone.aborted) return { ok: false, text: '' };
    state = 'running';
    try {
      if (access() === 'off') throw new Error('Помощник выключен в настройках Родослова.');
      if (!doc) throw new Error('В Родослове не открыт ни один файл. Попросите пользователя открыть древо.');
      return { ok: true, text: await callTool(hostFor(doc, gone), tool, args) };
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

// ── menu ──
const cmd = (label: string, id: string, accelerator?: string): MenuItemConstructorOptions => ({ label, ...(accelerator ? { accelerator: accelerator.replace('Cmd', 'CmdOrCtrl') } : {}), click: () => win?.webContents.send('menu', id) });
const sep: MenuItemConstructorOptions = { type: 'separator' };
const donate: MenuItemConstructorOptions = { label: 'Поддержать разработчика…', click: () => void shell.openExternal(DONATE) };
function buildMenu(): void {
  const recent = settings.recent.filter((f) => existsSync(f)).map((f): MenuItemConstructorOptions => ({ label: basename(f), toolTip: f, click: () => void openAndSend(f) }));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(isMac ? [{ label: 'Родослов', submenu: [{ role: 'about', label: 'О программе «Родослов»' }, donate, sep, cmd('Настройки…', 'settings', 'Cmd+,'), sep, { role: 'hide', label: 'Скрыть «Родослов»' }, { role: 'hideOthers', label: 'Скрыть остальные' }, { role: 'unhide', label: 'Показать все' }, sep, { role: 'quit', label: 'Завершить «Родослов»' }] } satisfies MenuItemConstructorOptions] : []),
    { label: 'Файл', submenu: [
      cmd('Новый…', 'new', 'Cmd+Shift+N'), cmd('Открыть…', 'open', 'Cmd+O'), { label: 'Недавние', submenu: recent.length ? recent : [{ label: 'Пусто', enabled: false }] }, sep,
      cmd('Сохранить', 'save', 'Cmd+S'), cmd('Сохранить как…', 'saveAs', 'Cmd+Shift+S'), cmd('Сохранить отфильтрованных как…', 'saveFiltered'), sep,
      cmd('Добавить данные из файла…', 'addFrom'), cmd('Импорт GEDCOM…', 'importGedcom'), cmd('Экспорт GEDCOM…', 'exportGedcom'), sep,
      cmd('Создать архив…', 'archive'), cmd('Восстановить из архива…', 'restore'), sep, cmd('Печать и PDF…', 'print', 'Cmd+P'), sep, cmd('Закрыть файл', 'closeFile', 'Cmd+Shift+W'),
      ...(isMac ? [{ role: 'close', label: 'Закрыть окно' } as MenuItemConstructorOptions] : [sep, cmd('Настройки…', 'settings', 'Cmd+,'), sep, { role: 'quit', label: 'Выход' } as MenuItemConstructorOptions]),
    ] },
    { label: 'Правка', submenu: [cmd('Отменить', 'undo', 'Cmd+Z'), cmd('Повторить', 'redo', isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y'), cmd('История изменений…', 'history'), sep, { role: 'cut', label: 'Вырезать' }, { role: 'copy', label: 'Копировать' }, { role: 'paste', label: 'Вставить' }, { role: 'selectAll', label: 'Выбрать всё' }, sep, cmd('Найти…', 'palette', 'Cmd+K'), cmd('Поиск в списке', 'find', 'Cmd+F')] },
    { label: 'Добавить', submenu: [cmd('Человека…', 'addPerson', 'Cmd+N'), cmd('Событие…', 'addEvent', 'Cmd+E'), cmd('Документ…', 'addDocument', 'Cmd+D'), cmd('Место…', 'addPlace'), cmd('Источник…', 'addSource'), cmd('Род…', 'addClan'), cmd('Задачу…', 'addTask')] },
    { label: 'Вид', submenu: [cmd('Люди', 'go:people', 'Cmd+1'), cmd('Древо', 'go:tree', 'Cmd+2'), cmd('События', 'go:events', 'Cmd+3'), cmd('Документы', 'go:documents', 'Cmd+4'), cmd('Места', 'go:places', 'Cmd+5'), cmd('Источники', 'go:sources', 'Cmd+6'), cmd('Роды', 'go:clans', 'Cmd+7'), cmd('Задачи', 'go:tasks', 'Cmd+8'), cmd('Отчёты', 'go:reports', 'Cmd+9'), cmd('Замечания', 'go:checks', 'Cmd+0'), sep, cmd('Свернуть всё древо', 'treeFold'), cmd('Развернуть всё древо', 'treeUnfold'), sep, cmd('Назад', 'back', 'Cmd+['), cmd('Вперёд', 'forward', 'Cmd+]'), sep, { role: 'togglefullscreen', label: 'Во весь экран' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' } as MenuItemConstructorOptions])] },
    { label: 'Инструменты', submenu: [cmd('Степень родства…', 'kinship'), cmd('Поиск дублей', 'go:duplicates'), cmd('Типы событий и поля…', 'schema'), cmd('Календарь памятных дат', 'go:calendar')] },
    isMac ? { role: 'windowMenu', label: 'Окно' } : { label: 'Справка', submenu: [{ label: 'О программе «Родослов»', click: () => void dialog.showMessageBox(win!, { type: 'info', message: 'Родослов', detail: `Версия ${app.getVersion()}` }) }, donate] },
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
    if (!doc) return;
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
  const arg = args.find((a) => a.toLowerCase().endsWith('.atdb'));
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
app.on('window-all-closed', () => app.quit());

if (!app.requestSingleInstanceLock()) app.quit();
else void app.whenReady().then(() => {
  settings = loadSettings();
  pendingFile = treeIn(process.argv.slice(1), process.cwd()) ?? pendingFile;
  // the app never talks to the network
  session.defaultSession.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) }));
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  protocol.handle('rodoslov-doc', async (req) => {
    const stored = decodeURIComponent(new URL(req.url).pathname.slice(1));
    const p = doc?.filePath(stored);
    if (!p || !existsSync(p)) {
      const small = doc?.preview(stored);
      return small ? new Response(Buffer.from(small), { headers: { 'Content-Type': 'image/jpeg', 'Access-Control-Allow-Origin': '*' } }) : new Response('not found', { status: 404 });
    }
    const r = await net.fetch(pathToFileURL(p).href);
    // the tree draws photos on a canvas, which needs CORS; the scheme exists only inside this app
    const headers = new Headers(r.headers);
    headers.set('Access-Control-Allow-Origin', '*');
    return new Response(r.body, { status: r.status, headers });
  });
  buildMenu();
  createWindow();
  switchAssistant();
  // after an update Gemini's copy of the app must follow
  if (isMac && app.isPackaged && !process.env.RODOSLOV_USER_DATA && geminiPrepared(homedir())) void readyGemini().catch((e: Error) => console.error('gemini:', e.message));
});
