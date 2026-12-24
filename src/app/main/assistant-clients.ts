import { execFile } from 'node:child_process';
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { moveSync } from '../../core/platform.ts';

export interface ServerEntry { command: string; args: string[]; env?: Record<string, string> }

/**
 * Where Claude Desktop keeps its config. On Windows the packaged version sees its own copy of AppData, and nothing
 * tells which version is in use, so both places count.
 */
export function claudeConfigs(home: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  const name = 'claude_desktop_config.json';
  if (platform === 'darwin') return [join(home, 'Library/Application Support/Claude', name)];
  if (platform !== 'win32') return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude', name)];
  const packages = join(env.LOCALAPPDATA ?? join(home, 'AppData/Local'), 'Packages');
  const packaged = (existsSync(packages) ? readdirSync(packages) : []).filter((p) => /^(Anthropic\.)?Claude_/i.test(p)).map((p) => join(packages, p, 'LocalCache/Roaming/Claude', name));
  const plain = join(env.APPDATA ?? join(home, 'AppData/Roaming'), 'Claude', name);
  return packaged.length > 0 && !existsSync(dirname(plain)) ? packaged : [plain, ...packaged];
}

/** Adds our server to the `mcpServers` of a client's config and leaves everything else in it as it was. */
export function addServer(path: string, entry: ServerEntry, client: string): void {
  const file = existsSync(path) ? realpathSync(path) : path;
  let config: Record<string, unknown> = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    try { config = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { throw new Error(`Файл настроек ${client} повреждён, поэтому я его не трогаю.`); }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error(`Файл настроек ${client} повреждён, поэтому я его не трогаю.`);
    // the first copy is the one without us in it
    if (!existsSync(`${file}.before-rodoslov`)) copyFileSync(file, `${file}.before-rodoslov`, constants.COPYFILE_EXCL);
  }
  mkdirSync(dirname(file), { recursive: true });
  const servers = typeof config.mcpServers === 'object' && config.mcpServers !== null ? config.mcpServers : {};
  const tmp = `${file}.rodoslov-tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...config, mcpServers: { ...servers, rodoslov: entry } }, null, 2)}\n`, { mode: 0o600 });
  moveSync(tmp, file);
}

// ── Gemini for Mac ──
// Its sandbox runs nothing from /Applications but allows ~/.local, so the server gets its own copy of the app there.
// On APFS the copy is a clone and takes no space. Without the .app suffix Finder and Launch Services do not see it.
// It has no way in for other programs: the user adds the server in its window. An entry in ~/.gemini/config/mcp_config.json
// shows up after «@» there but is never started (seen in 1.156.8).
export const GEMINI_CONNECTORS = 'googlegemini://?target=customize';
const geminiDir = (home: string): string => join(home, '.local/share/rodoslov');
export const geminiLauncher = (home: string): string => join(geminiDir(home), 'rodoslov-assistant');
export const hasGemini = (home: string): boolean => ['/Applications', join(home, 'Applications')].some((d) => existsSync(join(d, 'Gemini.app')));
const run = promisify(execFile);
const quote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

/** Puts the copy and its launcher in place; does nothing when they are there for this version already. */
export async function prepareGemini(home: string, app: { bundle: string; exe: string; server: string; version: string; socket: string }): Promise<void> {
  const dir = geminiDir(home);
  const mark = join(dir, 'version');
  const stamp = `${app.version}\n${app.bundle}\n${app.socket}\nnamed\n`;
  if (existsSync(geminiLauncher(home)) && existsSync(mark) && readFileSync(mark, 'utf8') === stamp) return;
  mkdirSync(dir, { recursive: true });
  const fresh = join(dir, 'runtime.new');
  const runtime = join(dir, 'runtime');
  rmSync(fresh, { recursive: true, force: true });
  await run('/bin/cp', ['-Rc', app.bundle, fresh]);
  // a server started from the old copy keeps its open files
  rmSync(runtime, { recursive: true, force: true });
  renameSync(fresh, runtime);
  const inCopy = (path: string): string => quote(join(runtime, path.slice(app.bundle.length)));
  writeFileSync(geminiLauncher(home), `#!/bin/sh\n# Made by Rodoslov: lets Gemini for Mac talk to its window.\nexport ELECTRON_RUN_AS_NODE=1\nexport RODOSLOV_CLIENT=Gemini\nexport RODOSLOV_SOCKET=${quote(app.socket)}\nexec ${inCopy(app.exe)} ${inCopy(app.server)}\n`, { mode: 0o755 });
  // macOS checks a new copy on its first start, which takes seconds: longer than Gemini may wait
  const first = run(geminiLauncher(home), [], { timeout: 60_000 });
  first.child.stdin?.end();
  await first;
  writeFileSync(mark, stamp);
}
export const geminiPrepared = (home: string): boolean => existsSync(geminiLauncher(home));
