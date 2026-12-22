import { F, T } from './fields.ts';
import type { Model } from './model.ts';
import type { Chart } from './charts.ts';
import { plural } from './dates-util.ts';
import { LABEL_ROW } from './tree-layout.ts';
import { maidenSurname } from './maiden.ts';
import { makeKinship } from './kinship.ts';
import type { TreeBranch, TreeLayout, TreeLink, TreeNode } from './tree-layout.ts';

/** Drawing a tree or a chart as a standalone SVG, for export and printing; the screen reuses `nodeLines` and `nodeContent`. */
export type NodeFieldName = 'photo' | 'surname' | 'birthSurname' | 'givenName' | 'patronymic' | 'lifeYears' | 'birth' | 'death' | 'occupation' | 'custom';
export interface NodeField {
  field: NodeFieldName;
  /** Field id for 'custom' (any person field, built-in or user-made). */
  id?: number;
  prefix?: string;
  suffix?: string;
  /** Continues the previous line instead of starting a new one. */
  sameLine?: boolean;
  bold?: boolean;
  /** Font size relative to `fontSize`. */
  scale?: number;
  muted?: boolean;
}
export interface TreeStyle {
  fontFamily: string;
  fontSize: number;
  /** Marriage dates on the lines, arrow numbers, counters of closed branches. */
  smallFontSize: number;
  fields: NodeField[];
  /** Women go by the surname they were born with, or by none when it is not known. */
  maiden?: boolean;
  /** The last line of a card in a tree: what the person is to the root, «прабабушка». */
  kinship?: boolean;
  colorBy: 'sex' | 'clan' | 'none';
  maleFill: string; femaleFill: string; unknownFill: string;
  maleBorder: string; femaleBorder: string; unknownBorder: string;
  text: string; mutedText: string;
  radius: number;
  borderWidth: number;
  /** null leaves the background transparent. */
  background: string | null;
  lineColor: string;
  /** Lines and card borders off the direct line, a colour per branch in turn; null paints them like the rest. */
  asideColors: readonly string[] | null;
  lineWidth: number;
  marriageDates: boolean;
  /** Black corner ribbon for the dead. */
  mourningRibbon: boolean;
  highlightDirect: boolean;
  directBorderWidth: number;
  highlightRoot: boolean;
  rootBorder: string;
}

export const DEFAULT_STYLE: TreeStyle = {
  fontFamily: '-apple-system, "Helvetica Neue", Arial, sans-serif', fontSize: 12, smallFontSize: 10,
  fields: [
    { field: 'photo' },
    { field: 'surname', bold: true },
    { field: 'birthSurname', prefix: '(', suffix: ')', sameLine: true },
    { field: 'givenName' },
    { field: 'patronymic', sameLine: true },
    { field: 'lifeYears', scale: 0.92, muted: true },
  ],
  colorBy: 'sex',
  maleFill: '#eaf2fb', femaleFill: '#fceef1', unknownFill: '#f3f3f1',
  maleBorder: '#8fb0d3', femaleBorder: '#dda3b0', unknownBorder: '#b9b9b3',
  text: '#20242a', mutedText: '#636b75', radius: 6, borderWidth: 1, background: '#ffffff',
  lineColor: '#8b939d', asideColors: ['#7b52ab', '#18808a', '#b5446e', '#5059c9', '#93418f', '#66721f'], lineWidth: 1.2, marriageDates: true, mourningRibbon: true,
  highlightDirect: true, directBorderWidth: 2, highlightRoot: true, rootBorder: '#d98a1f',
};
const serif = 'Georgia, "Times New Roman", serif';
export const STYLE_PRESETS: Readonly<Record<string, { title: string; style: TreeStyle }>> = {
  light: { title: 'Светлый', style: DEFAULT_STYLE },
  parchment: {
    title: 'Пергамент',
    style: { ...DEFAULT_STYLE, fontFamily: serif, background: '#f6edd9', maleFill: '#fbf5e6', femaleFill: '#f9ecdf', unknownFill: '#f7f0e0', maleBorder: '#8c7a55', femaleBorder: '#ad735b', unknownBorder: '#a4977a', text: '#3a2f1d', mutedText: '#7a6a4c', lineColor: '#8c7a55', asideColors: ['#6b4a8c', '#2f6f70', '#a03f58', '#4a5596', '#7d4377', '#5c6a24'], rootBorder: '#8e2f1f', radius: 3 },
  },
  clans: { title: 'По родам', style: { ...DEFAULT_STYLE, colorBy: 'clan', radius: 10, borderWidth: 1.5 } },
  print: {
    title: 'Чёрно-белый для печати',
    style: { ...DEFAULT_STYLE, colorBy: 'none', unknownFill: '#ffffff', unknownBorder: '#000000', text: '#000000', mutedText: '#333333', lineColor: '#000000', asideColors: null, lineWidth: 1, borderWidth: 0.8, directBorderWidth: 1.8, rootBorder: '#000000', radius: 0 },
  },
  dark: {
    title: 'Тёмный',
    style: { ...DEFAULT_STYLE, background: '#1c1f24', maleFill: '#25364a', femaleFill: '#47303a', unknownFill: '#30343a', maleBorder: '#5a83ad', femaleBorder: '#b0708a', unknownBorder: '#6b7178', text: '#eceff3', mutedText: '#aab2bc', lineColor: '#747d88', asideColors: ['#b99be0', '#5fc0c4', '#ec8fb0', '#9aa5f5', '#dc93d6', '#b4c267'], rootBorder: '#f0ab45' },
  },
};

export type Measure = (text: string, size: number, bold?: boolean) => number;

/** Rough width of a sans-serif text; good enough for exports made without a canvas at hand. */
export const approxMeasure: Measure = (text, size, bold = false) => {
  let w = 0;
  for (const ch of text) {
    if (/[ .,:;!|'’()[\]\-ijltfrI1]/.test(ch)) w += ch === '1' ? 0.56 : 0.32;
    else if (/[ШЩЖМЮФЫWM@—]/.test(ch)) w += 0.86;
    else if (/[шщжмюфыwm]/.test(ch)) w += 0.76;
    else if (ch !== ch.toLowerCase()) w += 0.7;
    else w += 0.56;
  }
  return w * size * (bold ? 1.09 : 1);
};
/** The same estimate for a style: serif faces are wider. */
export const measureFor = (style: TreeStyle): Measure => (/georgia|times|(^|[^-])\bserif/i.test(style.fontFamily) ? (t, s, b) => approxMeasure(t, s, b) * 1.08 : approxMeasure);

export interface NodeLine { text: string; size: number; bold: boolean; muted: boolean }
export interface PlacedLine extends NodeLine { /** Baseline, counted from the box's top left corner. */ x: number; y: number; anchor: 'start' | 'middle' }

function fieldValue(m: Model, p: number, f: NodeField, style: TreeStyle): string {
  const own = style.maiden && m.persons.get(p)?.sex === 2;
  const event = (id: number | null): string => {
    if (id === null) return '';
    const place = m.eventPlace(id);
    return [m.dateText(T.Event, id, F.EventDate), place === null ? '' : m.placeName(place, true)].filter(Boolean).join(', ');
  };
  switch (f.field) {
    case 'photo': return '';
    // a name must not vanish altogether: with nothing else known the husband's surname stays
    case 'surname': return (own && (maidenSurname(m, p) || (style.fields.some((x) => (x.field === 'givenName' && m.givenName(p)) || (x.field === 'patronymic' && m.patronymic(p))) ? ' ' : ''))) || m.surname(p) || m.birthSurname(p);
    // shown only when it differs, as on the person card
    case 'birthSurname': { if (own) return ''; const b = m.birthSurname(p); return b !== m.surname(p) && m.surname(p) ? b : ''; }
    case 'givenName': return m.givenName(p);
    case 'patronymic': return m.patronymic(p);
    case 'lifeYears': return m.lifeYears(p);
    case 'birth': return event(m.birthEvent(p));
    case 'death': return event(m.deathEvent(p));
    case 'occupation': return m.str(T.Person, p, F.Occupation);
    case 'custom': { const d = m.fields.find((x) => x.id === f.id && x.table === T.Person); return d ? m.fieldText(T.Person, p, d) : ''; }
  }
}

/** What a box says about a person, line by line, before fitting. Empty fields leave no gaps. */
export function nodeLines(m: Model, person: number, style: TreeStyle): NodeLine[] {
  const out: NodeLine[] = [];
  let open = false;
  for (const f of style.fields) {
    if (f.field === 'photo') continue;
    if (!f.sameLine) open = false;
    const v = fieldValue(m, person, f, style).replace(/\s+/g, ' ').trim();
    if (!v) continue;
    const text = `${f.prefix ?? (f.field === 'birth' ? 'р. ' : f.field === 'death' ? 'ум. ' : '')}${v}${f.suffix ?? ''}`;
    if (f.sameLine && open) out.at(-1)!.text += ` ${text}`;
    else out.push({ text, size: style.fontSize * (f.scale ?? 1), bold: f.bold ?? false, muted: f.muted ?? false });
    open = true;
  }
  return out.length > 0 ? out : [{ text: 'Без имени', size: style.fontSize, bold: false, muted: true }];
}

function shorten(text: string, size: number, bold: boolean, width: number, measure: Measure): string {
  if (measure(text, size, bold) <= width) return text;
  const chars = [...text];
  let [lo, hi] = [0, chars.length];
  while (lo < hi) { const k = (lo + hi + 1) >> 1; if (measure(`${chars.slice(0, k).join('').trimEnd()}…`, size, bold) <= width) lo = k; else hi = k - 1; }
  return lo === 0 ? '' : `${chars.slice(0, lo).join('').trimEnd()}…`;
}
/** At most `rows` lines; only the last one may be cut. */
function wrap(text: string, size: number, bold: boolean, width: number, rows: number, measure: Measure): string[] {
  // breaks after spaces and hyphens: double surnames are long
  const words = text.match(/[^ -]*(?:[ -]|$)/g)!.filter(Boolean);
  const out: string[] = [];
  let line = '';
  while (words.length > 0) {
    if (out.length === rows - 1) { line = [line, ...words].join(''); break; }
    if (!line || measure((line + words[0]!).trimEnd(), size, bold) <= width) line += words.shift()!; else { out.push(line.trimEnd()); line = ''; }
  }
  if (line) out.push(line.trimEnd());
  return out.map((l) => shorten(l, size, bold, width, measure));
}

/** Fits lines into a rectangle: a slightly smaller font first, then wrapping while there is room, then an ellipsis. */
export function fitLines(lines: readonly NodeLine[], width: number, height: number, measure: Measure = approxMeasure): NodeLine[] {
  const LEAD = 1.22;
  const src = lines.map((l) => {
    const w = measure(l.text, l.size, l.bold);
    return { ...l, size: w > width && w <= width / 0.85 ? (l.size * width) / w - 0.01 : l.size };
  });
  let room = height;
  const kept: NodeLine[] = [];
  for (const l of src) { if (kept.length > 0 && room < l.size * LEAD) break; room -= l.size * LEAD; kept.push(l); }
  return kept.flatMap((l) => {
    let rows = 1;
    let text = wrap(l.text, l.size, l.bold, width, 1, measure);
    while (text.at(-1)?.endsWith('…') && /[ -]/.test(l.text) && room >= l.size * LEAD && rows < 4) {
      const more = wrap(l.text, l.size, l.bold, width, ++rows, measure);
      if (more.length <= text.length) break;
      room -= l.size * LEAD;
      text = more;
    }
    return text.filter(Boolean).map((t) => ({ ...l, text: t }));
  });
}

export interface NodeContent { photo: { x: number; y: number; w: number; h: number } | null; lines: PlacedLine[] }
/** Text and photo of one box, relative to its corner. */
export function nodeContent(m: Model, person: number, w: number, h: number, style: TreeStyle, hasPhoto = false, measure: Measure = measureFor(style), kin = ''): NodeContent {
  const pad = Math.min(8, w * 0.06);
  const photo = hasPhoto && style.fields.some((f) => f.field === 'photo') && w > h * 0.9 ? { x: 5, y: 5, w: Math.min((h - 10) * 0.78, w * 0.36), h: h - 10 } : null;
  const left = photo ? photo.x + photo.w + 6 : pad;
  const width = w - left - pad;
  const own = nodeLines(m, person, style);
  const lines = fitLines(kin ? [...own, { text: kin, size: style.fontSize * 0.92, bold: false, muted: false }] : own, width, h - 6, measure);
  const total = lines.reduce((s, l) => s + l.size * 1.22, 0);
  let y = (h - total) / 2;
  return {
    photo,
    lines: lines.map((l) => {
      y += l.size * 1.22;
      return { ...l, x: photo ? left : left + width / 2, y: y - l.size * 0.32, anchor: photo ? 'start' as const : 'middle' as const };
    }),
  };
}

const esc = (s: string): string => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (v: number): string => String(Math.round(v * 100) / 100);

/** Genery keeps clan colours as a signed .NET ARGB integer. */
export function argbToHex(argb: number): string { return `#${(argb & 0xffffff).toString(16).padStart(6, '0')}`; }
function mix(a: string, b: string, t: number): string {
  const ch = (s: string, i: number): number => parseInt(s.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(ch(a, i) * (1 - t) + ch(b, i) * t).toString(16).padStart(2, '0')).join('')}`;
}

export function nodeColors(m: Model, person: number | null, style: TreeStyle): { fill: string; border: string } {
  const plain = { fill: style.unknownFill, border: style.unknownBorder };
  if (person === null || style.colorBy === 'none') return plain;
  if (style.colorBy === 'clan') {
    const id = m.link(T.Person, person, F.Clan)?.recId;
    const color = id === undefined ? null : (m.layer.clans.find((c) => c.meta.recId === id)?.color ?? null);
    if (color === null) return plain;
    const hex = argbToHex(color);
    // clan colours are often fully saturated: tinted, the text stays readable
    return { fill: mix(hex, style.background?.startsWith('#') && style.background.length === 7 ? style.background : '#ffffff', 0.78), border: hex };
  }
  const sex = m.persons.get(person)?.sex;
  return sex === 1 ? { fill: style.maleFill, border: style.maleBorder } : sex === 2 ? { fill: style.femaleFill, border: style.femaleBorder } : plain;
}

/**
 * Link shapes for drawing. Children of one family share the stem and the bar: drawn link by link they
 * would lie on each other and look bolder, so each family becomes one path.
 */
export interface LinkPath { key: string; d: string; kind: TreeLink['kind']; aside: boolean; doubtful: boolean; /** Null where several branches share the line. */ hue: number | null }
export function linkPaths(layout: TreeLayout): LinkPath[] {
  const line = (points: readonly [number, number][]): string => `M${points.map(([x, y]) => `${num(x)} ${num(y)}`).join('L')}`;
  const out: LinkPath[] = [];
  const families = new Map<string, TreeLink[]>();
  const across = layout.direction === 'left' || layout.direction === 'right' ? 1 : 0;
  for (const l of layout.links) {
    if (l.kind === 'couple') { out.push({ key: l.key, d: line(l.points), kind: l.kind, aside: l.aside, doubtful: false, hue: l.hue ?? null }); continue; }
    const id = `${l.kind}:${l.aside}:${l.doubtful}:${l.points[0]!.join()}`;
    const g = families.get(id);
    if (g) g.push(l); else families.set(id, [l]);
  }
  for (const links of families.values()) {
    const { key, kind, aside, doubtful } = links[0]!;
    const same = links.every((l) => l.hue === links[0]!.hue);
    const bent = links.filter((l) => l.points.length === 4);
    const shared = new Set(bent.map((l) => line(l.points.slice(0, 2))));
    if (bent.length > 0) {
      const at = bent[0]!.points[1]!;
      const ends = [at[across], ...bent.map((l) => l.points[2]![across])];
      shared.add(line([Math.min(...ends), Math.max(...ends)].map((v): [number, number] => (across ? [at[0], v] : [v, at[1]]))));
    }
    const drop = (l: TreeLink): string => line(l.points.length === 4 ? l.points.slice(2) : l.points);
    const base = { kind, aside, doubtful };
    if (same) { out.push({ ...base, key, hue: links[0]!.hue ?? null, d: [...new Set([...links.map(drop), ...shared])].join('') }); continue; }
    // brothers and sisters on one bar: the bar belongs to all of them, each has a drop of their own colour
    if (shared.size > 0) out.push({ ...base, key, hue: null, d: [...shared].join('') });
    for (const l of links) out.push({ ...base, key: l.key, hue: l.hue ?? null, d: drop(l) });
  }
  // the direct line lies on top where brothers and sisters share its stem
  return out.sort((a, b) => Number(b.aside) - Number(a.aside));
}

const PAD = 16;
const open = (w: number, h: number, style: TreeStyle, pad = PAD): string[] => {
  const [W, H] = [num(w + pad * 2), num(h + pad * 2)];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="${-pad} ${-pad} ${W} ${H}" font-family="${esc(style.fontFamily)}">`,
    ...(style.background ? [`<rect x="${-pad}" y="${-pad}" width="${W}" height="${H}" fill="${esc(style.background)}"/>`] : []),
  ];
};
const textEl = (t: string, x: number, y: number, size: number, fill: string, extra = ''): string => `<text x="${num(x)}" y="${num(y)}" font-size="${num(size)}" fill="${esc(fill)}"${extra}>${esc(t)}</text>`;

/** Null: the style paints side branches like the rest. */
export const asideColor = (style: TreeStyle, hue: number | null | undefined): string | null => (style.asideColors && hue !== null && hue !== undefined ? style.asideColors[hue % style.asideColors.length]! : null);

function treeNode(m: Model, n: TreeNode, style: TreeStyle, photo: string | undefined, measure: Measure, kin: string): string {
  const out = [`<g data-node="${esc(n.key)}" transform="translate(${num(n.x)} ${num(n.y)})">`];
  const { fill, border } = nodeColors(m, n.person, style);
  const isRoot = style.highlightRoot && n.role === 'root';
  const direct = style.highlightDirect && (n.role === 'direct' || n.role === 'root');
  const stroke = isRoot ? style.rootBorder : n.aside ? (asideColor(style, n.hue) ?? border) : border;
  const sw = isRoot ? style.directBorderWidth + 0.5 : direct ? style.directBorderWidth : style.borderWidth;
  const dash = n.placeholder || n.duplicateOf ? ' stroke-dasharray="4 3"' : '';
  const r = Math.min(style.radius, n.h / 2);
  out.push(`<rect width="${num(n.w)}" height="${num(n.h)}" rx="${num(r)}" fill="${esc(fill)}"${n.placeholder ? ' fill-opacity="0.4"' : ''} stroke="${esc(stroke)}" stroke-width="${num(sw)}"${dash}/>`);
  if (n.person !== null) {
    const small = n.duplicateOf !== null;
    const c = nodeContent(m, n.person, small ? n.w - 10 : n.w, n.h, small ? { ...style, fontSize: style.fontSize * 0.88 } : style, photo !== undefined && !small, measure, small ? '' : kin);
    if (c.photo && photo !== undefined) {
      const id = `clip-${n.key.replace(/[^\w-]/g, '-')}`;
      const box = `x="${num(c.photo.x)}" y="${num(c.photo.y)}" width="${num(c.photo.w)}" height="${num(c.photo.h)}"`;
      out.push(`<clipPath id="${id}"><rect ${box} rx="${num(Math.min(r, 4))}"/></clipPath><image ${box} preserveAspectRatio="xMidYMin slice" clip-path="url(#${id})" href="${esc(photo)}" xlink:href="${esc(photo)}"/>`);
    }
    for (const l of c.lines) out.push(textEl(l.text, l.x, l.y, l.size, l.muted ? style.mutedText : style.text, `${l.anchor === 'middle' ? ' text-anchor="middle"' : ''}${l.bold ? ' font-weight="600"' : ''}`));
    if (small) out.push(textEl('↗', n.w - 4, 11, style.smallFontSize, style.mutedText, ' text-anchor="end"'));
    else if (style.mourningRibbon && !m.isAlive(n.person)) out.push(`<path d="M${num(n.w - 15)} 0H${num(n.w - 9)}L${num(n.w)} 9V15Z" fill="#111111"/>`);
  }
  out.push('</g>');
  return out.join('');
}

/** What a closed branch promises: «+3 ребёнка», «↑ родители»; «ещё 2 ребёнка» when one of them is drawn already. */
export function branchLabel(b: TreeBranch): string {
  if (b.what === 'parents') return b.near > 1 ? '↑ родители' : '↑ родитель';
  return `${b.what === 'children' ? '+' : 'ещё '}${b.near} ${plural(b.near, 'ребёнок', 'ребёнка', 'детей')}`;
}

/** A button at the edge of a card that opens and closes branches. */
export interface TreeHandle {
  key: string;
  node: TreeNode;
  /** At the ancestors' edge of the card; otherwise at the descendants' one. */
  up: boolean;
  /** Second handle at the same edge: drawn further from the card. */
  row: 0 | 1;
  /** Usually one; brothers and sisters may come from the father and from the mother. */
  branches: TreeBranch[];
  open: boolean;
  /** Off the direct line: such a branch can be folded back at any time. */
  side: boolean;
  hidden: number;
  total: number;
  label: string;
}
const siblingsText = (sexes: readonly (number | null | undefined)[]): string => {
  const n = sexes.length;
  if (n > 0 && sexes.every((s) => s === 1)) return plural(n, 'брат', 'брата', 'братьев');
  if (n > 0 && sexes.every((s) => s === 2)) return plural(n, 'сестра', 'сестры', 'сестёр');
  return plural(n, 'брат или сестра', 'брата и сестры', 'братьев и сестёр');
};
/**
 * Handles of the whole picture. What an ancestor's other children are to the main person is easier to
 * see from below, so they wait under the card of their brother or sister on the direct line.
 */
export function treeHandles(m: Model, layout: TreeLayout): TreeHandle[] {
  const out: TreeHandle[] = [];
  const main = new Map<number, TreeNode>();
  for (const n of layout.nodes) if (n.person !== null && n.duplicateOf === null) main.set(n.person, n);
  const count = (branches: TreeBranch[]) => {
    const closed = branches.filter((b) => b.collapsed);
    const union = (of: (b: TreeBranch) => Iterable<number>): number[] => [...new Set(closed.flatMap((b) => [...of(b)]))];
    return { branches, open: closed.length === 0, side: branches.some((b) => b.side), hidden: union((b) => b.adds).length, total: union((b) => b.inside).length, kids: union((b) => b.kids) };
  };
  const push = (node: TreeNode, up: boolean, branches: TreeBranch[], name: (kids: number[]) => string): void => {
    const { kids, ...c } = count(branches);
    const near = kids.length || branches[0]!.near;
    const row = out.some((h) => h.node === node && h.up === up) ? 1 : 0;
    out.push({ key: `${node.key}:${branches[0]!.branch}`, node, up, row, ...c, label: `${name(kids)}${c.total > near ? ` · ${c.total} чел.` : ''}` });
  };
  const moved = new Set<TreeBranch>();
  for (const [p, n] of main) {
    if (n.generation > 0 || (n.role !== 'root' && n.role !== 'direct')) continue;
    const parents = m.parents(p).map((q) => main.get(q)).filter((q): q is TreeNode => q?.down !== undefined && q.role === 'direct' && q.generation === n.generation - 1 && !moved.has(q.down));
    if (parents.length === 0) continue;
    for (const q of parents) moved.add(q.down!);
    push(n, false, parents.map((q) => q.down!), (kids) => `+${kids.length} ${siblingsText(kids.map((k) => m.persons.get(k)?.sex))}`);
  }
  for (const n of layout.nodes) {
    // an empty card has handles too: it stands on the way to those who pass the filter
    const sex = n.person === null ? null : m.persons.get(n.person)?.sex;
    if (n.up) push(n, true, [n.up], () => branchLabel(n.up!).replace('↑ ', sex === 1 ? '↑ его ' : sex === 2 ? '↑ её ' : '↑ '));
    if (n.down && !moved.has(n.down)) push(n, false, [n.down], () => branchLabel(n.down!));
  }
  return out;
}

export function renderTreeSvg(m: Model, layout: TreeLayout, style: TreeStyle, photos?: ReadonlyMap<number, string>, measure: Measure = measureFor(style)): string {
  const out = open(layout.width, layout.height, style);
  const flat = layout.direction === 'left' || layout.direction === 'right';
  const small = style.smallFontSize;
  out.push(`<g fill="none" stroke="${esc(style.lineColor)}" stroke-width="${num(style.lineWidth)}">`);
  const marks: string[] = [];
  for (const p of linkPaths(layout)) out.push(`<path data-link="${esc(p.key)}" d="${p.d}"${asideColor(style, p.hue) ? ` stroke="${asideColor(style, p.hue)}"` : ''}${p.kind === 'adopted' ? ' stroke-dasharray="5 4"' : p.doubtful ? ' stroke-dasharray="1.5 4" stroke-linecap="round"' : ''}/>`);
  for (const l of layout.links) {
    if (l.kind !== 'couple') continue;
    // the date belongs to the longest stretch: the middle one when the line goes round a neighbour
    const i = l.points.length === 4 ? 1 : 0;
    const [[x0, y0], [x1, y1]] = [l.points[i]!, l.points[i + 1]!];
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    if (l.ended) {
      const at = flat ? [cx, cy - Math.abs(y1 - y0) / 4] : [cx - Math.abs(x1 - x0) / 4, cy];
      for (const d of [-2, 2]) out.push(flat ? `<path d="M${num(at[0]! - 5)} ${num(at[1]! + d + 2)}L${num(at[0]! + 5)} ${num(at[1]! + d - 2)}"/>` : `<path d="M${num(at[0]! + d - 2)} ${num(at[1]! + 5)}L${num(at[0]! + d + 2)} ${num(at[1]! - 5)}"/>`);
    }
    if (!style.marriageDates || l.marriageEvent === null) continue;
    const d = m.eventDate(l.marriageEvent);
    const year = d?.first.y ?? d?.second.y;
    if (year === null || year === undefined) continue;
    // on the side the children do not hang from
    if (flat) marks.push(textEl(String(year), cx + (layout.direction === 'right' ? -5 : 5), cy + small * 0.35, small, style.mutedText, ` text-anchor="${layout.direction === 'right' ? 'end' : 'start'}"`));
    else marks.push(textEl(String(year), cx, layout.direction === 'up' ? cy + small + 2 : cy - 4, small, style.mutedText, ' text-anchor="middle"'));
  }
  out.push('</g>');
  const root = style.kinship ? layout.nodes.find((n) => n.role === 'root')?.person ?? null : null;
  const kin = root === null ? null : makeKinship(m, root);
  for (const n of layout.nodes) out.push(treeNode(m, n, style, n.person === null ? undefined : photos?.get(n.person), measure, n.person === null || n.person === root ? '' : (kin?.(n.person)?.term ?? '')));
  out.push('<g class="marks">', ...marks, '</g>');
  const badge = (x: number, y: number, t: string): string => {
    const w = Math.max(16, measure(t, small) + 8);
    return `<rect x="${num(x - w / 2)}" y="${num(y - 8)}" width="${num(w)}" height="16" rx="8" fill="${esc(style.background ?? '#ffffff')}" stroke="${esc(style.lineColor)}"/>${textEl(t, x, y + small * 0.35, small, style.text, ' text-anchor="middle"')}`;
  };
  for (const a of layout.arrows) out.push(badge(a.x, a.y, String(a.number)), badge(a.toX, a.toY, String(a.number)));
  const back = layout.direction === 'up' || layout.direction === 'left';
  // for paper and files: on the screen buttons take their place
  out.push('<g class="handles">');
  const rows = new Map<string, number>();
  for (const { node: n, up, open, hidden, total, label } of treeHandles(m, layout)) {
    if (open || hidden === 0) continue;
    const row = rows.get(`${n.key}/${up}`) ?? 0;
    rows.set(`${n.key}/${up}`, row + 1);
    const start = up !== back;
    const step = row * LABEL_ROW;
    out.push(flat ? badge(start ? n.x : n.x + n.w, n.y + n.h / 2 + step, `+${total}`) : badge(n.x + n.w / 2, start ? n.y - 8 - step : n.y + n.h + 8 + step, label));
  }
  out.push('</g>');
  out.push('</svg>');
  return out.join('\n');
}

export function renderChartSvg(m: Model, chart: Chart, style: TreeStyle, measure: Measure = measureFor(style)): string {
  const out = open(chart.width, chart.height, style);
  for (const s of chart.sectors) {
    const { fill, border } = nodeColors(m, s.person, style);
    const root = style.highlightRoot && s.generation === 0;
    out.push(`<path d="${s.path}" fill="${esc(fill)}"${s.person === null ? ' fill-opacity="0.35"' : ''} stroke="${esc(root ? style.rootBorder : border)}" stroke-width="${root ? 2 : 0.8}"/>`);
    if (s.person === null) continue;
    const k = s.fontSize / style.fontSize;
    const lines = nodeLines(m, s.person, style).map((l) => ({ ...l, size: l.size * k }));
    // thin rays hold one line: everything in a row reads better than a lone surname
    const one = s.text.thickness < s.fontSize * 2.4;
    const fit = fitLines(one ? [{ text: lines.map((l) => l.text).join(' '), size: s.fontSize, bold: false, muted: false }] : lines, s.text.length, s.text.thickness, measure);
    let y = -fit.reduce((a, l) => a + l.size * 1.22, 0) / 2;
    out.push(`<g transform="translate(${num(s.text.x)} ${num(s.text.y)}) rotate(${num(s.text.rotate)})" text-anchor="middle">`);
    for (const l of fit) { y += l.size * 1.22; out.push(textEl(l.text, 0, y - l.size * 0.32, l.size, l.muted ? style.mutedText : style.text, l.bold ? ' font-weight="600"' : '')); }
    out.push('</g>');
  }
  out.push('</svg>');
  return out.join('\n');
}

export interface PageOptions {
  pageW: number; pageH: number; margin: number;
  /** Paper units (those of `pageW`) per drawing unit. */
  scale: number;
  /** How much neighbouring sheets repeat, in paper units, for gluing. */
  overlap: number;
  nodes: readonly { x: number; y: number; w: number; h: number }[];
}
/** Part of the drawing that goes on one sheet, in drawing units. */
export interface PageTile { x: number; y: number; w: number; h: number; row: number; col: number }

/** Sheets for a big drawing; every cut may move back by up to 40% of a sheet to spare the boxes. */
export function pageTiles(width: number, height: number, o: PageOptions): PageTile[] {
  const cuts = (total: number, page: number, spans: [number, number][]): [number, number][] => {
    const room = Math.max(1, (page - 2 * o.margin) / o.scale);
    const lap = Math.min(Math.max(0, o.overlap / o.scale), room * 0.3);
    const starts = spans.map((s) => s[0]).sort((a, b) => a - b);
    const ends = spans.map((s) => s[1]).sort((a, b) => a - b);
    const below = (a: number[], v: number): number => { let [lo, hi] = [0, a.length]; while (lo < hi) { const k = (lo + hi) >> 1; if (a[k]! < v) lo = k + 1; else hi = k; } return lo; };
    // boxes begun before the line minus boxes ended by it
    const hurt = (v: number): number => below(starts, v - 0.01) - below(ends, v + 0.01);
    const out: [number, number][] = [];
    for (let x = 0; ;) {
      if (x + room >= total - 0.01) { out.push([x, total]); return out; }
      let best = x + room;
      let cost = hurt(best);
      for (let i = below(ends, x + room + 0.01) - 1; i >= 0 && cost > 0 && ends[i]! > x + room * 0.6; i--) { const c = hurt(ends[i]!); if (c < cost) { cost = c; best = ends[i]!; } }
      out.push([x, best]);
      x = best - lap;
    }
  };
  const cols = cuts(width, o.pageW, o.nodes.map((n) => [n.x, n.x + n.w]));
  const rows = cuts(height, o.pageH, o.nodes.map((n) => [n.y, n.y + n.h]));
  return rows.flatMap(([y0, y1], row) => cols.map(([x0, x1], col) => ({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, row, col })));
}
