import { existsSync, globSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Tests on files made by Genery need tests/fixtures/genery/, which is not in the repo (see README, «Tests»).
const withoutGenery = existsSync('tests/fixtures/genery/Pushkin.atdb') ? []
  : globSync('tests/**/*.ts').map((f) => f.replaceAll('\\', '/')).filter((f) => /PUSHKIN_ATDB|fixtures\/genery/.test(readFileSync(f, 'utf8')));
if (withoutGenery.length > 0) console.warn(`No tests/fixtures/genery: ${withoutGenery.length} test files are left out`);

export default defineConfig(({ mode }) => ({
  test: {
    include: ['tests/**/*.test.ts'],
    // the UI tests need a built app and a screen: `npm run test:ui`
    exclude: [...withoutGenery, ...(mode === 'ui' ? [] : ['tests/ui/**'])],
    // the disk of a Windows build server is at times several times slower than usual
    testTimeout: process.env.CI ? 60_000 : 20_000,
  },
}));
