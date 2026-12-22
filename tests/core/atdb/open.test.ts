import { describe, expect, it } from 'vitest';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openAtdb, SUPPORTED_SCHEMA_VERSION } from '../../../src/core/atdb/open.ts';
import { AtdbFormatError } from '../../../src/core/atdb/errors.ts';
import { sampleTree, makeTempDir } from '../../helpers/fixtures.ts';

describe('openAtdb', () => {
  it('opens the Genery sample and reports schema version 8', () => {
    const h = openAtdb(sampleTree());
    try {
      expect(h.schemaVersion).toBe(SUPPORTED_SCHEMA_VERSION);
    } finally {
      h.close();
    }
  });

  it('opens read-only: writes are rejected', () => {
    const h = openAtdb(sampleTree());
    try {
      expect(() => h.db.exec('CREATE TABLE x (a)')).toThrow();
    } finally {
      h.close();
    }
  });

  it('rejects a file that is not SQLite', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'junk.atdb');
    await writeFile(path, 'definitely not sqlite');
    expect(() => openAtdb(path)).toThrow(AtdbFormatError);
  });

  it('rejects SQLite without a Global table', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'empty.atdb');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE t (a)');
    db.close();
    expect(() => openAtdb(path)).toThrow(/no Global table/);
  });

  it('rejects an unsupported schema version', async () => {
    const dir = await makeTempDir();
    const path = join(dir, 'v7.atdb');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE Global (id INTEGER PRIMARY KEY, version INTEGER, guid TEXT, srcguid TEXT, mainlang TEXT, params TEXT)');
    db.exec("INSERT INTO Global (id, version, guid) VALUES (1, 7, 'g')");
    db.close();
    expect(() => openAtdb(path)).toThrow(/unsupported schema version 7/);
  });
});
