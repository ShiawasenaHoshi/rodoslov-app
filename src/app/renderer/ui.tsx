import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { formatGeneryDate } from '../../core/atdb/dates.ts';
import type { GDate } from '../../core/atdb/dates.ts';
import { DATE_KINDS, isRange, parseRuDate, partsText } from '../../model/date-parse.ts';
import type { Pick } from '../../model/draft.ts';
import { docUrl } from '../bridge.ts';
import { bridge } from '../bridge-client.ts';
import { useApp } from './store.tsx';
import type { Model } from '../../model/model.ts';

const ICONS: Record<string, string> = {
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm-6 9c0-3.5 2.7-6 6-6s6 2.500 6 6M16 4.500a3.500 3.500 0 0 1 0 6.500M17.500 14.500c2.200.700 3.500 2.700 3.500 5.500',
  tree: 'M12 4v5M6 20v-4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v4M12 9v5M9 4h6v5H9zM3.500 20h5M15.500 20h5',
  events: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4', documents: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.500 9.500h.01',
  places: 'M12 21s7-6.300 7-11.500A7 7 0 0 0 5 9.500C5 14.700 12 21 12 21Zm0-9a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z', sources: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11',
  clans: 'M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z', tasks: 'M4 7l2 2 3-4M4 16l2 2 3-4M12 7h8M12 17h8', reports: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7M9 7h3',
  calendar: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', checks: 'M12 4l9 16H3zM12 10v4M12 17h.01', duplicates: 'M8 8h12v12H8zM16 8V4H4v12h4', stats: 'M5 20V10M12 20V4M19 20v-7',
  plus: 'M12 5v14M5 12h14', edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', star: 'M12 4l2.500 5.200 5.500.800-4 4 1 5.700-5-2.700-5 2.700 1-5.700-4-4 5.500-.800z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM16 16l4.500 4.500', close: 'M6 6l12 12M18 6L6 18', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', left: 'M15 6l-6 6 6 6', back: 'M20 12H4M10 6l-6 6 6 6', right: 'M9 6l6 6-6 6',
  filter: 'M4 6h16M7 12h10M10 18h4', more: 'M6 12h.01M12 12h.01M18 12h.01', link: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1', columns: 'M4 5h16v14H4zM10 5v14M15 5v14',
  undo: 'M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3', redo: 'M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3', fit: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5', fold: 'M12 3v6M9 6.500l3 3 3-3M12 21v-6M9 17.500l3-3 3 3M4 12h16', unfold: 'M12 9V3M9 5.500l3-3 3 3M12 15v6M9 18.500l3 3 3-3M4 12h16', frame: 'M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4M9 9h6v6H9z', save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6', print: 'M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z',
};
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 2.6 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={ICONS[name] ?? ''} /></svg>;
}
export function Btn({ icon, children, kind = '', title, onClick, disabled, active, type = 'button' }: { icon?: string; children?: ReactNode; kind?: '' | 'primary' | 'ghost' | 'danger'; title?: string; onClick?: () => void; disabled?: boolean; active?: boolean; type?: 'button' | 'submit' }) {
  return <button type={type} className={`btn ${kind} ${children ? '' : 'square'} ${active ? 'active' : ''}`} title={title} aria-label={children ? undefined : title} aria-pressed={active} onClick={onClick} disabled={disabled}>{icon && <Icon name={icon} size={16} />}{children}</button>;
}

/** Closes on Escape and on a press outside. */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) close(); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key, true); };
  });
  return ref;
}
export interface MenuItem { label: string; icon?: string; run?: () => void; danger?: boolean; checked?: boolean; disabled?: boolean; line?: boolean }
export function MenuButton({ items, icon = 'more', label, title, kind = 'ghost' }: { items: MenuItem[] | (() => MenuItem[]); icon?: string; label?: string; title: string; kind?: '' | 'primary' | 'ghost' }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return <div className="menu-wrap" ref={ref}>
    <Btn icon={icon} kind={kind} title={title} active={open} onClick={() => setOpen(!open)}>{label}</Btn>
    {open && <MenuList items={typeof items === 'function' ? items() : items} close={() => setOpen(false)} />}
  </div>;
}
export function MenuList({ items, close, style }: { items: MenuItem[]; close: () => void; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const [shift, setShift] = useState<CSSProperties>({});
  // keep the menu inside the window
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    const dx = Math.min(0, window.innerWidth - 8 - r.right) + Math.max(0, 8 - r.left);
    const dy = Math.min(0, window.innerHeight - 8 - r.bottom);
    if (dx || dy) setShift({ transform: `translate(${dx}px, ${dy}px)` });
    ref.current!.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }, []);
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const b = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    b[(b.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : b.length - 1)) % b.length]?.focus();
  };
  return <div className="menu" role="menu" ref={ref} style={{ ...style, ...shift }} onKeyDown={key}>
    {items.map((it, i) => it.line ? <hr key={i} /> : <button key={i} role="menuitem" className={it.danger ? 'danger' : ''} disabled={it.disabled} onClick={() => { close(); it.run?.(); }}>
      <span className="menu-mark">{it.checked ? '✓' : it.icon ? <Icon name={it.icon} size={15} /> : ''}</span>{it.label}</button>)}
  </div>;
}

/** Open dialogs with something typed into them. Main asks before it closes a file under them, and the assistant waits. */
let unfinished = 0;
const count = (by: 1 | -1): void => { unfinished += by; void bridge.setCardOpen(unfinished > 0); };
/** `unsaved` is for a dialog that knows better than «something was typed». */
export function Dialog({ title, children, footer, onClose, wide, onSubmit, unsaved }: { unsaved?: boolean; title: ReactNode; children: ReactNode; footer?: ReactNode; onClose: () => void; wide?: boolean | 'full'; onSubmit?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [typed, setTyped] = useState(false);
  const dirty = unsaved ?? (typed && onSubmit !== undefined);
  useEffect(() => { if (!dirty) return undefined; count(1); return () => count(-1); }, [dirty]);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    // the browser would focus the close button; Enter there would throw the form away
    if (document.activeElement?.closest('header')) (d.querySelector<HTMLElement>('.dialog-body input:not([type=checkbox], [type=radio]), .dialog-body textarea') ?? d).focus();
  }, []);
  const name = useId();
  const body = <><header><h2 id={name}>{title}</h2><Btn icon="close" kind="ghost" title="Закрыть" onClick={onClose} /></header><div className="dialog-body">{children}</div>{footer && <footer>{footer}</footer>}</>;
  return <dialog ref={ref} tabIndex={-1} aria-labelledby={name} className={wide === 'full' ? 'full' : wide ? 'wide' : ''} 
    onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); e.stopPropagation(); onClose(); } }}
    onCancel={(e) => { e.preventDefault(); if (e.target === e.currentTarget) onClose(); }}
    // the browser may refuse to keep a dialog open; ours closes only by leaving the page
    onClose={(e) => { if (e.target === e.currentTarget && ref.current?.isConnected && !ref.current.open) ref.current.showModal(); }}>
    {onSubmit ? <form onChange={() => setTyped(true)} onSubmit={(e) => { e.preventDefault(); onSubmit(); }} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit(); } }}>{body}</form> : <div className="form">{body}</div>}
  </dialog>;
}
export function Row({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string | null }) {
  return <div className="row" role="group" aria-label={label}><span className="row-label" onClick={(e) => e.currentTarget.parentElement!.querySelector<HTMLElement>('input:not([type=checkbox]), textarea')?.focus()}>{label}</span><span className="row-body">{children}{error ? <em className="error">{error}</em> : hint ? <em>{hint}</em> : null}</span></div>;
}
export const Text = ({ value, onChange, ...p }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; type?: string; list?: string }) => <input {...p} value={value} onChange={(e) => onChange(e.target.value)} />;
export function Area({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <textarea rows={Math.min(12, Math.max(3, value.split('\n').length + 1))} value={value} onChange={(e) => onChange(e.target.value)} />;
}
export function Select<X extends string | number>({ value, onChange, options, label }: { value: X; onChange: (v: X) => void; options: readonly (readonly [X, string])[]; label?: string }) {
  return <select aria-label={label} value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>{options.map(([v, t]) => <option key={v} value={String(v)}>{t}</option>)}</select>;
}
export function Segmented<X extends string | number>({ value, onChange, options, label }: { value: X; onChange: (v: X) => void; options: readonly (readonly [X, string])[]; label: string }) {
  return <div className="segmented" role="radiogroup" aria-label={label}>{options.map(([v, t]) => <button type="button" key={v} role="radio" aria-checked={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{t}</button>)}</div>;
}
export const Check = ({ value, onChange, children }: { value: boolean; onChange: (v: boolean) => void; children: ReactNode }) => <label className="check"><input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />{children}</label>;

const CALENDARS = [[0, 'новый стиль'], [1, 'старый стиль'], [2, 'до н. э.']] as const;
export interface DateDraft { date: GDate | null; bad: boolean }
/** Free-text date with a kind and a calendar: «около 1880» typed by hand sets the kind itself. */
export function DateInput({ value, onChange }: { value: GDate | null; onChange: (d: DateDraft) => void }) {
  const [kind, setKind] = useState(value?.type ?? 0);
  const [cal, setCal] = useState(value?.calendar ?? 0);
  const [a, setA] = useState(value ? partsText(value.first) : '');
  const [b, setB] = useState(value ? partsText(value.second) : '');
  const [bad, setBad] = useState(false);
  // rare: «с 01.01.1917 ст. ст. по 1920 н. ст.»; only then the second date shows a calendar of its own
  const [mixed] = useState(!!value && isRange(value.type) && value.calendar2 !== value.calendar);
  const [ownCal2, setOwnCal2] = useState(value?.calendar2 ?? 0);
  const push = (k: number, c: number, x: string, y: string, c2 = mixed ? ownCal2 : c) => {
    if (x.trim() === '' && (!isRange(k) || y.trim() === '')) { setBad(false); onChange({ date: null, bad: false }); return; }
    // words in the text win over the select
    const typed = parseRuDate(x, c);
    let d: GDate | null;
    if (typed && typed.type !== 0) { d = typed; setKind(typed.type); setCal(typed.calendar); }
    else if (typed && typed.calendar !== c) { d = { ...typed, type: k }; setCal(typed.calendar); }
    else if (isRange(k)) {
      const second = parseRuDate(y, c2);
      d = typed && second && second.type === 0 ? { type: k, first: typed.first, second: second.first, calendar: c, calendar2: second.calendar } : null;
    } else d = typed ? { ...typed, type: k } : null;
    setBad(!d);
    onChange({ date: d, bad: !d });
  };
  const tidy = () => { const t = parseRuDate(a, cal); if (t && t.type !== 0) { setA(partsText(t.first)); setB(partsText(t.second)); } };
  const shown = !bad && a ? ((): string => { const t = parseRuDate(a, cal); if (!t) return ''; const s = parseRuDate(b, mixed ? ownCal2 : cal); return formatGeneryDate(t.type !== 0 ? t : { ...t, type: kind, second: isRange(kind) && s ? s.first : t.second, calendar2: isRange(kind) ? (s?.calendar ?? cal) : 0 }); })() : '';
  return <span className="date-input">
    <Select label="Вид даты" value={kind} options={DATE_KINDS} onChange={(k) => { setKind(k); push(k, cal, a, b); }} />
    <input className={bad ? 'bad' : ''} aria-label="Дата" placeholder="дд.мм.гггг, 1880, март 1880" value={a} onBlur={tidy} onChange={(e) => { setA(e.target.value); push(kind, cal, e.target.value, b); }} />
    {isRange(kind) && <input className={bad ? 'bad' : ''} aria-label="Вторая дата" placeholder="вторая дата" value={b} onChange={(e) => { setB(e.target.value); push(kind, cal, a, e.target.value); }} />}
    <Select label="Календарь" value={cal} options={CALENDARS} onChange={(c) => { setCal(c); push(kind, c, a, b); }} />
    {mixed && isRange(kind) && <Select label="Календарь второй даты" value={ownCal2} options={CALENDARS} onChange={(c) => { setOwnCal2(c); push(kind, cal, a, b, c); }} />}
    <em className={bad ? 'error' : ''}>{bad ? 'Не понял дату. Примеры: 12.03.1880, около 1880, между 1880 и 1885' : shown}</em>
  </span>;
}

export interface Option { id: number; label: string; sub?: string }
/** A pick from the tree, or a name of something to create. */
export type { Pick };
const fold = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
/** Input with a list of matches; `canCreate` adds «Создать …» for a name that is not there yet. */
export function Picker({ value, options, onChange, placeholder, canCreate, autoFocus, label }: { value: Pick; options: readonly Option[]; onChange: (p: Pick) => void; placeholder?: string; canCreate?: boolean; autoFocus?: boolean; label?: string }) {
  const nameOf = (v: Pick) => (v === null ? '' : 'create' in v ? v.create : (options.find((o) => o.id === v.id)?.label ?? ''));
  const [text, setText] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<CSSProperties>({});
  const open = text !== null;
  const found = useMemo(() => {
    if (text === null) return [];
    const words = fold(text).split(/[\s,]+/).filter(Boolean);
    const hits = options.filter((o) => { const s = fold(`${o.label} ${o.sub ?? ''}`); return words.every((w) => s.includes(w)); });
    const q = fold(text.trim());
    return hits.sort((x, y) => Number(fold(y.label).startsWith(q)) - Number(fold(x.label).startsWith(q))).slice(0, 60);
  }, [text, options]);
  const create = canCreate && text?.trim() && !found.some((o) => fold(o.label) === fold(text.trim())) ? text.trim() : null;
  const total = found.length + (create ? 1 : 0);
  const choose = (i: number) => { onChange(i < found.length ? { id: found[i]!.id } : { create: create! }); setText(null); };
  useLayoutEffect(() => {
    if (!open) return;
    const r = box.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 12;
    setPos(below > 220 ? { left: r.left, top: r.bottom + 4, width: Math.max(r.width, 300), maxHeight: Math.min(320, below) } : { left: r.left, bottom: window.innerHeight - r.top + 4, width: Math.max(r.width, 300), maxHeight: Math.min(320, r.top - 12) });
  }, [open]);
  return <span className="picker">
    <input ref={box} role="combobox" aria-label={label} aria-expanded={open} aria-controls={id} autoFocus={autoFocus} placeholder={placeholder} value={text ?? nameOf(value)}
      onFocus={(e) => { setText(nameOf(value)); setAt(0); e.target.select(); }} onChange={(e) => { setText(e.target.value); setAt(0); }}
      onBlur={() => {
        // leaving the field keeps what was typed: a known name is picked, a new one is created
        if (text === null) return;
        const t = text.trim();
        if (t === '') { if (value) onChange(null); } else if (t !== nameOf(value)) { const same = options.filter((o) => fold(o.label) === fold(t)); if (same.length === 1) onChange({ id: same[0]!.id }); else if (canCreate) onChange({ create: t }); }
        setText(null);
      }}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((x) => Math.min(total - 1, x + 1)); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((x) => Math.max(0, x - 1)); }
        else if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && total > 0) { e.preventDefault(); choose(Math.min(at, total - 1)); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setText(null); box.current?.blur(); }
      }} />
    {value && !open && 'create' in value && <span className="tag">новое</span>}
    {value && !open && <button type="button" className="clear" title="Очистить" onClick={() => onChange(null)}><Icon name="close" size={13} /></button>}
    {open && total > 0 && <span className="options" id={id} role="listbox" style={pos}>{Array.from({ length: total }, (_, i) => {
      const o = found[i];
      return <span key={o?.id ?? 'new'} role="option" aria-selected={i === at} className={i === at ? 'at' : ''} ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>{o ? <>{o.label}{o.sub && <small>{o.sub}</small>}</> : <>Создать «{create}»</>}</span>;
    })}</span>}
  </span>;
}

/** Photo of a person (the framed part of the main document) or initials. */
export function Avatar({ m, id, size = 32, table = 13 }: { m: Model; id: number; size?: number; table?: number }) {
  const { doc } = useApp();
  const link = m.mainPhoto(table, id);
  const path = link ? m.layer.documents.find((d) => d.meta.recId === link.documentId)?.path : undefined;
  const ok = path && /\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(path) && (!doc?.missingFiles.includes(path) || doc.previews.includes(path));
  const sex = table === 13 ? m.persons.get(id)?.sex : null;
  return <span className={`avatar sex${sex ?? 0}`} style={{ width: size, height: size, fontSize: size * 0.36 }}>
    {ok ? <Framed src={docUrl(path)} frame={link!.frame} size={size} /> : table === 13 ? (m.givenName(id)[0] ?? '') + (m.surname(id)[0] ?? '') || '?' : ''}
  </span>;
}
export function Framed({ src, frame, size }: { src: string; frame: { x1: number; y1: number; x2: number; y2: number } | null; size: number }) {
  const [n, setN] = useState<{ w: number; h: number } | null>(null);
  const f = frame ?? { x1: 0, y1: 0, x2: 1, y2: 1 };
  let style: CSSProperties = { opacity: 0 };
  if (n) {
    const [fw, fh] = [(f.x2 - f.x1) * n.w, (f.y2 - f.y1) * n.h];
    const k = size / Math.min(fw, fh);
    style = { width: n.w * k, height: n.h * k, left: size / 2 - (f.x1 * n.w + fw / 2) * k, top: frame ? size / 2 - (f.y1 * n.h + fh / 2) * k : 0 };
  }
  return <img src={src} alt="" draggable={false} style={style} onLoad={(e) => setN({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />;
}

export interface Column<R> { key: string; title: string; width: number; text: (r: R) => string; cell?: (r: R) => ReactNode; sort?: (r: R) => string | number | null; align?: 'right' }
/** Virtual table: only the visible rows exist, so thousands of people scroll freely. */
export function DataTable<R>({ rows, columns, keyOf, selected, onSelect, onOpen, sort, onSort, empty, onContext }: { rows: readonly R[]; columns: readonly Column<R>[]; keyOf: (r: R) => number; selected: number | null; onSelect: (r: R) => void; onOpen?: (r: R) => void; sort: { key: string; desc: boolean } | null; onSort: (s: { key: string; desc: boolean } | null) => void; empty: ReactNode; onContext?: (r: R) => MenuItem[] }) {
  const H = 34;
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, h: 800 });
  const [ctx, setCtx] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const ctxRef = useDismiss(ctx !== null, () => setCtx(null));
  const sorted = useMemo(() => {
    const c = sort && columns.find((x) => x.key === sort.key);
    if (!c) return rows;
    const val = c.sort ?? c.text;
    const coll = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
    // empty values stay at the end in both directions
    return rows.map((r) => ({ r, v: val(r) })).sort((a, b) => {
      const [ea, eb] = [a.v === null || a.v === '', b.v === null || b.v === ''];
      if (ea || eb) return Number(ea) - Number(eb);
      const d = typeof a.v === 'number' && typeof b.v === 'number' ? a.v - b.v : coll.compare(String(a.v), String(b.v));
      return sort.desc ? -d : d;
    }).map((x) => x.r);
  }, [rows, columns, sort]);
  const at = selected === null ? -1 : sorted.findIndex((r) => keyOf(r) === selected);
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setView((v) => ({ ...v, h: el.clientHeight })));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const el = box.current!;
    if (at < 0) return;
    const y = at * H;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + H * 2 > el.scrollTop + el.clientHeight) el.scrollTop = y + H * 2 - el.clientHeight;
  }, [at]);
  const from = Math.max(0, Math.floor(view.top / H) - 8);
  const to = Math.min(sorted.length, Math.ceil((view.top + view.h) / H) + 8);
  const width = columns.reduce((s, c) => s + c.width, 0);
  const grid = { gridTemplateColumns: columns.map((c) => `minmax(${c.width}px, ${c.width}fr)`).join(' '), minWidth: width };
  return <div className="table" ref={box} tabIndex={0} role="grid" aria-rowcount={sorted.length} onScroll={(e) => setView({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}
    onKeyDown={(e) => {
      if (e.target !== e.currentTarget) return;
      const page = Math.max(1, Math.floor(view.h / H) - 2);
      const step = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -1e9, End: 1e9 }[e.key];
      if (step !== undefined && sorted.length) { e.preventDefault(); onSelect(sorted[Math.max(0, Math.min(sorted.length - 1, (at < 0 ? (step > 0 ? -1 : 0) : at) + step))]!); }
      if (e.key === 'Enter' && at >= 0) onOpen?.(sorted[at]!);
    }}>
    <div className="tr th" style={grid} role="row">{columns.map((c) => <button key={c.key} role="columnheader" aria-sort={sort?.key === c.key ? (sort.desc ? 'descending' : 'ascending') : 'none'} className={c.align ?? ''} onClick={() => onSort(sort?.key !== c.key ? { key: c.key, desc: false } : sort.desc ? null : { key: c.key, desc: true })}>{c.title}{sort?.key === c.key && <Icon name={sort.desc ? 'down' : 'up'} size={12} />}</button>)}</div>
    {sorted.length === 0 && <div className="empty">{empty}</div>}
    <div style={{ height: sorted.length * H, position: 'relative', minWidth: width }}>{sorted.slice(from, to).map((r, i) => <div key={keyOf(r)} role="row" aria-selected={keyOf(r) === selected} className={`tr ${keyOf(r) === selected ? 'on' : ''}`} style={{ ...grid, position: 'absolute', top: (from + i) * H, left: 0, right: 0 }}
      onMouseDown={() => onSelect(r)} onDoubleClick={() => onOpen?.(r)} onContextMenu={(e) => { if (!onContext) return; e.preventDefault(); onSelect(r); setCtx({ x: e.clientX, y: e.clientY, items: onContext(r) }); }}>
      {columns.map((c) => <div key={c.key} role="gridcell" className={c.align ?? ''} title={c.text(r)}>{c.cell ? c.cell(r) : c.text(r)}</div>)}</div>)}</div>
    {ctx && <div ref={ctxRef} className="ctx" style={{ left: ctx.x, top: ctx.y }}><MenuList items={ctx.items} close={() => setCtx(null)} /></div>}
  </div>;
}
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div className="blank"><h3>{title}</h3>{children}</div>;
