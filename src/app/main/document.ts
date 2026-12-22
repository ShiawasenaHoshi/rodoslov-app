import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { readLock } from '../../core/atdb/genery-lock.ts';
import { applyEdits } from '../../core/edit/apply-edits.ts';
import { createEmptyFile, documentPath, previewByPath, readSnapshot, redoLast, saveCopyAs, setAsideSidecar, undoLast, undoState } from '../../core/edit/files.ts';
import { addFromFile, saveFiltered } from '../../core/edit/transfer.ts';
import { closeFile, openFile, saveFile } from '../../core/workspace/session.ts';
import type { OpRecord, Workspace } from '../../core/workspace/workspace.ts';
import type { EditBatch } from '../../model/edits.ts';
import { Model } from '../../model/model.ts';
import type { DocState, HistoryItem } from '../bridge.ts';

const sha = async (f: string): Promise<string> => createHash('sha256').update(await readFile(f)).digest('hex');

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

  private constructor(file: string, ws: Workspace, resumed: boolean, savedSha: string) {
    this.file = file;
    this.ws = ws;
    this.resumed = resumed;
    this.savedSha = savedSha;
  }

  static async open(file: string, opts: { force?: boolean; fresh?: boolean } = {}): Promise<OpenDocument> {
    const { ws, result } = await openFile(file, opts);
    const d = new OpenDocument(result.file, ws, result.resumed && result.unsaved, await sha(result.file));
    d.dirty = result.unsaved;
    return d;
  }
  static async create(template: string, file: string): Promise<OpenDocument> {
    await createEmptyFile(template, file);
    return OpenDocument.open(file);
  }

  state(): DocState {
    const s = readSnapshot(this.file, this.ws.workFile);
    const u = undoState(this.ws);
    const title = titles(u.ops);
    return {
      file: this.file, name: basename(this.file, extname(this.file)), dirty: this.dirty, resumed: this.resumed,
      undo: u.undo ? title(u.undo) : null, redo: u.redo ? title(u.redo) : null, dbGuid: s.global.guid, missingFiles: s.missingFiles, previews: s.previews, layer: s.layer,
    };
  }
  /** The tree as it is now; the same object until something changes. */
  model(): Model { return (this.read ??= new Model(readSnapshot(this.file, this.ws.workFile).layer)); }
  lastEdit(): string | null { const u = undoState(this.ws); return u.undo ? titles(u.ops)(u.undo) : null; }
  preview(stored: string): Uint8Array | null { return previewByPath(this.ws.workFile, stored); }
  private async changed(): Promise<DocState> {
    this.read = null;
    this.dirty = (await sha(this.ws.workFile)) !== this.savedSha;
    return this.state();
  }
  async apply(batch: EditBatch, actor: 'owner' | 'agent' = 'owner'): Promise<{ state: DocState; refs: Record<string, string> }> {
    const { refs } = applyEdits(this.ws, batch, undefined, actor);
    return { refs, state: await this.changed() };
  }
  undo(): Promise<DocState> { undoLast(this.ws); return this.changed(); }
  redo(): Promise<DocState> { redoLast(this.ws); return this.changed(); }
  history(): HistoryItem[] {
    const { ops } = undoState(this.ws);
    const title = titles(ops);
    return ops.map((o) => ({ id: o.id, at: o.at, kind: o.kind, summary: title(o) })).reverse();
  }
  async save(): Promise<DocState> {
    this.savedSha = (await saveFile(this.file)).sha256;
    return this.changed();
  }
  saveCopy(target: string): Promise<void> { return saveCopyAs(this.ws, this.file, target, { replace: true }); }
  saveFiltered(target: string, persons: string[]): Promise<{ persons: number; events: number }> { return saveFiltered(this.ws, this.file, target, persons, { replace: true }); }
  async addFrom(other: string) {
    const r = await addFromFile(this.ws, this.file, other);
    return { state: await this.changed(), added: r.added, skipped: r.skipped, conflicts: r.conflicts, missingFiles: r.missingFiles };
  }
  /** `discard` sets unsaved edits aside instead of offering them at the next open. */
  async close(discard: boolean): Promise<void> {
    if (existsSync(this.file) || readLock(this.file) !== null) await closeFile(this.file);
    if (discard) await setAsideSidecar(this.file);
  }
  filePath(stored: string): string | null { return documentPath(this.file, stored); }
}
