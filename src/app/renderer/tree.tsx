import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as RPointerEvent } from 'react';
import type { Frame } from '../../core/atdb/genery-layer.ts';
import { butterfly, descendantCircle, fanChart } from '../../model/charts.ts';
import { T } from '../../model/fields.ts';
import type { Model } from '../../model/model.ts';
import { DEFAULT_NODE_SIZE, DEFAULT_TREE_OPTIONS, layoutTree, revealPerson } from '../../model/tree-layout.ts';
import type { AdoptedMode, TreeBranch, TreeDirection, TreeKind, TreeLayout, TreeNode, TreeOptions } from '../../model/tree-layout.ts';
import { branchLabel, pageTiles, renderChartSvg, renderTreeSvg, STYLE_PRESETS } from '../../model/tree-svg.ts';
import type { NodeField, NodeFieldName, TreeStyle } from '../../model/tree-svg.ts';
import { bridge, docUrl } from '../bridge-client.ts';
import { fileName } from './os.ts';
import { useOptions } from './cards.tsx';
import { FilterButton } from './filters-ui.tsx';
import { isImage, useObjectMenu, useRelativeMenu } from './inspector.tsx';
import { Toolbar } from './lists.tsx';
import { PAPER } from './reports.tsx';
import { useDoc } from './store.tsx';
import { Btn, Check, Dialog, Empty, MenuButton, MenuList, Picker, Row, Segmented, Select, Text } from './ui.tsx';

const PAD = 16;
/** One object for every render: a fresh `{}` would redo the layout each time. */
interface Fold { mode: 'open' | 'direct'; toggled: string[] }
const NO_FOLDS: Record<string, Fold> = {};
const DIRECT: Fold = { mode: 'direct', toggled: [] };
type View = TreeKind | 'fan' | 'circle' | 'descCircle' | 'butterfly';
interface Conf { view: View; up: number | null; down: number | null; direction: TreeDirection; spouses: boolean; adopted: AdoptedMode; hideChildless: boolean; hideDivorced: boolean; hideUnofficial: boolean; preset: string; fields: NodeFieldName[]; marriageDates: boolean; ribbon: boolean; width: number; font: number; placeholders: boolean }
const BASE: Conf = { view: 'all', up: null, down: null, direction: 'down', spouses: true, adopted: 'show', hideChildless: false, hideDivorced: false, hideUnofficial: false, preset: 'auto', fields: ['photo', 'surname', 'givenName', 'patronymic', 'lifeYears'], marriageDates: true, ribbon: true, width: 150, font: 12, placeholders: false };
const VIEWS: readonly (readonly [View, string])[] = [['direct', 'Предки и потомки'], ['directSiblings', 'С братьями и сёстрами'], ['ancestors', 'Предки'], ['descendants', 'Потомки'], ['blood', 'Кровные родственники'], ['all', 'Все родственники'], ['maleLine', 'Мужская линия'], ['femaleLine', 'Женская линия'], ['fan', 'Веер предков'], ['circle', 'Круг предков'], ['descCircle', 'Круг потомков'], ['butterfly', 'Бабочка']];
const CHARTS: ReadonlySet<View> = new Set<View>(['fan', 'circle', 'descCircle', 'butterfly']);
const FIELD_LABELS: readonly (readonly [NodeFieldName, string])[] = [['photo', 'Фото'], ['surname', 'Фамилия'], ['birthSurname', 'Фамилия при рождении'], ['givenName', 'Имя'], ['patronymic', 'Отчество'], ['lifeYears', 'Годы жизни'], ['birth', 'Рождение: дата и место'], ['death', 'Смерть: дата и место'], ['occupation', 'Занятие']];
const FIELD_STYLE: Partial<Record<NodeFieldName, Partial<NodeField>>> = { surname: { bold: true }, birthSurname: { prefix: '(', suffix: ')', sameLine: true }, patronymic: { sameLine: true }, lifeYears: { scale: 0.92, muted: true }, birth: { prefix: 'р. ', scale: 0.88, muted: true }, death: { prefix: 'ум. ', scale: 0.88, muted: true }, occupation: { scale: 0.88, muted: true } };

function useDark(): boolean {
  const { setting } = useDoc();
  const theme = setting('theme', 'auto');
  const [sys, setSys] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => { const q = matchMedia('(prefers-color-scheme: dark)'); const h = () => setSys(q.matches); q.addEventListener('change', h); return () => q.removeEventListener('change', h); }, []);
  return theme === 'auto' ? sys : theme === 'dark';
}
export const autoPreset = (dark: boolean): TreeStyle => STYLE_PRESETS[dark ? 'dark' : 'light']!.style;

// Photos are inlined: the same picture goes to the screen, to SVG/PNG files and to print.
const cache = new Map<string, string | null>();
async function inlinePhoto(path: string, frame: Frame | null): Promise<string | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = docUrl(path);
    await img.decode();
    const f = frame ?? { x1: 0, y1: 0, x2: 1, y2: 1 };
    const [w, h] = [(f.x2 - f.x1) * img.naturalWidth, (f.y2 - f.y1) * img.naturalHeight];
    const k = Math.min(1, 260 / Math.max(w, h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    c.getContext('2d')!.drawImage(img, f.x1 * img.naturalWidth, f.y1 * img.naturalHeight, w, h, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.85);
  } catch { return null; }
}
function usePhotos(m: Model, people: ReadonlySet<number>, on: boolean, file: string, missing: readonly string[]): ReadonlyMap<number, string> {
  const [tick, setTick] = useState(0);
  const wanted = useMemo(() => {
    const r: { person: number; key: string; path: string; frame: Frame | null }[] = [];
    if (on) for (const p of people) {
      const l = m.mainPhoto(T.Person, p);
      const d = l && m.layer.documents.find((x) => x.meta.recId === l.documentId);
      if (d && isImage(d.path) && !missing.includes(d.path)) r.push({ person: p, key: `${file}|${d.path}|${JSON.stringify(l.frame)}`, path: d.path, frame: l.frame });
    }
    return r;
  }, [m, people, on, file, missing]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const todo = wanted.filter((w) => !cache.has(w.key));
      for (let i = 0; i < todo.length && live; i += 8) {
        await Promise.all(todo.slice(i, i + 8).map(async (w) => { cache.set(w.key, await inlinePhoto(w.path, w.frame)); }));
        if (live) setTick((t) => t + 1);
      }
    })();
    return () => { live = false; };
  }, [wanted]);
  return useMemo(() => new Map(wanted.flatMap((w) => { const u = cache.get(w.key); return u ? [[w.person, u] as const] : []; })), [wanted, tick]);
}

/**
 * Cards travel from their old places to the new ones, those that appear come out of the pressed card,
 * lines that changed fade in. `shift` is how far the anchor card moved inside the drawing.
 */
function glide(area: HTMLElement, from: TreeLayout, to: TreeLayout, shift: readonly [number, number], pressed: TreeNode | null): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || to.nodes.length > 1500) return;
  const time = { duration: 380, easing: 'cubic-bezier(.3,.1,.2,1)', fill: 'backwards' } as const;
  const was = new Map(from.nodes.map((n) => [n.key, n]));
  const now = new Map(to.nodes.map((n) => [n.key, n]));
  const at = (x: number, y: number): string => `translate(${x}px, ${y}px)`;
  for (const g of area.querySelectorAll<SVGGElement>('g[data-node]')) {
    const n = now.get(g.dataset.node!)!;
    const o = was.get(n.key) ?? pressed;
    if (!o) { g.animate([{ opacity: 0 }, { opacity: 1 }], time); continue; }
    const [x, y] = [o.x + shift[0], o.y + shift[1]];
    if (was.has(n.key)) { if (Math.abs(x - n.x) + Math.abs(y - n.y) > 0.5) g.animate([{ transform: at(x, y) }, { transform: at(n.x, n.y) }], time); }
    else g.animate([{ transform: at(x, y), opacity: 0 }, { transform: at(n.x, n.y), opacity: 1 }], time);
  }
  const same = new Set(from.links.map((l) => `${l.key}|${l.points.map(([x, y]) => `${Math.round(x + shift[0])},${Math.round(y + shift[1])}`).join()}`));
  const still = new Set(to.links.filter((l) => same.has(`${l.key}|${l.points.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join()}`)).map((l) => l.key));
  for (const p of area.querySelectorAll<SVGPathElement>('path[data-link]')) if (!still.has(p.dataset.link!)) p.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], time);
  for (const b of area.querySelectorAll('.branch')) b.animate([{ opacity: 0 }, { opacity: 0, offset: 0.6 }, { opacity: 1 }], time);
}

/** Draws the picture at double size, or as large as a canvas may be. */
async function svgToPng(svg: string, w: number, h: number): Promise<Uint8Array> {
  const k = Math.min(2, 16000 / w, 16000 / h, Math.sqrt(2e8 / (w * h)));
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    const png = await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/png'));
    if (!png) throw new Error('Картинка вышла слишком большой. Сохраните древо в PDF или SVG.');
    return new Uint8Array(await png.arrayBuffer());
  } finally { URL.revokeObjectURL(url); }
}

export function TreeSection() {
  const { m, doc, root, setRoot, sel, selId, select, show, setting, setSetting, filtered, attempt, toast } = useDoc();
  const options = useOptions(m)(T.Person);
  const relatives = useRelativeMenu();
  const objectMenu = useObjectMenu();
  const dark = useDark();
  const c: Conf = { ...BASE, ...setting<Partial<Conf>>('tree', {}) };
  const set = (p: Partial<Conf>) => setSetting('tree', { ...c, ...p });
  // what is folded depends on whose tree it is: the direct line of one person is a side branch of another
  const folds = setting('folds', NO_FOLDS);
  const wide = c.view === 'all' || c.view === 'blood';
  // the wide views store what differs from the direct line, the others what is closed
  const foldKey = `${doc.dbGuid ?? ''}/${root === null ? '' : m.guidOf(T.Person, root)}${wide ? '' : '/line'}`;
  const { mode, toggled } = folds[foldKey] ?? DIRECT;
  const collapsed = useMemo(() => new Set(toggled), [toggled]);
  const setFold = (mode: Fold['mode'], s: Iterable<string>) => setSetting('folds', { ...folds, [foldKey]: { mode, toggled: [...s] } });
  const [dialog, setDialog] = useState<'look' | 'print' | null>(null);
  const [ctx, setCtx] = useState<{ x: number; y: number; id: number } | null>(null);
  const chartView = CHARTS.has(c.view);
  const hasPhoto = c.fields.includes('photo');

  const styled = (base: TreeStyle): TreeStyle => ({ ...base, fontSize: c.font, smallFontSize: Math.max(8, c.font - 2), marriageDates: c.marriageDates, mourningRibbon: c.ribbon, fields: FIELD_LABELS.filter(([f]) => c.fields.includes(f)).map(([f]) => ({ field: f, ...FIELD_STYLE[f] })) });
  const style = useMemo(() => styled(c.preset === 'auto' ? autoPreset(dark) : (STYLE_PRESETS[c.preset] ?? STYLE_PRESETS.light!).style), [JSON.stringify(c), dark]); // eslint-disable-line
  const size = useMemo(() => {
    const lines = c.fields.filter((f) => !['photo', 'patronymic', 'birthSurname'].includes(f)).length + c.fields.filter((f) => f === 'birth' || f === 'death').length;
    return { ...DEFAULT_NODE_SIZE, w: c.width, h: Math.max(hasPhoto ? 72 : 40, Math.round(lines * c.font * 1.32 + 16)) };
  }, [c.fields.join(), c.width, c.font, hasPhoto]); // eslint-disable-line
  const treeOptions = useMemo((): TreeOptions | null => (root === null || chartView ? null : {
    ...DEFAULT_TREE_OPTIONS, root, kind: c.view as TreeKind, up: c.up, down: c.down, direction: c.direction, spouses: c.spouses, adopted: c.adopted, hideChildlessSpouses: c.hideChildless, hideDivorced: c.hideDivorced, hideUnofficial: c.hideUnofficial,
    collapsed, fold: mode, size, ...(filtered ? { persons: filtered, filterMode: c.placeholders ? 'placeholder' as const : 'stop' as const } : {}),
  }), [root, JSON.stringify(c), collapsed, mode, filtered, size, chartView]); // eslint-disable-line
  const layout = useMemo(() => (treeOptions ? layoutTree(m, treeOptions) : null), [m, treeOptions]);
  const chart = useMemo(() => {
    if (root === null || !chartView) return null;
    // empty rings beyond the oldest known ancestor only shrink the picture; one shows where to search
    const depth = (p: number, left: number): number => (left === 0 ? 0 : Math.max(0, ...m.parents(p).map((q) => 1 + depth(q, left - 1))));
    const up = c.up ?? Math.min(6, depth(root, 6) + 1), down = c.down ?? 4;
    return c.view === 'descCircle' ? descendantCircle(m, root, { generations: down }) : c.view === 'butterfly' ? butterfly(m, root, { up, down }) : fanChart(m, root, { generations: up, shape: c.view === 'fan' ? 'fan' : 'circle', emptySectors: true });
  }, [m, root, c.view, c.up, c.down, chartView]);
  const people = useMemo(() => layout?.people ?? new Set<number>(), [layout]);
  const unavailable = useMemo(() => doc.missingFiles.filter((p) => !doc.previews.includes(p)), [doc]);
  const photos = usePhotos(m, people, hasPhoto, doc.file, unavailable);
  const svg = useMemo(() => (layout ? renderTreeSvg(m, layout, style, photos) : chart ? renderChartSvg(m, chart, style) : ''), [m, layout, chart, style, photos]);
  const [W, H] = layout ? [layout.width, layout.height] : chart ? [chart.width, chart.height] : [0, 0];

  // ── moving around ──
  const area = useRef<HTMLDivElement>(null);
  const [v, setV] = useState({ x: 0, y: 0, k: 1 });
  const anchor = useRef<{ person: number; x: number; y: number } | null>(null);
  const before = useRef<{ layout: TreeLayout; pressed: TreeNode | null } | null>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const fit = () => { const r = area.current?.getBoundingClientRect(); if (!r || !W) return; const k = Math.min(1.2, r.width / (W + PAD * 2), r.height / (H + PAD * 2)); setV({ k, x: (r.width - W * k) / 2, y: (r.height - H * k) / 2 }); };
  const center = (person: number | null, k?: number) => {
    const r = area.current?.getBoundingClientRect();
    const n = layout?.nodes.find((x) => x.person === person && !x.duplicateOf);
    if (!r || !n) return false;
    setV((o) => { const z = k ?? o.k; return { k: z, x: r.width / 2 - (n.x + n.w / 2) * z, y: r.height / 2 - (n.y + n.h / 2) * z }; });
    return true;
  };
  const zoom = (f: number, px?: number, py?: number) => setV((o) => { const r = area.current!.getBoundingClientRect(); const [x, y] = [px ?? r.width / 2, py ?? r.height / 2]; const k = Math.max(0.03, Math.min(4, o.k * f)); return { k, x: x - ((x - o.x) / o.k) * k, y: y - ((y - o.y) / o.k) * k }; });
  // a new root or view starts readable: whole tree if it fits, otherwise the root in the middle
  useLayoutEffect(() => {
    // nothing of the former picture is worth keeping in place: its shift would throw the new one off the screen
    anchor.current = null; before.current = null;
    const r = area.current?.getBoundingClientRect(); if (!r || !W) return; if (chartView || Math.min(r.width / W, r.height / H) > 0.6 || !center(root, 0.9)) fit();
  }, [root, c.view, c.direction, W > 0]); // eslint-disable-line
  // folding a branch or adding a relative must not throw the picture away from under the pointer
  const goTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (goTo.current !== null && layout?.people.has(goTo.current)) { center(goTo.current); goTo.current = null; anchor.current = null; before.current = null; }
    const a = anchor.current;
    const n = a && layout?.nodes.find((x) => x.person === a.person && !x.duplicateOf);
    if (a && n && (a.x !== n.x || a.y !== n.y)) setV((o) => ({ ...o, x: o.x + (a.x - n.x) * o.k, y: o.y + (a.y - n.y) * o.k }));
    const who = selId !== null && sel?.table === T.Person ? selId : root;
    const cur = layout?.nodes.find((x) => x.person === who && !x.duplicateOf);
    anchor.current = cur ? { person: who!, x: cur.x, y: cur.y } : null;
    const old = before.current;
    if (layout && old?.layout !== layout) {
      if (old && a && n) glide(area.current!, old.layout, layout, [n.x - a.x, n.y - a.y], old.pressed);
      before.current = { layout, pressed: null };
    }
  }, [layout, selId]); // eslint-disable-line
  // somebody chosen elsewhere may sit in a folded branch: unfold the way to them
  useEffect(() => {
    if (!treeOptions || !layout || sel?.table !== T.Person || selId === null || layout.people.has(selId)) return;
    const open = revealPerson(m, treeOptions, selId);
    if (open) { goTo.current = selId; setFold(mode, open); }
  }, [selId]); // eslint-disable-line
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = el.getBoundingClientRect(); if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top); else setV((o) => ({ ...o, x: o.x - e.deltaX, y: o.y - e.deltaY })); };
    el.addEventListener('wheel', wheel, { passive: false });
    const print = () => setDialog('print');
    window.addEventListener('rodoslov:print', print);
    return () => { el.removeEventListener('wheel', wheel); window.removeEventListener('rodoslov:print', print); };
  });
  const personAt = (e: { clientX: number; clientY: number; target: EventTarget }): number | null => {
    if (chart) { const p = (e.target as Element).closest('[data-person]'); return p ? Number(p.getAttribute('data-person')) : null; }
    const r = area.current!.getBoundingClientRect();
    const [x, y] = [(e.clientX - r.left - v.x) / v.k, (e.clientY - r.top - v.y) / v.k];
    return layout?.nodes.find((n) => x >= n.x && x <= n.x + n.w && y >= n.y && y <= n.y + n.h)?.person ?? null;
  };
  const selected = sel?.table === T.Person ? selId : null;
  const down = (e: RPointerEvent<HTMLDivElement>) => { if ((e.target as Element).closest('button, .menu') || e.button !== 0) return; e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, moved: false }; };
  const move = (e: RPointerEvent) => { const d = drag.current; if (!d) return; if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true; if (d.moved) setV((o) => ({ ...o, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y })); };
  const up = (e: RPointerEvent) => { const d = drag.current; drag.current = null; if (!d || d.moved) return; const t = document.elementFromPoint(e.clientX, e.clientY); const p = personAt({ clientX: e.clientX, clientY: e.clientY, target: t ?? e.target }); if (p !== null) select(T.Person, p); };
  const step = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === '+' || e.key === '=') zoom(1.2); else if (e.key === '-') zoom(1 / 1.2); else if (e.key === '0') fit();
    else if (e.key === 'Enter' && selected !== null) show({ kind: 'card', table: T.Person, guid: m.guidOf(T.Person, selected)! });
    else if (e.key.startsWith('Arrow') && layout) {
      e.preventDefault();
      const from = layout.nodes.find((n) => n.person === (selected ?? root) && !n.duplicateOf);
      if (!from) return;
      const [dx, dy] = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key] as [number, number];
      let best: TreeNode | null = null, cost = Infinity;
      for (const n of layout.nodes) { if (n.person === null || n === from) continue; const [ax, ay] = [n.x - from.x, n.y - from.y]; const along = ax * dx + ay * dy; const side = Math.abs(ax * dy) + Math.abs(ay * dx); if (along > 1 && along + side * 2 < cost) { cost = along + side * 2; best = n; } }
      if (best) { select(T.Person, best.person!); center(best.person); }
    }
  };
  const toggle = (n: TreeNode, b: TreeBranch) => {
    const s = new Set(collapsed);
    if (s.has(b.branch)) s.delete(b.branch); else s.add(b.branch);
    // the pressed card stays under the pointer
    anchor.current = { person: n.person!, x: n.x, y: n.y };
    before.current = { layout: layout!, pressed: n };
    setFold(mode, s);
  };
  const flat = c.direction === 'left' || c.direction === 'right';
  const back = c.direction === 'up' || c.direction === 'left';
  const handle = (n: TreeNode, b: TreeBranch | undefined, isUp: boolean) => {
    // an opened branch keeps its handle, so that it can be put back where it was
    if (!b || n.person === null || (b.collapsed ? b.hidden === 0 && !collapsed.has(b.branch) : n.person !== selected && !collapsed.has(b.branch))) return null;
    const start = isUp !== back;
    const [x, y] = flat ? [start ? n.x : n.x + n.w, n.y + n.h / 2] : [n.x + n.w / 2, start ? n.y : n.y + n.h];
    return <button key={b.branch} className={`branch ${b.collapsed ? 'closed' : ''}`} style={{ left: x, top: y, ...(!flat ? { transform: `translate(-50%, ${start ? '-100%' : '0'})` } : {}) }} title={b.collapsed ? `Показать ветвь: ${b.hidden} чел.` : isUp ? 'Свернуть предков' : 'Свернуть ветвь'} onClick={() => toggle(n, b)}>{!b.collapsed ? '−' : flat ? `+${b.hidden}` : branchLabel(b)}</button>;
  };
  const node = layout?.nodes.find((n) => n.person === selected && !n.duplicateOf);
  const name = `Древо ${root === null ? '' : m.fullName(root)}`.trim();
  const out = (fn: () => Promise<string | null>) => void attempt(fn).then((f) => { if (f) toast(`Сохранено: ${fileName(f)}`); });
  // files go to other people: never in the dark colours of this screen
  const forFile = () => (c.preset === 'auto' && dark ? (layout ? renderTreeSvg(m, layout, styled(autoPreset(false)), photos) : renderChartSvg(m, chart!, styled(autoPreset(false)))) : svg);

  return <main className="section">
    <Toolbar title="Древо" {...(layout ? { count: `${layout.people.size} из ${m.persons.size}` } : {})}>
      <span className="wide-pick"><Picker label="Главный человек" value={root === null ? null : { id: root }} options={options} onChange={(p) => { if (p && 'id' in p) { setRoot(p.id); select(T.Person, p.id); } }} /></span>
      <Select label="Вид древа" value={c.view} options={VIEWS} onChange={(view) => set({ view })} />
      <FilterButton /><Btn icon="columns" title="Вид карточек, поколения, оформление" onClick={() => setDialog('look')}></Btn>
      <MenuButton icon="save" title="Напечатать древо, сохранить в PDF или картинкой" label="Печать и сохранение" items={[{ label: 'Печать и PDF…', icon: 'print', disabled: !svg, run: () => setDialog('print') }, { label: 'Картинка PNG…', disabled: !svg, run: () => out(async () => bridge.exportPng(name, await svgToPng(forFile(), W + PAD * 2, H + PAD * 2))) }, { label: 'Картинка SVG…', disabled: !svg, run: () => out(() => bridge.exportText(name, 'svg', forFile())) }]} />
    </Toolbar>
    <div className="canvas" ref={area} tabIndex={0} role="application" aria-label="Древо" style={{ background: style.background ?? undefined }} onPointerDown={down} onPointerMove={move} onPointerUp={up} onKeyDown={step}
      onDoubleClick={(e) => { const p = personAt(e); if (p !== null) show({ kind: 'card', table: T.Person, guid: m.guidOf(T.Person, p)! }); }} onContextMenu={(e) => { const p = personAt(e); if (p !== null) { e.preventDefault(); select(T.Person, p); setCtx({ x: e.clientX, y: e.clientY, id: p }); } }}>
      {root === null && <Empty title="Древо пока пустое"><Btn icon="plus" kind="primary" onClick={() => show({ kind: 'card', table: T.Person, guid: null })}>Первый человек</Btn></Empty>}
      <div className="drawing" style={{ transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})` }}>
        <div className="svg" style={{ left: -PAD, top: -PAD }} dangerouslySetInnerHTML={{ __html: svg }} />
        {node && <div className="picked" style={{ left: node.x - 4, top: node.y - 4, width: node.w + 8, height: node.h + 8 }} />}
        {layout?.nodes.map((n) => <span key={n.key}>{handle(n, n.up, true)}{handle(n, n.down, false)}</span>)}
        {node && <div className="node-add" style={{ left: node.x + node.w + 6, top: node.y - 6 }}><MenuButton icon="plus" kind="primary" title="Добавить родственника" items={relatives(node.person!)} /></div>}
      </div>
      <div className="zoomer"><Btn title="Мельче (−)" onClick={() => zoom(1 / 1.25)}>−</Btn><button title="Обычный размер" onClick={() => zoom(1 / v.k)}>{Math.round(v.k * 100)}%</button><Btn title="Крупнее (+)" onClick={() => zoom(1.25)}>+</Btn><Btn icon="fit" title="Всё древо (0)" onClick={fit} /><Btn icon="people" title="К главному человеку" onClick={() => { if (!center(root)) fit(); }} />{layout && wide && (mode === 'open' || collapsed.size > 0) && <Btn title="Оставить предков и потомков главного человека" onClick={() => setFold('direct', [])}>Свернуть всё</Btn>}{layout && (wide ? mode === 'direct' || collapsed.size > 0 : collapsed.size > 0) && <Btn onClick={() => setFold(wide ? 'open' : mode, [])}>Развернуть всё</Btn>}</div>
      {ctx && <div className="ctx" style={{ left: Math.min(ctx.x, innerWidth - 250), top: Math.min(ctx.y, innerHeight - 330) }}><MenuList items={objectMenu(T.Person, ctx.id)} close={() => setCtx(null)} /></div>}
    </div>
    {dialog === 'look' && <Look c={c} set={set} onClose={() => setDialog(null)} />}
    {dialog === 'print' && svg && <PrintDialog name={name} svg={forFile()} w={W} h={H} nodes={layout?.nodes ?? []} onClose={() => setDialog(null)} />}
  </main>;
}

const GENS = [[-1, 'Все'], ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12].map((n) => [n, String(n)] as const)] as const;
function Look({ c, set, onClose }: { c: Conf; set: (p: Partial<Conf>) => void; onClose: () => void }) {
  const chart = CHARTS.has(c.view);
  const gens = (value: number | null, put: (v: number | null) => void, label: string) => <Select label={label} value={value ?? -1} options={GENS} onChange={(n) => put(n === -1 ? null : n)} />;
  return <Dialog title="Вид древа" onClose={onClose} footer={<><Btn onClick={() => set(BASE)}>Как было</Btn><span className="grow" /><Btn kind="primary" onClick={onClose}>Готово</Btn></>}>
    <Row label="Поколений вверх">{gens(c.up, (up) => set({ up }), 'Поколений вверх')}</Row><Row label="Поколений вниз">{gens(c.down, (down) => set({ down }), 'Поколений вниз')}</Row>
    {!chart && <><Row label="Куда растёт"><Segmented label="Куда растёт" value={c.direction} options={[['down', 'Вниз'], ['up', 'Вверх'], ['right', 'Вправо'], ['left', 'Влево']]} onChange={(direction) => set({ direction })} /></Row>
      <Row label="Показывать"><div className="checks"><Check value={c.spouses} onChange={(spouses) => set({ spouses })}>Супругов</Check><Check value={!c.hideChildless} onChange={(x) => set({ hideChildless: !x })}>Бездетные браки</Check><Check value={!c.hideDivorced} onChange={(x) => set({ hideDivorced: !x })}>Бывших супругов</Check><Check value={!c.hideUnofficial} onChange={(x) => set({ hideUnofficial: !x })}>Неофициальные пары</Check><Check value={c.placeholders} onChange={(placeholders) => set({ placeholders })}>Пустые карточки вместо скрытых фильтром</Check></div></Row>
      <Row label="Приёмные дети"><Segmented label="Приёмные дети" value={c.adopted} options={[['show', 'Показывать'], ['asBlood', 'Как родных'], ['hide', 'Скрыть']]} onChange={(adopted) => set({ adopted })} /></Row></>}
    <Row label="Оформление"><Select label="Оформление" value={c.preset} options={[['auto', 'Как у приложения'], ...Object.entries(STYLE_PRESETS).map(([k, s]) => [k, s.title] as const)]} onChange={(preset) => set({ preset })} /></Row>
    <Row label="В карточке"><div className="checks">{FIELD_LABELS.map(([f, l]) => <Check key={f} value={c.fields.includes(f)} onChange={(x) => set({ fields: x ? [...c.fields, f] : c.fields.filter((y) => y !== f) })}>{l}</Check>)}{!chart && <><Check value={c.ribbon} onChange={(ribbon) => set({ ribbon })}>Лента у умерших</Check><Check value={c.marriageDates} onChange={(marriageDates) => set({ marriageDates })}>Год свадьбы</Check></>}</div></Row>
    {!chart && <p className="muted small">Другим цветом нарисованы боковые ветви, штрихом — усыновление, точками — сомнительное родство (достоверность 3 и ниже).</p>}
    {!chart && <Row label="Ширина карточки"><input type="range" min={100} max={280} step={10} value={c.width} aria-label="Ширина карточки" onChange={(e) => set({ width: Number(e.target.value) })} /></Row>}
    <Row label="Размер шрифта"><input type="range" min={9} max={18} value={c.font} aria-label="Размер шрифта" onChange={(e) => set({ font: Number(e.target.value) })} /></Row>
  </Dialog>;
}

const MM = 0.2646; // one drawing unit is a CSS pixel
function PrintDialog({ name, svg, w, h, nodes, onClose }: { name: string; svg: string; w: number; h: number; nodes: readonly TreeNode[]; onClose: () => void }) {
  const { attempt, toast } = useDoc();
  const [title, setTitle] = useState(name);
  const [paper, setPaper] = useState('A4');
  const [land, setLand] = useState(w > h);
  const [mode, setMode] = useState<'one' | 'many'>('one');
  const [scale, setScale] = useState(100);
  const [tick, setTick] = useState(true);
  const p = PAPER[paper]!;
  const [pw, ph] = land ? [p.height, p.width] : [p.width, p.height];
  const margin = 10, head = title.trim() ? 9 : 0;
  const [fw, fh] = [w + PAD * 2, h + PAD * 2];
  const k = mode === 'one' ? Math.min((pw - margin * 2) / fw, (ph - margin * 2 - head) / fh, MM * 1.6) : (MM * scale) / 100;
  const tiles = mode === 'one' ? [{ x: 0, y: 0, w: fw, h: fh, row: 0, col: 0 }] : pageTiles(fw, fh, { pageW: pw, pageH: ph - head, margin, scale: k, overlap: tick ? 8 : 0, nodes: nodes.map((n) => ({ x: n.x + PAD, y: n.y + PAD, w: n.w, h: n.h })) });
  const esc = (s: string) => s.replace(/[&<>"]/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[x]!);
  const html = () => {
    const open = svg.indexOf('>') + 1;
    const font = /font-family="([^"]*)"/.exec(svg.slice(0, open))?.[1] ?? '';
    const body = svg.slice(open, svg.lastIndexOf('</svg>'));
    return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>@page{size:${pw}mm ${ph}mm;margin:0}body{margin:0;font-family:sans-serif}.p{position:relative;width:${pw}mm;height:${ph - 0.3}mm;overflow:hidden;break-after:page;box-sizing:border-box;padding:${margin}mm}.p:last-child{break-after:auto}.t{height:${head}mm;font-size:12pt;display:flex;justify-content:space-between}.t small{font-size:8pt;color:#666}</style></head><body><svg width="0" height="0" style="position:absolute"><defs><g id="tree" font-family="${font}">${body}</g></defs></svg>${tiles.map((t, i) => `<div class="p">${head ? `<div class="t"><span>${i === 0 ? esc(title) : ''}</span>${tiles.length > 1 ? `<small>ряд ${t.row + 1}, лист ${t.col + 1}</small>` : ''}</div>` : ''}<svg width="${t.w * k}mm" height="${t.h * k}mm" viewBox="${t.x - PAD} ${t.y - PAD} ${t.w} ${t.h}"><use href="#tree"/></svg></div>`).join('')}</body></html>`;
  };
  const page = { width: p.width, height: p.height, landscape: land };
  return <Dialog title="Печать древа" onClose={onClose} footer={<><span className="muted">Листов: {tiles.length}</span><span className="grow" /><Btn icon="save" onClick={() => void attempt(() => bridge.exportPdf(name, html(), page)).then((f) => { if (f) { toast(`Сохранено: ${fileName(f)}`); onClose(); } })}>Сохранить PDF…</Btn><Btn kind="primary" icon="print" onClick={() => void attempt(() => bridge.print(html(), page))}>Печать…</Btn></>}>
    <Row label="Заголовок"><Text value={title} onChange={setTitle} /></Row>
    <Row label="Бумага"><div className="inline"><Select label="Бумага" value={paper} options={Object.keys(PAPER).map((x) => [x, x] as const)} onChange={setPaper} /><Segmented label="Ориентация" value={land ? 'l' : 'p'} options={[['p', 'Книжная'], ['l', 'Альбомная']]} onChange={(x) => setLand(x === 'l')} /></div></Row>
    <Row label="Размер" {...(mode === 'one' && k < MM * 0.45 ? { hint: 'Текст будет очень мелким: возьмите бумагу больше или несколько листов.' } : {})}><Segmented label="Размер" value={mode} options={[['one', 'На один лист'], ['many', 'На несколько листов']]} onChange={setMode} /></Row>
    {mode === 'many' && <><Row label="Масштаб"><Select label="Масштаб" value={scale} options={[50, 70, 85, 100, 120, 150].map((x) => [x, `${x}%`] as const)} onChange={setScale} /></Row><Row label="Склейка"><Check value={tick} onChange={setTick}>Оставить нахлёст 8 мм</Check></Row></>}
    <div className="sheets" style={{ aspectRatio: `${pw} / ${ph}` }}><svg viewBox={`${-PAD} ${-PAD} ${fw} ${fh}`} aria-hidden="true">{nodes.map((n) => <rect key={n.key} x={n.x} y={n.y} width={n.w} height={n.h} />)}{tiles.map((t) => <rect key={`${t.row}-${t.col}`} className="cut" x={t.x - PAD} y={t.y - PAD} width={t.w} height={t.h} />)}</svg></div>
  </Dialog>;
}
