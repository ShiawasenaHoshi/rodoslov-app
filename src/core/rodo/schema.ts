import type { DatabaseSync } from 'node:sqlite';

/** What a `.rodo` tree has on top of the `.atdb` schema; see docs/design/format.md. */

export const FORMAT_VERSION = 1;

/** Shown to whoever opens the database with another tool: SQLite keeps the comment with the table. */
const RULES = `
  ПРАВИТЕ ФАЙЛ ПРОГРАММОЙ ИЛИ ИИ, МИМО РОДОСЛОВА? Добавьте сюда строку о себе: kind = 'ai' или 'program', name, at, note (зачем).
  Не подписывайтесь человеком, даже если правку попросил человек. Не меняйте то, что поставил человек (последняя запись
  в rodoslov_changes с kind = 'human'): изложите ему доводы и спросите. Файл seal.txt не трогайте.
  CHANGING THIS FILE WITH A PROGRAM OR AN AI, OUTSIDE RODOSLOV? Add a row about yourself here: kind 'ai' or 'program', name, at, note (why).
  Never sign as a human, even when a human asked for the change. Do not change what a human has set (the last row in
  rodoslov_changes has kind 'human'): give the human your reasons and ask. Leave seal.txt alone.
`;

const TABLES = [
  `CREATE TABLE rodoslov_outside (/*${RULES}*/ id INTEGER PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, at TEXT, note TEXT)`,
  'CREATE TABLE rodoslov_info (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  // one row per changed fact, never updated; the last one of a fact is the one no other row names as a parent
  `CREATE TABLE rodoslov_changes (id TEXT PRIMARY KEY, guid TEXT NOT NULL, slot TEXT NOT NULL, parent TEXT, parent2 TEXT,
  kind TEXT NOT NULL, name TEXT NOT NULL, author TEXT, at TEXT NOT NULL, how TEXT NOT NULL, old TEXT, new TEXT, note TEXT)`,
  'CREATE INDEX rodoslov_changes_fact ON rodoslov_changes (guid, slot)',
];

export const isRich = (db: DatabaseSync): boolean => db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'rodoslov_changes'").get() !== undefined;

export function addRichTables(db: DatabaseSync, lineage: string): void {
  for (const sql of TABLES) db.exec(sql);
  db.prepare('INSERT INTO rodoslov_info (key, value) VALUES (?, ?), (?, ?)').run('version', String(FORMAT_VERSION), 'lineage', lineage);
}

/** Everything that is ours goes, also what a newer version has added; what is left is a plain `.atdb`. */
export function dropRichTables(db: DatabaseSync): void {
  const ours = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'rodoslov\\_%' ESCAPE '\\'").all() as { name: string }[];
  for (const { name } of ours) db.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
}

/** The beginnings this tree contains: one of its own, more after a merge. */
export const lineagesOf = (db: DatabaseSync): string[] =>
  (isRich(db) ? (db.prepare("SELECT value FROM rodoslov_info WHERE key = 'lineage'").get() as { value: string } | undefined)?.value.split(' ') : null) ?? [];
export function addLineages(db: DatabaseSync, more: Iterable<string>): void {
  db.prepare("UPDATE rodoslov_info SET value = ? WHERE key = 'lineage'").run([...new Set([...lineagesOf(db), ...more])].join(' '));
}
