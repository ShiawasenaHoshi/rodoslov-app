import { existsSync, globSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';

// Tests on files made by Genery need tests/fixtures/genery/, which is not in the repo (see README, «Tests»).
const withoutGenery = existsSync('tests/fixtures/genery/Pushkin.atdb') ? []
  : globSync('tests/**/*.ts').filter((f) => /PUSHKIN_ATDB|fixtures\/genery/.test(readFileSync(f, 'utf8')));
if (withoutGenery.length > 0) console.warn(`No tests/fixtures/genery: ${withoutGenery.length} test files are left out`);

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // the UI tests need a built app and a screen: `npm run test:ui`
    exclude: [...withoutGenery, ...(process.env.RODOSLOV_UI ? [] : ['tests/ui/**'])],
    testTimeout: 20000,
  },
});
