import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { openAtdb } from '../../src/core/atdb/open.ts';
import { readGeneryLayer } from '../../src/core/atdb/read-layer.ts';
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

describe('rodoslov CLI journal commands', () => {
  it('set-text / history / undo / redo / set-favorite / export', async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    expect((await cli('import-atdb', sampleTree(), '--project', p)).code).toBe(0);
    const ins = await cli('inspect', '--project', p);
    expect(ins.code).toBe(0);
    expect(ins.json.journalOps).toBe(0);

    const h = openAtdb(join(p, 'atdb/work.atdb'));
    const guid = readGeneryLayer(h).persons[0]!.meta.guid;
    h.close();

    const denied = await cli('set-text', guid, '64', 'Тест', '--project', p);
    expect(denied.code).toBe(1);
    expect(denied.json.error.type).toBe('UsageError');
    expect(denied.json.error.message).toContain('--confirm');

    const set = await cli('set-text', guid, '64', 'Тест', '--project', p, '--confirm');
    expect(set.code).toBe(0);
    expect(set.json.op.kind).toBe('set-text');
    expect(set.json.op.actor).toBe('owner');

    const hist = await cli('history', '--project', p);
    expect(hist.json.ops.map((o: any) => o.id)).toEqual([set.json.op.id]);

    expect((await cli('undo', String(set.json.op.id), '--project', p)).json.error.type).toBe('UsageError');
    const un = await cli('undo', String(set.json.op.id), '--project', p, '--confirm');
    expect(un.code).toBe(0);
    expect(un.json.kind).toBe('undo');
    const re = await cli('redo', String(un.json.id), '--project', p, '--confirm');
    expect(re.code).toBe(0);
    expect(re.json.kind).toBe('redo');

    const fav = await cli('set-favorite', guid, 'on', '--project', p, '--confirm');
    expect(fav.code).toBe(0);
    expect(fav.json.op).not.toBeNull();
    const favAgain = await cli('set-favorite', guid, 'on', '--project', p, '--confirm');
    expect(favAgain.json.op).toBeNull();

    const clear = await cli('set-text', guid, '64', '--clear', '--project', p, '--confirm');
    expect(clear.json.op.kind).toBe('set-text');

    expect((await cli('redo', '1', '--project', p)).json.error.message).toContain('--confirm');
    expect((await cli('set-favorite', guid, 'off', '--project', p)).json.error.message).toContain('--confirm');
    for (const bad of [['set-favorite', 'zz', 'on'], ['set-text', 'zz', '64', 'x'], ['set-text', guid, '0', 'x'], ['set-text', guid, '-5', 'x'], ['set-text', guid, '', 'x'], ['set-text', guid, '64', 'x', '--clear']]) {
      const r = await cli(...bad, '--project', p, '--confirm');
      expect(r.code, bad.join(' ')).toBe(1);
      expect(r.json.error.type).toBe('UsageError');
    }

    const out = join(tmp, 'out.atdb');
    const exp = await cli('export-atdb', out, '--project', p);
    expect(exp.code).toBe(0);
    expect(exp.json.unchanged).toBe(false);
  });

  it("set-text: '--' allows a leading '-', and an empty text clears the value", async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    expect((await cli('import-atdb', sampleTree(), '--project', p)).code).toBe(0);
    const work = join(p, 'atdb/work.atdb');
    const h = openAtdb(work);
    const guid = readGeneryLayer(h).persons[0]!.meta.guid;
    h.close();
    const value = (): string | undefined => {
      const r = openAtdb(work);
      try {
        const row = r.db
          .prepare(
            'SELECT v.vstr FROM ValuesStr v JOIN Recs r ON r.rec_table = v.rec_table AND r.rec_id = v.rec_id WHERE v.f_id = 64 AND v.lang IS NULL AND hex(r.guid) = upper(?)',
          )
          .get(guid) as { vstr: string } | undefined;
        return row?.vstr;
      } finally {
        r.close();
      }
    };

    expect((await cli('set-text', guid, '64', '-dash', '--project', p, '--confirm')).json.error.type).toBe('UsageError');
    const dash = await cli('set-text', '--project', p, '--confirm', guid, '64', '--', '-dash');
    expect(dash.code).toBe(0);
    expect(value()).toBe('-dash');

    const cleared = await cli('set-text', guid, '64', '', '--project', p, '--confirm');
    expect(cleared.code).toBe(0);
    expect(cleared.json.op.kind).toBe('set-text');
    expect(value()).toBeUndefined();
  });

  it('documents -- and empty-text clearing in the usage text', async () => {
    const r = await cli('no-such-command');
    expect(r.json.error.message).toContain(" -- ");
    expect(r.json.error.message).toContain('empty <text>');
  });
});
