import { createWriteStream } from 'node:fs';
import { mkdir, readdir, realpath, stat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import type { Entry, ZipFile } from 'yauzl';
import yazl from 'yazl';
import { diskName } from '../platform.ts';

/** Packs files and folders without compression: scans are compressed already. Links are replaced with what they lead to. */
export async function pack(zip: string, items: readonly { path: string; name: string }[]): Promise<void> {
  const out = new yazl.ZipFile();
  const add = async (path: string, name: string, inside: readonly string[]): Promise<void> => {
    const s = await stat(path).catch(() => null);
    // a dead link has nothing to take
    if (!s) return;
    if (s.isFile()) { out.addFile(path, name, { compress: false }); return; }
    if (!s.isDirectory()) return;
    const real = await realpath(path);
    if (inside.includes(real)) return;
    out.addEmptyDirectory(name);
    for (const n of await readdir(path)) await add(join(path, n), `${name}/${n}`, [...inside, real]);
  };
  for (const i of items) await add(i.path, i.name, []);
  const failed = new Promise<never>((_ok, fail) => { out.on('error', fail); });
  const written = pipeline(out.outputStream, createWriteStream(zip, { flags: 'wx' }));
  out.end();
  await Promise.race([written, failed]);
}

const CP866 = new TextDecoder('ibm866');
/** Programs often forget to say that names are UTF-8; what is not UTF-8 came from a Russian Windows. */
function nameOf(raw: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return CP866.decode(raw); }
}

/** Unpacks into a folder. Links and names leading outside are left out: the archive may come from anybody. */
export async function unpack(zip: string, dir: string): Promise<void> {
  const root = resolve(dir);
  const file = await new Promise<ZipFile>((ok, fail) => { yauzl.open(zip, { lazyEntries: true, decodeStrings: false, autoClose: true }, (e, z) => (e ? fail(e) : ok(z))); });
  const one = async (e: Entry): Promise<void> => {
    const name = diskName(nameOf(e.fileName as unknown as Buffer).replaceAll('\\', '/'));
    const isLink = ((e.externalFileAttributes >>> 16) & 0o170000) === 0o120000;
    const to = resolve(root, name);
    // macOS puts file attributes beside the files as "._name"
    if (isLink || name.startsWith('__MACOSX/') || /(^|\/)\._[^/]*$/.test(name) || !to.startsWith(root + sep)) return;
    if (name.endsWith('/')) { await mkdir(to, { recursive: true }); return; }
    await mkdir(dirname(to), { recursive: true });
    const from = await new Promise<NodeJS.ReadableStream>((ok, fail) => { file.openReadStream(e, (err, s) => (err ? fail(err) : ok(s))); });
    await pipeline(from, createWriteStream(to));
  };
  await new Promise<void>((ok, fail) => {
    const stop = (e: unknown): void => { file.close(); fail(e as Error); };
    file.on('entry', (e: Entry) => { one(e).then(() => file.readEntry(), stop); });
    file.on('error', stop);
    file.on('end', () => ok());
    file.readEntry();
  });
}
