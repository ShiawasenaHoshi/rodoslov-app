import yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';

const MAX_PLIST = 1_000_000;

/** The oldest macOS the app in this zip runs on, as its Info.plist says; null when it cannot be told. */
export async function minimumMac(path: string): Promise<string | null> {
  try {
    const zip = await new Promise<ZipFile>((ok, fail) => { yauzl.open(path, { lazyEntries: true, autoClose: false }, (e, z) => (e ? fail(e) : ok(z))); });
    try {
      const entry = await new Promise<Entry | null>((ok, fail) => {
        zip.on('entry', (e: Entry) => { if (/^[^/]+\.app\/Contents\/Info\.plist$/.test(e.fileName)) ok(e); else zip.readEntry(); });
        zip.on('end', () => ok(null));
        zip.on('error', fail);
        zip.readEntry();
      });
      if (!entry || entry.uncompressedSize > MAX_PLIST) return null;
      const bytes = await new Promise<Buffer>((ok, fail) => {
        zip.openReadStream(entry, (e, s) => {
          if (e) { fail(e); return; }
          const got: Buffer[] = [];
          s.on('data', (c: Buffer) => got.push(c)).on('error', fail).on('end', () => ok(Buffer.concat(got)));
        });
      });
      return /<key>LSMinimumSystemVersion<\/key>\s*<string>(\d+(?:\.\d+){0,2})<\/string>/.exec(bytes.toString('utf8'))?.[1] ?? null;
    } finally { zip.close(); }
  } catch (e) {
    console.error('updates:', (e as Error).message);
    return null;
  }
}
