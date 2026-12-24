import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';
import { expect, test } from 'vitest';
import { inventedTree } from '../helpers/invented.ts';
import { crash, removeDir } from '../helpers/kill.ts';

const REPO = resolve(import.meta.dirname, '../..');

test('damaged settings that cannot be written either do not keep the tree from opening', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rodoslov-settings-'));
  const t = await inventedTree(dir);
  await t.d.save();
  await t.d.close(false);
  const user = join(dir, 'user');
  // a folder in the place of the file being written: as good as a full disk
  mkdirSync(join(user, 'settings.json.tmp'), { recursive: true });
  writeFileSync(join(user, 'settings.json'), '{"recent": [');
  const app = await _electron.launch({ args: [REPO, t.file], env: { ...process.env, RODOSLOV_USER_DATA: user } as Record<string, string> });
  try {
    const w = await app.firstWindow();
    w.setDefaultTimeout(6000);
    await w.locator('.shell .cell-name').first().waitFor();
    expect(readdirSync(user).some((n) => n.startsWith('settings.json.damaged-'))).toBe(true);
  } finally { crash(app.process().pid!); removeDir(dir); }
}, 60000);
