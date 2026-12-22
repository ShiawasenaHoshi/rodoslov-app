import type { Model } from './model.ts';

/** Circular charts: ancestors as a fan or a full circle, descendants as rings, and both as a butterfly. */
export interface ChartSector {
  key: string;
  /** null for an unknown ancestor. */
  person: number | null;
  /** Ahnentafel number (root 1, father 2n, mother 2n+1); ancestors only. */
  sosa?: number;
  /** D'Aboville number («1.2.1»); descendants only. */
  aboville?: string;
  /** 0 is the root, negative numbers are ancestors, positive are descendants. */
  generation: number;
  path: string;
  /** Centre of the text, its rotation in degrees (never upside down), and the room along and across the lines. */
  text: { x: number; y: number; rotate: number; length: number; thickness: number };
  fontSize: number;
  /** Outer radius of the cell. */
  edge: number;
}
export interface Chart { sectors: ChartSector[]; width: number; height: number; cx: number; cy: number }

const r2 = (v: number): number => Math.round(v * 100) / 100;
const ROOT_R = 62;
/** Ring edges by the typical angle of a cell in each ring: narrow cells get text along the radius and need more length. */
function radii(angles: number[]): number[] {
  const r = [ROOT_R];
  for (const a of angles) { const from = r.at(-1)!; r.push(from + ((from + 37) * a >= 92 ? 74 : 124)); }
  return r;
}

/** Angles are in radians, clockwise from the top. */
const pt = (r: number, a: number): string => `${r2(r * Math.sin(a))} ${r2(-r * Math.cos(a))}`;
function sectorPath(r0: number, r1: number, a0: number, a1: number): string {
  // an SVG arc cannot span a full turn, so wide ones are drawn in two halves
  const m = (a0 + a1) / 2;
  const arc = (r: number, y: number, z: number, sweep: 0 | 1): string => `A${r2(r)} ${r2(r)} 0 0 ${sweep} ${pt(r, y)}A${r2(r)} ${r2(r)} 0 0 ${sweep} ${pt(r, z)}`;
  return `M${pt(r0, a0)}L${pt(r1, a0)}${arc(r1, m, a1, 1)}L${pt(r0, a1)}${arc(r0, m, a0, 0)}Z`;
}
const circlePath = (r: number): string => `M0 ${-r}A${r} ${r} 0 1 1 0 ${r}A${r} ${r} 0 1 1 0 ${-r}Z`;

function sector(r0: number, r1: number, from: number, to: number): Pick<ChartSector, 'path' | 'text' | 'fontSize' | 'edge'> {
  const [a0, a1] = from < to ? [from, to] : [to, from];
  const mid = (a0 + a1) / 2;
  const r = (r0 + r1) / 2;
  const ring = r1 - r0;
  const arc = r * (a1 - a0);
  const deg = (mid * 180) / Math.PI;
  const upright = (d: number): number => { const x = ((d % 360) + 540) % 360 - 180; return r2(x > 90 ? x - 180 : x < -90 ? x + 180 : x); };
  if (arc >= ring * 0.95) {
    // straight text across the cell: the lines must stay inside both the angle and the outer edge
    const block = Math.min(ring * 0.36, 22);
    const half = Math.min(2 * Math.sqrt(Math.max(0, (r1 - 3) ** 2 - (r + block) ** 2)), a1 - a0 >= Math.PI * 0.9 ? Infinity : 2 * (r - block) * Math.tan((a1 - a0) / 2) - 8);
    return { path: sectorPath(r0, r1, a0, a1), text: { x: r2(r * Math.sin(mid)), y: r2(-r * Math.cos(mid)), rotate: upright(deg), length: r2(Math.max(10, half)), thickness: r2(ring - 10) }, fontSize: 12, edge: r1 };
  }
  const thickness = r0 * (a1 - a0) - 2;
  return {
    path: sectorPath(r0, r1, a0, a1),
    text: { x: r2(r * Math.sin(mid)), y: r2(-r * Math.cos(mid)), rotate: upright(deg - 90), length: r2(ring - 10), thickness: r2(thickness) },
    fontSize: r2(Math.max(0.5, Math.min(11, thickness * 0.8))),
    edge: r1,
  };
}
const rootSector = (person: number, extra: Partial<ChartSector>): ChartSector => ({
  key: 's1', person, generation: 0, path: circlePath(ROOT_R), text: { x: 0, y: 0, rotate: 0, length: ROOT_R * 1.6, thickness: ROOT_R * 1.2 }, fontSize: 13, edge: ROOT_R, ...extra,
});

function finish(sectors: ChartSector[], x0: number, y0: number, x1: number, y1: number): Chart {
  const [cx, cy] = [r2(-x0), r2(-y0)];
  // paths are built around (0, 0); moving the numbers keeps consumers free of transforms
  const move = (path: string): string => path.replace(/([ML])(-?[\d.e-]+) (-?[\d.e-]+)|(A[\d.]+ [\d.]+ 0 [01] [01]) (-?[\d.e-]+) (-?[\d.e-]+)/g, (_, c: string | undefined, x: string, y: string, a: string, ax: string, ay: string) =>
    c ? `${c}${r2(Number(x) + cx)} ${r2(Number(y) + cy)}` : `${a} ${r2(Number(ax) + cx)} ${r2(Number(ay) + cy)}`);
  for (const s of sectors) { s.path = move(s.path); s.text.x = r2(s.text.x + cx); s.text.y = r2(s.text.y + cy); }
  return { sectors, width: r2(x1 - x0), height: r2(y1 - y0), cx, cy };
}
const clampGen = (g: number): number => Math.max(1, Math.min(12, Math.round(g)));

function ancestorSectors(m: Model, root: number, generations: number, from: number, to: number, empty: boolean): ChartSector[] {
  const r = radii(Array.from({ length: generations }, (_, i) => (to - from) / 2 ** (i + 1)));
  const out: ChartSector[] = [];
  let row: (number | null)[] = [root];
  for (let g = 1; g <= generations; g++) {
    const next: (number | null)[] = [];
    for (const p of row) next.push(p === null ? null : m.father(p), p === null ? null : m.mother(p));
    if (!empty && next.every((p) => p === null)) break;
    const step = (to - from) / next.length;
    next.forEach((person, i) => {
      if (person === null && !empty) return;
      const sosa = next.length + i;
      out.push({ key: `s${sosa}`, person, sosa, generation: -g, ...sector(r[g - 1]!, r[g]!, from + i * step, from + (i + 1) * step) });
    });
    row = next;
  }
  return out;
}

function descendantSectors(m: Model, root: number, generations: number, from: number, to: number): ChartSector[] {
  const out: ChartSector[] = [];
  interface D { person: number; kids: D[]; weight: number; a0: number; a1: number }
  // `line` guards against people who are their own ancestors by mistake
  let deepest = 0;
  const build = (p: number, g: number, line: ReadonlySet<number>): D => {
    deepest = Math.max(deepest, g);
    const next = new Set(line).add(p);
    const kids = g >= generations ? [] : m.children(p).filter((c) => !next.has(c)).map((c) => build(c, g + 1, next));
    return { person: p, kids, weight: 0, a0: 0, a1: 0 };
  };
  const total = (d: D): number => d.kids.reduce((s, k) => s + k.weight, 0);
  // a childless person near the centre would get a sliver, since the cells there are short: give him more
  const weigh = (d: D, g: number): void => { for (const k of d.kids) weigh(k, g + 1); d.weight = Math.max(1 + 0.6 * (deepest - g), total(d)); };
  const top = build(root, 0, new Set());
  weigh(top, 0);
  const rings: number[][] = [];
  const turn = (d: D, g: number): void => {
    let a = d.a0;
    const sum = total(d);
    for (const k of d.kids) { k.a0 = a; a += ((d.a1 - d.a0) * k.weight) / sum; k.a1 = a; (rings[g] ??= []).push(Math.abs(k.a1 - k.a0)); turn(k, g + 1); }
  };
  top.a0 = from;
  top.a1 = to;
  turn(top, 0);
  const r = radii(rings.map((x) => x.sort((p, q) => p - q)[x.length >> 1]!));
  const put = (d: D, g: number, no: string): void => d.kids.forEach((k, i) => {
    const n = `${no}.${i + 1}`;
    out.push({ key: `d${n}`, person: k.person, aboville: n, generation: g, ...sector(r[g - 1]!, r[g]!, k.a0, k.a1) });
    put(k, g + 1, n);
  });
  put(top, 1, '1');
  return out;
}

/** Outer edge of the drawn rings. */
const outer = (sectors: ChartSector[]): number => sectors.reduce((r, s) => Math.max(r, s.edge), ROOT_R) + 2;

export function fanChart(m: Model, root: number, opts: { generations: number; shape: 'fan' | 'circle'; emptySectors: boolean }): Chart {
  const n = clampGen(opts.generations);
  const half = opts.shape === 'circle' ? Math.PI : Math.PI / 2;
  const s = [rootSector(root, { sosa: 1 }), ...ancestorSectors(m, root, n, -half, half, opts.emptySectors)];
  const r = outer(s);
  return finish(s, -r, -r, r, opts.shape === 'circle' ? r : ROOT_R + 2);
}

export function descendantCircle(m: Model, root: number, opts: { generations: number }): Chart {
  const n = clampGen(opts.generations);
  const s = [rootSector(root, { aboville: '1' }), ...descendantSectors(m, root, n, -Math.PI, Math.PI)];
  const r = outer(s);
  return finish(s, -r, -r, r, r);
}

/** Ancestors in the upper half, descendants in the lower one (first child on the left). */
export function butterfly(m: Model, root: number, opts: { up: number; down: number; emptySectors?: boolean }): Chart {
  const [nu, nd] = [clampGen(opts.up), clampGen(opts.down)];
  const up = ancestorSectors(m, root, nu, -Math.PI / 2, Math.PI / 2, opts.emptySectors ?? false);
  // the lower half is walked from left to right, which is against the clock
  const down = descendantSectors(m, root, nd, (Math.PI * 3) / 2, Math.PI / 2);
  const [ru, rd] = [outer(up), outer(down)];
  const r = Math.max(ru, rd);
  return finish([rootSector(root, { sosa: 1, aboville: '1' }), ...up, ...down], -r, -ru, r, rd);
}
