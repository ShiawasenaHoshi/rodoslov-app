import type { DatabaseSync } from 'node:sqlite';

export type RoleKind = 'none' | 'child' | 'husband' | 'wife';

/** «Участник» and «Свидетель»: allowed for every event type although their et_id is NULL. */
export const UNIVERSAL_ROLES: ReadonlySet<number> = new Set([26, 27]);

const BUILTIN_MAX_ID = 200;
const ROLE_NAME_FIELD = 132;
const ROLES_REC_TABLE = 6;

const CHILD = new Set([1, 9]);
const HUSBAND = new Set([2, 5, 7, 10, 12, 14, 16, 18, 20, 22, 24, 28, 38, 40]);
const WIFE = new Set([3, 6, 8, 11, 13, 15, 17, 19, 21, 23, 25, 29, 39, 41]);

interface RoleRow {
  et_id: number | null;
  maxcount: number | null;
  roletype: number | null;
}

function getRole(db: DatabaseSync, roleId: number): RoleRow | undefined {
  return db
    .prepare('SELECT et_id, maxcount, roletype FROM EventRoles WHERE id = ?')
    .get(roleId) as RoleRow | undefined;
}

export function roleKind(db: DatabaseSync, roleId: number): RoleKind {
  if (roleId <= BUILTIN_MAX_ID) {
    if (CHILD.has(roleId)) return 'child';
    if (HUSBAND.has(roleId)) return 'husband';
    if (WIFE.has(roleId)) return 'wife';
    return 'none';
  }
  const role = getRole(db, roleId);
  switch (role?.roletype) {
    case 1:
      return 'child';
    case 2:
    case 3: {
      const named = db
        .prepare('SELECT 1 AS ok FROM ValuesStr WHERE f_id = ? AND rec_table = ? AND rec_id = ? LIMIT 1')
        .get(ROLE_NAME_FIELD, ROLES_REC_TABLE, roleId);
      return named ? 'husband' : 'wife';
    }
    default:
      return 'none';
  }
}

export function roleAllowedForEvent(db: DatabaseSync, roleId: number, eventTypeId: number): boolean {
  const role = getRole(db, roleId);
  if (!role) return false;
  return role.et_id === eventTypeId || UNIVERSAL_ROLES.has(roleId);
}

export function requiredSex(kind: RoleKind): 1 | 2 | null {
  if (kind === 'husband') return 1;
  if (kind === 'wife') return 2;
  return null;
}

/** Max participants with this role per event; null = unlimited (NULL or 0), or role unknown. */
export function roleMaxCount(db: DatabaseSync, roleId: number): number | null {
  const n = getRole(db, roleId)?.maxcount;
  return n ? n : null;
}
