import type { Model, Pair, PairChild } from './model.ts';
import { PairStatus } from './model.ts';
import { T } from './fields.ts';

/**
 * Family-tree layout in three steps:
 *  1. scene: a breadth-first walk from the root turns the family graph into a tree of units (a row of
 *     people joined by marriages). Whoever would appear twice becomes a small reference node, so
 *     every link joins neighbouring generations and loops in the data end by themselves;
 *  2. positions: line trees use contours (exactly centred), 'blood' and 'all' a layered least-squares fit;
 *  3. routing: lines run only between rows; crossing ones get separate lanes.
 * Steps 2 and 3 think in "breadth" and "depth"; the growth direction is applied at the very end.
 */
export type TreeKind = 'direct' | 'directSiblings' | 'ancestors' | 'descendants' | 'blood' | 'all' | 'maleLine' | 'femaleLine';
export type TreeDirection = 'down' | 'up' | 'right' | 'left';
export type AdoptedMode = 'hide' | 'show' | 'asBlood';
export interface NodeSize { w: number; h: number; gapX: number; gapY: number; coupleGap: number }

export interface TreeOptions {
  root: number;
  kind: TreeKind;
  /** Generation limits relative to the root; null means no limit. */
  up: number | null;
  down: number | null;
  direction: TreeDirection;
  /** Partners who are not relatives themselves. 'all' always shows them: it walks through marriages. */
  spouses: boolean;
  /** 'show' draws adopted children (and adoptive parents, if no others are known) but does not follow their line. */
  adopted: AdoptedMode;
  hideChildlessSpouses: boolean;
  hideDivorced: boolean;
  hideUnofficial: boolean;
  /** Branch keys as reported in `TreeNode.up` / `TreeNode.down`: those that differ from what `fold` says. */
  collapsed: ReadonlySet<string>;
  /**
   * How branches stand until somebody touches them. 'direct' opens the root's
   * descendants and the father's line of every grandparent, and closes everything else; it matters for 'all' and 'blood' only.
   */
  fold?: 'open' | 'direct' | undefined;
  persons?: ReadonlySet<number> | undefined;
  /** 'stop' does not go past a hidden person; 'placeholder' keeps an empty box where the line goes on. */
  filterMode?: 'stop' | 'placeholder' | undefined;
  size: NodeSize;
  /** A parent-child line longer than this is replaced with a pair of numbered arrows. */
  maxLine?: number | null | undefined;
}

/** 'spouse' means anybody who is not a blood relative of the root. */
export type TreeRole = 'root' | 'direct' | 'blood' | 'spouse';
export interface TreeBranch {
  branch: string;
  /** People who are not drawn because the branch is closed. */
  hidden: number;
  /** Everybody in the closed branch, however deep; marriages end the count, they lead to branches of their own. */
  total: number;
  /** Closed when the tree is folded. */
  side: boolean;
  collapsed: boolean;
  /** Who is right behind the handle, and how many of them; 'moreChildren' when one child is drawn already. */
  what: 'parents' | 'children' | 'moreChildren';
  near: number;
  /** The children `near` counts; empty for parents. */
  kids: readonly number[];
  /** People behind `hidden` and `total`: two branches of one handle may lead to the same ones. */
  adds: ReadonlySet<number>;
  inside: ReadonlySet<number>;
}
export interface TreeNode {
  key: string;
  /** null for a placeholder. */
  person: number | null;
  x: number; y: number; w: number; h: number;
  /** 0 is the root, negative numbers are ancestors. */
  generation: number;
  role: TreeRole;
  placeholder: boolean;
  /** Key of the full node when this one is a reference to it. */
  duplicateOf: string | null;
  up?: TreeBranch;
  down?: TreeBranch;
  /** Off the root's direct line: neither this person nor a spouse is an ancestor or a descendant. */
  aside: boolean;
  /** Number of the side branch, for its colour: the same person has the same one whatever is open. Set when `aside`. */
  hue?: number;
  /** The root's father's or mother's half of the tree. */
  side?: 'father' | 'mother';
}
export interface TreeLink {
  key: string;
  kind: 'couple' | 'child' | 'adopted';
  points: [number, number][];
  /** `Pair.key`. */
  pair: string;
  marriageEvent: number | null;
  /** Divorced. */
  ended: boolean;
  aside: boolean;
  hue?: number;
  /** The parentage is a guess: the birth or a parent's part in it has trust 3 or less. */
  doubtful: boolean;
}
/** `from` and `to` are node keys; (x, y) is under the parents, (toX, toY) next to the child. */
export interface TreeArrow { number: number; from: string; to: string; x: number; y: number; toX: number; toY: number }
export interface TreeLayout {
  nodes: TreeNode[];
  links: TreeLink[];
  arrows: TreeArrow[];
  width: number;
  height: number;
  direction: TreeDirection;
  hiddenByFilter: number;
  /** People drawn, without placeholders. */
  people: Set<number>;
}

/** Height of a row of branch labels at the edge of a card. */
export const LABEL_ROW = 18;
export const DEFAULT_NODE_SIZE: NodeSize = { w: 150, h: 72, gapX: 20, gapY: 56, coupleGap: 30 };
export const DEFAULT_TREE_OPTIONS: Omit<TreeOptions, 'root'> = {
  kind: 'direct', up: null, down: null, direction: 'down', spouses: true, adopted: 'show',
  hideChildlessSpouses: false, hideDivorced: false, hideUnofficial: false, collapsed: new Set(), size: DEFAULT_NODE_SIZE,
};

// ── scene ──────────────────────────────────────────────────────────────

interface N {
  key: string; person: number; dup: N | null; gen: number; unit: Unit;
  /** Families above, reached from this node. */
  ups: Fam[];
  /** Pairs whose child row holds this node. */
  under: Set<string>;
  upInfo: Branch | null; downInfo: Branch | null;
  side: 'father' | 'mother' | null;
  /** Breadth and depth of the box. */
  b: number; d: number;
  /** Centre along the breadth axis. */
  x: number;
}
type Branch = Omit<TreeBranch, 'hidden' | 'total' | 'side' | 'adds' | 'inside'> & {
  /** Keys of the families this branch opens; the other families of the person hang on somebody else. */
  pairs: string[];
};
interface Kid { node: N; adopted: boolean; pair: Pair }
interface Fam {
  /** The person the family was opened from, and the drawn partner. */
  owner: N; partner: N | null;
  pair: Pair; kids: Kid[]; unit: Unit;
}
/** People of one row joined by marriages; always drawn side by side. */
interface Unit {
  nodes: N[]; fams: Fam[]; gen: number;
  /** The node through which a parent family above leads here; null for the root and for units opened upwards. */
  entry: N | null;
  /** Centres of `nodes` counted from the first one. */
  pos: number[];
  x: number;
}
interface Scene { root: N; nodes: N[]; units: Unit[]; primary: Map<number, N>; via: Map<number, number> }

interface Sets { up: (p: number) => boolean; down: (p: number) => boolean; ancestors: Set<number>; trunk: Set<number>; descendants: Set<number>; direct: Set<number>; blood: Set<number> }

export const upBranch = (guid: string): string => `up:${guid}`;
export const downBranch = (guid: string): string => `down:${guid}`;

type Link = { pair: Pair; child: PairChild };

class Walker {
  private readonly m: Model;
  private readonly o: TreeOptions;
  private readonly sets: Sets;
  private readonly spouses: boolean;
  private readonly bloodSpouse: (p: number) => boolean;

  constructor(m: Model, o: TreeOptions) {
    this.m = m;
    this.o = o;
    this.spouses = o.spouses || o.kind === 'all';
    this.sets = this.buildSets();
    this.bloodSpouse = (p) => this.sets.ancestors.has(p);
  }

  /** Parent families to draw above a person: one for line trees, every known one for the wide kinds. */
  private upLinks(p: number, bloodOnly = false): Link[] {
    const all = this.m.parentPairsOf(p).filter((l) => !l.child.adopted || this.o.adopted === 'asBlood' || (this.o.adopted === 'show' && !bloodOnly));
    if (this.o.kind !== 'all' && this.o.kind !== 'blood') return all.slice(0, 1);
    return all.filter((l, i) => all.findIndex((x) => x.pair === l.pair) === i);
  }
  private kidsOf(pair: Pair, bloodOnly = false): PairChild[] {
    const seen = new Map<number, PairChild>();
    for (const c of pair.children) {
      if (c.adopted && (this.o.adopted === 'hide' || (bloodOnly && this.o.adopted !== 'asBlood'))) continue;
      // born to and adopted by the same couple: the birth wins
      const old = seen.get(c.person);
      if (!old) seen.set(c.person, c);
      else if (old.adopted && !c.adopted) seen.set(c.person, c);
    }
    return [...seen.values()];
  }

  private buildSets(): Sets {
    const { m, o } = this;
    const flood = (start: Iterable<number>, next: (p: number) => Iterable<number>): Set<number> => {
      const s = new Set(start);
      for (const p of s) for (const q of next(p)) s.add(q);
      return s;
    };
    const parents = (p: number): number[] => this.upLinks(p, true).flatMap((l) => [l.pair.husband, l.pair.wife]).filter((x): x is number => x !== null);
    const kids = (p: number): number[] => m.pairsOf(p).flatMap((x) => this.kidsOf(x, true).map((c) => c.person));
    const line = o.kind === 'maleLine' ? 1 : o.kind === 'femaleLine' ? 2 : 0;
    const inLine = (p: number): boolean => m.persons.get(p)?.sex === line;
    const ancestors = line
      ? flood([o.root], (p) => this.upLinks(p, true).map((l) => (line === 1 ? l.pair.husband : l.pair.wife)).filter((x): x is number => x !== null))
      : flood([o.root], parents);
    const descendants = line ? flood([o.root], (p) => (inLine(p) ? kids(p) : [])) : flood([o.root], kids);
    const blood = line ? new Set([...ancestors, ...descendants]) : flood(flood([o.root], parents), kids);
    const direct = new Set([...ancestors, ...descendants]);
    const none = (): boolean => false;
    const any = (): boolean => true;
    const isUp = (p: number): boolean => ancestors.has(p);
    // whose parents a folded tree shows: anybody's up to the grandparents, further up only the men's
    const depth = new Map([[o.root, 0]]);
    for (const [p, d] of depth) for (const q of parents(p)) if (!depth.has(q)) depth.set(q, d + 1);
    const trunk = new Set([...ancestors].filter((p) => (depth.get(p) ?? 0) <= 2 || m.persons.get(p)?.sex !== 2));
    const base = { ancestors, trunk, descendants, direct, blood };
    switch (o.kind) {
      case 'ancestors': return { ...base, up: isUp, down: none };
      case 'descendants': return { ...base, up: none, down: (p) => descendants.has(p) };
      case 'blood': return { ...base, up: isUp, down: (p) => blood.has(p) };
      case 'all': return { ...base, up: any, down: any };
      case 'maleLine': case 'femaleLine': return { ...base, up: isUp, down: (p) => descendants.has(p) && inLine(p) };
      case 'directSiblings': {
        // the parents open their children, and the siblings themselves stay leaves
        const own = new Set(parents(o.root));
        return { ...base, up: isUp, down: (p) => descendants.has(p) || own.has(p) };
      }
      case 'direct': return { ...base, up: isUp, down: (p) => descendants.has(p) };
    }
  }

  /** Is it a guess who the parents are? */
  doubtful(child: number): boolean {
    const birth = this.m.birthEvent(child);
    if (birth === null) return false;
    const low = (t: number | null | undefined): boolean => t !== null && t !== undefined && t <= 3;
    return low(this.m.metaOf(T.Event, birth)?.trust) || this.m.participants(birth).some((p) => p.personId !== child && low(p.meta.trust));
  }

  role(p: number): TreeRole { return p === this.o.root ? 'root' : this.sets.direct.has(p) ? 'direct' : this.sets.blood.has(p) ? 'blood' : 'spouse'; }

  /** Every branch that is closed now, drawn or not. */
  closed(): Set<string> {
    const { m, o, sets } = this;
    if (o.fold !== 'direct' || (o.kind !== 'all' && o.kind !== 'blood')) return new Set(o.collapsed);
    const out = new Set<string>();
    for (const [p, { guid }] of m.persons) {
      const [up, down] = [upBranch(guid), downBranch(guid)];
      if (sets.trunk.has(p) === o.collapsed.has(up)) out.add(up);
      if (sets.descendants.has(p) === o.collapsed.has(down)) out.add(down);
    }
    return out;
  }

  isSide(p: number, up: boolean): boolean { return !(up ? this.sets.trunk : this.sets.descendants).has(p); }

  /** People behind a closed branch at any depth, without those in `drawn`. */
  behind(person: number, up: boolean, gen: number, own: readonly string[], drawn: ReadonlySet<number>, allowed: ReadonlySet<number> | null): Set<number> {
    const { m, o, sets } = this;
    const seen = new Set<number>();
    const [min, max] = [o.up === null ? -Infinity : -o.up, o.down === null ? Infinity : o.down];
    const add = (p: number | null): p is number => {
      if (p === null || seen.has(p) || drawn.has(p) || !m.persons.has(p) || (allowed !== null && !allowed.has(p))) return false;
      seen.add(p);
      return true;
    };
    const start = { p: person, up, gen };
    const todo = [start];
    for (const at of todo) {
      const { p, up, gen } = at;
      if (up) {
        if (!sets.up(p) || gen - 1 < min) continue;
        for (const { pair } of this.upLinks(p)) for (const q of [pair.husband, pair.wife]) if (add(q)) todo.push({ p: q, up: true, gen: gen - 1 }, { p: q, up: false, gen: gen - 1 });
      } else if (sets.down(p)) {
        for (const pair of m.pairsOf(p)) {
          if (at === start && !own.includes(pair.key)) continue;
          if (this.spouses && !this.partnerHidden(pair)) add(pair.husband === p ? pair.wife : pair.husband);
          if (gen + 1 <= max) for (const c of this.kidsOf(pair)) if (add(c.person)) todo.push({ p: c.person, up: false, gen: gen + 1 });
        }
      }
    }
    return seen;
  }

  /** A number for every side branch: each brother or sister of the direct line, each family a spouse comes from. */
  hues(): Map<number, number> {
    const out = new Map<number, number>();
    const above = new Map<number, number>();
    let next = 0;
    const { nodes, via } = this.walk(new Set(), null);
    for (const n of nodes) {
      if (n.dup || n.unit.nodes.some((x) => this.sets.direct.has(x.person))) continue;
      const from = via.get(n.person)!;
      let hue = out.get(from) ?? (n.unit.entry ? undefined : above.get(from));
      if (hue === undefined) { hue = next++; if (!n.unit.entry) above.set(from, hue); }
      out.set(n.person, hue);
    }
    return out;
  }

  /** The partner disappears, the children stay with the other parent. */
  private partnerHidden(pair: Pair): boolean {
    const { o } = this;
    return (o.hideChildlessSpouses && pair.children.length === 0)
      || (o.hideDivorced && (pair.status === PairStatus.Divorce || pair.status === PairStatus.UnoffDivorce))
      || (o.hideUnofficial && (pair.status === PairStatus.UnoffMarriage || pair.status === PairStatus.UnoffDivorce));
  }

  walk(collapsed: ReadonlySet<string>, allowed: ReadonlySet<number> | null): Scene {
    const { m, o, sets } = this;
    const flat = o.direction === 'left' || o.direction === 'right';
    const [B, D] = flat ? [o.size.h, o.size.w] : [o.size.w, o.size.h];
    const nodes: N[] = [];
    const units: Unit[] = [];
    const primary = new Map<number, N>();
    const refs = new Map<number, number>();
    const via = new Map<number, number>();
    const opened = new Set<string>();
    /** The row with the parents somebody was born to. */
    const home = new Map<N, Unit>();
    const minGen = o.up === null ? -Infinity : -o.up;
    const maxGen = o.down === null ? Infinity : o.down;
    const ok = (p: number | null): p is number => p !== null && m.persons.has(p) && (allowed === null || p === o.root || allowed.has(p));
    const guid = (p: number): string => m.persons.get(p)!.guid;

    const newUnit = (gen: number): Unit => { const u: Unit = { nodes: [], fams: [], gen, entry: null, pos: [], x: 0 }; units.push(u); return u; };
    const newNode = (p: number, unit: Unit, from: number, side: N['side']): N => {
      const old = primary.get(p) ?? null;
      let key = `p${p}`;
      if (old) { const n = (refs.get(p) ?? 0) + 1; refs.set(p, n); key = `r${p}.${n}`; }
      const node: N = {
        key, person: p, dup: old, gen: unit.gen, unit, ups: [], under: new Set(), upInfo: null, downInfo: null, side,
        b: old ? Math.round(B * (flat ? 0.55 : 0.8)) : B, d: old ? Math.round(D * (flat ? 0.8 : 0.55)) : D, x: 0,
      };
      nodes.push(node);
      if (!old) { primary.set(p, node); if (p !== from) via.set(p, from); }
      return node;
    };
    const newKid = (c: PairChild, pair: Pair, owner: N, side: N['side']): Kid => {
      const unit = newUnit(owner.gen + 1);
      const node = newNode(c.person, unit, owner.person, side);
      unit.nodes.push(node);
      unit.entry = node;
      node.under.add(pair.key);
      if (!c.adopted && !node.dup) home.set(node, owner.unit);
      return { node, adopted: c.adopted, pair };
    };

    /** Adoptions by a step-parent: the line starts from the card next to the parent, not from a second one. */
    const late = new Map<string, N[]>();
    const hang = (owner: N, pair: Pair, kids: readonly N[]): void => {
      let fam = owner.unit.fams.find((f) => f.pair === pair);
      if (!fam) { fam = { owner, partner: null, pair, kids: [], unit: owner.unit }; owner.unit.fams.push(fam); }
      for (const node of kids) { node.under.add(pair.key); fam.kids.push({ node, adopted: true, pair }); }
    };
    /** True when the adoptive parents are a parent drawn above and a spouse of theirs, drawn too or about to be. */
    const byStepParent = (n: N, pair: Pair, people: readonly number[]): boolean => {
      const unit = home.get(n);
      if (!unit || !this.spouses || (o.kind !== 'all' && o.kind !== 'blood')) return false;
      const there = unit.nodes.find((x) => !x.dup && people.length === 1 && x.person === people[0]);
      if (there) {
        if (sets.down(there.person) && !opened.has(pair.key)) late.set(pair.key, [...(late.get(pair.key) ?? []), n]); else hang(there, pair, [n]);
        return true;
      }
      const soon = unit.nodes.some((x) => {
        const [step, ...more] = people.filter((p) => p !== x.person);
        return !x.dup && sets.down(x.person) && step !== undefined && more.length === 0 && !primary.has(step)
          && m.pairsOf(x.person).some((q) => (q.husband === step || q.wife === step) && !opened.has(q.key) && !this.partnerHidden(q));
      });
      if (soon) late.set(pair.key, [...(late.get(pair.key) ?? []), n]);
      return soon;
    };

    const openUp = (n: N, wait: boolean): void => {
      if (!sets.up(n.person) || n.gen - 1 < minGen) return;
      for (const { pair, child } of this.upLinks(n.person)) {
        if (n.under.has(pair.key)) continue;
        const shown = (p: number | null): p is number => ok(p) && (this.spouses || this.bloodSpouse(p) || child.adopted);
        const people = [pair.husband, pair.wife].filter(shown);
        if (people.length === 0) continue;
        if (wait && child.adopted && byStepParent(n, pair, people)) continue;
        // a family that shows all its children already holds this one there
        const full = people.some((p) => sets.down(p));
        if (full && opened.has(pair.key)) continue;
        const info: Branch = { branch: upBranch(guid(n.person)), collapsed: collapsed.has(upBranch(guid(n.person))), what: 'parents', near: people.length, kids: [], pairs: [pair.key] };
        n.upInfo = info;
        if (info.collapsed) continue;
        opened.add(pair.key);
        const unit = newUnit(n.gen - 1);
        for (const p of people) unit.nodes.push(newNode(p, unit, n.person, n.side ?? (n.person === o.root ? (p === pair.husband ? 'father' : 'mother') : null)));
        if (!child.adopted) home.set(n, unit);
        const owner = unit.nodes.find((x) => sets.down(x.person)) ?? unit.nodes[0]!;
        const fam: Fam = { owner, partner: unit.nodes.find((x) => x !== owner) ?? null, pair, kids: [], unit };
        unit.fams.push(fam);
        n.ups.push(fam);
        n.under.add(pair.key);
        const self: Kid = { node: n, adopted: child.adopted, pair };
        const all = full ? this.kidsOf(pair).filter((c) => c.person === n.person || ok(c.person)) : [];
        if (all.length > 1) owner.downInfo = { branch: downBranch(guid(owner.person)), collapsed: collapsed.has(downBranch(guid(owner.person))), what: 'moreChildren', near: all.length - 1, kids: all.map((c) => c.person).filter((p) => p !== n.person), pairs: [pair.key] };
        if (all.length > 1 && !owner.downInfo!.collapsed) for (const c of all) fam.kids.push(c.person === n.person ? self : newKid(c, pair, owner, n.side));
        if (!fam.kids.includes(self)) fam.kids.push(self);
      }
    };

    const openDown = (n: N): void => {
      if (!sets.down(n.person)) return;
      const key = downBranch(guid(n.person));
      const unit = n.unit;
      const plans = m.pairsOf(n.person).filter((p) => !opened.has(p.key)).map((pair) => {
        const other = pair.husband === n.person ? pair.wife : pair.husband;
        const partner = this.spouses && ok(other) && !this.partnerHidden(pair) ? other : null;
        const all = n.gen + 1 > maxGen ? [] : this.kidsOf(pair).filter((c) => ok(c.person));
        const below = all.filter((c) => c.adopted).map((c) => primary.get(c.person)).filter((x): x is N => x !== undefined && home.get(x) === unit);
        const kids = all.filter((c) => !below.some((x) => x.person === c.person));
        return { pair, partner, kids, below };
      }).filter((p) => p.partner !== null || p.kids.length > 0 || p.below.length > 0);
      const partners = plans.filter((p) => p.partner !== null).length;
      let single: Fam | null = null;
      for (const { pair, partner, kids, below } of plans) {
        opened.add(pair.key);
        let fam: Fam;
        if (partner === null) {
          // children of partners that are not drawn share one line from the only parent
          if (!single) { single = { owner: n, partner: null, pair, kids: [], unit }; unit.fams.push(single); }
          fam = single;
        } else {
          const p = newNode(partner, unit, n.person, n.side);
          fam = { owner: n, partner: p, pair, kids: [], unit };
          unit.fams.push(fam);
          // whose own families are not followed still keeps the line to those adopted alone
          if (!p.dup && !sets.down(partner)) for (const q of m.pairsOf(partner)) {
            const alone = q.key === pair.key ? undefined : late.get(q.key);
            if (alone) hang(p, q, alone.filter((x) => home.get(x) === unit));
          }
          // one spouse: man on the left; several: the first on the left, the others on the right in marriage order
          const alone = unit.nodes.length === 1;
          const left = alone ? partners > 1 || m.persons.get(n.person)?.sex === 2 : unit.nodes[0] === n;
          if (left) unit.nodes.unshift(p); else unit.nodes.push(p);
        }
        if (kids.length > 0) {
          // a child may be born in one family and adopted in another
          const all = [...new Set([...(n.downInfo?.kids ?? []), ...kids.map((c) => c.person)])];
          n.downInfo = { branch: key, collapsed: collapsed.has(key), what: 'children', near: all.length, kids: all, pairs: [...(n.downInfo?.pairs ?? []), pair.key] };
        }
        if (!collapsed.has(key)) for (const c of kids) fam.kids.push(newKid(c, pair, n, n.side));
        for (const node of below) { node.under.add(pair.key); fam.kids.push({ node, adopted: true, pair }); }
      }
    };

    const ru = newUnit(0);
    const root = newNode(o.root, ru, o.root, null);
    ru.nodes.push(root);
    let i = 0;
    const open = (): void => {
      for (; i < nodes.length; i++) {
        const n = nodes[i]!;
        if (n.dup) continue;
        openUp(n, true);
        openDown(n);
      }
    };
    open();
    // whoever did not turn up next to the parent after all is drawn apart
    for (const n of new Set([...late.values()].flat())) { openUp(n, false); open(); }
    return { root, nodes, units, primary, via };
  }
}

// ── geometry shared by both engines ────────────────────────────────────

function placeChain(u: Unit, coupleGap: number, minGap?: (i: number) => number): void {
  u.pos = [0];
  for (let i = 1; i < u.nodes.length; i++) u.pos.push(u.pos[i - 1]! + Math.max((u.nodes[i - 1]!.b + u.nodes[i]!.b) / 2 + coupleGap, minGap?.(i) ?? 0));
}
const leftOf = (u: Unit): number => -u.nodes[0]!.b / 2;
const rightOf = (u: Unit): number => u.pos.at(-1)! + u.nodes.at(-1)!.b / 2;
const adjacent = (f: Fam): boolean => f.partner !== null && Math.abs(f.unit.nodes.indexOf(f.owner) - f.unit.nodes.indexOf(f.partner)) === 1;

/** Where the children's line leaves the family, in unit coordinates. */
function anchorOf(f: Fam): number {
  const u = f.unit;
  const i = u.nodes.indexOf(f.owner);
  if (!f.partner) return u.pos[i]!;
  const j = u.nodes.indexOf(f.partner);
  const mid = (k: number): number => (u.pos[k]! + u.nodes[k]!.b / 2 + u.pos[k + 1]! - u.nodes[k + 1]!.b / 2) / 2;
  // a partner further along the row hangs its children from the gap right before itself
  return j > i ? mid(j - 1) : mid(j);
}
const familiesInOrder = (u: Unit): Fam[] => u.fams.filter((f) => f.kids.length > 0).map((f) => ({ f, a: anchorOf(f) })).sort((x, y) => x.a - y.a).map((x) => x.f);

// ── engine 1: contours, for trees made of lines ────────────────────────

/** Left and right edge per level, counted from the block's own row. */
interface Contour { lo: number[]; hi: number[] }
const COUSIN_GAP = 1.6;

function contourLayout(scene: Scene, kind: TreeKind, size: NodeSize): boolean {
  const { gapX, coupleGap } = size;
  const kidOffset = new Map<N, number>();
  const done = new Set<Unit>();

  const merge = (acc: Contour, c: Contour, dx: number, level: number): void => {
    for (let l = 0; l < c.lo.length; l++) {
      acc.lo[l + level] = Math.min(acc.lo[l + level] ?? Infinity, c.lo[l]! + dx);
      acc.hi[l + level] = Math.max(acc.hi[l + level] ?? -Infinity, c.hi[l]! + dx);
    }
  };

  /**
   * Packs blocks once to the left and once to the right and takes the average: both obey the
   * distances, so the average does too, and small blocks between big ones end up evenly spread.
   */
  const pack = (cs: Contour[], fam: number[]): number[] => {
    const gap = (l: number, a: number, b: number): number => (l === 0 && fam[a] === fam[b] ? gapX : gapX * COUSIN_GAP);
    const L: number[] = [];
    let acc: Contour = { lo: [], hi: [] };
    cs.forEach((c, i) => {
      let x = i === 0 ? 0 : -Infinity;
      if (i > 0) for (let l = 0; l < Math.min(c.lo.length, acc.hi.length); l++) x = Math.max(x, acc.hi[l]! + gap(l, i - 1, i) - c.lo[l]!);
      L.push(x);
      merge(acc, c, x, 0);
    });
    const R: number[] = Array.from({ length: cs.length }, () => 0);
    acc = { lo: [], hi: [] };
    for (let i = cs.length - 1; i >= 0; i--) {
      const c = cs[i]!;
      let x = i === cs.length - 1 ? L[i]! : Infinity;
      if (i < cs.length - 1) for (let l = 0; l < Math.min(c.lo.length, acc.lo.length); l++) x = Math.min(x, acc.lo[l]! - gap(l, i, i + 1) - c.hi[l]!);
      R[i] = x;
      merge(acc, c, x, 0);
    }
    return L.map((x, i) => (x + R[i]!) / 2);
  };

  const down = (u: Unit, entry: N, minGap?: (i: number) => number): Contour => {
    done.add(u);
    placeChain(u, coupleGap, minGap);
    const e = u.pos[u.nodes.indexOf(entry)]!;
    const fams = familiesInOrder(u);
    const kids = fams.flatMap((f, i) => f.kids.map((k) => ({ k, i })));
    const cs = kids.map(({ k }) => down(k.node.unit, k.node));
    const q = pack(cs, kids.map((x) => x.i));
    let shift = 0;
    fams.forEach((f, i) => {
      const own = q.filter((_, j) => kids[j]!.i === i);
      shift += ((own[0]! + own.at(-1)!) / 2 - (anchorOf(f) - e)) / fams.length;
    });
    const c: Contour = { lo: [leftOf(u) - e], hi: [rightOf(u) - e] };
    kids.forEach(({ k }, j) => { kidOffset.set(k.node, q[j]! - shift); merge(c, cs[j]!, q[j]! - shift, 1); });
    return c;
  };

  const spread = new Map<N, number>();
  /** Ancestors of one person; level 0 is the parents' row, 0 is the person's centre. */
  const up = (n: N): Contour | null => {
    const f = n.ups[0];
    if (!f) return null;
    const [a, b] = f.unit.nodes as [N, N | undefined];
    done.add(f.unit);
    const own = (x: N): Contour => { const c: Contour = { lo: [-x.b / 2], hi: [x.b / 2] }; const t = up(x); if (t) merge(c, t, 0, 1); return c; };
    const ca = own(a);
    if (!b) { placeChain(f.unit, coupleGap); return ca; }
    const cb = own(b);
    let dist = (a.b + b.b) / 2 + coupleGap;
    for (let l = 1; l < Math.min(ca.hi.length, cb.lo.length); l++) dist = Math.max(dist, ca.hi[l]! - cb.lo[l]! + gapX * COUSIN_GAP);
    spread.set(n, dist);
    const c: Contour = { lo: [], hi: [] };
    merge(c, ca, -dist / 2, 0);
    merge(c, cb, dist / 2, 0);
    return c;
  };

  const top = kind === 'directSiblings' && scene.root.ups[0] ? scene.root.ups[0].unit : scene.root.unit;
  const ups = top.nodes.map((n) => (n === scene.root && top !== scene.root.unit ? null : up(n)));
  down(top, top.nodes[0]!, (i) => {
    // couples whose parents are drawn too move apart until the two halves fit
    let need = 0;
    let dist = 0;
    for (let j = i - 1; j >= 0; j--) {
      const [p, q] = [ups[j], ups[i]];
      if (p && q) for (let l = 0; l < Math.min(p.hi.length, q.lo.length); l++) need = Math.max(need, p.hi[l]! - q.lo[l]! + gapX * COUSIN_GAP - dist);
      if (j > 0) dist += top.pos[j]! - top.pos[j - 1]!;
    }
    return need;
  });

  const putDown = (u: Unit, x: number): void => {
    u.x = x;
    u.nodes.forEach((n, i) => { n.x = x + u.pos[i]!; });
    for (const f of u.fams) for (const k of f.kids) if (done.has(k.node.unit)) putDown(k.node.unit, entryX(u, x) + kidOffset.get(k.node)! - k.node.unit.pos[k.node.unit.nodes.indexOf(k.node)]!);
  };
  // offsets of children were counted from the entry node of their parents' unit
  const entryX = (u: Unit, x: number): number => x + u.pos[u === top ? 0 : u.nodes.indexOf(u.entry ?? scene.root)]!;
  const putUp = (n: N): void => {
    const f = n.ups[0];
    if (!f) return;
    const d = spread.get(n);
    f.unit.pos = d === undefined ? [0] : [0, d];
    f.unit.x = n.x - (d ?? 0) / 2;
    f.unit.nodes.forEach((x, i) => { x.x = f.unit.x + f.unit.pos[i]!; putUp(x); });
  };
  putDown(top, 0);
  for (const n of top.nodes) putUp(n);
  // looped data can hang a family where this engine does not look; the layered one takes any scene
  return scene.units.every((u) => done.has(u)) && scene.units.every((u) => u === top || u.entry !== null || u === scene.root.unit || u.nodes.length <= 2);
}

// ── engine 2: layers, for blood relatives and everybody ────────────────

type Place = 'left' | 'right' | 'around';

/**
 * One left-to-right sequence of all units; rows keep its order. A person married to somebody
 * whose family is drawn too moves to the edge of the siblings, next to the spouse.
 */
function sequence(scene: Scene, nested: boolean): Unit[] {
  const out: Unit[] = [];
  const emit = (u: Unit, hole: N | null, place: Place, core: (() => void) | null): void => {
    const ups = u.nodes.flatMap((n, i) => n.ups.map((f) => ({ n, i, f })));
    const entry = u.entry ? u.nodes.indexOf(u.entry) : -1;
    const lefts: typeof ups = [];
    const rights: typeof ups = [];
    let around: (typeof ups)[number] | null = null;
    if (entry >= 0) for (const x of ups) (x.i < entry ? lefts : rights).push(x);
    else if (nested && place === 'left' && ups.length > 1) lefts.push(...ups.toReversed());
    else if (nested && place === 'right' && ups.length > 1) rights.push(...ups.toReversed());
    else if (ups.length === 1) around = ups[0]!;
    else ups.forEach((x, k) => (k < ups.length / 2 ? lefts : rights).push(x));

    const own = (): void => {
      let kids = [...new Set(familiesInOrder(u).flatMap((f) => f.kids.map((k) => k.node)))];
      if (hole && place !== 'around') { kids = kids.filter((k) => k !== hole); if (place === 'left') kids.push(hole); else kids.unshift(hole); }
      const half = Math.floor(kids.length / 2);
      kids.forEach((k, i) => {
        if (i === half) out.push(u);
        if (k === hole) core?.();
        else {
          // in-laws go to the outer side, so that their line does not cross the siblings
          const ku = k.unit;
          if (ku.nodes.length === 2 && ku.nodes.some((x) => x !== k && x.ups.length > 0) && (ku.nodes[0] === k) === (i < half)) ku.nodes.reverse();
          emit(ku, null, 'around', null);
        }
      });
      if (kids.length === 0) out.push(u);
    };
    for (const x of lefts) emit(x.f.unit, x.n, 'left', null);
    if (around) emit(around.f.unit, around.n, 'around', own); else own();
    for (const x of rights) emit(x.f.unit, x.n, 'right', null);
  };
  emit(scene.root.unit, null, 'around', null);
  return out;
}

/** A family for the solver: its line starts midway between a + at and b + bt (positions of variables plus offsets). */
interface Tie { a: number; at: number; b: number; bt: number; kids: { u: number; at: number }[] }
/**
 * Part of a unit that moves as a whole; `from` and `to` are node indexes. A couple whose both
 * parental families are drawn is split, so that each spouse can stand under his own parents.
 */
interface Seg { unit: Unit; from: number; to: number }

function layeredLayout(scene: Scene, size: NodeSize, nested: boolean): number {
  const seq = sequence(scene, nested);
  for (const u of seq) placeChain(u, size.coupleGap);
  const parentOf = new Map<N, Fam>();
  // a child adopted by a step-parent hangs from two families of one row; the first one places it
  for (const u of seq) for (const f of u.fams) for (const k of f.kids) if (!parentOf.has(k.node)) parentOf.set(k.node, f);
  const rows = new Map<number, Seg[]>();
  for (const unit of seq) {
    let r = rows.get(unit.gen);
    if (!r) { r = []; rows.set(unit.gen, r); }
    let from = 0;
    let hung = false;
    unit.nodes.forEach((v, i) => {
      if (!parentOf.has(v)) return;
      if (hung) { r.push({ unit, from, to: i - 1 }); from = i; }
      hung = true;
    });
    r.push({ unit, from, to: unit.nodes.length - 1 });
  }
  const gens = [...rows.keys()].sort((a, b) => a - b);
  // variables numbered row by row, so that a row is a range of the arrays below
  const segs = gens.flatMap((g) => rows.get(g)!);
  const where = new Map<N, { u: number; at: number }>();
  segs.forEach((g, u) => { for (let i = g.from; i <= g.to; i++) where.set(g.unit.nodes[i]!, { u, at: g.unit.pos[i]! - g.unit.pos[g.from]! }); });
  const n = segs.length;
  const from: number[] = [];
  let at = 0;
  for (const g of gens) { from.push(at); at += rows.get(g)!.length; }
  from.push(n);

  const ties: Tie[] = [];
  for (const g of segs) if (g.from === 0) for (const f of familiesInOrder(g.unit)) {
    const u = g.unit;
    const kids = f.kids.filter((k) => parentOf.get(k.node) === f).map((k) => where.get(k.node)!).sort((a, b) => a.u - b.u);
    if (kids.length === 0) continue;
    const i = u.nodes.indexOf(f.owner);
    const j = f.partner ? u.nodes.indexOf(f.partner) : i;
    // the same gap as in anchorOf
    const [l, r] = j === i ? [i, i] : j > i ? [j - 1, j] : [j, j + 1];
    const [p, q] = [u.nodes[l]!, u.nodes[r]!];
    const [wp, wq] = [where.get(p)!, where.get(q)!];
    const side = j === i ? 0 : 1;
    ties.push({ a: wp.u, at: wp.at + (side * p.b) / 2, b: wq.u, bt: wq.at - (side * q.b) / 2, kids });
  }

  const famOf = segs.map((g) => { for (let i = g.from; i <= g.to; i++) { const f = parentOf.get(g.unit.nodes[i]!); if (f) return f; } return null; });
  /** Least distance from the first variable of the row; the order holds when x - base never decreases. */
  const base = new Float64Array(n);
  /** Couples that may be pulled apart: the right part and its natural distance from the left one. */
  const springs: { u: number; d: number }[] = [];
  for (let r = 0; r < gens.length; r++) for (let i = from[r]! + 1; i < from[r + 1]!; i++) {
    const [a, b] = [segs[i - 1]!, segs[i]!];
    const right = a.unit.pos[a.to]! - a.unit.pos[a.from]! + a.unit.nodes[a.to]!.b / 2;
    const couple = a.unit === b.unit;
    const same = famOf[i] !== null && famOf[i - 1] === famOf[i];
    const d = right + b.unit.nodes[b.from]!.b / 2 + (couple ? size.coupleGap : size.gapX * (same ? 1 : COUSIN_GAP));
    base[i] = base[i - 1]! + d;
    if (couple) springs.push({ u: i, d });
  }

  // pool-adjacent-violators: the closest positions to `want` that keep order and distances
  const sum = new Float64Array(n);
  const wsum = new Float64Array(n);
  const len = new Int32Array(n);
  const project = (r: number, want: Float64Array, weight: Float64Array, to: Float64Array): void => {
    let k = -1;
    for (let i = from[r]!; i < from[r + 1]!; i++) {
      k++;
      sum[k] = (want[i]! - base[i]!) * weight[i]!; wsum[k] = weight[i]!; len[k] = 1;
      while (k > 0 && sum[k - 1]! / wsum[k - 1]! >= sum[k]! / wsum[k]!) { sum[k - 1] = sum[k - 1]! + sum[k]!; wsum[k - 1] = wsum[k - 1]! + wsum[k]!; len[k - 1] = len[k - 1]! + len[k]!; k--; }
    }
    let i = from[r]!;
    for (let b = 0; b <= k; b++) { const v = sum[b]! / wsum[b]!; for (let j = 0; j < len[b]!; j++, i++) to[i] = v + base[i]!; }
  };

  // Accelerated projected gradient on: parents over the middle of their children (strong), children near parents (weak).
  const CENTRE = 1;
  const pull = (t: Tie): number => 0.08 / Math.sqrt(t.kids.length);
  const diag = new Float64Array(n).fill(1e-6);
  const add = (a: Float64Array, i: number, v: number): void => { a[i] = a[i]! + v; };
  const SPRING = 0.005;
  const anchor = (v: Float64Array, t: Tie): number => (v[t.a]! + t.at + v[t.b]! + t.bt) / 2;
  for (const s of springs) { add(diag, s.u, 2 * SPRING); add(diag, s.u - 1, 2 * SPRING); }
  for (const t of ties) {
    for (const p of [t.a, t.b]) add(diag, p, CENTRE + pull(t) * t.kids.length);
    add(diag, t.kids[0]!.u, CENTRE); add(diag, t.kids.at(-1)!.u, CENTRE);
    for (const k of t.kids) add(diag, k.u, 2 * pull(t));
  }
  let x = new Float64Array(n);
  const start = new Float64Array(n);
  const ones = new Float64Array(n).fill(1);
  // start: the widest row packed tight, the others next to their relatives in it
  {
    let widest = 0;
    for (let r = 0; r < gens.length; r++) if (base[from[r + 1]! - 1]! > base[from[widest + 1]! - 1]!) widest = r;
    const known = new Uint8Array(n);
    const settle = (r: number): void => { project(r, start, ones, x); known.fill(1, from[r]!, from[r + 1]!); };
    for (let i = from[widest]!; i < from[widest + 1]!; i++) start[i] = base[i]!;
    settle(widest);
    const guess = (r: number): void => {
      const s = new Float64Array(n);
      const c = new Float64Array(n);
      for (const t of ties) for (const k of t.kids) {
        if (known[k.u] && !known[t.a]) { add(s, t.a, x[k.u]! + k.at - t.at); add(c, t.a, 1); add(s, t.b, x[k.u]! + k.at - t.bt); add(c, t.b, 1); }
        if (known[t.a] && !known[k.u]) { add(s, k.u, anchor(x, t) - k.at); add(c, k.u, 1); }
      }
      let last = 0;
      for (let i = from[r]!; i < from[r + 1]!; i++) { last = c[i] ? s[i]! / c[i]! : last; start[i] = last; }
      settle(r);
    };
    for (let r = widest - 1; r >= 0; r--) guess(r);
    for (let r = widest + 1; r < gens.length; r++) guess(r);
  }
  let y = x.slice();
  let prev = x.slice();
  let theta = 1;
  const want = new Float64Array(n);
  const grad = new Float64Array(n);
  for (let step = 0; step < 600; step++) {
    grad.fill(0);
    for (const t of ties) {
      const a = anchor(y, t);
      const f = t.kids[0]!;
      const l = t.kids.at(-1)!;
      const e = CENTRE * (a - (y[f.u]! + f.at + y[l.u]! + l.at) / 2);
      add(grad, t.a, e / 2); add(grad, t.b, e / 2); add(grad, f.u, -e / 2); add(grad, l.u, -e / 2);
      const w = pull(t);
      for (const k of t.kids) { const v = w * (a - y[k.u]! - k.at); add(grad, t.a, v / 2); add(grad, t.b, v / 2); add(grad, k.u, -v); }
    }
    for (const s of springs) { const v = SPRING * (y[s.u]! - y[s.u - 1]! - s.d); add(grad, s.u, v); add(grad, s.u - 1, -v); }
    for (let i = 0; i < n; i++) want[i] = y[i]! - grad[i]! / diag[i]!;
    const next = new Float64Array(n);
    for (let r = 0; r < gens.length; r++) project(r, want, diag, next);
    let move = 0;
    let against = 0;
    for (let i = 0; i < n; i++) { const d = next[i]! - x[i]!; move = Math.max(move, Math.abs(d)); against += (y[i]! - next[i]!) * d; }
    // the momentum started to work against the descent: drop it
    if (against > 0) theta = 1;
    const t2 = (1 + Math.sqrt(1 + 4 * theta * theta)) / 2;
    prev = x;
    x = next;
    y = new Float64Array(n);
    for (let i = 0; i < n; i++) y[i] = x[i]! + ((theta - 1) / t2) * (x[i]! - prev[i]!);
    theta = t2;
    if (move < 0.05) break;
  }
  // last pass from the youngest up: exact centring wherever the neighbours leave room
  const weight = new Float64Array(n);
  for (let r = gens.length - 1; r >= 0; r--) {
    for (let i = from[r]!; i < from[r + 1]!; i++) { want[i] = 0; weight[i] = 0; }
    for (const t of ties) if (t.a >= from[r]! && t.a < from[r + 1]!) {
      const [f, l] = [t.kids[0]!, t.kids.at(-1)!];
      const by = (x[f.u]! + f.at + x[l.u]! + l.at) / 2 - anchor(x, t);
      for (const p of t.a === t.b ? [t.a] : [t.a, t.b]) { add(want, p, x[p]! + by); add(weight, p, 1); }
    }
    for (let i = from[r]!; i < from[r + 1]!; i++) if (weight[i]) { want[i] = want[i]! / weight[i]!; weight[i] = 1; } else { want[i] = x[i]!; weight[i] = 0.05; }
    project(r, want, weight, x);
  }
  for (const [v, w] of where) v.x = x[w.u]! + w.at;
  for (const u of seq) { u.x = u.nodes[0]!.x; u.pos = u.nodes.map((v) => v.x - u.x); }
  let cost = 0;
  for (const t of ties) for (const k of t.kids) cost += Math.abs(anchor(x, t) - x[k.u]! - k.at);
  for (const s of springs) cost += x[s.u]! - x[s.u - 1]! - s.d;
  return cost;
}

// ── routing ────────────────────────────────────────────────────────────

interface Bar { fam: Fam; stem: number; kids: Kid[]; x0: number; x1: number; lane: number; lanes: number }
const LANE = 8;
/** A line that would step aside by a few pixels goes straight down instead and meets the box a bit off its middle. */
const dropX = (k: Kid, stem: number): number => (Math.abs(k.node.x - stem) < k.node.b * 0.17 ? stem : k.node.x);

/** Orders overlapping bars to cross as little as possible and gives each a lane. */
function assignLanes(bars: Bar[], pad: number): number {
  bars.sort((a, b) => a.x0 - b.x0 || a.x1 - b.x1);
  let most = 0;
  const inside = (v: number, b: Bar): number => (v > b.x0 - 1 && v < b.x1 + 1 ? 1 : 0);
  /** Price of `a` running above `b`; lines lying on each other cost far more than crossings. */
  const price = (a: Bar, b: Bar): number => {
    let c = inside(b.stem, a);
    for (const k of a.kids) { const x = dropX(k, a.stem); c += inside(x, b); if (Math.abs(x - b.stem) < 3) c += 50; }
    return c;
  };
  for (let i = 0; i < bars.length;) {
    let j = i + 1;
    let end = bars[i]!.x1;
    while (j < bars.length && bars[j]!.x0 < end + pad) end = Math.max(end, bars[j++]!.x1);
    const order: Bar[] = [];
    for (const b of bars.slice(i, j)) {
      let cost = 0;
      let best = order.length;
      let low = 0;
      // walk the place of b from the bottom up; only bars that really overlap matter
      for (let p = order.length - 1; p >= 0; p--) {
        const o = order[p]!;
        if (o.x1 + pad > b.x0) { cost += price(b, o) - price(o, b); if (cost < low) { low = cost; best = p; } }
      }
      order.splice(best, 0, b);
    }
    let lanes = 1;
    order.forEach((b, k) => {
      b.lane = 0;
      for (let p = 0; p < k; p++) { const o = order[p]!; if (o.x1 + pad > b.x0 && b.x1 + pad > o.x0) b.lane = Math.max(b.lane, o.lane + 1); }
      lanes = Math.max(lanes, b.lane + 1);
    });
    for (const b of order) b.lanes = lanes;
    most = Math.max(most, lanes);
    i = j;
  }
  return most;
}

function draw(scene: Scene, walker: Walker, o: TreeOptions, placeholders: ReadonlySet<number>, hues: ReadonlyMap<number, number> = new Map()): Omit<TreeLayout, 'hiddenByFilter'> {
  const { size } = o;
  const flat = o.direction === 'left' || o.direction === 'right';
  const depth = flat ? size.w : size.h;
  const gens = [...new Set(scene.units.map((u) => u.gen))].sort((a, b) => a - b);
  const byGen = new Map<number, Unit[]>(gens.map((g) => [g, []]));
  for (const u of scene.units) byGen.get(u.gen)!.push(u);

  const links: { key: string; kind: TreeLink['kind']; points: [number, number][]; pair: Pair; units: Unit[]; child: number | null }[] = [];
  const arrows: TreeArrow[] = [];
  const mid = new Map<number, number>();
  let top = 0;
  for (const g of gens) {
    const units = byGen.get(g)!;
    const centre = top + depth / 2;
    const bottom = top + depth;
    mid.set(g, centre);
    // partners who are not neighbours are joined by a line right under the row
    const hang = new Map<Fam, number>();
    let reserve = 0;
    for (const u of units) {
      let j = 0;
      for (const f of u.fams) if (f.partner && !adjacent(f)) hang.set(f, bottom + LANE * ++j);
      if (j > 0) reserve = Math.max(reserve, LANE * (j + 0.5));
    }
    const bars: Bar[] = [];
    const cut: { fam: Fam; kid: Kid; stem: number }[] = [];
    for (const u of units) for (const fam of u.fams) {
      if (fam.kids.length === 0) continue;
      const stem = u.x + anchorOf(fam);
      const kids: Kid[] = [];
      for (const k of fam.kids) if (o.maxLine && Math.abs(k.node.x - stem) + size.gapY > o.maxLine) cut.push({ fam, kid: k, stem }); else kids.push(k);
      if (kids.length === 0) continue;
      const xs = kids.map((k) => dropX(k, stem));
      bars.push({ fam, stem, kids, x0: Math.min(stem, ...xs), x1: Math.max(stem, ...xs), lane: 0, lanes: 1 });
    }
    const lanes = assignLanes(bars, size.gapX / 2);
    const gap = Math.max(size.gapY, reserve + (lanes + 1) * LANE);
    const nextTop = bottom + gap;
    const startOf = (f: Fam): number => (!f.partner ? centre + f.owner.d / 2 : (hang.get(f) ?? centre));

    for (const u of units) for (const f of u.fams) {
      if (!f.partner) continue;
      const [a, b] = u.nodes.indexOf(f.owner) < u.nodes.indexOf(f.partner) ? [f.owner, f.partner] : [f.partner, f.owner];
      const y = hang.get(f);
      let points: [number, number][];
      if (y === undefined) points = [[a.x + a.b / 2, centre], [b.x - b.b / 2, centre]];
      else {
        const dir = f.partner.x > f.owner.x ? 1 : -1;
        const ox = f.owner.x + dir * Math.min(f.owner.b / 3, 6 + ((y - bottom) / LANE) * 6);
        points = [[ox, centre + f.owner.d / 2], [ox, y], [f.partner.x, y], [f.partner.x, centre + f.partner.d / 2]];
      }
      links.push({ key: `c:${f.owner.key}:${f.partner.key}`, kind: 'couple', points, pair: f.pair, units: [u], child: null });
    }
    for (const b of bars) {
      const u0 = b.fam.unit;
      const y = bottom + reserve + ((gap - reserve) * (b.lane + 1)) / (b.lanes + 1);
      for (const k of b.kids) {
        const end = nextTop + (depth - k.node.d) / 2;
        const s = startOf(b.fam);
        const x = dropX(k, b.stem);
        const points: [number, number][] = x === b.stem ? [[x, s], [x, end]] : [[b.stem, s], [b.stem, y], [x, y], [x, end]];
        links.push({ key: `k:${b.fam.owner.key}:${k.node.key}`, kind: k.adopted ? 'adopted' : 'child', points, pair: k.pair, units: [u0, k.node.unit], child: k.adopted ? null : k.node.person });
      }
    }
    const used = new Map<Fam, number>();
    for (const c of cut) {
      const n = used.get(c.fam) ?? 0;
      used.set(c.fam, n + 1);
      // markers step aside from the family's own line and from each other
      const dir = c.kid.node.x > c.stem ? 1 : -1;
      arrows.push({
        number: arrows.length + 1, from: c.fam.owner.key, to: c.kid.node.key,
        x: c.stem + dir * 18 * (n + 1), y: bottom + Math.max(reserve, 0) + 12, toX: c.kid.node.x, toY: nextTop + (depth - c.kid.node.d) / 2 - 12,
      });
    }
    top = nextTop;
  }

  // canonical (breadth, depth) → screen
  const lastMid = mid.get(gens.at(-1)!)!;
  const total = lastMid + depth / 2;
  const turn = (b: number, d: number): [number, number] => {
    const dd = o.direction === 'up' || o.direction === 'left' ? total - d : d;
    return flat ? [dd, b] : [b, dd];
  };
  const people = new Set<number>();
  const info = ({ branch, collapsed, what, near, kids }: Branch, p: number, up: boolean): TreeBranch => ({ branch, collapsed, what, near, kids, hidden: 0, total: 0, adds: new Set(), inside: new Set(), side: walker.isSide(p, up) });
  const asideUnit = new Map(scene.units.map((u) => [u, !u.nodes.some((n) => ['root', 'direct'].includes(walker.role(n.person)))]));
  const hueOf = (u: Unit): { hue?: number } => (asideUnit.get(u) ? { hue: hues.get((u.entry ?? u.nodes[0]!).person) ?? 0 } : {});
  const nodes = scene.nodes.map((n): TreeNode => {
    const [cx, cy] = turn(n.x, mid.get(n.gen)!);
    const [w, h] = flat ? [n.d, n.b] : [n.b, n.d];
    const placeholder = placeholders.has(n.person);
    if (!placeholder) people.add(n.person);
    return {
      key: n.key, person: placeholder ? null : n.person, x: cx - w / 2, y: cy - h / 2, w, h, generation: n.gen,
      role: walker.role(n.person), placeholder, duplicateOf: n.dup?.key ?? null, aside: asideUnit.get(n.unit)!, ...hueOf(n.unit),
      ...(n.upInfo ? { up: info(n.upInfo, n.person, true) } : {}), ...(n.downInfo ? { down: info(n.downInfo, n.person, false) } : {}), ...(n.side ? { side: n.side } : {}),
    };
  });
  const outLinks = links.map((l): TreeLink => ({
    key: l.key, kind: l.kind, points: l.points.map(([b, d]) => turn(b, d)), pair: l.pair.key, marriageEvent: l.pair.marriage, ended: l.pair.status >= PairStatus.Divorce,
    aside: l.units.some((u) => asideUnit.get(u)), ...hueOf(l.units.findLast((u) => asideUnit.get(u)) ?? l.units[0]!), doubtful: l.child !== null && walker.doubtful(l.child),
  }));
  for (const a of arrows) { [a.x, a.y] = turn(a.x, a.y); [a.toX, a.toY] = turn(a.toX, a.toY); }

  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  const see = (x: number, y: number): void => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const n of nodes) { see(n.x, n.y); see(n.x + n.w, n.y + n.h); }
  for (const l of outLinks) for (const [x, y] of l.points) see(x, y);
  for (const a of arrows) { see(a.x - 8, a.y - 8); see(a.x + 8, a.y + 8); see(a.toX - 8, a.toY - 8); see(a.toX + 8, a.toY + 8); }
  const round = (v: number): number => Math.round(v * 100) / 100;
  const fx = (v: number): number => round(v - x0);
  const fy = (v: number): number => round(v - y0);
  for (const n of nodes) { n.x = fx(n.x); n.y = fy(n.y); }
  for (const l of outLinks) l.points = l.points.map(([x, y]) => [fx(x), fy(y)]);
  for (const a of arrows) { a.x = fx(a.x); a.y = fy(a.y); a.toX = fx(a.toX); a.toY = fy(a.toY); }
  return { nodes, links: outLinks, arrows, width: round(x1 - x0), height: round(y1 - y0), direction: o.direction, people };
}

// ── entry points ───────────────────────────────────────────────────────

function place(walker: Walker, collapsed: ReadonlySet<string>, allowed: ReadonlySet<number> | null, o: TreeOptions): Scene {
  let scene = walker.walk(collapsed, allowed);
  if (o.kind !== 'blood' && o.kind !== 'all' && contourLayout(scene, o.kind, o.size)) return scene;
  // two ways to order the ancestors' brothers and sisters: neither is always better, the shorter lines win
  const plain = layeredLayout(scene, o.size, false);
  const second = walker.walk(collapsed, allowed);
  if (layeredLayout(second, o.size, true) < plain * 0.98) scene = second;
  return scene;
}

export function layoutTree(m: Model, opts: TreeOptions): TreeLayout {
  if (!m.persons.has(opts.root)) return { nodes: [], links: [], arrows: [], width: 0, height: 0, direction: opts.direction, hiddenByFilter: 0, people: new Set() };
  const walker = new Walker(m, opts);
  const collapsed = walker.closed();
  let allowed: ReadonlySet<number> | null = null;
  const placeholders = new Set<number>();
  let everybody = 0;
  if (opts.persons) {
    const filter = opts.persons;
    const all = walker.walk(collapsed, null);
    everybody = all.primary.size;
    if (opts.filterMode === 'placeholder') {
      // the way to those in closed branches is kept too: otherwise nothing would say that they are there
      const keep = new Set<number>();
      for (const { primary, via } of [all, walker.walk(new Set(), null)]) {
        const way = new Set<number>();
        for (const p of primary.keys()) if (filter.has(p)) for (let c: number | undefined = p; c !== undefined && !way.has(c); c = via.get(c)) way.add(c);
        for (const p of way) keep.add(p);
      }
      for (const p of keep) if (!filter.has(p) && p !== opts.root) placeholders.add(p);
      allowed = keep;
    } else allowed = filter;
  }
  const scene = place(walker, collapsed, allowed, opts);
  const aside = scene.units.some((u) => !u.nodes.some((n) => ['root', 'direct'].includes(walker.role(n.person))));
  const out = draw(scene, walker, opts, placeholders, aside ? walker.hues() : undefined);
  // A closed branch counts whoever appears when it alone is opened. What the user closed inside it
  // counts too; what was never opened does not: through marriages that would be half the village.
  const closed = opts.fold === 'direct' ? collapsed : new Set(out.nodes.flatMap((n) => [n.up, n.down]).filter((b) => b?.collapsed).map((b) => b!.branch));
  const drawn = new Set(scene.primary.keys());
  // nodes of the drawing go in the order of the scene
  for (const [i, n] of out.nodes.entries()) for (const b of [n.up, n.down]) if (b?.collapsed) {
    const from = scene.nodes[i]!;
    const rest = new Set(closed);
    rest.delete(b.branch);
    const seen = walker.walk(rest, allowed).primary;
    b.adds = new Set([...seen.keys()].filter((p) => !drawn.has(p) && !placeholders.has(p)));
    const deep = walker.behind(from.person, b === n.up, n.generation, (b === n.up ? from.upInfo : from.downInfo)!.pairs, drawn, allowed);
    b.inside = new Set([...b.adds, ...[...deep].filter((p) => !placeholders.has(p))]);
    b.hidden = b.adds.size;
    b.total = b.inside.size;
  }
  // the root in the last row may carry two labels, one under the other: the second needs room in files
  const me = out.nodes.find((n) => n.role === 'root' && !n.duplicateOf);
  const two = me?.down?.collapsed && me.down.hidden > 0 && out.nodes.some((n) => n.generation === -1 && n.role === 'direct' && n.down?.collapsed && n.down.hidden > 0);
  if (two && opts.direction === 'down' && me.y + me.h > out.height - LABEL_ROW) out.height += LABEL_ROW;
  if (two && opts.direction === 'up' && me.y < LABEL_ROW) {
    out.height += LABEL_ROW;
    for (const n of out.nodes) n.y += LABEL_ROW;
    for (const l of out.links) l.points = l.points.map(([x, y]) => [x, y + LABEL_ROW]);
    for (const a of out.arrows) { a.y += LABEL_ROW; a.toY += LABEL_ROW; }
  }
  return { ...out, hiddenByFilter: opts.persons ? everybody - out.people.size : 0 };
}

/**
 * The `collapsed` set with which `person` is drawn: branches on the way from the root are opened,
 * the others stay. Null when no branch leads there or the filter hides them anyway.
 */
export function revealPerson(m: Model, opts: TreeOptions, person: number): Set<string> | null {
  if (!m.persons.has(opts.root)) return null;
  const via = new Walker(m, opts).walk(new Set(), null).via;
  if (person !== opts.root && !via.has(person)) return null;
  const toggled = new Set(opts.collapsed);
  const open = (branch: string): void => {
    const closed = new Walker(m, { ...opts, collapsed: toggled }).closed();
    if (closed.has(branch)) { if (toggled.has(branch)) toggled.delete(branch); else toggled.add(branch); }
  };
  const drawn = (): boolean => { const w = new Walker(m, { ...opts, collapsed: toggled }); return w.walk(w.closed(), null).primary.has(person); };
  const parentsOf = (p: number): (number | null)[] => m.parentPairsOf(p).flatMap((l) => [l.pair.husband, l.pair.wife]);
  const guid = (p: number): string => m.persons.get(p)!.guid;
  const way: [number, number][] = [];
  for (let c = person, q = via.get(c); q !== undefined; c = q, q = via.get(c)) way.push([q, c]);
  for (const [q, c] of way.reverse()) {
    if (parentsOf(q).includes(c)) open(upBranch(guid(q)));
    if (parentsOf(c).includes(q)) open(downBranch(guid(q)));
  }
  // with fewer branches open the same family may hang on the other parent
  if (!drawn()) for (const [, c] of way) for (const p of parentsOf(c)) if (p !== null) open(downBranch(guid(p)));
  if (opts.persons && !layoutTree(m, { ...opts, collapsed: toggled }).people.has(person)) return null;
  return toggled;
}

/** Steps from a person: every ancestor with the distance and the child the way came through. */
function ancestorsOf(m: Model, p: number, adopted: boolean): Map<number, { dist: number; from: number | null }> {
  const out = new Map<number, { dist: number; from: number | null }>([[p, { dist: 0, from: null }]]);
  for (const [q, { dist }] of out) for (const l of m.parentPairsOf(q)) {
    if (l.child.adopted && !adopted) continue;
    for (const x of [l.pair.husband, l.pair.wife]) if (x !== null && !out.has(x)) out.set(x, { dist: dist + 1, from: q });
  }
  return out;
}

/**
 * The tree that joins two people. Blood kinship wins over a shorter way through marriages; null when
 * they are not connected. `opts` supplies sizes, direction and `adopted`; its root and kind are ignored.
 */
export function layoutConnection(m: Model, a: number, b: number, opts: Omit<TreeOptions, 'root' | 'kind'>): TreeLayout | null {
  if (!m.persons.has(a) || !m.persons.has(b)) return null;
  const adopted = opts.adopted !== 'hide';
  const common = { ...opts, up: null, down: null, collapsed: new Set<string>(), persons: undefined, adopted: adopted ? 'asBlood' as const : 'hide' as const };
  const path = new Set<number>([a, b]);
  const [ua, ub] = [ancestorsOf(m, a, adopted), ancestorsOf(m, b, adopted)];
  let best: number | null = null;
  let dist = Infinity;
  for (const [p, s] of ua) { const t = ub.get(p); if (t && s.dist + t.dist < dist) { dist = s.dist + t.dist; best = p; } }
  let o: TreeOptions;
  let shift = 0;
  if (best !== null) {
    for (const u of [ua, ub]) for (let c: number | null = best; c !== null; c = u.get(c)!.from) path.add(c);
    // the common ancestor's partners by whom the two lines come
    for (const pair of m.pairsOf(best)) if (pair.children.some((c) => path.has(c.person))) for (const x of [pair.husband, pair.wife]) if (x !== null) path.add(x);
    o = { ...common, root: best, kind: 'descendants', spouses: true };
    shift = -ua.get(best)!.dist;
  } else {
    const from = new Map<number, number | null>([[a, null]]);
    for (const p of from.keys()) {
      if (p === b) break;
      const next = [
        ...m.parentPairsOf(p).filter((l) => adopted || !l.child.adopted).flatMap((l) => [l.pair.husband, l.pair.wife]),
        ...m.pairsOf(p).flatMap((x) => [x.husband, x.wife, ...x.children.filter((c) => adopted || !c.adopted).map((c) => c.person)]),
      ];
      for (const q of next) if (q !== null && !from.has(q)) from.set(q, p);
    }
    if (!from.has(b)) return null;
    for (let c: number | null = b; c !== null; c = from.get(c)!) path.add(c);
    o = { ...common, root: a, kind: 'all', spouses: true, hideChildlessSpouses: false, hideDivorced: false, hideUnofficial: false };
  }
  const walker = new Walker(m, o);
  const out = draw(place(walker, o.collapsed, path, o), walker, o, new Set());
  for (const n of out.nodes) {
    n.generation += shift;
    n.role = n.person === a ? 'root' : n.person === b || (best !== null && ua.has(n.person!) && ub.has(n.person!)) || n.role === 'direct' || n.role === 'root' ? 'direct' : n.role;
    delete n.up; delete n.down; delete n.side;
  }
  return { ...out, hiddenByFilter: 0 };
}
