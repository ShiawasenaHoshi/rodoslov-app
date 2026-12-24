import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { readLock } from '../../core/atdb/genery-lock.ts';
import { applyEdits, humanFactsTouched } from '../../core/edit/apply-edits.ts';
import { createEmptyFile, previewByPath, readSnapshot, redoLast, saveCopyAs, setAsideSidecar, undoLast, undoState } from '../../core/edit/files.ts';
import { addFromFile, saveFiltered } from '../../core/edit/transfer.ts';
import { sha256File as sha } from '../../core/hash.ts';
import { isRodo } from '../../core/platform.ts';
import { convertTree, writeTreeAs } from '../../core/rodo/file.ts';
import type { Lost } from '../../core/rodo/file.ts';
import type { Outside } from '../../core/rodo/seal.ts';
import { agreedLastIn, authorsIn, confirmIn, historyOf, UNKNOWN, signed } from '../../core/rodo/sign.ts';
import type { ChangeRow, HumanFact, Signature } from '../../core/rodo/sign.ts';
import { storeFor } from '../../core/rodo/store.ts';
import type { ScanStore } from '../../core/rodo/store.ts';
import { closeFile, openFile, saveFile } from '../../core/workspace/session.ts';
import { runOperation } from '../../core/workspace/workspace.ts';
import type { OpRecord, Workspace } from '../../core/workspace/workspace.ts';
import type { EditBatch } from '../../model/edits.ts';
import { Model } from '../../model/model.ts';
import type { DocState, HistoryItem } from '../bridge.ts';

/** What an undo or redo is about: the title of the edit it goes back to. */
function titles(ops: readonly OpRecord[]): (o: OpRecord) => string {
  const byId = new Map(ops.map((o) => [o.id, o]));
  return (o) => {
    while ((o.kind === 'undo' || o.kind === 'redo') && o.undoes != null && byId.has(o.undoes)) o = byId.get(o.undoes)!;
    return o.summary;
  };
}

/** The one open file of the app. */
export class OpenDocument {
  readonly file: string;
  private readonly ws: Workspace;
  private readonly resumed: boolean;
  private savedSha: string;
  dirty = false;
  private read: Model | null = null;
  readonly scans: ScanStore;
  private outside: Outside | null;

  private constructor(file: string, ws: Workspace, resumed: boolean, savedSha: string, scans: ScanStore, outside: Outside | null) {
    this.scans = scans;
    this.outside = outside;
    this.file = file;
    this.ws = ws;
    this.resumed = resumed;
    this.savedSha = savedSha;
  }

  static async open(file: string, opts: { force?: boolean; fresh?: boolean } = {}): Promise<OpenDocument> {
    const { ws, result } = await openFile(file, opts);
    const d = new OpenDocument(result.file, ws, result.resumed && result.unsaved, result.savedSha, await storeFor(result.file), result.outside);
    d.dirty = result.unsaved;
    return d;
  }
  static async create(template: string, file: string): Promise<OpenDocument> {
    if (isRodo(file)) {
      const plain = `${file}.new-${process.pid}.atdb`;
      try { await createEmptyFile(template, plain); await convertTree(plain, file); } finally { await rm(plain, { force: true }); }
    } else await createEmptyFile(template, file);
    return OpenDocument.open(file);
  }

  state(): DocState {
    const s = readSnapshot(this.file, this.ws.workFile, (p) => this.scans.missing(p));
    const u = undoState(this.ws);
    const title = titles(u.ops);
    return {
      file: this.file, name: basename(this.file, extname(this.file)), dirty: this.dirty, resumed: this.resumed,
      undo: u.undo ? title(u.undo) : null, redo: u.redo ? title(u.redo) : null, dbGuid: s.global.guid, missingFiles: s.missingFiles, previews: s.previews, layer: s.layer,
      rich: this.rich, authors: this.rich ? authorsIn(this.ws.workFile) : {}, outside: this.outside,
    };
  }
  get rich(): boolean { return isRodo(this.file); }
  /** The tree as it is now; the same object until something changes. */
  model(): Model { return (this.read ??= new Model(readSnapshot(this.file, this.ws.workFile, () => []).layer)); }
  lastEdit(): string | null { const u = undoState(this.ws); return u.undo ? titles(u.ops)(u.undo) : null; }
  preview(stored: string): Uint8Array | null { return previewByPath(this.ws.workFile, stored); }
  private async changed(): Promise<DocState> {
    this.read = null;
    this.dirty = (await sha(this.ws.workFile)) !== this.savedSha;
    return this.state();
  }
  /** Without `by` a value set by an owner's script has an unknown author: only the window knows that a human typed it. */
  async apply(batch: EditBatch, actor: 'owner' | 'agent' = 'owner', by?: Signature, agreed?: Signature): Promise<{ state: DocState; refs: Record<string, string> }> {
    const { refs } = applyEdits(this.ws, batch, undefined, actor, { by, agreed });
    return { refs, state: await this.changed() };
  }
  /** Human decisions an assistant's edit would change. */
  touched(batch: EditBatch): HumanFact[] { return this.rich ? humanFactsTouched(this.ws, batch) : []; }
  confirm(guid: string, slots: readonly string[] | null, by: Signature): Promise<DocState> {
    const now = new Date();
    runOperation(this.ws, { actor: 'owner', kind: 'edit', summary: 'Подтверждено' }, (db) => confirmIn(db, guid, slots, by, now), now);
    return this.changed();
  }
  changesOf(guid: string): ChangeRow[] { return this.rich ? historyOf(this.ws.workFile, guid) : []; }
  /** Whether the last signed edit was an assistant's proposal that the human made their own decision. */
  agreedLast(): boolean { return this.rich && agreedLastIn(this.ws.workFile); }
  authors(): ReturnType<typeof authorsIn> { return this.rich ? authorsIn(this.ws.workFile) : {}; }
  undo(): Promise<DocState> { undoLast(this.ws); return this.changed(); }
  redo(): Promise<DocState> { redoLast(this.ws); return this.changed(); }
  history(): HistoryItem[] {
    const { ops } = undoState(this.ws);
    const title = titles(ops);
    return ops.map((o) => ({ id: o.id, at: o.at, kind: o.kind, summary: title(o) })).reverse();
  }
  async save(progress?: (done: number, all: number) => void): Promise<DocState> {
    // on Windows a file held open cannot be replaced; until then the scans stay readable, also when somebody has changed the file
    try { this.savedSha = (await saveFile(this.file, { ...(progress ? { progress } : {}), release: () => this.scans.release() })).savedSha; } finally { await this.scans.reopen(); }
    this.outside = null;
    return this.changed();
  }
  /** Into a new file of either kind. Returns what an `.atdb` could not take. */
  async saveCopy(target: string, progress?: (done: number, all: number) => void): Promise<Lost | null> {
    if (!this.rich && !isRodo(target)) { await saveCopyAs(this.ws, this.file, target, { replace: true }); return null; }
    return writeTreeAs(this.ws.workFile, this.scans, target, { replace: true, ...(progress ? { progress } : {}) });
  }
  saveFiltered(target: string, persons: string[]): ReturnType<typeof saveFiltered> { return saveFiltered(this.ws, this.file, target, persons, { replace: true }); }
  async addFrom(other: string, by: Signature = UNKNOWN) {
    const now = new Date();
    const r = await addFromFile(this.ws, this.file, other, (db, fn) => signed(db, by, now, { each: () => ({ kind: 'unknown', name: '', how: 'import', note: basename(other) }) }, fn));
    return { state: await this.changed(), added: r.added, skipped: r.skipped, conflicts: r.conflicts, missingFiles: r.missingFiles };
  }
  /** `discard` sets unsaved edits aside instead of offering them at the next open. */
  async close(discard: boolean): Promise<void> {
    if (existsSync(this.file) || readLock(this.file) !== null) await closeFile(this.file);
    await this.scans.close();
    if (discard) await setAsideSidecar(this.file);
  }
}
