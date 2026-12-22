import type { AtdbHandle } from './open.ts';

export interface AtdbInventory {
  schemaVersion: number;
  /** Global.guid; nullable in the schema. */
  fileGuid: string | null;
  mainLang: string | null;
  /** Row count of every user table (sqlite_* internal tables excluded). */
  tableCounts: Record<string, number>;
}

export function readInventory(handle: AtdbHandle): AtdbInventory {
  const { db } = handle;
  const g = db.prepare('SELECT guid, mainlang FROM Global WHERE id = 1').get() as {
    guid: string | null;
    mainlang: string | null;
  };
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  const tableCounts: Record<string, number> = {};
  for (const { name } of tables) {
    const quoted = `"${name.replaceAll('"', '""')}"`;
    const row = db.prepare(`SELECT COUNT(*) AS n FROM ${quoted}`).get() as { n: number };
    tableCounts[name] = row.n;
  }
  return { schemaVersion: handle.schemaVersion, fileGuid: g.guid, mainLang: g.mainlang, tableCounts };
}
