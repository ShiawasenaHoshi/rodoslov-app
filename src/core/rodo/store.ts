import { existsSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { pathKey } from '../../model/paths.ts';
import { documentPath, importDocumentFile, listFiles, listSubfolders } from '../edit/files.ts';
import type { Listings } from '../edit/files.ts';
import { sha256File } from '../hash.ts';
import { diskName, isRodo, sweep } from '../platform.ts';
import { Container, restoreTo } from './container.ts';

/** The scans of one tree, wherever they lie: a folder beside an `.atdb`, or inside a `.rodo`. */
export interface ScanStore {
  has(stored: string): boolean;
  /** Which of the paths have no file; quicker than asking one by one. */
  missing(paths: readonly string[]): string[];
  /** Every stored path, also those no document names. */
  list(): Promise<string[]>;
  folders(): Promise<string[]>;
  sha256(stored: string): Promise<string | null>;
  /** For the window: a file to read, or bytes the window can show as they are. */
  shown(stored: string): Promise<{ file: string } | { bytes: Buffer; type: string | null } | null>;
  /** A file on disk with the original bytes, for other programs; may be a temporary copy. */
  onDisk(stored: string): Promise<string | null>;
  /** Original bytes into a new file. */
  copyTo(stored: string, to: string): Promise<void>;
  /** Whether the bytes are still those the hash was made of. */
  intact(stored: string): Promise<boolean>;
  /** Takes a file in, never over another; returns its stored path. A scan known already is not taken twice. */
  add(source: string, subfolder: string, known: readonly string[]): Promise<string>;
  /** Takes a file in under this very path, which must be free. */
  put(source: string, stored: string): Promise<void>;
  /** The file the scans are packed in, so that a copy can take them as they are. */
  packed(): Container | null;
  /** Called with the new place of a copy that another program has changed. */
  onChanged?: (file: string) => void;
  /** Lets go of the file on disk, before a save replaces it. */
  release(): void;
  reopen(): Promise<void>;
  close(): Promise<void>;
}

export const storeFor = (tree: string): Promise<ScanStore> => (isRodo(tree) ? RodoStore.open(tree) : Promise.resolve(new FolderStore(tree)));

export class FolderStore implements ScanStore {
  private readonly tree: string;
  constructor(tree: string) { this.tree = tree; }
  private at(stored: string, seen?: Listings): string | null { const p = documentPath(this.tree, stored, seen); return p && existsSync(p) ? p : null; }
  has(stored: string): boolean { return this.at(stored) !== null; }
  missing(paths: readonly string[]): string[] { const seen: Listings = new Map(); return paths.filter((p) => this.at(p, seen) === null); }
  list(): Promise<string[]> { return listFiles(this.tree); }
  folders(): Promise<string[]> { return listSubfolders(this.tree); }
  async sha256(stored: string): Promise<string | null> { const p = this.at(stored); return p && (await stat(p)).isFile() ? sha256File(p) : null; }
  async shown(stored: string): Promise<{ file: string } | null> { const p = this.at(stored); return p ? { file: p } : null; }
  async onDisk(stored: string): Promise<string | null> { return this.at(stored); }
  async copyTo(stored: string, to: string): Promise<void> { await mkdir(dirname(to), { recursive: true }); await copyFile(this.at(stored)!, to, 1); }
  // the hash is made from the file each time
  async intact(stored: string): Promise<boolean> { return this.has(stored); }
  add(source: string, subfolder: string, known: readonly string[]): Promise<string> { return importDocumentFile(this.tree, source, subfolder, known); }
  async put(source: string, stored: string): Promise<void> {
    const to = documentPath(this.tree, stored);
    if (!to) throw new Error(`bad path ${stored}`);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(source, to, 1);
    await chmod(to, 0o644);
  }
  packed(): null { return null; }
  release(): void { /* holds nothing open */ }
  async reopen(): Promise<void> { /* holds nothing open */ }
  async close(): Promise<void> { /* holds nothing open */ }
}

const TYPES: Readonly<Record<string, string>> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', jpe: 'image/jpeg', jfif: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml', pdf: 'application/pdf', txt: 'text/plain; charset=utf-8' };

/** Scans added since the last save wait in the sidecar, `<file>.rodoslov/files/`; the rest are inside the file. */
export class RodoStore implements ScanStore {
  private readonly tree: string;
  private container: Container | null;
  private readonly waiting: FolderStore;
  /** Originals restored for other programs. */
  private temp: string | null = null;
  private readonly given = new Map<string, string>();
  onChanged?: (file: string) => void;
  private constructor(tree: string, container: Container) { this.tree = tree; this.container = container; this.waiting = new FolderStore(tree); }
  static async open(tree: string): Promise<RodoStore> { return new RodoStore(tree, await Container.open(tree)); }

  /** Reading waits while a save replaces the file. */
  private saving: { over: Promise<void>; end(): void } | null = null;
  async reopen(): Promise<void> {
    this.container ??= await Container.open(this.tree);
    this.saving?.end();
    this.saving = null;
  }
  private get c(): Container { if (!this.container) throw new Error('the file is being saved'); return this.container; }
  has(stored: string): boolean { return this.waiting.has(stored) || this.c.has(stored); }
  missing(paths: readonly string[]): string[] { return this.waiting.missing(paths.filter((p) => !this.c.has(p))); }
  async list(): Promise<string[]> {
    const inside = this.c.manifest.files.filter((f) => this.c.has(f.path)).map((f) => f.path);
    const known = new Set(inside.map(pathKey));
    return [...inside, ...(await this.waiting.list()).filter((p) => !known.has(pathKey(p)))];
  }
  async folders(): Promise<string[]> {
    const out = new Set(await this.waiting.folders());
    for (const { path } of this.c.manifest.files) for (let d = dirname(path); d !== '.' && d !== '/'; d = dirname(d)) out.add(d);
    return [...out].sort();
  }
  async sha256(stored: string): Promise<string | null> { return (this.c.has(stored) ? this.c.file(stored)!.sha256 : null) ?? this.waiting.sha256(stored); }
  async shown(stored: string): Promise<{ file: string } | { bytes: Buffer; type: string | null } | null> {
    await this.saving?.over;
    if (!this.c.has(stored)) return this.waiting.shown(stored);
    const f = this.c.file(stored)!;
    // the window shows JPEG XL itself; only other programs need the JPEG back
    if (f.codec === 'jxl') return { bytes: (await this.c.entry(f.entry))!, type: 'image/jxl' };
    if (f.codec !== 'none') return null;
    // a video is not for the memory
    if (f.size > 64 * 1024 * 1024) { const file = await this.onDisk(stored); return file ? { file } : null; }
    return { bytes: (await this.c.entry(f.entry))!, type: TYPES[extname(stored).slice(1).toLowerCase()] ?? null };
  }
  private readonly making = new Map<string, Promise<string>>();
  async onDisk(stored: string): Promise<string | null> {
    if (!this.c.has(stored)) return this.waiting.onDisk(stored);
    this.temp ??= await mkdtemp(join(tmpdir(), 'rodoslov-open-'));
    // two askers of one scan get one copy
    const key = this.c.file(stored)!.path;
    let p = this.making.get(key);
    if (!p) this.making.set(key, p = this.restored(stored, this.temp).finally(() => this.making.delete(key)));
    return p;
  }
  private async restored(stored: string, temp: string): Promise<string> {
    const f = this.c.file(stored)!;
    // a folder per scan: names may repeat, and must stay as the user knows them
    const to = join(temp, f.sha256.slice(0, 16), diskName(basename(f.path.replaceAll('\\', '/'))));
    // made anew when another program has changed its copy
    if (existsSync(to) && (await sha256File(to)) === f.sha256) return to;
    await this.rescue(to);
    await restoreTo(this.c, stored, to);
    // the program it opens in should say at once that this is not the file to edit
    await chmod(to, 0o444);
    this.given.set(to, f.sha256);
    return to;
  }
  /** Clears a copy away; one that was edited after all is the user's work and goes to a folder beside the tree. */
  private async rescue(copy: string): Promise<void> {
    const sha = this.given.get(copy);
    if (!existsSync(copy)) return;
    // a file nobody was given is one the user saved there from the other program
    if (sha === undefined || (await sha256File(copy)) !== sha) {
      const dir = join(dirname(this.tree), `${basename(this.tree, extname(this.tree))} — изменённые документы`);
      await mkdir(dir, { recursive: true });
      const ext = extname(copy), stem = basename(copy, ext);
      let to = join(dir, basename(copy));
      for (let n = 2; existsSync(to); n++) to = join(dir, `${stem} (${n})${ext}`);
      await copyFile(copy, to, 1);
      await chmod(to, 0o644);
      this.onChanged?.(to);
    }
    await chmod(copy, 0o644);
    await rm(copy, { force: true });
    this.given.delete(copy);
  }
  copyTo(stored: string, to: string): Promise<void> { return this.c.has(stored) ? restoreTo(this.c, stored, to) : this.waiting.copyTo(stored, to); }

  intact(stored: string): Promise<boolean> { return this.c.has(stored) ? this.c.intact(stored) : this.waiting.intact(stored); }

  async add(source: string, subfolder: string, known: readonly string[]): Promise<string> {
    const sha = await sha256File(source);
    for (const p of known) if (this.c.has(p) && this.c.file(p)!.sha256 === sha && await this.c.intact(p)) return p;
    // a name taken inside the file is taken, though the sidecar's folder does not show it
    const ext = extname(source), stem = basename(source, ext);
    const folder = subfolder.split(/[\\/]/).map((s) => s.trim()).filter((s) => s !== '' && s !== '.' && s !== '..').join('/');
    for (const p of known) if ((await this.waiting.sha256(p)) === sha) return p;
    for (let n = 1; ; n++) {
      const name = n === 1 ? `${stem}${ext}` : `${stem} (${n})${ext}`;
      const stored = folder === '' ? name : `${folder}/${name}`;
      if (this.c.file(stored) || this.waiting.has(stored)) continue;
      await this.put(source, stored);
      return stored;
    }
  }
  put(source: string, stored: string): Promise<void> { return this.waiting.put(source, stored); }
  packed(): Container { return this.c; }
  release(): void {
    this.container?.close();
    this.container = null;
    if (!this.saving) { let end = (): void => {}; this.saving = { over: new Promise<void>((ok) => { end = ok; }), end: () => end() }; }
  }
  async close(): Promise<void> {
    this.release();
    // another program may still show a scan from here; what it holds open on Windows stays for the system to clean
    let all = true;
    const left = this.temp ? (await readdir(this.temp, { recursive: true, withFileTypes: true }).catch(() => [])).filter((e) => e.isFile() && !/^(\.|~\$)/.test(e.name)).map((e) => join(e.parentPath, e.name)) : [];
    for (const copy of left) await this.rescue(copy).catch(() => { all = false; });
    if (this.temp && all) await sweep(this.temp);
  }
}
