import { describe, expect, it } from 'vitest';
import { readSnapshot } from '../../src/core/edit/files.ts';
import { butterfly, descendantCircle, fanChart } from '../../src/model/charts.ts';
import type { Chart } from '../../src/model/charts.ts';
import { buildModel } from '../../src/model/model.ts';
import { DEFAULT_STYLE, renderChartSvg } from '../../src/model/tree-svg.ts';
import { PUSHKIN_ATDB } from '../helpers/fixtures.ts';

const m = buildModel(readSnapshot(PUSHKIN_ATDB, PUSHKIN_ATDB).layer);
const root = [...m.persons.keys()].find((p) => m.givenName(p) === 'Александр' && m.patronymic(p) === 'Сергеевич')!;

function check(c: Chart): void {
  expect(new Set(c.sectors.map((s) => s.key)).size).toBe(c.sectors.length);
  for (const s of c.sectors) {
    expect(s.path).toMatch(/^M[^NaN]*Z$/);
    // every end point of a line or an arc lies on the canvas
    for (const [, x, y] of s.path.matchAll(/(?:[ML]|[01] [01] )(-?[\d.]+) (-?[\d.]+)(?=[AMLZ])/g)) {
      expect(Number(x)).toBeGreaterThanOrEqual(0); expect(Number(x)).toBeLessThanOrEqual(c.width);
      expect(Number(y)).toBeGreaterThanOrEqual(0); expect(Number(y)).toBeLessThanOrEqual(c.height);
    }
    expect(Math.abs(s.text.rotate)).toBeLessThanOrEqual(90);
    expect(s.fontSize).toBeGreaterThan(0);
    expect(s.text.length).toBeGreaterThan(0);
  }
  expect(renderChartSvg(m, c, DEFAULT_STYLE)).not.toMatch(/NaN|undefined|Infinity/);
}

describe('charts', () => {
  it('fan and circle of ancestors with Ahnentafel numbers', () => {
    for (const shape of ['fan', 'circle'] as const) {
      const c = fanChart(m, root, { generations: 4, shape, emptySectors: false });
      check(c);
      const by = (n: number): number | null => c.sectors.find((s) => s.sosa === n)!.person;
      expect([by(1), by(2), by(3), by(5)]).toEqual([root, m.father(root), m.mother(root), m.mother(m.father(root)!)]);
      expect(c.sectors).toHaveLength(15);
      check(fanChart(m, root, { generations: 4, shape, emptySectors: true }));
      expect(fanChart(m, root, { generations: 4, shape, emptySectors: true }).sectors).toHaveLength(31);
    }
    expect(fanChart(m, root, { generations: 12, shape: 'fan', emptySectors: true }).sectors).toHaveLength(2 ** 13 - 1);
    expect(fanChart(m, root, { generations: 99, shape: 'fan', emptySectors: false }).sectors).toHaveLength(15);
  });

  it('descendants with d\'Aboville numbers', () => {
    const top = m.father(m.father(m.father(root)!)!)!;
    const c = descendantCircle(m, top, { generations: 12 });
    check(c);
    const seen = new Set([top]);
    for (const p of seen) for (const k of m.children(p)) seen.add(k);
    expect(new Set(c.sectors.map((s) => s.person))).toEqual(seen);
    expect(c.sectors.find((s) => s.aboville === '1.1')!.person).toBe(m.children(top)[0]);
    for (const p of m.persons.keys()) check(descendantCircle(m, p, { generations: 3 }));
  });

  it('butterfly joins both', () => {
    const c = butterfly(m, root, { up: 3, down: 2 });
    check(c);
    expect(c.sectors.filter((s) => s.generation < 0)).toHaveLength(14);
    expect(c.sectors.filter((s) => s.generation === 1).map((s) => s.person)).toEqual(m.children(root));
    for (const p of m.persons.keys()) check(butterfly(m, p, { up: 5, down: 5 }));
  });
});
