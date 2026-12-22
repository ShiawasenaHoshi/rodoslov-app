import { describe, expect, it } from 'vitest';
import { openAtdb } from '../../../src/core/atdb/open.ts';
import { readInventory } from '../../../src/core/atdb/inventory.ts';
import { sampleTree } from '../../helpers/fixtures.ts';

describe('readInventory', () => {
  it('counts every table of the Genery sample', () => {
    const h = openAtdb(sampleTree());
    try {
      const inv = readInventory(h);
      expect(inv.schemaVersion).toBe(8);
      expect(inv.mainLang).toBe('ru');
      expect(inv.fileGuid).toMatch(/^[0-9a-f-]{36}$/);
      expect(inv.tableCounts.Persons).toBe(53);
      expect(inv.tableCounts.Events).toBe(135);
      expect(inv.tableCounts.Documents).toBe(18);
      expect(inv.tableCounts.Places).toBe(27);
      expect(inv.tableCounts.Families).toBe(2);
      expect(inv.tableCounts.Fields).toBe(147);
      expect(inv.tableCounts.EventTypes).toBe(40);
      expect(Object.keys(inv.tableCounts)).toContain('Recs');
      expect(Object.keys(inv.tableCounts).some((n) => n.startsWith('sqlite_'))).toBe(false);
    } finally {
      h.close();
    }
  });
});
