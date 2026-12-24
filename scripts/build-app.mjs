// Bundles main, preload and renderer into dist-app/.
import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';
import { build as vite } from 'vite';

const out = 'dist-app';
await rm(out, { recursive: true, force: true });
const common = { bundle: true, platform: 'node', external: ['electron'], logLevel: 'warning', target: 'node24' };
await build({ ...common, entryPoints: ['src/app/main/main.ts'], outfile: `${out}/main/main.mjs`, format: 'esm',
  // CommonJS libraries inside the bundle load Node's modules with require
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } });
await build({ ...common, entryPoints: ['src/app/preload/preload.ts'], outfile: `${out}/preload/preload.cjs`, format: 'cjs' });
await build({ ...common, entryPoints: ['src/mcp/server.ts'], outfile: `${out}/mcp/server.cjs`, format: 'cjs' });
// started from its text: a worker cannot be started by a path inside the app's archive
await build({ ...common, entryPoints: ['src/core/rodo/jxl-worker.ts'], outfile: `${out}/main/jxl-worker.cjs`, format: 'cjs' });
await vite({ configFile: 'vite.config.ts', logLevel: 'warn' });
await cp('assets/empty.atdb', `${out}/assets/empty.atdb`);
await cp('assets/jxl.wasm', `${out}/assets/jxl.wasm`);
