import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { PUSHKIN_ATDB, makeTempDir, privateTree } from './fixtures.ts';

describe('fixture helpers', () => {
  it('points at the Genery sample', () => {
    expect(existsSync(PUSHKIN_ATDB)).toBe(true);
  });

  it('creates an empty temp dir', async () => {
    const dir = await makeTempDir();
    expect((await stat(dir)).isDirectory()).toBe(true);
  });

  it('has a private tree only when asked, and never a missing one', () => {
    const saved = process.env.RODOSLOV_PRIVATE_TREE;
    try {
      delete process.env.RODOSLOV_PRIVATE_TREE;
      expect(privateTree()).toBeUndefined();
      process.env.RODOSLOV_PRIVATE_TREE = '/nonexistent/tree.atdb';
      expect(() => privateTree()).toThrow(/RODOSLOV_PRIVATE_TREE is set but .* does not exist/);
    } finally {
      if (saved === undefined) delete process.env.RODOSLOV_PRIVATE_TREE;
      else process.env.RODOSLOV_PRIVATE_TREE = saved;
    }
  });
});
