import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface ServerEntry { command: string; args: string[]; env: Record<string, string> }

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
  renameSync(tmp, file);
}
