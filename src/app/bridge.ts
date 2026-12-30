import type { ManyQuestion } from '../assistant/assistant.ts';
import type { GeneryLayer } from '../core/atdb/genery-layer.ts';
import type { Outside } from '../core/rodo/seal.ts';
import type { Author, ChangeRow } from '../core/rodo/sign.ts';
import type { EditBatch } from '../model/edits.ts';

/** What the renderer knows about the open file. Sent again after every change. */
export interface DocState {
  file: string;
  name: string;
  dirty: boolean;
  /** Unsaved edits of an earlier run were picked up when the file was opened. */
  resumed: boolean;
  undo: string | null;
  redo: string | null;
  dbGuid: string | null;
  missingFiles: string[];
  /** Missing pictures that still can be shown from the small copy inside the database. */
  previews: string[];
  layer: GeneryLayer;
  /** A `.rodo` file: it keeps who set each value and the scans inside. */
  rich: boolean;
  /** Object guid → slot → who set it last; see src/core/rodo/facts.ts for slots. */
  authors: Record<string, Record<string, Author>>;
  /** What another program or an AI had changed in the file before it was opened. */
  outside: Outside | null;
}
/** Sent when an assistant has changed the tree or wants a record shown. */
export interface AssistantNews { state?: DocState; text?: string; show?: { table: number; guid: string } }
export interface HistoryItem { id: number; at: string; kind: string; summary: string }
export interface AppInfo { version: string; recent: string[]; settings: Record<string, unknown>; /** Name of the computer account, offered as a signature. */ account: string; /** Whether to ask about checks for new versions; null where the store updates the app. */ updates: { ask: boolean } | null }
/** One difference between two files, in words. */
export interface MergeSideInfo { text: string; /** Who set it and when; empty when the file does not say. */ by: string; human: boolean; at: string | null; /** The change is dated in the future or before the one it continues. */ odd: boolean }
export interface MergeRow {
  id: string; group: string; label: string; kind: 'value' | 'add' | 'delete' | 'role'; conflict: string | null; side: 'left' | 'right' | null; base: string | null;
  left: MergeSideInfo; right: MergeSideInfo; both: boolean; /** Records that go together with this one. */ more: number;
}
export interface MergeGroup { guid: string; title: string; /** Dates of the whole record's last edit, a hint for files that do not sign values. */ edited: { left: string; right: string } }
export interface MergeGuess { left: string; right: string; leftText: string; rightText: string; why: string }
export interface MergeView { left: string; right: string; base: string | null; paired: number; /** Changes only the left file has; they stay without a question. */ leftOnly: number; rows: MergeRow[]; groups: MergeGroup[]; guesses: MergeGuess[] }
export type MergeChoices = Record<string, 'left' | 'right' | 'both'>;
/** Guid on the right → its pair on the left, or null for «two different people». */
export type MergeAnswers = Record<string, string | null>;
/** One line of what a new version brings; always shown as plain text. */
export interface NoteLine { kind: 'head' | 'item' | 'text'; text: string }
export interface UpdateState {
  /** `opened`: the browser downloads the file. `onquit`: the new version is installed when the app closes. */
  phase: 'none' | 'available' | 'downloading' | 'ready' | 'installing' | 'onquit' | 'opened';
  /** Whether the card is on the screen. */
  shown: boolean;
  version: string; notes: NoteLine[]; way: 'install' | 'browser'; done: number; all: number;
  /** What to do with the file from the browser. */
  steps: string;
  error: string | null;
}
export type UpdateAction = 'check' | 'later' | 'skip' | 'cancel' | 'update' | 'install';
export interface PageSize { width: number; height: number; landscape?: boolean }

/** Every call main answers. The preload passes them through one channel. */
export interface Api {
  info(): Promise<AppInfo>;
  setSetting(key: string, value: unknown): Promise<void>;
  /** Writes this app into the settings of Claude Desktop or Gemini for Mac as an MCP server. */
  /** For Gemini returns the command the user pastes into its window. */
  connectAssistant(client: 'claude' | 'gemini'): Promise<string | null>;
  /** Opens the page of Gemini where servers are added. */
  openGemini(): Promise<void>;
  copyText(text: string): Promise<void>;
  current(): Promise<DocState | null>;
  /** Without a path asks for one; null when the user cancels. */
  open(path?: string): Promise<DocState | null>;
  create(): Promise<DocState | null>;
  save(): Promise<DocState>;
  saveAs(): Promise<DocState | null>;
  /** Saves as one file with the scans inside and goes on with it. */
  toRodo(): Promise<DocState | null>;
  /** Writes an `.atdb` copy and stays with this file. */
  exportAtdb(): Promise<{ file: string; missing: string[] } | null>;
  /** Asks for a tree to merge; only paths given here may be merged. */
  mergePick(): Promise<string | null>;
  /** Compares two files; `base` is an earlier version of both, when the user has one. */
  mergeStart(left: string, right: string, base: string | null, answers: MergeAnswers): Promise<MergeView>;
  /** Asks for a name and writes the result; null when the user cancels. */
  mergeCreate(choices: MergeChoices): Promise<{ file: string; missing: string[]; renamed: { from: string; to: string }[] } | null>;
  mergeClose(): Promise<void>;
  saveFiltered(persons: string[]): Promise<{ file: string; persons: number; events: number; missing: string[] } | null>;
  addFrom(): Promise<{ state: DocState; added: Record<string, number>; skipped: number; conflicts: number; missingFiles: string[] } | null>;
  close(): Promise<boolean>;
  /** `imported`: the values come from a foreign file, not from the person at the window. */
  apply(batch: EditBatch, imported?: boolean): Promise<{ state: DocState; refs: Record<string, string> }>;
  undo(): Promise<DocState>;
  redo(): Promise<DocState>;
  history(): Promise<HistoryItem[]>;
  /** Every change of one record, newest first. */
  changesOf(guid: string): Promise<ChangeRow[]>;
  /** The user vouches for values; null means all of the record. */
  confirm(guid: string, slots: string[] | null): Promise<DocState>;
  /** Picks files and copies them into the files folder; returns stored paths. */
  pickDocuments(subfolder: string): Promise<string[]>;
  importDropped(files: File[], subfolder: string): Promise<string[]>;
  subfolders(): Promise<string[]>;
  /** Stored paths of all files in the files folder, also of those no document names. */
  storedFiles(): Promise<string[]>;
  /** Tells main that a card holds typed but unsaved text, so closing the file asks first. */
  setCardOpen(open: boolean): Promise<void>;
  openDocument(storedPath: string): Promise<void>;
  revealDocument(storedPath: string): Promise<void>;
  archive(): Promise<string | null>;
  restore(): Promise<DocState | null>;
  /** Reads a text-like file chosen by the user, for GEDCOM import. */
  pickBytes(kind: 'gedcom'): Promise<{ name: string; bytes: Uint8Array } | null>;
  /** Copies files a GEDCOM refers to, only from the folder of the .ged picked last; returns those not found. */
  copyGedcomFiles(files: { stored: string; original: string }[]): Promise<string[]>;
  exportText(name: string, ext: string, text: string): Promise<string | null>;
  exportPdf(name: string, html: string, page: PageSize): Promise<string | null>;
  exportPng(name: string, png: Uint8Array): Promise<string | null>;
  print(html: string, page: PageSize): Promise<void>;
  openExternal(url: string): Promise<void>;
  nativeEdit(what: 'undo' | 'redo'): Promise<void>;
}
export type ApiName = keyof Api;
export type Reply = { ok: true; value: unknown } | { ok: false; error: string };

export interface Bridge extends Api {
  /** Outside the common queue: a slow network must not hold the window. Returns a line to show, if any. */
  update(action: UpdateAction): Promise<string | null>;
  onUpdate(fn: (state: UpdateState) => void): () => void;
  onMenu(fn: (command: string) => void): () => void;
  onState(fn: (state: DocState | null) => void): () => void;
  /** Scans being packed; done equals all at the end. */
  onProgress(fn: (p: { done: number; all: number }) => void): () => void;
  /** A question of the assistant about many records; null takes it off the screen. */
  onAsk(fn: (q: (ManyQuestion & { id: number }) | null) => void): () => void;
  /** Which rows to change; null is a no. */
  answerAsk(id: number, keep: number[] | null): Promise<void>;
  onAssistant(fn: (news: AssistantNews) => void): () => void;
}

/** Address of an attached file inside the app window. */
export const docUrl = (storedPath: string): string => `rodoslov-doc://files/${storedPath.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')}`;
