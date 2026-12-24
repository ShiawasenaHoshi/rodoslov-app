import { execFile } from 'node:child_process';
import { copyFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { sampleTree, makeTempDir } from '../helpers/fixtures.ts';

const run = promisify(execFile);
const MAIN = resolve(import.meta.dirname, '../../src/cli/main.ts');

async function cli(...args: string[]): Promise<{ code: number; json: any }> {
  try {
    const { stdout } = await run(process.execPath, [MAIN, ...args]);
    return { code: 0, json: JSON.parse(stdout) };
  } catch (e: any) {
    return { code: e.code as number, json: JSON.parse(e.stdout as string) };
  }
}

describe('rodoslov open / --file / save / close', () => {
  it('leaves .rodo files to the window, where changes are signed', async () => {
    for (const args of [['open', 'x.rodo'], ['save', 'x.rodo'], ['close', 'x.rodo'], ['add-person', '--sex', 'm', '--file', 'x.rodo', '--confirm']]) expect((await cli(...args)).json.error.message).toMatch(/edits \.atdb files only/);
  });
  it('edits an opened file in place', async () => {
    const file = join(await makeTempDir(), 'Pushkin.atdb');
    await copyFile(sampleTree(), file);
    expect((await cli('add-person', '--sex', 'm', '--file', file, '--confirm')).json.error.message).toMatch(/not open/);
    const opened = await cli('open', file);
    expect(opened.code).toBe(0);
    expect(opened.json).toMatchObject({ file, resumed: false });
    const added = await cli('add-person', '--sex', 'm', '--surname', 'Тестов', '--file', file, '--confirm');
    expect(added.code).toBe(0);
    expect((await cli('history', '--file', file)).json.ops).toHaveLength(1);
    expect((await cli('add-person', '--sex', 'm', '--file', file, '--project', file, '--confirm')).code).toBe(1);
    await writeFile(`${file}.~lock`, '0123456789ABCDEF0123456789ABCDEF/genery-user');
    const refused = await cli('save', file);
    expect(refused.code).toBe(1);
    expect(refused.json.error.message).toMatch(/being edited by user "genery-user"/);
    const saved = await cli('save', file, '--force');
    expect(saved.code).toBe(0);
    expect(saved.json.bak).toBe(`${file}.bak`);
    const db = new DatabaseSync(file, { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM Persons').get()).toEqual({ n: 54 });
    db.close();
    expect((await cli('close', file)).json).toEqual({ file, unsaved: false });
    expect(existsSync(`${file}.~lock`)).toBe(true); // somebody else's lock stays
  });
});
