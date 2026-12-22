import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { computeSortKeys, parseGDate } from '../../src/core/atdb/dates.ts';
import { openAtdb } from '../../src/core/atdb/open.ts';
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

describe('rodoslov CLI person and event commands', () => {
  it('builds a family with a Julian birth, undoes the last op, exports with correct sort keys', async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    expect((await cli('import-atdb', sampleTree(), '--project', p)).code).toBe(0);
    const w = ['--project', p, '--confirm'];

    const child = (await cli('add-person', '--sex', 'm', '--surname', 'Иванов', '--name', 'Пётр', ...w)).json;
    const father = (await cli('add-person', '--sex', 'm', '--surname', 'Иванов', ...w)).json;
    const mother = (await cli('add-person', '--sex', 'f', '--surname', 'Иванова', ...w)).json;
    expect(child.guid).toMatch(/^[0-9a-f]{32}$/);
    const birth = (await cli('add-event', '1', '--date', 'ju:1877-04-12', ...w)).json;
    expect(birth.op.kind).toBe('create-event');
    for (const [g, role] of [[child.guid, '1'], [father.guid, '2'], [mother.guid, '3']] as const) {
      const r = await cli('add-participant', birth.guid, g, role, ...w);
      expect(r.code, JSON.stringify(r.json)).toBe(0);
    }
    expect((await cli('set-sex', child.guid, 'u', ...w)).json.op.kind).toBe('set-sex');
    expect((await cli('set-date', birth.guid, '1886', ...w)).code).toBe(0);
    const last = (await cli('set-date', birth.guid, 'ju:1877-04-12', ...w)).json.op;

    const hist = await cli('history', '--project', p);
    expect(hist.json.ops).toHaveLength(10);
    const un = await cli('undo', String(last.id), ...w);
    expect(un.code).toBe(0);
    expect(un.json.kind).toBe('undo');
    expect((await cli('set-date', birth.guid, 'ju:1877-04-12', ...w)).code).toBe(0);

    const out = join(tmp, 'out.atdb');
    const ex = await cli('export-atdb', out, '--project', p);
    expect(ex.code, JSON.stringify(ex.json)).toBe(0);

    const h = openAtdb(out);
    try {
      const rows = h.db.prepare('SELECT d,m,y,d2,m2,y2,calendar,calendar2,type,sort,sort2,sort3,sort4 FROM ValuesDates WHERE type NOT IN (8, 10)').all() as Record<string, number | null>[];
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) {
        const k = computeSortKeys({
          type: r.type ?? 0,
          first: { d: r.d!, m: r.m!, y: r.y! },
          second: { d: r.d2!, m: r.m2!, y: r.y2! },
          calendar: r.calendar ?? 0,
          calendar2: r.calendar2 ?? 0,
        });
        expect([r.sort, r.sort2, r.sort3, r.sort4]).toEqual([k.sort, k.sort2, k.sort3, k.sort4]);
      }
      const julian = parseGDate('ju:1877-04-12');
      expect(rows.some((r) => r.y === 1877 && r.calendar === julian.calendar)).toBe(true);
    } finally {
      h.close();
    }
  });

  it('rejects bad input with UsageError', async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    await cli('import-atdb', sampleTree(), '--project', p);
    const w = ['--project', p, '--confirm'];
    const noConfirm = await cli('add-person', '--sex', 'm', '--project', p);
    expect(noConfirm.json.error.message).toContain('--confirm');
    const badSex = await cli('add-person', '--sex', 'x', ...w);
    expect(badSex.code).toBe(1);
    expect(badSex.json.error.type).toBe('UsageError');
    const badDate = await cli('add-event', '1', '--date', 'garbage', ...w);
    expect(badDate.code).toBe(1);
    expect(badDate.json.error.type).toBe('UsageError');
    expect(badDate.json.error.message).toContain('garbage');
    expect((await cli('set-date', 'a'.repeat(32), ...w)).json.error.type).toBe('UsageError');
  });

  it('rejects options the command does not accept', async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    await cli('import-atdb', sampleTree(), '--project', p);
    const w = ['--project', p, '--confirm'];
    const g = 'a'.repeat(32);
    const lang = await cli('set-sex', g, 'm', '--lang', 'ru', ...w);
    expect(lang.code).toBe(1);
    expect(lang.json.error).toEqual(expect.objectContaining({ type: 'UsageError' }));
    expect(lang.json.error.message).toContain('unknown option --lang for set-sex');
    expect((await cli('add-event', '1', '--sex', 'm', ...w)).json.error.message).toContain('unknown option --sex for add-event');
    expect((await cli('delete-person', g, '--clear', ...w)).json.error.message).toContain('unknown option --clear for delete-person');
    expect((await cli('history', '--confirm', '--project', p)).json.error.message).toContain('unknown option --confirm for history');
    expect((await cli('history', '--project', p)).code).toBe(0);
  });

  it('accepts only plain positive integers for ids', async () => {
    const tmp = await makeTempDir();
    const p = join(tmp, 'p.rodoslov');
    await cli('import-atdb', sampleTree(), '--project', p);
    const w = ['--project', p, '--confirm'];
    for (const bad of ['1e0', '0x1', '1.0', '01', ' 1', '+1', '0']) {
      const r = await cli('add-event', bad, ...w);
      expect(r.json.error.type, bad).toBe('UsageError');
      expect(r.json.error.message, bad).toContain('<typeId> must be a positive integer');
    }
    expect((await cli('undo', '1e0', ...w)).json.error.type).toBe('UsageError');
    expect((await cli('add-event', '1', ...w)).code).toBe(0);
  });
});
