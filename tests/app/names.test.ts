import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const PLIST = 'node_modules/electron/dist/Electron.app/Contents/Info.plist';
/** Version 0.3.0 installs whatever it finds under the plain name, even a version that cannot start on its macOS. */
test.runIf(existsSync(PLIST))('the names of the Mac files tell when they need a macOS newer than 13', () => {
  const needs = Number(/<key>LSMinimumSystemVersion<\/key>\s*<string>(\d+)/.exec(readFileSync(PLIST, 'utf8'))?.[1]);
  const names = [...readFileSync('electron-builder.yml', 'utf8').matchAll(/artifactName: (Rodoslov-\$\{version\}\S*-\$\{arch\}(?:-mac)?\.\$\{ext\})/g)].map((m) => m[1]!).filter((n) => !n.includes('Setup'));
  const mark = needs > 13 ? `-macos${needs}` : '';
  expect(names).toEqual([`Rodoslov-\${version}${mark}-\${arch}-mac.\${ext}`, `Rodoslov-\${version}${mark}-\${arch}.\${ext}`]);
});
