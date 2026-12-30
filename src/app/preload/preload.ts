import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ApiName, Reply } from '../bridge.ts';

const NAMES: ApiName[] = [
  'info', 'setSetting', 'connectAssistant', 'openGemini', 'copyText', 'current', 'open', 'create', 'save', 'saveAs', 'saveFiltered', 'addFrom', 'close', 'apply', 'undo', 'redo', 'history',
  'pickDocuments', 'importDropped', 'subfolders', 'storedFiles', 'setCardOpen', 'openDocument', 'revealDocument', 'archive', 'restore', 'pickBytes', 'copyGedcomFiles', 'exportText', 'exportPdf',
  'exportPng', 'changesOf', 'confirm', 'toRodo', 'exportAtdb', 'mergePick', 'mergeStart', 'mergeCreate', 'mergeClose', 'print', 'openExternal', 'nativeEdit',
];

const unwrap = (r: Reply): unknown => { if (!r.ok) throw new Error(r.error); return r.value; };
async function call(name: ApiName, args: unknown[]): Promise<unknown> {
  // a File cannot cross IPC; its path can, and only for files the user really dropped
  if (name === 'importDropped') args = [(args[0] as File[]).map((f) => webUtils.getPathForFile(f)).filter(Boolean), args[1]];
  return unwrap((await ipcRenderer.invoke('call', name, args)) as Reply);
}
const on = (channel: string) => (fn: (v: never) => void): (() => void) => {
  const h = (_e: unknown, v: unknown): void => fn(v as never);
  ipcRenderer.on(channel, h);
  return () => { ipcRenderer.removeListener(channel, h); };
};
contextBridge.exposeInMainWorld('rodoslov', {
  ...Object.fromEntries(NAMES.map((n) => [n, (...args: unknown[]) => call(n, args)])),
  update: async (action: unknown) => unwrap((await ipcRenderer.invoke('update', action)) as Reply),
  onUpdate: on('update'),
  onMenu: on('menu'),
  onState: on('state'),
  onAssistant: on('assistant'),
  onAsk: on('ask'),
  answerAsk: (id: number, keep: number[] | null) => ipcRenderer.invoke('ask-answer', id, keep),
  onProgress: on('progress'),
});
