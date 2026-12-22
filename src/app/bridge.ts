import type { GeneryLayer } from '../core/atdb/genery-layer.ts';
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
}
/** Sent when an assistant has changed the tree or wants a record shown. */
export interface AssistantNews { state?: DocState; text?: string; show?: { table: number; guid: string } }
export interface HistoryItem { id: number; at: string; kind: string; summary: string }
export interface AppInfo { version: string; recent: string[]; settings: Record<string, unknown> }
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
  saveFiltered(persons: string[]): Promise<{ file: string; persons: number; events: number } | null>;
  addFrom(): Promise<{ state: DocState; added: Record<string, number>; skipped: number; conflicts: number; missingFiles: string[] } | null>;
  close(): Promise<boolean>;
  apply(batch: EditBatch): Promise<{ state: DocState; refs: Record<string, string> }>;
  undo(): Promise<DocState>;
  redo(): Promise<DocState>;
  history(): Promise<HistoryItem[]>;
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
  onMenu(fn: (command: string) => void): () => void;
  onState(fn: (state: DocState | null) => void): () => void;
  onAssistant(fn: (news: AssistantNews) => void): () => void;
}

/** Address of an attached file inside the app window. */
export const docUrl = (storedPath: string): string => `rodoslov-doc://files/${storedPath.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/')}`;
