import { DatabaseSync } from 'node:sqlite';

function fmt(v: unknown): string {
  if (v === null) return 'NULL';
  if (v instanceof Uint8Array) return `x'${Buffer.from(v).toString('hex')}'`;
  if (typeof v === 'string') return JSON.stringify(v);
  return String(v);
}

/** Deterministic dump of schema + all rows (by rowid) for equality assertions. */
export function dumpDatabase(path: string): string {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const lines: string[] = [];
    const objs = db
      .prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
      .all() as { type: string; name: string; sql: string | null }[];
    for (const o of objs) lines.push(`${o.type} ${o.name}: ${o.sql ?? ''}`);
    for (const o of objs.filter((x) => x.type === 'table')) {
      const q = `"${o.name.replaceAll('"', '""')}"`;
      const names = (db.prepare(`PRAGMA table_info(${q})`).all() as { name: string }[]).map(
        (c) => `"${c.name.replaceAll('"', '""')}"`,
      );
      const sel = names.map((n) => `${n}, typeof(${n}) AS ${n.slice(0, -1)}__t"`).join(', ');
      for (const row of db.prepare(`SELECT rowid AS __rowid, ${sel} FROM ${q} ORDER BY rowid`).all()) {
        const r = Object.values(row as Record<string, unknown>);
        const out: string[] = [fmt(r[0])];
        for (let i = 1; i < r.length; i += 2) out.push(`${fmt(r[i])}:${String(r[i + 1])}`);
        lines.push(`${o.name} ${out.join('|')}`);
      }
    }
    return lines.join('\n');
  } finally {
    db.close();
  }
}
