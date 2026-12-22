import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TestRunner, afterAll } from 'vitest';

const here = import.meta.dirname;

/** Genery's sample tree and files saved by Genery itself: not ours to publish, see README, «Tests». */
export const PUSHKIN_ATDB = resolve(here, '../fixtures/genery/Pushkin.atdb');

/** The path of Genery's sample tree; where the files are absent, the test that asks for it is skipped. */
export function sampleTree(): string {
  if (!existsSync(PUSHKIN_ATDB)) TestRunner.getCurrentTest()?.context.skip('needs tests/fixtures/genery');
  return PUSHKIN_ATDB;
}

/**
 * A real family tree outside the repo, for tests that only count and compare: RODOSLOV_PRIVATE_TREE=/path/to/tree.atdb.
 * Unset: undefined, the tests are skipped. Set but missing: throws, so that a run meant to cover it cannot pass empty.
 */
export function privateTree(): string | undefined {
  const path = process.env.RODOSLOV_PRIVATE_TREE;
  if (path && !existsSync(path)) throw new Error(`RODOSLOV_PRIVATE_TREE is set but ${path} does not exist`);
  return path || undefined;
}

const made: string[] = [];
afterAll(async () => { for (const d of made.splice(0)) await rm(d, { recursive: true, force: true }); });

/** Removed when the test file is done. */
export async function makeTempDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'rodoslov-test-'));
  made.push(d);
  return d;
}
