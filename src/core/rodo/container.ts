import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import type { Entry, ZipFile, ZipFileOptions } from 'yauzl';
import yazl from 'yazl';
import { cleanPath, pathKey, staysInside } from '../../model/paths.ts';
import { sha256File } from '../hash.ts';
import { sweep } from '../platform.ts';
import { ProjectError } from '../project/errors.ts';
import { packJpeg, unpackJpeg } from './packer.ts';
import { README } from './readme.ts';
import { FORMAT_VERSION } from './schema.ts';

/** The `.rodo` file: a zip with the tree, its scans and a list of them. See docs/design/format.md. */

const README_ENTRY = 'READ-ME-FIRST.txt';
const MANIFEST = 'manifest.json';
const TREE = 'tree.sqlite';
const SEAL = 'seal.txt';

export interface StoredFile {
  /** Path the documents name, with "/". */
  path: string;
  /** Where in the zip; equal files share one entry. */
  entry: string;
  /** How the entry was made from the file; a reader that does not know it leaves the file alone. */
  codec: string;
  size: number;
  sha256: string;
}
export interface Manifest {
  format: 'rodoslov';
  version: number;
  /** The oldest program version of the format that may open the file. */
  minReader: number;
  /** Changes with every copy, stays with every save. */
  fileId: string;
  tree: { entry: string; sha256: string };
  files: StoredFile[];
}

/** A scan's bytes are in the file, but are no longer those that were put in. */
export class DamagedError extends ProjectError { override name = 'DamagedError'; }
/** The bytes of a damaged packed entry as they were found; there is nothing to restore from them, but they are not thrown away. */
const BROKEN = 'broken';

const collect = async (s: Readable): Promise<Buffer> => { const parts: Buffer[] = []; for await (const c of s) parts.push(c as Buffer); return Buffer.concat(parts); };

const HUGE = 512 * 1024 * 1024;
/** The list of scans is read into memory whole; two hundred thousand of them take less. */
const MOST_LIST = 64 * 1024 * 1024;
/** Many paths may name one entry, and an export writes a file for each. */
const MOST_REPEATED = 4 * HUGE;
/**
 * A small file made to fill the memory or the disk. The reader itself stops at the declared size, so that is what counts. A big video is
 * stored about as big as it is; only something made on purpose is both huge and a hundred times smaller inside, or has parts that overlap.
 */
const isBomb = (entries: readonly Entry[], fileSize: number): boolean =>
  entries.some((e) => e.uncompressedSize > HUGE && e.uncompressedSize > e.compressedSize * 100) || entries.reduce((n, e) => n + e.compressedSize, 0) > fileSize;

/** An open `.rodo` for reading; the entries stay readable while the file is replaced by a save. */
export class Container {
  readonly path: string;
  readonly manifest: Manifest;
  private readonly zip: ZipFile;
  private readonly entries: Map<string, Entry>;
  private readonly byPath: Map<string, StoredFile>;

  private constructor(path: string, zip: ZipFile, entries: Map<string, Entry>, manifest: Manifest) {
    this.path = path;
    this.zip = zip;
    this.entries = entries;
    this.manifest = manifest;
    this.byPath = new Map(manifest.files.map((f) => [pathKey(f.path), f]));
  }

  static async open(path: string): Promise<Container> {
    const bad = (why: string): ProjectError => new ProjectError(`${basename(path)} is not a whole .rodo file: ${why}`);
    const zip = await new Promise<ZipFile>((ok, fail) => { yauzl.open(path, { lazyEntries: true, autoClose: false }, (e, z) => (e ? fail(bad(e.message)) : ok(z))); });
    try {
      const entries = new Map<string, Entry>();
      await new Promise<void>((ok, fail) => {
        zip.on('entry', (e: Entry) => { entries.set(e.fileName, e); zip.readEntry(); });
        zip.on('error', (e: Error) => fail(bad(e.message)));
        zip.on('end', () => ok());
        zip.readEntry();
      });
      if (isBomb([...entries.values()], (await stat(path)).size)) throw bad('it would unpack into far more than a tree can hold');
      const head = entries.get(MANIFEST);
      if (!head) throw bad('no manifest');
      if (head.uncompressedSize > MOST_LIST || (entries.get(SEAL)?.uncompressedSize ?? 0) > HUGE) throw bad('its list of files is too long');
      const text = (await collect(await stream(zip, head))).toString('utf8');
      let m: Manifest;
      try { m = JSON.parse(text) as Manifest; } catch { throw bad('manifest is not JSON'); }
      if (m?.format !== 'rodoslov' || typeof m.minReader !== 'number') throw bad('manifest is not ours');
      if (m.minReader > FORMAT_VERSION) throw new ProjectError(`${basename(path)} was made by a newer version of Rodoslov (format ${m.version}); update the program`);
      if (!Array.isArray(m.files) || typeof m.tree?.entry !== 'string' || !entries.has(m.tree.entry)) throw bad('no tree');
      if (!m.files.every((f) => typeof f?.path === 'string' && typeof f.entry === 'string' && typeof f.codec === 'string' && typeof f.sha256 === 'string' && /^[0-9a-f]{64}$/.test(f.sha256) && typeof f.size === 'number')) throw bad('manifest is damaged');
      // paths become files on disk: the file may come from anybody
      if (!m.files.every((f) => staysInside(f.path))) throw bad('a path leads outside');
      const all = m.files.reduce((n, f) => n + (entries.get(f.entry)?.uncompressedSize ?? 0), 0);
      if (all > MOST_REPEATED && all > (await stat(path)).size * 100) throw bad('it would unpack into far more than a tree can hold');
      return new Container(path, zip, entries, m);
    } catch (e) {
      zip.close();
      throw e;
    }
  }
  close(): void { this.zip.close(); }

  file(stored: string): StoredFile | undefined { return this.byPath.get(pathKey(stored)); }
  /** Listed and in the zip. */
  has(stored: string): boolean { const f = this.file(stored); return f !== undefined && this.entries.has(f.entry); }
  async entry(name: string): Promise<Buffer | null> { const e = this.entries.get(name); return e ? collect(await stream(this.zip, e)) : null; }
  names(): string[] { return [...this.entries.keys()]; }
  stream(name: string): Promise<Readable> { return stream(this.zip, this.entries.get(name)!); }
  /** The bytes as they lie in the zip. */
  raw(name: string): Promise<Readable> { const e = this.entries.get(name)!; return stream(this.zip, e, e.compressionMethod === 0 ? {} : { decompress: false }); }
  info(name: string): { size: number; rawSize: number; packed: boolean } | null { const e = this.entries.get(name); return e ? { size: e.uncompressedSize, rawSize: e.compressedSize, packed: e.compressionMethod !== 0 } : null; }
  async readable(name: string): Promise<boolean> { try { for await (const c of await this.stream(name)) void c; return true; } catch { return false; } }

  async extractTree(to: string): Promise<{ sha256: string; seal: string | null }> {
    await pipeline(await this.stream(this.manifest.tree.entry), createWriteStream(to));
    return { sha256: await sha256File(to), seal: (await this.entry(SEAL))?.toString('utf8') ?? null };
  }
  /**
   * The file as it was put in, piece by piece: a video may be larger than memory. Ends with an error when it does not come back byte
   * for byte, so what was made of the pieces before that must go.
   */
  async *pieces(stored: string): AsyncGenerator<Buffer> {
    const f = this.file(stored);
    if (!f || !this.entries.has(f.entry)) throw new ProjectError(`${stored} is not in ${basename(this.path)}`);
    const damaged = (): DamagedError => new DamagedError(`${stored} is damaged inside ${basename(this.path)}`);
    if (f.codec === BROKEN) throw damaged();
    if (f.codec !== 'jxl' && f.codec !== 'none') throw new ProjectError(`${stored} is packed by a newer version of Rodoslov (${f.codec}); update the program`);
    const hash = createHash('sha256');
    if (f.codec === 'jxl') {
      let bytes: Buffer;
      try { bytes = (await this.entry(f.entry))!; } catch { throw damaged(); }
      const jpeg = await unpackJpeg(bytes).catch(() => null);
      if (!jpeg) throw damaged();
      const out = Buffer.from(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
      hash.update(out);
      yield out;
    } else {
      const source = (await this.stream(f.entry).catch(() => { throw damaged(); }))[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
      try {
        for (;;) {
          // only the reading is guarded: a full disk on the other end is not a damaged scan
          const r = await source.next().catch(() => { throw damaged(); });
          if (r.done) break;
          hash.update(r.value);
          yield r.value;
        }
      } finally { await source.return?.(); }
    }
    if (hash.digest('hex') !== f.sha256) throw damaged();
  }
  async original(stored: string): Promise<Buffer | null> {
    if (!this.has(stored)) return null;
    const parts: Buffer[] = [];
    for await (const p of this.pieces(stored)) parts.push(p);
    return Buffer.concat(parts);
  }
  async intact(stored: string): Promise<boolean> {
    if (!this.has(stored)) return false;
    try { for await (const p of this.pieces(stored)) void p; return true; } catch (e) { if (e instanceof DamagedError) return false; throw e; }
  }
}
const stream = (zip: ZipFile, e: Entry, opts: { decompress?: false } = {}): Promise<Readable> => new Promise((ok, fail) => { zip.openReadStream(e, opts as ZipFileOptions, (err, s) => (err ? fail(err) : ok(s))); });

/** A scan to put in: from a file on disk. */
export interface NewFile { path: string; from: string }
export interface PackPlan {
  tree: string;
  seal: string;
  fileId: string;
  /** Scans of an earlier `.rodo` that go on, under the paths `keep` gives; its unknown entries go too when `whole`. */
  old?: { container: Container; keep: (f: StoredFile) => readonly string[]; whole: boolean }[];
  add: readonly NewFile[];
  progress?: (done: number, all: number) => void;
}
const JPEG = /\.(jpe?g|jpe|jfif)$/i;
// these are packed already, deflate would only take time
const DENSE = /\.(jpe?g|jpe|jfif|png|webp|gif|heic|heif|avif|jxl|jp2|djvu?|zip|rar|7z|gz|docx|xlsx|pptx|odt|ods|odp|epub|mp3|m4a|aac|ogg|opus|flac|mp4|m4v|mov|mkv|webm)$/i;
/** From this many scans on speed matters more than the last 1.5 %. */
const MANY = 20;

type Broken = ReadonlyMap<Container, ReadonlySet<string>>;
class UnreadableEntry extends Error {}

/** Writes a new `.rodo` to `target`, which must not exist. One scan that cannot be read does not keep the tree from being saved. */
export async function writeContainer(target: string, plan: PackPlan): Promise<Manifest> {
  try { return await write(target, plan, new Map()); } catch (e) {
    if (!(e instanceof UnreadableEntry)) throw e;
    await rm(target, { force: true });
    const broken = new Map<Container, ReadonlySet<string>>();
    for (const { container } of plan.old ?? []) {
      const packed = container.names().filter((n) => container.info(n)!.packed);
      const fine = await each(packed, 4, (n) => container.readable(n));
      broken.set(container, new Set(packed.filter((_n, i) => !fine[i])));
    }
    return write(target, plan, broken);
  }
}
async function write(target: string, plan: PackPlan, broken: Broken): Promise<Manifest> {
  const work = await mkdtemp(join(tmpdir(), 'rodoslov-pack-'));
  try {
    const files: StoredFile[] = [];
    const taken = new Set<string>();
    const bySha = new Map<string, StoredFile>();
    const used = new Set<string>([README_ENTRY, MANIFEST, TREE, SEAL].map(pathKey));
    const freeEntry = (name: string): string => {
      const ext = extname(name), stem = name.slice(0, name.length - ext.length);
      let e = name;
      for (let n = 2; used.has(pathKey(e)); n++) e = `${stem} (${n})${ext}`;
      used.add(pathKey(e));
      return e;
    };
    const zip = new yazl.ZipFile();
    const failed = new Promise<never>((_ok, fail) => { zip.on('error', fail); });
    failed.catch(() => {});
    let roomy = true;
    const mayPack = (size: number): boolean => roomy && size <= HUGE;
    const lazy = (name: string, c: Container, entry: string): void => {
      const i = c.info(entry)!;
      const raw = broken.get(c)?.has(entry) ?? false;
      zip.addReadStreamLazy(name, raw ? { compress: false, size: i.rawSize } : { compress: i.packed && mayPack(i.size), size: i.size }, (cb) => {
        const fail = (e: Error): void => { zip.emit('error', new UnreadableEntry(e.message)); };
        // the zip writer does not listen for errors of what it reads
        (raw ? c.raw(entry) : c.stream(entry)).then((s) => { s.on('error', fail); cb(null, s); }, fail);
      });
    };
    const extra: { name: string; container: Container }[] = [];
    const carried: { name: string; container: Container; entry: string }[] = [];
    /** Where the entries that equal new files could share come from. */
    const source = new Map<string, { container: Container; path: string }>();
    for (const { container, keep, whole } of plan.old ?? []) {
      const moved = new Map<string, string>();
      for (const old of container.manifest.files) for (const path of container.has(old.path) ? keep(old) : []) {
        const f = { ...old, path: cleanPath(path), ...(broken.get(container)?.has(old.entry) ? { codec: BROKEN } : {}) };
        const key = pathKey(path);
        if (taken.has(key)) continue;
        taken.add(key);
        const same = bySha.get(f.sha256);
        if (same) { files.push({ ...f, entry: same.entry, codec: same.codec }); continue; }
        let entry = moved.get(f.entry);
        if (entry === undefined) { entry = freeEntry(f.entry); moved.set(f.entry, entry); carried.push({ name: entry, container, entry: f.entry }); }
        const kept = { ...f, entry };
        files.push(kept);
        // a damaged copy does not stand in for a good one
        if (f.codec !== BROKEN) { bySha.set(f.sha256, kept); source.set(f.sha256, { container, path: old.path }); }
      }
      if (!whole) continue;
      // written by a version that knows more than this one
      const known = new Set([README_ENTRY, MANIFEST, SEAL, container.manifest.tree.entry, ...container.manifest.files.map((f) => f.entry)]);
      for (const name of container.names()) if (!known.has(name) && !name.endsWith('/')) extra.push({ name: freeEntry(name), container });
    }
    const add = plan.add.map((a) => ({ ...a, path: cleanPath(a.path) })).filter((a) => { const k = pathKey(a.path); if (taken.has(k)) return false; taken.add(k); return true; });
    // a user puts a scan in once more because the one inside has gone bad: only a sound entry may serve for the new file
    const sound = new Map<string, Promise<boolean>>();
    const reusable = (sha: string): Promise<boolean> => {
      const s = source.get(sha);
      if (!s) return Promise.resolve(false);
      let p = sound.get(sha);
      if (!p) sound.set(sha, p = s.container.intact(s.path).catch(() => false)); // a codec of a newer version
      return p;
    };
    let done = 0;
    const effort = add.length > MANY ? 7 : 9;
    const fresh = await each(add, 8, async (a, i) => {
      const { size } = await stat(a.from);
      const sha256 = await sha256File(a.from);
      const to = join(work, `${i}.jxl`);
      const jxl = !(await reusable(sha256)) && JPEG.test(a.path) && await packJpeg(a.from, to, effort).catch(() => false);
      plan.progress?.(++done, add.length);
      return { path: a.path, from: jxl ? to : a.from, size, sha256, codec: jxl ? 'jxl' : 'none' };
    });
    zip.addBuffer(Buffer.from(README, 'utf8'), README_ENTRY, { compress: false });
    const put: { from: string; entry: string; compress: boolean }[] = [];
    for (const f of fresh) if (source.has(f.sha256) && !(await reusable(f.sha256))) { bySha.delete(f.sha256); source.delete(f.sha256); }
    // an entry far smaller than its content would make the file look like one made to fill the disk
    roomy = [...fresh, ...files].reduce((n, f) => n + f.size, 0) <= MOST_REPEATED;
    for (const f of fresh) {
      const same = bySha.get(f.sha256);
      const entry = same?.entry ?? freeEntry(`files/${f.path}${f.codec === 'jxl' ? '.jxl' : ''}`);
      const one: StoredFile = { path: f.path, entry, codec: same?.codec ?? f.codec, size: f.size, sha256: f.sha256 };
      // the damaged ones get the good bytes too
      for (const x of files) if (x.sha256 === one.sha256) Object.assign(x, { entry: one.entry, codec: one.codec });
      files.push(one);
      if (same) continue;
      bySha.set(f.sha256, one);
      put.push({ from: f.from, entry, compress: mayPack(f.size) && !DENSE.test(f.path) });
    }
    const manifest: Manifest = {
      // fields of a newer version go on as they are
      ...plan.old?.find((o) => o.whole)?.container.manifest,
      format: 'rodoslov', version: FORMAT_VERSION, minReader: 1, fileId: plan.fileId,
      tree: { entry: TREE, sha256: await sha256File(plan.tree) }, files,
    };
    zip.addBuffer(Buffer.from(`${JSON.stringify(manifest, null, 1)}\n`, 'utf8'), MANIFEST);
    zip.addFile(plan.tree, TREE, { compress: (await stat(plan.tree)).size <= HUGE });
    zip.addBuffer(Buffer.from(plan.seal, 'utf8'), SEAL);
    const named = new Set(files.map((f) => f.entry));
    for (const c of carried) if (named.has(c.name)) lazy(c.name, c.container, c.entry);
    for (const p of put) zip.addFile(p.from, p.entry, { compress: p.compress });
    for (const x of extra) lazy(x.name, x.container, x.name);
    const output = zip.outputStream as Readable;
    const written = pipeline(output, createWriteStream(target, { flags: 'wx' }));
    zip.end();
    try { await Promise.race([written, failed]); } catch (e) {
      // the half-written file must be let go of before anybody deletes it
      output.destroy();
      await written.catch(() => {});
      throw e;
    }
    const h = await open(target, 'r+');
    try { await h.datasync(); } finally { await h.close(); }
    await check(target, manifest);
    return manifest;
  } finally {
    await sweep(work);
  }
}

/** The new file must open and give the tree back before it may replace the old one. */
async function check(target: string, manifest: Manifest): Promise<void> {
  const c = await Container.open(target);
  try {
    const h = createHash('sha256');
    for await (const chunk of await c.stream(TREE)) h.update(chunk as Buffer);
    if (h.digest('hex') !== manifest.tree.sha256) throw new ProjectError('the written file does not give the tree back');
    const lost = manifest.files.find((f) => !c.has(f.path));
    if (lost) throw new ProjectError(`the written file has no ${lost.path}`);
  } finally {
    c.close();
  }
}

export async function each<T, R>(list: readonly T[], most: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(list.length);
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(most, list.length) }, async () => { while (at < list.length) { const i = at++; out[i] = await fn(list[i]!, i); } }));
  return out;
}

/** Restores a scan to a file, creating its folder. */
export async function restoreTo(c: Container, stored: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  const file = await open(to, 'wx');
  try {
    try { for await (const p of c.pieces(stored)) await file.writeFile(p); } finally { await file.close(); }
  } catch (e) {
    await rm(to, { force: true });
    throw e;
  }
}
