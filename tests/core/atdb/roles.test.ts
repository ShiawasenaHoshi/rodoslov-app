import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openAtdb, type AtdbHandle } from '../../../src/core/atdb/open.ts';
import {
  UNIVERSAL_ROLES,
  requiredSex,
  roleAllowedForEvent,
  roleKind,
  roleMaxCount,
} from '../../../src/core/atdb/roles.ts';
import { PUSHKIN_ATDB, makeTempDir } from '../../helpers/fixtures.ts';

let h: AtdbHandle;
let rw: DatabaseSync;

beforeAll(async () => {
  h = openAtdb(PUSHKIN_ATDB);
  const copy = join(await makeTempDir(), 'copy.atdb');
  copyFileSync(PUSHKIN_ATDB, copy);
  rw = new DatabaseSync(copy);
  rw.exec('PRAGMA foreign_keys = ON');
  // 300: roletype 2 with name; 301: roletype 3 without; 302: roletype 1; 303: roletype 0
  for (const [id, rt] of [[300, 2], [301, 3], [302, 1], [303, 0]] as const) {
    rw.prepare('INSERT INTO EventRoles (id, et_id, roletype) VALUES (?, 1, ?)').run(id, rt);
  }
  rw.prepare(
    'INSERT INTO ValuesStr (f_id, rec_table, rec_id, vstr) VALUES (132, 6, 300, ?)',
  ).run('Супруг');
});

afterAll(() => {
  h.close();
  rw.close();
});

describe('roleKind built-ins', () => {
  it.each([
    ['child', [1, 9]],
    ['husband', [2, 5, 7, 10, 12, 14, 16, 18, 20, 22, 24, 28, 38, 40]],
    ['wife', [3, 6, 8, 11, 13, 15, 17, 19, 21, 23, 25, 29, 39, 41]],
    ['none', [4, 26, 27, 30, 31, 32, 36, 37, 200]],
  ] as const)('%s', (kind, ids) => {
    for (const id of ids) expect(roleKind(h.db, id), `role ${id}`).toBe(kind);
  });
});

describe('roleKind user roles', () => {
  it('fixture user roles 201/202 with NULL roletype are none', () => {
    expect(roleKind(h.db, 201)).toBe('none');
    expect(roleKind(h.db, 202)).toBe('none');
  });
  it('roletype 2/3 → husband with f132 name, wife without', () => {
    expect(roleKind(rw, 300)).toBe('husband');
    expect(roleKind(rw, 301)).toBe('wife');
  });
  it('roletype 1 → child, 0 → none, unknown id → none', () => {
    expect(roleKind(rw, 302)).toBe('child');
    expect(roleKind(rw, 303)).toBe('none');
    expect(roleKind(rw, 999)).toBe('none');
  });
});

describe('roleAllowedForEvent', () => {
  it('matches et_id', () => {
    expect(roleAllowedForEvent(h.db, 2, 1)).toBe(true);
    expect(roleAllowedForEvent(h.db, 2, 2)).toBe(false);
    expect(roleAllowedForEvent(h.db, 5, 3)).toBe(true);
  });
  it('universal roles are allowed for any event type', () => {
    expect([...UNIVERSAL_ROLES].sort()).toEqual([26, 27]);
    for (const et of [1, 2, 7, 36, 201]) {
      expect(roleAllowedForEvent(h.db, 26, et)).toBe(true);
      expect(roleAllowedForEvent(h.db, 27, et)).toBe(true);
    }
  });
  it('unknown role is not allowed', () => {
    expect(roleAllowedForEvent(h.db, 999, 1)).toBe(false);
  });
});

describe('requiredSex', () => {
  it('maps kinds', () => {
    expect(requiredSex('husband')).toBe(1);
    expect(requiredSex('wife')).toBe(2);
    expect(requiredSex('child')).toBeNull();
    expect(requiredSex('none')).toBeNull();
  });
});

describe('roleMaxCount', () => {
  it('reads maxcount', () => {
    expect(roleMaxCount(h.db, 2)).toBe(1);
    expect(roleMaxCount(h.db, 1)).toBeNull();
    expect(roleMaxCount(h.db, 999)).toBeNull();
  });
});
