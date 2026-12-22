import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { applyEdits } from '../../src/core/edit/apply-edits.ts';
import { createEmptyFile, readSnapshot } from '../../src/core/edit/files.ts';
import { openFile } from '../../src/core/workspace/session.ts';
import type { GeneryLayer, RecMeta } from '../../src/core/atdb/genery-layer.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F, T } from '../../src/model/fields.ts';
import { Model, buildModel } from '../../src/model/model.ts';
import { DEFAULT_TREE_OPTIONS, downBranch, layoutConnection, layoutTree, revealPerson, upBranch } from '../../src/model/tree-layout.ts';
import type { TreeDirection, TreeKind, TreeLayout, TreeOptions } from '../../src/model/tree-layout.ts';
import { DEFAULT_STYLE, STYLE_PRESETS, approxMeasure, argbToHex, branchLabel, fitLines, linkPaths, nodeLines, pageTiles, renderTreeSvg, treeHandles } from '../../src/model/tree-svg.ts';
import { mainPerson } from '../../src/model/main-person.ts';
import { sampleTree, makeTempDir, privateTree } from '../helpers/fixtures.ts';

const EMPTY = join(import.meta.dirname, '../../assets/empty.atdb');
const KINDS: TreeKind[] = ['direct', 'directSiblings', 'ancestors', 'descendants', 'blood', 'all', 'maleLine', 'femaleLine'];
const DIRECTIONS: TreeDirection[] = ['down', 'up', 'right', 'left'];

interface Family { m: Model; id: Record<string, number>; name: (p: number | null) => string }
/**
 * Lines like «dad+mum: kid1 kid2» (birth), «a+b!» (wedding), «a+b/» (divorce), «a+b~» (unofficial),
 * «a+b= kid» (adoption). «-» is an unknown parent. Women are the ones named after «+».
 */
async function family(text: string): Promise<Family> {
  const file = join(await makeTempDir(), 'f.atdb');
  await createEmptyFile(EMPTY, file);
  const { ws } = await openFile(file);
  const rows = text.split(/[;\n]/).map((s) => s.trim()).filter(Boolean).map((s) => { const [, a, b, op, rest] = s.match(/^([\w-]+)\+([\w-]+)([:!/~=])(.*)$/)!; return { a: a!, b: b!, op: op!, kids: rest!.split(/\s+/).filter(Boolean) }; });
  const women = new Set(rows.map((r) => r.b));
  const names = [...new Set(rows.flatMap((r) => [r.a, r.b, ...r.kids]))].filter((n) => n !== '-');
  const edits: Edit[] = names.flatMap((n): Edit[] => [{ op: 'create', ref: n, table: 'person', cols: { sex: women.has(n) || n.endsWith('_f') ? 2 : 1 } }, { op: 'set', target: `$${n}`, field: F.Name, value: { kind: 'str', text: n } }]);
  let e = 0;
  const event = (type: number, roles: [string, number][]): void => {
    const ref = `ev${++e}`;
    edits.push({ op: 'create', ref, table: 'event', cols: { eventType: type } });
    for (const [p, role] of roles) if (p !== '-') edits.push({ op: 'join', event: `$${ref}`, person: `$${p}`, role });
  };
  for (const { a, b, op, kids } of rows) {
    if (op === '!') event(3, [[a, 5], [b, 6]]);
    if (op === '/') event(4, [[a, 7], [b, 8]]);
    if (op === '~') event(31, [[a, 28], [b, 29]]);
    for (const k of kids) event(op === '=' ? 8 : 1, op === '=' ? [[k, 9], [a, 10], [b, 11]] : [[k, 1], [a, 2], [b, 3]]);
  }
  const { refs } = applyEdits(ws, { summary: 'family', edits });
  const m = buildModel(readSnapshot(file, ws.workFile).layer);
  const id: Record<string, number> = {};
  for (const n of names) id[n] = m.meta(refs[n]!)!.recId;
  return { m, id, name: (p) => (p === null ? '-' : m.givenName(p)) };
}
const opt = (root: number, x: Partial<TreeOptions> = {}): TreeOptions => ({ ...DEFAULT_TREE_OPTIONS, root, ...x });
const drawn = (f: Family, l: TreeLayout): string => [...l.people].map(f.name).sort().join(' ');

function problems(l: TreeLayout): string[] {
  const out: string[] = [];
  const E = 0.05;
  const boxes = l.nodes.toSorted((a, b) => a.x - b.x);
  boxes.forEach((a, i) => {
    if (a.x < 0 || a.y < 0 || a.x + a.w > l.width + E || a.y + a.h > l.height + E) out.push(`${a.key} is outside`);
    for (let j = i + 1; j < boxes.length && boxes[j]!.x < a.x + a.w - E; j++) { const b = boxes[j]!; if (a.y < b.y + b.h - E && b.y < a.y + a.h - E) out.push(`${a.key} overlaps ${b.key}`); }
  });
  for (const k of l.links) for (let i = 1; i < k.points.length; i++) {
    const [[ax, ay], [bx, by]] = [k.points[i - 1]!, k.points[i]!];
    if (ax !== bx && ay !== by) out.push(`${k.key} is slanted`);
    const [x0, x1, y0, y1] = [Math.min(ax, bx), Math.max(ax, bx), Math.min(ay, by), Math.max(ay, by)];
    for (const n of boxes) { if (n.x > x1) break; if (x1 > n.x + E && x0 < n.x + n.w - E && y1 > n.y + E && y0 < n.y + n.h - E) out.push(`${k.key} runs through ${n.key}`); }
  }
  const full = l.nodes.filter((n) => !n.duplicateOf);
  const keys = new Set(l.nodes.map((n) => n.key));
  if (keys.size !== l.nodes.length) out.push('repeated node keys');
  if (new Set(l.links.map((k) => k.key)).size !== l.links.length) out.push('repeated link keys');
  const persons = full.filter((n) => n.person !== null).map((n) => n.person);
  if (new Set(persons).size !== persons.length) out.push('a person is drawn twice');
  if (l.people.size !== persons.length) out.push('people differ from nodes');
  for (const n of l.nodes) if (n.duplicateOf && !full.some((x) => x.key === n.duplicateOf)) out.push(`${n.key} refers to nothing`);
  return out;
}
const sound = (l: TreeLayout): TreeLayout => { expect(problems(l)).toEqual([]); return l; };

const BIG = `
  gf+gm!; gf+gm: uncle dad aunt_f; gf2+gm2: mum uncle2
  dad+wife0: half; dad+mum!; dad+mum: bro root sis_f
  uncle+ua: c1 c2; -+aunt_f: c3
  root+w1: k1 k2_f; root+w2!; root+w2/; root+w3: k3; root+w4~
  wf+wm: w1 wbro; wbro+wbw: wk; k1+k1w: g1 g2
  zz+yy: xx`;

describe('layoutTree', () => {
  it('draws the right people for every kind', async () => {
    const f = await family(BIG);
    const people = (kind: TreeKind, x: Partial<TreeOptions> = {}): string => drawn(f, sound(layoutTree(f.m, opt(f.id.root!, { kind, ...x }))));
    expect(people('ancestors')).toBe('dad gf gf2 gm gm2 mum root');
    expect(people('descendants')).toBe('g1 g2 k1 k1w k2_f k3 root w1 w2 w3 w4');
    expect(people('descendants', { spouses: false })).toBe('g1 g2 k1 k2_f k3 root');
    expect(people('direct')).toBe('dad g1 g2 gf gf2 gm gm2 k1 k1w k2_f k3 mum root w1 w2 w3 w4');
    expect(people('directSiblings')).toBe('bro dad g1 g2 gf gf2 gm gm2 half k1 k1w k2_f k3 mum root sis_f w1 w2 w3 w4 wife0');
    expect(people('blood')).toBe('aunt_f bro c1 c2 c3 dad g1 g2 gf gf2 gm gm2 half k1 k1w k2_f k3 mum root sis_f ua uncle uncle2 w1 w2 w3 w4 wife0');
    expect(people('all')).toBe('aunt_f bro c1 c2 c3 dad g1 g2 gf gf2 gm gm2 half k1 k1w k2_f k3 mum root sis_f ua uncle uncle2 w1 w2 w3 w4 wbro wbw wf wife0 wk wm');
    expect(people('maleLine', { spouses: false })).toBe('dad g1 g2 gf k1 k2_f k3 root');
    expect(people('femaleLine', { root: f.id.mum! })).toBe('bro dad gf2 gm2 mum root sis_f');
    expect(people('direct', { up: 1, down: 1 })).toBe('dad k1 k1w k2_f k3 mum root w1 w2 w3 w4');
    expect(people('direct', { hideChildlessSpouses: true, up: 0, down: 1 })).toBe('k1 k1w k2_f k3 root w1 w3');
    expect(people('direct', { hideDivorced: true, hideUnofficial: true, up: 0, down: 1 })).toBe('k1 k1w k2_f k3 root w1 w3');
  });

  it('keeps every rule for all roots, kinds and directions', async () => {
    const f = await family(BIG);
    for (const root of Object.values(f.id)) for (const kind of KINDS) for (const direction of DIRECTIONS) {
      const o = opt(root, { kind, direction });
      const l = sound(layoutTree(f.m, o));
      expect(l.people.has(root)).toBe(true);
      expect(layoutTree(f.m, o)).toEqual(l);
    }
  });

  it('centres parents, keeps couples together and siblings in order', async () => {
    const f = await family('a+b: c d_f e; c+cw: c1 c2 c3; e+ew: e1 e2');
    for (const kind of ['descendants', 'blood', 'all'] as const) {
      const l = sound(layoutTree(f.m, opt(f.id.a!, { kind })));
      const mid = (n: string): number => { const x = l.nodes.find((k) => k.key === `p${f.id[n]}`)!; return x.x + x.w / 2; };
      expect((mid('a') + mid('b')) / 2).toBeCloseTo((mid('c') + mid('e')) / 2, 0);
      expect((mid('c') + mid('cw')) / 2).toBeCloseTo(mid('c2'), 0);
      expect(mid('b') - mid('a')).toBeCloseTo(DEFAULT_TREE_OPTIONS.size.w + DEFAULT_TREE_OPTIONS.size.coupleGap, 1);
      expect(['c1', 'c2', 'c3', 'e1', 'e2'].map(mid)).toEqual(['c1', 'c2', 'c3', 'e1', 'e2'].map(mid).sort((x, y) => x - y));
    }
    const p = layoutTree(f.m, opt(f.id.c1!, { kind: 'ancestors' }));
    const c = (n: string): number => { const x = p.nodes.find((k) => k.key === `p${f.id[n]}`)!; return x.x + x.w / 2; };
    expect(c('c1')).toBeCloseTo((c('c') + c('cw')) / 2, 1);
    expect(c('c')).toBeCloseTo((c('a') + c('b')) / 2, 1);
  });

  it('hangs children from the right couple, spouses in marriage order', async () => {
    const f = await family('r+w1: k1; r+w2: k2; r+w3: k3; r+w4: k4');
    const l = sound(layoutTree(f.m, opt(f.id.r!)));
    const x = (n: string): number => l.nodes.find((k) => k.key === `p${f.id[n]}`)!.x;
    expect(['w1', 'r', 'w2', 'w3', 'w4'].map(x)).toEqual(['w1', 'r', 'w2', 'w3', 'w4'].map(x).sort((a, b) => a - b));
    for (const i of [1, 2, 3, 4]) {
      const k = l.links.find((q) => q.key.endsWith(`:p${f.id[`k${i}`]}`))!;
      expect(k.pair).toBe(`${f.id.r}-${f.id[`w${i}`]}`);
      const w = x(`w${i}`);
      const start = k.points[0]![0];
      expect(i === 1 ? start > w : start < w && start > w - 40).toBe(true);
    }
  });

  it('draws repeated people as references', async () => {
    // cousins c1 and c2 marry; their child has six great-grandparents' places filled by four people
    const f = await family('g+h: a b; a+aw: c1; b+bw: x c2_f; c1+c2_f: kid; kid+kw: z');
    for (const kind of KINDS) {
      const l = sound(layoutTree(f.m, opt(f.id.kid!, { kind })));
      const twice = l.nodes.filter((n) => n.duplicateOf).map((n) => f.name(n.person));
      if (kind === 'ancestors' || kind === 'direct') expect(twice.sort()).toEqual(['g', 'h']);
      if (kind === 'blood' || kind === 'all') expect(twice.length).toBeGreaterThan(0);
      if (kind === 'blood' || kind === 'all') expect(l.people.size).toBe(Object.keys(f.id).length);
    }
    const d = sound(layoutTree(f.m, opt(f.id.g!, { kind: 'descendants' })));
    expect(d.nodes.filter((n) => n.duplicateOf).map((n) => f.name(n.person))).toEqual(['c2_f']);
    expect(d.nodes.filter((n) => f.name(n.person) === 'kid')).toHaveLength(1);
  });

  it('survives loops in the data', async () => {
    const f = await family('a+b: c; c+d: e; e+q: a; s+t: u; u+v: s');
    for (const root of Object.values(f.id)) for (const kind of KINDS) sound(layoutTree(f.m, opt(root, { kind })));
  });

  it('adopted children: hidden, shown as leaves, followed as blood', async () => {
    const f = await family('a+b: c; a+b= d; d+dw: e; p+q: d');
    const go = (root: string, x: Partial<TreeOptions>): [string, TreeLayout] => { const l = sound(layoutTree(f.m, opt(f.id[root]!, x))); return [drawn(f, l), l]; };
    expect(go('a', { adopted: 'hide' })[0]).toBe('a b c');
    const [shown, l] = go('a', { adopted: 'show' });
    expect(shown).toBe('a b c d');
    expect(l.links.filter((k) => k.kind === 'adopted')).toHaveLength(1);
    expect(go('a', { adopted: 'asBlood' })[0]).toBe('a b c d dw e');
    expect(go('d', { kind: 'ancestors', adopted: 'asBlood' })[0]).toBe('d p q');
    expect(go('d', { kind: 'all', adopted: 'show' })[0]).toBe('a b c d dw e p q');
    expect(go('d', { kind: 'all', adopted: 'hide' })[0]).toBe('d dw e p q');
  });

  it('an adopting step-parent is drawn once, next to the parent', async () => {
    for (const adoption of ['step+-= root', 'step+-= root bro', 'step+mum= root', 'step+mum= root bro', 'step+other= root']) {
      const f = await family(`gf+gm: mum; dad+mum: root bro; dad+mum/; dad+w2: half; step+mum!; step+mum: late; root+wife: kid; ${adoption}`);
      const everybody = Object.keys(f.id).sort().join(' ');
      for (const kind of ['all', 'blood'] as const) for (const direction of DIRECTIONS) for (const fold of ['open', 'direct'] as const) {
        const l = sound(layoutTree(f.m, opt(f.id.root!, { kind, direction, fold })));
        if (kind === 'all' && fold === 'open') expect(drawn(f, l)).toBe(everybody);
        if (adoption.includes('other')) continue;
        expect(l.nodes.filter((n) => n.duplicateOf), `${adoption} ${kind} ${fold}`).toEqual([]);
        expect(l.links.filter((k) => k.kind === 'adopted' && k.key.endsWith(`:p${f.id.root}`))).toHaveLength(1);
      }
      for (const root of Object.values(f.id)) for (const kind of KINDS) sound(layoutTree(f.m, opt(root, { kind })));
    }
  });

  it('names what everybody is to the root', async () => {
    const f = await family('ggf+ggm: gf aunt_f; gf+gm: dad; dad+mum: root; root+wife!; root+wife: kid');
    const l = layoutTree(f.m, opt(f.id.root!, { kind: 'all', fold: 'open' }));
    const svg = renderTreeSvg(f.m, l, { ...DEFAULT_STYLE, kinship: true });
    for (const term of ['отец', 'мать', 'дедушка', 'бабушка', 'прадед', 'прабабушка', 'жена', 'сын']) expect(svg).toContain(`>${term}<`);
    expect(svg.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toContain('двоюродная бабушка');
    expect(svg).not.toContain('тот же человек');
    expect(renderTreeSvg(f.m, l, DEFAULT_STYLE)).not.toContain('>отец<');
  });

  it('closes branches and counts the hidden', async () => {
    const f = await family(BIG);
    const guid = (n: string): string => f.m.persons.get(f.id[n]!)!.guid;
    const node = (l: TreeLayout, n: string) => l.nodes.find((k) => k.key === `p${f.id[n]}`)!;
    const open = layoutTree(f.m, opt(f.id.root!));
    expect(node(open, 'dad').up).toMatchObject({ branch: upBranch(guid('dad')), hidden: 0, total: 0, side: false, collapsed: false, what: 'parents', near: 2 });
    const l = sound(layoutTree(f.m, opt(f.id.root!, { collapsed: new Set([upBranch(guid('dad')), downBranch(guid('root')), downBranch(guid('k1'))]) })));
    expect(node(l, 'dad').up?.hidden).toBe(2);
    // k1's own branch is closed too, but it is inside: everybody there is counted
    expect(node(l, 'root').down?.hidden).toBe(6);
    expect(open.people.size - l.people.size).toBe(8);
    const b = sound(layoutTree(f.m, opt(f.id.root!, { kind: 'blood', collapsed: new Set([downBranch(guid('gf'))]) })));
    expect(node(b, 'gf').down?.hidden).toBe(6);
    expect(b.people.has(f.id.dad!)).toBe(true);
  });

  describe('folding to the direct line', () => {
    const KIN = 'gf+gm: dad unc aunt_f; unc+uw: cous1 cous2; wgf+wgm: wdad wunc; wdad+wmum: wife wsis_f; dad+mum: root sis_f; -+sis_f: neph; mgf+mgm: mum; root+wife: k1 k2; k1+k1w: g1; kwf+kwm: k1w';
    const wide = (f: Family, x: Partial<TreeOptions> = {}): TreeOptions => opt(f.id.root!, { kind: 'all', fold: 'direct', ...x });
    const at = (f: Family, l: TreeLayout, n: string) => l.nodes.find((k) => k.key === `p${f.id[n]}`)!;

    it('starts with ancestors, descendants and their spouses; the rest waits behind named handles', async () => {
      const f = await family(KIN);
      const l = sound(layoutTree(f.m, wide(f)));
      expect(drawn(f, l)).toBe('dad g1 gf gm k1 k1w k2 mgf mgm mum root wife');
      const label = (n: string, side: 'up' | 'down') => { const b = at(f, l, n)[side]; return b?.collapsed ? `${branchLabel(b)} (${b.hidden})` : null; };
      // the wives' parents open just like the husbands'
      expect([label('wife', 'up'), label('k1w', 'up')]).toEqual(['↑ родители (2)', '↑ родители (2)']);
      expect([label('gf', 'down') ?? label('gm', 'down'), label('dad', 'down') ?? label('mum', 'down')]).toEqual(['ещё 2 ребёнка (3)', 'ещё 1 ребёнок (1)']);
      expect(label('root', 'down')).toBeNull();
      expect(l.nodes.every((n) => !n.aside)).toBe(true);
    });

    it('offers brothers and sisters under the person, not under the parents, and counts everybody in the branch', async () => {
      const f = await family(KIN);
      const l = layoutTree(f.m, wide(f));
      const seen = treeHandles(f.m, l).filter((h) => !h.open && h.hidden > 0).map((h) => `${f.name(h.node.person)}: ${h.label}`).sort();
      expect(seen).toEqual([
        // uncle with his wife and two children, and the aunt
        'dad: +2 брата и сестры · 5 чел.',
        // the parents, their parents, a brother and a sister
        'k1w: ↑ её родители', 'root: +1 сестра · 2 чел.', 'wife: ↑ её родители · 6 чел.',
      ]);
      const h = treeHandles(f.m, l).find((x) => x.node.person === f.id.dad && !x.up)!;
      const opened = layoutTree(f.m, wide(f, { collapsed: new Set(h.branches.map((b) => b.branch)) }));
      const again = treeHandles(f.m, opened).find((x) => x.key === h.key)!;
      expect([again.open, again.side]).toEqual([true, true]);
      expect(treeHandles(f.m, opened).find((x) => x.node.person === f.id.unc || x.node.person === f.id.uw)!.label).toBe('+2 ребёнка');
    });

    it('half-brothers of both parents open with one handle', async () => {
      const f = await family('dad+mum: root; dad+w2: h1 h2; h3dad+mum: h3');
      const l = layoutTree(f.m, wide(f));
      const [h] = treeHandles(f.m, l).filter((x) => !x.open && x.hidden > 0);
      expect([f.name(h!.node.person), h!.label, h!.branches.length]).toEqual(['root', '+3 брата', 2]);
      expect(drawn(f, layoutTree(f.m, wide(f, { collapsed: new Set(h!.branches.map((b) => b.branch)) })))).toContain('h1 h2 h3');
    });

    it('nobody is counted twice, whatever families the handle joins', async () => {
      const labels = async (text: string, x: Partial<TreeOptions> = {}, shut: string[] = []) => {
        const f = await family(text);
        const o = wide(f, { ...x, collapsed: new Set(shut.map((n) => downBranch(f.m.persons.get(f.id[n]!)!.guid))) });
        return treeHandles(f.m, layoutTree(f.m, o)).filter((h) => !h.open && h.hidden > 0).map((h) => `${f.name(h.node.person)}: ${h.label}`).sort();
      };
      // full and half brothers come from both parents
      expect(await labels('dad+mum: root sis_f; h3dad+mum: h3')).toEqual(['root: +2 брата и сестры']);
      expect(await labels('dad+mum: root s1 s2; x+mum: h; s1+w: n1 n2 n3')).toEqual(['root: +3 брата · 7 чел.']);
      // the wife's handle leads to her other child only
      expect(await labels('root+w: k1 k2 k3; x+w: h', {}, ['root'])).toEqual(['root: +3 ребёнка', 'w: +1 ребёнок']);
      // born to the mother, adopted by her husband
      expect(await labels('dad+mum: root; x+mum: bro; dad+mum= bro')).toEqual(['root: +1 брат']);
      expect(await labels('dad+mum: root b1; dad+mum= ad', { adopted: 'hide' })).toEqual(['root: +1 брат']);
    });

    it('a filter leaves handles on the way to those who pass it', async () => {
      const f = await family('dad+mum: root b1 b2_f; b1+bw: n1 n2');
      const persons = (...n: string[]) => new Set(n.map((x) => f.id[x]!));
      const closed = (o: TreeOptions) => treeHandles(f.m, layoutTree(f.m, o)).filter((h) => !h.open && h.hidden > 0);
      for (const filterMode of ['stop', 'placeholder'] as const) expect(closed(wide(f, { persons: persons('root', 'dad', 'mum', 'b1', 'n1'), filterMode })).map((h) => h.label), filterMode).toEqual(['+1 брат · 2 чел.']);
      // the brother himself does not pass: his empty card keeps a handle to his son
      const o = wide(f, { persons: persons('root', 'dad', 'mum', 'n1'), filterMode: 'placeholder' });
      const open = revealPerson(f.m, o, f.id.n1!)!;
      expect(layoutTree(f.m, { ...o, collapsed: open }).people.has(f.id.n1!)).toBe(true);
      const brother = [...open].find((b) => b === downBranch(f.m.persons.get(f.id.b1!)!.guid))!;
      const half = new Set([...open].filter((b) => b !== brother));
      const h = treeHandles(f.m, layoutTree(f.m, { ...o, collapsed: half })).find((x) => x.branches[0]!.branch === brother)!;
      expect([h.node.placeholder, h.label]).toEqual([true, '+1 ребёнок']);
      // whom the filter hides nobody can reveal
      expect(revealPerson(f.m, o, f.id.n2!)).toBeNull();
      expect(revealPerson(f.m, { ...o, filterMode: 'stop' }, f.id.n1!)).toBeNull();
    });

    it('labels fit into the file and say the same as the screen', async () => {
      const f = await family('dad+mum: root b1 b2; b1+bw: n1 n2; root+w: k1 k2; k1+kw: g1');
      const collapsed = new Set([downBranch(f.m.persons.get(f.id.root!)!.guid)]);
      for (const direction of DIRECTIONS) {
        const l = sound(layoutTree(f.m, wide(f, { direction, collapsed })));
        const svg = renderTreeSvg(f.m, l, DEFAULT_STYLE);
        const [, top, height] = svg.match(/viewBox="\S+ (\S+) \S+ (\S+)"/)!.map(Number);
        const badges = svg.slice(svg.indexOf('<g class="handles">'));
        const ys = [...badges.matchAll(/<rect x="\S+" y="(\S+)"/g)].map((x) => Number(x[1]));
        expect(ys.length, direction).toBe(2);
        for (const y of ys) { expect(y, direction).toBeGreaterThanOrEqual(top!); expect(y + 16, direction).toBeLessThanOrEqual(top! + height!); }
        const texts = treeHandles(f.m, l).filter((h) => !h.open && h.hidden > 0).map((h) => (direction === 'left' || direction === 'right' ? `+${h.total}` : h.label));
        for (const t of texts) expect(badges).toContain(`>${t}<`);
      }
    });

    it('every side branch has its own colour, the same whatever else is open', async () => {
      const f = await family(KIN);
      const all = layoutTree(f.m, wide(f, { fold: 'open' }));
      const hue = (l: TreeLayout, n: string) => at(f, l, n).hue;
      expect(['gf', 'dad', 'root', 'wife', 'k1w'].map((n) => hue(all, n))).toEqual(Array(5).fill(undefined));
      expect(hue(all, 'unc')).toBeTypeOf('number');
      expect(['uw', 'cous1', 'cous2'].map((n) => hue(all, n))).toEqual(Array(3).fill(hue(all, 'unc')));
      // both parents of the wife are one branch, and so is everybody above and beside them
      expect(['wmum', 'wgf', 'wunc', 'wsis_f'].map((n) => hue(all, n))).toEqual(Array(4).fill(hue(all, 'wdad')));
      expect(new Set(['unc', 'aunt_f', 'sis_f', 'wdad'].map((n) => hue(all, n))).size).toBe(4);
      const some = layoutTree(f.m, wide(f, { collapsed: revealPerson(f.m, wide(f), f.id.neph!)! }));
      expect(hue(some, 'neph')).toBe(hue(all, 'neph'));
      const svg = renderTreeSvg(f.m, all, DEFAULT_STYLE);
      for (const c of DEFAULT_STYLE.asideColors!.slice(0, 4)) expect(svg).toContain(`stroke="${c}"`);
      expect(renderTreeSvg(f.m, all, STYLE_PRESETS.print!.style)).not.toContain(DEFAULT_STYLE.asideColors![0]);
    });

    it('a pressed handle opens one step, and pressing it again restores the picture', async () => {
      const f = await family(KIN);
      const first = layoutTree(f.m, wide(f));
      const b = (at(f, first, 'gf').down ?? at(f, first, 'gm').down)!;
      const l = sound(layoutTree(f.m, wide(f, { collapsed: new Set([b.branch]) })));
      expect(l.people.size - first.people.size).toBe(b.hidden);
      expect(drawn(f, l)).toContain('unc');
      expect(drawn(f, l)).not.toContain('cous1');
      expect(at(f, l, 'unc').aside).toBe(true);
      expect(l.links.filter((k) => k.aside).length).toBeGreaterThan(0);
      expect(at(f, l, 'dad').aside).toBe(false);
      const uncle = (at(f, l, 'unc').down ?? at(f, l, 'uw').down)!;
      expect(drawn(f, sound(layoutTree(f.m, wide(f, { collapsed: new Set([b.branch, uncle.branch]) }))))).toContain('cous1');
      expect(layoutTree(f.m, wide(f))).toEqual(first);
    });

    it('finds the way to anybody, whoever is the root and whatever is folded', async () => {
      const f = await family(KIN);
      for (const root of ['root', 'wife', 'cous1', 'g1', 'neph']) for (const who of Object.keys(f.id)) for (const fold of ['direct', 'open'] as const) {
        const shut = fold === 'open' ? new Set([...f.m.persons.values()].flatMap((p) => [upBranch(p.guid), downBranch(p.guid)])) : new Set<string>();
        const o = wide(f, { root: f.id[root]!, fold, collapsed: shut });
        const open = revealPerson(f.m, o, f.id[who]!);
        expect(open, `${root} → ${who}`).not.toBeNull();
        expect(layoutTree(f.m, { ...o, collapsed: open! }).people.has(f.id[who]!), `${root} → ${who} ${fold}`).toBe(true);
      }
    });

    it('finds the way in a real tree', () => {
      const m = buildModel(readSnapshot(sampleTree(), sampleTree()).layer);
      const [root] = m.persons.keys();
      const o = opt(root!, { kind: 'all', fold: 'direct' });
      const all = layoutTree(m, { ...o, fold: 'open' }).people;
      for (const p of all) expect(layoutTree(m, { ...o, collapsed: revealPerson(m, o, p)! }).people.has(p)).toBe(true);
    });

    it('goes up by the fathers from every grandparent; the parents of the wives wait behind handles', async () => {
      const f = await family('gf+gm: dad; mgf+mgm: mum; dad+mum: root; a+b: gf; c+d: gm; e+f: mgm; a1+a2: a; b1+b2: b; -+d1: d; b3+b4: b1; b5+b6: b2; a3+a4: a2');
      const l = sound(layoutTree(f.m, wide(f)));
      expect(drawn(f, l)).toBe('a a1 a2 b c d dad e f gf gm mgf mgm mum root');
      expect(['b', 'a2', 'd'].map((n) => { const h = treeHandles(f.m, l).find((x) => x.up && x.node === at(f, l, n))!; return [h.label, h.open, h.side]; }))
        .toEqual([['↑ её родители · 6 чел.', false, true], ['↑ её родители', false, true], ['↑ её родитель', false, true]]);
      // behind the handle the same rule goes on: her father's line, not her mother's
      const b = f.m.persons.get(f.id.b!)!.guid;
      const more = sound(layoutTree(f.m, wide(f, { collapsed: new Set([upBranch(b)]) })));
      expect(drawn(f, more)).toBe('a a1 a2 b b1 b2 b3 b4 c d dad e f gf gm mgf mgm mum root');
      for (const n of ['b6', 'a3', 'd1']) expect(layoutTree(f.m, wide(f, { collapsed: revealPerson(f.m, wide(f), f.id[n]!)! })).people.has(f.id[n]!), n).toBe(true);
    });

    it('draws a guessed parentage with dots', async () => {
      const f = await family('dad+mum: root sis_f');
      const birth = f.m.birthEvent(f.id.sis_f!)!;
      f.m.metaOf(T.Event, birth)!.trust = 3;
      const l = layoutTree(f.m, wide(f, { fold: 'open' }));
      expect(l.links.filter((k) => k.kind === 'child').map((k) => k.doubtful).sort()).toEqual([false, true]);
      expect(renderTreeSvg(f.m, l, DEFAULT_STYLE)).toContain('stroke-dasharray="1.5 4"');
    });
  });

  it('filters people: stop or leave placeholders', async () => {
    const f = await family('a+b: c; c+cw: d; d+dw: e1 e2');
    const persons = new Set(['a', 'c', 'cw', 'e1'].map((n) => f.id[n]!));
    const stop = sound(layoutTree(f.m, opt(f.id.a!, { persons, filterMode: 'stop' })));
    expect(drawn(f, stop)).toBe('a c cw');
    expect(stop.hiddenByFilter).toBe(5);
    const ph = sound(layoutTree(f.m, opt(f.id.a!, { persons, filterMode: 'placeholder' })));
    expect(drawn(f, ph)).toBe('a c cw e1');
    expect(ph.nodes.filter((n) => n.placeholder).map((n) => n.person)).toEqual([null]);
    expect(ph.hiddenByFilter).toBe(4);
  });

  it('replaces long lines with numbered arrows', async () => {
    const f = await family(BIG);
    const l = sound(layoutTree(f.m, opt(f.id.root!, { kind: 'all', maxLine: 300 })));
    const all = layoutTree(f.m, opt(f.id.root!, { kind: 'all' }));
    expect(l.arrows.length).toBeGreaterThan(0);
    expect(l.arrows.map((a) => a.number)).toEqual(l.arrows.map((_, i) => i + 1));
    expect(l.links.length + l.arrows.length).toBe(all.links.length);
    const keys = new Set(l.nodes.map((n) => n.key));
    expect(l.arrows.every((a) => keys.has(a.from) && keys.has(a.to))).toBe(true);
  });

  it('connects two people through blood or marriages', async () => {
    const f = await family(BIG);
    const go = (a: string, b: string): TreeLayout | null => layoutConnection(f.m, f.id[a]!, f.id[b]!, opt(0));
    const cousins = sound(go('c1', 'k1')!);
    expect(drawn(f, cousins)).toBe('c1 dad gf gm k1 root uncle');
    expect(cousins.nodes.find((n) => n.role === 'root')).toMatchObject({ person: f.id.c1, generation: 0 });
    expect(drawn(f, sound(go('half', 'bro')!))).toBe('bro dad half mum wife0');
    expect(drawn(f, sound(go('root', 'wk')!))).toMatch(/^root w1 wbro w[fm] wk$/);
    expect(drawn(f, sound(go('gf', 'root')!))).toBe('dad gf gm root');
    expect(go('root', 'xx')).toBeNull();
  });
});

const meta = (recTable: number, recId: number): RecMeta => ({ recTable, recId, guid: `${recTable}-${recId}`, created: '', edited: null, conf: null, trust: null, favorite: false });
/** A closed village: everybody marries inside it, cousins included, some twice. */
function village(size: number): Model {
  let seed = 7;
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >> 8) % n; };
  const layer: GeneryLayer = { persons: [], events: [], participations: [], eventTypes: [], eventRoles: [], fields: [], places: [], sources: [], citations: [], documents: [], documentLinks: [], clans: [], tasks: [], taskLinks: [], values: [] };
  const person = (sex: number): number => { const id = layer.persons.length + 1; layer.persons.push({ meta: meta(13, id), sex }); return id; };
  const order = new Map<number, number>();
  const event = (type: number, roles: [number, number][]): void => {
    const e = layer.events.length + 1;
    layer.events.push({ meta: meta(7, e), eventTypeId: type });
    roles.forEach(([p, r], i) => { const o = (order.get(p) ?? 0) + 1; order.set(p, o); layer.participations.push({ meta: meta(5, layer.participations.length + 1), personId: p, eventId: e, roleId: r, orderInPerson: o, orderInEvent: i }); });
  };
  let men = Array.from({ length: 30 }, () => person(1));
  let women = Array.from({ length: 30 }, () => person(2));
  while (layer.persons.length < size) {
    const next: [number[], number[]] = [[], []];
    for (const h of men) for (let k = rnd(12) === 0 ? 2 : 1; k > 0; k--) {
      const w = women.length > 0 && rnd(4) > 0 ? women.splice(rnd(women.length), 1)[0]! : person(2);
      event(3, [[h, 5], [w, 6]]);
      for (let c = rnd(5); c > 0 && layer.persons.length < size; c--) { const sex = 1 + rnd(2); const p = person(sex); next[sex - 1]!.push(p); event(1, [[p, 1], [h, 2], [w, 3]]); }
    }
    [men, women] = next;
    if (men.length === 0) men = [person(1)];
  }
  return new Model(layer);
}

/** Processor time, not the clock: tests run side by side with others. */
const cpu = (fn: () => void): number => { const c = process.cpuUsage(); fn(); return process.cpuUsage(c).user / 1000; };

describe('layoutTree on whole files', { timeout: 120_000 }, () => {
  it('Pushkin: every kind and direction', () => {
    const m = buildModel(readSnapshot(sampleTree(), sampleTree()).layer);
    const all = layoutTree(m, opt([...m.persons.keys()][0]!, { kind: 'all' }));
    expect(all.people.size).toBe(m.persons.size);
    // the direction only turns the same picture, so each root checks one per kind
    for (const root of m.persons.keys()) KINDS.forEach((kind, i) => sound(layoutTree(m, opt(root, { kind, direction: DIRECTIONS[(root + i) % 4]! }))));
  });

  it('2000 people in under a second', () => {
    const m = village(2000);
    const roots = [...m.persons.keys()];
    layoutTree(m, opt(roots[1]!, { kind: 'all' })); // warm-up
    for (const kind of ['blood', 'all'] as const) {
      let l = layoutTree(m, opt(1));
      const ms = cpu(() => { l = layoutTree(m, opt(roots[1500]!, { kind })); });
      sound(l);
      expect(l.people.size).toBeGreaterThan(kind === 'all' ? 1900 : 500);
      expect(ms).toBeLessThan(1000);
    }
    for (const root of [3, 700, 1999]) for (const kind of KINDS) sound(layoutTree(m, opt(root, { kind, maxLine: 1500 })));
  });

  const file = privateTree();
  it.skipIf(!file)('private file: rules only, no names', () => {
    const m = buildModel(readSnapshot(file!, file!).layer);
    let bad = 0;
    let worst = 0;
    for (const root of m.persons.keys()) for (const kind of KINDS) {
      let l!: TreeLayout;
      worst = Math.max(worst, cpu(() => { l = layoutTree(m, opt(root, { kind })); }));
      if (kind === 'blood' || kind === 'all' || root % 10 === 0) bad += problems(l).length;
    }
    expect(bad).toBe(0);
    expect(worst).toBeLessThan(500);
  });
});

describe('the main person of a file where nobody is chosen', () => {
  it('is the starred one, else the first record that knows its ancestors, else whoever knows most of them', async () => {
    // files often begin with the oldest ancestor: his «direct line» would be the whole clan
    const f = await family('gg+ggw: g x; g+gw: d y; d+m: me sis_f; mf+mm: m; x+xw: x1');
    expect(f.name(mainPerson(f.m).id)).toBe('me');
    expect(mainPerson(f.m).guessed).toBe(true);
    // the author's own record first: the grandchildren know more, and still it is the author's tree
    const own = await family('d+m: me; me+w: kid; gf+gm: d; mf+mm: m; wd+wm: w');
    const people = own.m.layer.persons;
    const swap = new Model({ ...own.m.layer, persons: [people.find((p) => p.meta.recId === own.id.me)!, ...people.filter((p) => p.meta.recId !== own.id.me)] });
    expect(own.name(mainPerson(swap).id)).toBe('me');
    f.m.layer.persons.find((p) => p.meta.recId === f.id.x1)!.meta.favorite = true;
    expect(mainPerson(f.m)).toEqual({ id: f.id.x1, guessed: false });
  });
  it('stays with the first guess while the file is being filled in', async () => {
    const f = await family('me+w: son');
    expect(f.name(mainPerson(f.m).id)).toBe('son');
    expect(mainPerson(f.m, f.id.me!)).toEqual({ id: f.id.me, guessed: true });
    expect(f.name(mainPerson(f.m, 999999).id)).toBe('son');
    f.m.layer.persons.find((p) => p.meta.recId === f.id.w)!.meta.favorite = true;
    expect(mainPerson(f.m, f.id.me!)).toEqual({ id: f.id.w, guessed: false });
  });
  it('survives an empty file, loose people and loops', async () => {
    const f = await family('a+b: c; c+d: a');
    expect(f.m.persons.has(mainPerson(f.m).id!)).toBe(true);
    expect(mainPerson(new Model({ ...f.m.layer, persons: [], participations: [] }))).toEqual({ id: null, guessed: false });
  });
});

describe('tree SVG', () => {
  it('escapes text and draws every preset', async () => {
    const f = await family('a+b: c');
    const l = layoutTree(f.m, opt(f.id.a!));
    const spy = Object.assign(Object.create(f.m) as Model, { givenName: () => '<b>&"x' });
    for (const { style } of Object.values(STYLE_PRESETS)) {
      const svg = renderTreeSvg(spy, l, style, new Map([[f.id.a!, 'data:image/png;base64,"AA']]));
      expect(svg).toMatch(/^<svg xmlns/);
      expect(svg).not.toMatch(/<b>|NaN|undefined|64,"/);
      expect(svg).toContain('&#60;b&#62;');
      expect(svg.match(/<rect width/g)).toHaveLength(3);
    }
    expect(linkPaths(l)).toHaveLength(2);
    expect(argbToHex(-65536)).toBe('#ff0000');
  });

  it('fits text into the box', () => {
    const line = (text: string) => ({ text, size: 12, bold: false, muted: false });
    const width = (l: { text: string; size: number }): number => approxMeasure(l.text, l.size);
    const fit = fitLines([line('Воронцова-Вельяминова-Дашкова'), line('Константин Константинович'), line('1800–1900')], 100, 60);
    expect(fit.every((l) => width(l) <= 100)).toBe(true);
    expect(fit.reduce((s, l) => s + l.size * 1.22, 0)).toBeLessThanOrEqual(60);
    expect(fit.at(-1)!.text).toBe('1800–1900');
    expect(fitLines([line('Воронцова-Вельяминова')], 90, 60).map((l) => l.text)).toEqual(['Воронцова-', 'Вельяминова']);
  });

  it('names lines by the style', () => {
    const m = buildModel(readSnapshot(sampleTree(), sampleTree()).layer);
    const p = [...m.persons.keys()].find((x) => m.birthSurname(x) === 'Гончарова')!;
    expect(nodeLines(m, p, DEFAULT_STYLE).map((l) => l.text)).toEqual(['Пушкина (Гончарова)', 'Наталья Николаевна', '1812–1863']);
    const birth = nodeLines(m, p, { ...DEFAULT_STYLE, fields: [{ field: 'birth', prefix: '* ' }, { field: 'custom', id: 999 }] });
    expect(birth).toHaveLength(1);
    expect(birth[0]!.text).toMatch(/^\* .*1812/);
  });

  it('cuts pages between the boxes', () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({ x: i * 100, y: 0, w: 80, h: 50 }));
    const tiles = pageTiles(980, 50, { pageW: 270, pageH: 200, margin: 10, scale: 1, overlap: 0, nodes });
    expect(tiles.every((t) => nodes.every((n) => n.x + n.w <= t.x || n.x >= t.x + t.w || (n.x >= t.x && n.x + n.w <= t.x + t.w)))).toBe(true);
    expect(tiles[0]).toMatchObject({ x: 0, y: 0, row: 0, col: 0 });
    expect(tiles.at(-1)!.x + tiles.at(-1)!.w).toBe(980);
    expect(tiles.every((t) => t.w <= 250)).toBe(true);
    expect(pageTiles(100, 100, { pageW: 300, pageH: 300, margin: 10, scale: 1, overlap: 20, nodes: [] })).toHaveLength(1);
  });
});
