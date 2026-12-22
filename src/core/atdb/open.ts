import { DatabaseSync } from 'node:sqlite';
import { AtdbFormatError } from './errors.ts';

export const SUPPORTED_SCHEMA_VERSION = 8;

export interface AtdbHandle {
  readonly db: DatabaseSync;
  readonly schemaVersion: number;
  close(): void;
}

/** Open a Genery .atdb file strictly read-only and validate its schema version. */
export function openAtdb(path: string): AtdbHandle {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  } catch (e) {
    throw new AtdbFormatError(`cannot open ${path}: ${(e as Error).message}`);
  }
  try {
    const hasGlobal = db
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'Global'")
      .get();
    if (!hasGlobal) throw new AtdbFormatError('not a Genery data file: no Global table');
    const row = db.prepare('SELECT version FROM Global WHERE id = 1').get() as
      | { version: number | null }
      | undefined;
    if (!row || row.version === null) throw new AtdbFormatError('not a Genery data file: Global row missing');
    if (row.version !== SUPPORTED_SCHEMA_VERSION) {
      throw new AtdbFormatError(
        `unsupported schema version ${row.version}, expected ${SUPPORTED_SCHEMA_VERSION}`,
      );
    }
    return { db, schemaVersion: row.version, close: () => db.close() };
  } catch (e) {
    db.close();
    if (e instanceof AtdbFormatError) throw e;
    throw new AtdbFormatError(`cannot read ${path}: ${(e as Error).message}`);
  }
}
