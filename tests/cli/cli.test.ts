import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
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

describe('rodoslov CLI', () => {
  it('imports, inspects and exports with identical SHA-256', async () => {
    const tmp = await makeTempDir();
    const project = join(tmp, 'p.rodoslov');

    const imp = await cli('import-atdb', sampleTree(), '--project', project);
    expect(imp.code).toBe(0);
    expect(imp.json.project).toBe(project);

    const ins = await cli('inspect', '--project', project);
    expect(ins.code).toBe(0);
    expect(ins.json.inventory.tableCounts.Persons).toBe(53);
    expect(ins.json.layerCounts.persons).toBe(53);

    const out = join(tmp, 'out.atdb');
    const exp = await cli('export-atdb', out, '--project', project);
    expect(exp.code).toBe(0);
    expect(exp.json.sha256).toBe(imp.json.base.sha256);
    expect(exp.json.unchanged).toBe(true);
  });

  it('reports errors as JSON with exit code 1', async () => {
    const tmp = await makeTempDir();
    const bad = await cli('inspect', '--project', join(tmp, 'missing'));
    expect(bad.code).toBe(1);
    expect(bad.json.error.type).toBe('ProjectError');

    const usage = await cli('frobnicate');
    expect(usage.code).toBe(1);
    expect(usage.json.error.type).toBe('UsageError');

    const bogus = await cli('inspect', '--bogus', '--project', join(tmp, 'x'));
    expect(bogus.code).toBe(1);
    expect(bogus.json.error.type).toBe('UsageError');

    const noValue = await cli('inspect', '--project');
    expect(noValue.code).toBe(1);
    expect(noValue.json.error.type).toBe('UsageError');
  });
});
