import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { moveSync } from '../../core/platform.ts';

export interface ServerEntry { command: string; args: string[]; env: Record<string, string> }

/**
 * Where Claude Desktop keeps its config. On Windows the packaged version sees its own copy of AppData, and nothing
 * tells which version is in use, so both places count.
 */
export function claudeConfigs(home: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  const name = 'claude_desktop_config.json';
  if (platform !== 'win32') return [join(home, 'Library/Application Support/Claude', name)];
  const packages = join(env.LOCALAPPDATA ?? join(home, 'AppData/Local'), 'Packages');
  const packaged = (existsSync(packages) ? readdirSync(packages) : []).filter((p) => /^(Anthropic\.)?Claude_/i.test(p)).map((p) => join(packages, p, 'LocalCache/Roaming/Claude', name));
  const plain = join(env.APPDATA ?? join(home, 'AppData/Roaming'), 'Claude', name);
  return packaged.length > 0 && !existsSync(dirname(plain)) ? packaged : [plain, ...packaged];
}

/** Adds our server to Claude Desktop's config and leaves everything else in it as it was. */
export function addToClaude(path: string, entry: ServerEntry): void {
  const file = existsSync(path) ? realpathSync(path) : path;
  let config: Record<string, unknown> = {};
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    try { config = text.trim() ? (JSON.parse(text) as Record<string, unknown>) : {}; } catch { throw new Error('Файл настроек Claude повреждён, поэтому я его не трогаю.'); }
    if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error('Файл настроек Claude повреждён, поэтому я его не трогаю.');
    // the first copy is the one without us in it
    if (!existsSync(`${file}.before-rodoslov`)) copyFileSync(file, `${file}.before-rodoslov`, constants.COPYFILE_EXCL);
  }
  mkdirSync(dirname(file), { recursive: true });
  const servers = typeof config.mcpServers === 'object' && config.mcpServers !== null ? config.mcpServers : {};
  const tmp = `${file}.rodoslov-tmp`;
  writeFileSync(tmp, `${JSON.stringify({ ...config, mcpServers: { ...servers, rodoslov: entry } }, null, 2)}\n`, { mode: 0o600 });
  moveSync(tmp, file);
}
