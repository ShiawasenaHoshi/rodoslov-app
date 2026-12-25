import { toConfirm } from '../../model/fact-text.ts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Bridge, DocState } from '../bridge.ts';
import { Model } from '../../model/model.ts';
import type { Edit } from '../../model/edits.ts';
import { T } from '../../model/fields.ts';
import { applyFilter } from '../../model/filters.ts';
import type { PersonFilter } from '../../model/filters.ts';
import { mainPerson } from '../../model/main-person.ts';

export { bridge } from "../bridge-client.ts";
import { bridge } from "../bridge-client.ts";

export type Section = 'people' | 'tree' | 'events' | 'documents' | 'places' | 'sources' | 'clans' | 'tasks' | 'reports' | 'calendar' | 'checks' | 'duplicates' | 'stats';
export interface Sel { table: number; guid: string }
interface Nav { section: Section; sel: Sel | null }

/** What a dialog on top of the window shows. */
export type Dlg =
  | { kind: 'card'; table: number; guid: string | null; prefill?: CardPrefill }
  | { kind: 'viewer'; doc: number; link?: string }
  | { kind: 'link'; link: 'source' | 'document' | 'task'; to: Sel }
  | { kind: 'palette' } | { kind: 'history' } | { kind: 'schema' } | { kind: 'settings' } | { kind: 'news' } | { kind: 'kinship'; a?: string }
  | { kind: 'merge'; a: string; b: string } | { kind: 'mergeFiles' } | { kind: 'changes'; guid: string } | { kind: 'outside' } | { kind: 'gedcomExport' } | { kind: 'gedcomImport'; name: string; bytes: Uint8Array } | { kind: 'print' } | { kind: 'saveFiltered' }
  | { kind: 'confirm'; title: string; text: string; ok: string; danger?: boolean; run: () => void };
/** Relations the new object gets at once: «+» on the tree, «Добавить событие» on a person. */
export interface CardPrefill {
  sex?: 1 | 2; surname?: string; patronymic?: string; clan?: string | null;
  childOf?: { father: string | null; mother: string | null }; parentOf?: { child: string; which: 'father' | 'mother' }; spouseOf?: string;
  eventType?: number; person?: string; role?: number; parentPlace?: string; linkTo?: Sel; paths?: string[]; date?: string;
}

export interface App {
  doc: DocState | null; m: Model | null;
  section: Section; sel: Sel | null;
  /** Row id of the selected object in this snapshot, or null. */
  selId: number | null;
  go(section: Section): void; select(table: number, id: number | null, section?: Section): void; back(): void; forward(): void;
  /** To the object shown before in this section, or null when there was none. */
  trail: (() => void) | null;
  dialogs: readonly Dlg[]; show(d: Dlg): void; hide(): void;
  setDoc(d: DocState | null): void;
  /** Runs edits as one undoable step; null when it failed (a toast has told why). */
  run(summary: string, edits: Edit[], imported?: boolean): Promise<Record<string, string> | null>;
  attempt<X>(fn: () => Promise<X>): Promise<X | null>;
  toast(text: string, error?: boolean): void; toasts: readonly { id: number; text: string; error: boolean }[];
  setting<X>(key: string, dflt: X): X; setSetting(key: string, value: unknown): void;
  root: number | null; setRoot(id: number): void;
  /** Nobody chose the main person: the program took somebody fitting. */
  rootGuessed: boolean;
  /** Grows with every choice of an object, the same one again included. */
  picks: number;
  busy: boolean;
  /** People left by the active filter, or null when there is none. */
  filtered: ReadonlySet<number> | null; filter: PersonFilter | null; setFilter(f: PersonFilter | null): void;
}
const Ctx = createContext<App | null>(null);
export const useApp = (): App => useContext(Ctx)!;
/** For screens that only exist while a file is open. */
export function useDoc(): App & { doc: DocState; m: Model } {
  const a = useApp();
  if (!a.doc || !a.m) throw new Error('no file');
  return a as App & { doc: DocState; m: Model };
}

export const SECTION_TABLE: Partial<Record<Section, number>> = { people: T.Person, tree: T.Person, events: T.Event, documents: T.Document, places: T.Place, sources: T.Source, clans: T.Clan, tasks: T.Task };
const HOME: Record<number, Section> = { [T.Person]: 'people', [T.Event]: 'events', [T.Document]: 'documents', [T.Place]: 'places', [T.Source]: 'sources', [T.Clan]: 'clans', [T.Task]: 'tasks' };

export function AppProvider({ children, settings, initial }: { children: ReactNode; settings: Record<string, unknown>; initial: DocState | null }) {
  const [doc, setDocRaw] = useState<DocState | null>(initial);
  const [hist, setHist] = useState<{ list: Nav[]; at: number }>({ list: [{ section: 'people', sel: null }], at: 0 });
  const [dialogs, setDialogs] = useState<Dlg[]>([]);
  const [toasts, setToasts] = useState<{ id: number; text: string; error: boolean }[]>([]);
  const [conf, setConf] = useState(settings);
  const [rootGuid, setRootGuid] = useState<string | null>(null);
  const [filter, setFilter] = useState<PersonFilter | null>(null);
  const [pending, setPending] = useState(0);
  const [picks, setPicks] = useState(0);
  const m = useMemo(() => { if (!doc) return null; const x = new Model(doc.layer); x.unconfirmed = new Set(Object.entries(doc.authors).flatMap(([g, slots]) => (toConfirm(slots).length > 0 ? [g] : []))); return x; }, [doc]);
  const filtered = useMemo(() => (m && filter ? applyFilter(m, filter) : null), [m, filter]);
  const nav = hist.list[hist.at]!;
  const n = useRef(0);

  const toast = useCallback((text: string, error = false) => {
    const id = ++n.current;
    setToasts((t) => [...t.slice(-2), { id, text, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? 9000 : 4000);
  }, []);
  const push = useCallback((x: Nav) => setHist((h) => {
    const cur = h.list[h.at]!;
    if (cur.section === x.section && cur.sel?.guid === x.sel?.guid) return h;
    const list = [...h.list.slice(0, h.at + 1), x].slice(-100);
    return { list, at: list.length - 1 };
  }), []);
  const file = doc?.file ?? null;
  const setDoc = useCallback((d: DocState | null) => {
    if (d?.file !== file) {
      setHist({ list: [{ section: 'people', sel: null }], at: 0 });
      setDialogs([]);
      setRootGuid(d ? ((conf.roots as Record<string, string> | undefined)?.[d.file] ?? null) : null);
      setFilter(null);
      if (d?.resumed) toast('Восстановлены правки, которые не были сохранены в прошлый раз.');
    }
    setDocRaw(d);
  }, [file, conf, toast]);
  const attempt = useCallback(async <X,>(fn: () => Promise<X>): Promise<X | null> => {
    setPending((p) => p + 1);
    try { return await fn(); } catch (e) { toast(e instanceof Error ? e.message : String(e), true); return null; } finally { setPending((p) => p - 1); }
  }, [toast]);
  const setSetting = useCallback((key: string, value: unknown) => { setConf((c) => ({ ...c, [key]: value })); void bridge.setSetting(key, value); }, []);

  useEffect(() => bridge.onState((s) => setDoc(s)), [setDoc]);
  useEffect(() => { setRootGuid(initial ? ((settings.roots as Record<string, string> | undefined)?.[initial.file] ?? null) : null); }, []); // eslint-disable-line

  const selId = nav.sel && m ? (m.meta(nav.sel.guid)?.recId ?? null) : null;
  // the guess holds while the file is open
  const guess = useRef<{ file: string; guid: string } | null>(null);
  const { id: root, guessed: rootGuessed } = useMemo(() => {
    const chosen = rootGuid && m ? m.meta(rootGuid)?.recId : undefined;
    if (!m) return { id: null, guessed: false };
    if (chosen !== undefined && m.persons.has(chosen)) return { id: chosen, guessed: false };
    const old = guess.current?.file === file ? m.meta(guess.current.guid)?.recId : undefined;
    const r = mainPerson(m, old ?? null);
    const guid = r.id === null ? null : m.guidOf(T.Person, r.id);
    guess.current = guid && file !== null ? { file, guid } : null;
    return r;
  }, [m, rootGuid, file]);

  // cards and other dialogs hold what they read before the change
  useEffect(() => bridge.onAssistant(({ state, text, show }) => {
    if (state) { setDialogs([]); setDoc(state); }
    if (text) toast(text);
    if (show && HOME[show.table]) push({ section: HOME[show.table]!, sel: show });
  }), [setDoc, toast, push]);

  let before = -1;
  for (let i = hist.at - 1; i >= 0 && hist.list[i]!.section === nav.section && before < 0; i--) { const s = hist.list[i]!.sel; if (s && s.guid !== nav.sel?.guid && m?.meta(s.guid)) before = i; }
  const app: App = {
    trail: before < 0 ? null : () => setHist((h) => ({ ...h, at: before })),
    doc, m, section: nav.section, sel: nav.sel, selId, dialogs, toasts, toast, attempt, setDoc, setSetting, filtered, filter, setFilter, root, rootGuessed, picks,
    busy: pending > 0,
    setting: <X,>(k: string, d: X) => (conf[k] === undefined ? d : (conf[k] as X)),
    go: (section) => push({ section, sel: SECTION_TABLE[section] !== undefined && nav.sel?.table === SECTION_TABLE[section] ? nav.sel : null }),
    select: (table, id, section) => {
      const guid = id === null ? null : m?.guidOf(table, id);
      setPicks((x) => x + 1);
      const stay = SECTION_TABLE[nav.section] === table || ['reports', 'checks', 'duplicates', 'calendar', 'stats'].includes(nav.section);
      push({ section: section ?? (stay ? nav.section : HOME[table]!), sel: guid ? { table, guid } : null });
    },
    back: () => setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) })),
    forward: () => setHist((h) => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) })),
    show: (d) => setDialogs((l) => [...l, d]),
    hide: () => setDialogs((l) => l.slice(0, -1)),
    run: async (summary, edits, imported) => {
      const r = await attempt(() => bridge.apply({ summary, edits }, imported));
      if (!r) return null;
      setDoc(r.state);
      return r.refs;
    },
    setRoot: (id) => {
      const g = m?.guidOf(T.Person, id);
      if (!g || !doc) return;
      setRootGuid(g);
      setSetting('roots', { ...((conf.roots as object | undefined) ?? {}), [doc.file]: g });
    },
  };
  return <Ctx.Provider value={app}>{children}</Ctx.Provider>;
}
