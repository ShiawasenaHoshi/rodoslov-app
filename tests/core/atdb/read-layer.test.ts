import { describe, expect, it } from 'vitest';
import { openAtdb } from '../../../src/core/atdb/open.ts';
import { readInventory } from '../../../src/core/atdb/inventory.ts';
import { LAYER_TABLES, SCHEMA_KEYS, readGeneryLayer } from '../../../src/core/atdb/read-layer.ts';
import type { SchemaKey } from '../../../src/core/atdb/read-layer.ts';
import { RecTable } from '../../../src/core/atdb/rec-tables.ts';
import { PUSHKIN_ATDB } from '../../helpers/fixtures.ts';

function load() {
  const h = openAtdb(PUSHKIN_ATDB);
  try {
    return { layer: readGeneryLayer(h), inv: readInventory(h) };
  } finally {
    h.close();
  }
}

describe('readGeneryLayer on the Genery sample', () => {
  const { layer, inv } = load();

  it('reads every object table completely', () => {
    for (const [key, table] of Object.entries(LAYER_TABLES)) {
      const records = layer[key as keyof typeof LAYER_TABLES];
      expect(records.length, `${key} vs ${table}`).toBe(inv.tableCounts[table]);
    }
  });

  it('reads every value row', () => {
    const count = (kind: string) => layer.values.filter((v) => v.kind === kind).length;
    expect(count('str')).toBe(inv.tableCounts.ValuesStr);
    expect(count('date')).toBe(inv.tableCounts.ValuesDates);
    expect(count('num')).toBe(inv.tableCounts.ValuesNum);
    expect(count('link')).toBe(inv.tableCounts.ValuesLinks);
  });

  it('gives every object with a Recs row a unique 32-hex guid', () => {
    const metas = Object.keys(LAYER_TABLES).flatMap((k) =>
      layer[k as keyof typeof LAYER_TABLES].map((r) => r.meta),
    );
    const present = metas.filter((m) => m !== null);
    for (const m of present) expect(m.guid).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(present.map((m) => m.guid)).size).toBe(present.length);
    const dataKeys = Object.keys(LAYER_TABLES).filter((k) => !SCHEMA_KEYS.includes(k as SchemaKey));
    for (const k of dataKeys) {
      for (const r of layer[k as keyof typeof LAYER_TABLES]) expect(r.meta, k).not.toBeNull();
    }
    expect(layer.persons.every((p) => p.meta.recTable === RecTable.Person)).toBe(true);
    expect(layer.events.every((e) => e.meta.recTable === RecTable.Event)).toBe(true);
  });

  it('marks built-in schema objects (no Recs row) as builtIn', () => {
    expect(layer.eventTypes.filter((t) => t.builtIn).length).toBe(37);
    expect(layer.eventRoles.filter((r) => r.builtIn).length).toBe(38);
    expect(layer.fields.filter((f) => f.builtIn).length).toBe(135);
    for (const f of layer.fields) expect(f.builtIn).toBe(f.meta === null);
  });

  it('keeps participations consistent with persons, events and roles', () => {
    const persons = new Set(layer.persons.map((p) => p.meta.recId));
    const events = new Set(layer.events.map((e) => e.meta.recId));
    const roles = new Set(layer.eventRoles.map((r) => r.ref.recId));
    for (const p of layer.participations) {
      expect(persons.has(p.personId)).toBe(true);
      expect(events.has(p.eventId)).toBe(true);
      expect(roles.has(p.roleId)).toBe(true);
    }
  });

  it('decodes value owners and fields', () => {
    const fieldIds = new Set(layer.fields.map((f) => f.ref.recId));
    for (const v of layer.values) {
      expect(fieldIds.has(v.fieldId)).toBe(true);
      expect(v.owner.recTable).toBeGreaterThan(0);
    }
    const surname = layer.values.find((v) => v.kind === 'str' && v.fieldId === 64);
    expect(surname?.owner.recTable).toBe(RecTable.Person);
  });
});
