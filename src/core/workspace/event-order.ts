import type { DatabaseSync } from 'node:sqlite';

// The order of events in a person's list (EventDetails.e_ord) and of people in an event (p_ord). Genery opens the same
// files and shows rows in this order, so new rows go where it would put them; gaps in the numbers are never closed.
// Every function works inside whatever transaction the caller has open; none is started here.

const ROLE_FATHER_AT_BIRTH = 2;
const ROLE_DECEASED = 4;
/** Rank of a participation in a secondary role: such events carry no life-stage meaning for the person. */
const SECONDARY_RANK = 300;
/** Smaller date keys hold only a day and a month (or nothing), so they cannot be compared chronologically. */
const FIRST_KEY_WITH_YEAR = 10000;

/** One person's part in one event, with all that is needed to compare it with another one. */
interface Participation {
  id: number | null;
  eventId: number;
  roleId: number | null;
  place: number;
  rank: number;
  dateKey: number;
  hasYear: number;
}

const COMPARABLE_COLUMNS = `
  d.e_id AS eventId,
  d.er_id AS roleId,
  CASE WHEN COALESCE(r.ismain, 0) <> 0 THEN COALESCE(t.ord, ${SECONDARY_RANK}) ELSE ${SECONDARY_RANK} END AS rank,
  COALESCE(CASE WHEN v.type IN (2, 9) THEN v.sort2 ELSE v.sort END, 0) AS dateKey,
  v.y IS NOT NULL AS hasYear`;

const COMPARABLE_JOINS = `
  LEFT JOIN Events e ON e.id = d.e_id
  LEFT JOIN EventTypes t ON t.id = e.et_id
  LEFT JOIN EventRoles r ON r.id = d.er_id
  LEFT JOIN ValuesDates v ON v.rec_table = 7 AND v.rec_id = d.e_id AND v.f_id = 29`;

function personList(db: DatabaseSync, pId: number): Participation[] {
  const sql = `SELECT d.id AS id, COALESCE(d.e_ord, 0) AS place, ${COMPARABLE_COLUMNS}
    FROM EventDetails d ${COMPARABLE_JOINS}
    WHERE d.p_id = ? ORDER BY d.e_ord, d.id`;
  return db.prepare(sql).all(pId) as unknown as Participation[];
}

/** The participation being placed: its row may not exist yet, or may still hold another role. */
function candidate(db: DatabaseSync, eId: number, roleId: number): Participation {
  const sql = `SELECT NULL AS id, 0 AS place, ${COMPARABLE_COLUMNS}
    FROM (SELECT ? AS e_id, ? AS er_id) d ${COMPARABLE_JOINS}`;
  return db.prepare(sql).get(eId, roleId) as unknown as Participation;
}

/** Whether ranks alone settle the order. A man can die before his child is born, so those pairs are left to dates. */
function ranksDecide(x: Participation, n: Participation): boolean {
  if (x.rank < n.rank) return !(x.roleId === ROLE_FATHER_AT_BIRTH && n.roleId === ROLE_DECEASED);
  if (x.rank > n.rank) return n.roleId !== ROLE_FATHER_AT_BIRTH;
  return false;
}

function datesAllow(x: Participation, n: Participation, strict: boolean): boolean {
  const comparable = [x, n].every((side) => Math.abs(side.dateKey) >= FIRST_KEY_WITH_YEAR);
  if (comparable) return x.dateKey <= n.dateKey;
  // Without years a newly added child must still land before the father's already listed death.
  return !(strict && x.roleId === ROLE_DECEASED && n.roleId === ROLE_FATHER_AT_BIRTH);
}

function mayStandBefore(x: Participation, n: Participation, strict: boolean): boolean {
  return ranksDecide(x, n) ? x.rank < n.rank : datesAllow(x, n, strict);
}

/** Makes room for the event in the person's list and returns the e_ord to store. */
export function eOrdFor(db: DatabaseSync, pId: number, eId: number, roleId: number, insertMode: boolean): number {
  const list = personList(db, pId);
  const placed = candidate(db, eId, roleId);
  const next = list.find((row) => row.eventId !== eId && !mayStandBefore(row, placed, insertMode));
  if (!next) return (list.at(-1)?.place ?? 0) + 1;
  db.prepare('UPDATE EventDetails SET e_ord = e_ord + 1 WHERE p_id = ? AND e_ord >= ?').run(pId, next.place);
  return next.place;
}

/** Roles without a usable order go after all the ordered ones. */
function roleWeight(ord: number | null | undefined): number {
  return ord || Infinity;
}

/** Makes room for the participant inside the event and returns the p_ord to store. */
export function pOrdFor(db: DatabaseSync, eId: number, roleId: number, exceptId: number | null = null): number {
  const role = db.prepare('SELECT ord FROM EventRoles WHERE id = ?').get(roleId) as { ord: number | null } | undefined;
  const weight = roleWeight(role?.ord);
  // IS NOT keeps every row when exceptId is NULL, where <> would drop them all.
  const others = db.prepare(`SELECT COALESCE(d.p_ord, 0) AS place, r.ord AS roleOrd
    FROM EventDetails d LEFT JOIN EventRoles r ON r.id = d.er_id
    WHERE d.e_id = ? AND d.id IS NOT ? ORDER BY d.p_ord, d.id`)
    .all(eId, exceptId) as unknown as { place: number; roleOrd: number | null }[];
  const next = others.find((row) => roleWeight(row.roleOrd) > weight);
  if (!next) return (others.at(-1)?.place ?? 0) + 1;
  db.prepare('UPDATE EventDetails SET p_ord = p_ord + 1 WHERE e_id = ? AND id IS NOT ? AND p_ord >= ?')
    .run(eId, exceptId, next.place);
  return next.place;
}

export function eventHasYear(db: DatabaseSync, eventId: number): boolean {
  const sql = 'SELECT 1 FROM ValuesDates WHERE rec_table = 7 AND rec_id = ? AND f_id = 29 AND y IS NOT NULL';
  return db.prepare(sql).get(eventId) !== undefined;
}

/** Whether the event may stay where it is in the person's list; only dated neighbours can prove it wrong. */
export function positionStillValid(db: DatabaseSync, eId: number, pId: number): boolean {
  if (!eventHasYear(db, eId)) return true;
  const list = personList(db, pId);
  const index = list.findIndex((row) => row.eventId === eId);
  const own = list[index];
  if (!own) return true;
  const earlier = list.slice(0, index).findLast((row) => row.hasYear);
  const later = list.slice(index + 1).find((row) => row.hasYear);
  return (!earlier || mayStandBefore(earlier, own, false)) && (!later || mayStandBefore(own, later, false));
}

export const rankOf = (db: DatabaseSync, eId: number, roleId: number): number => candidate(db, eId, roleId).rank;

/** The same after the person's role in the event changed: another rank may put it on the wrong side of birth or death. */
export function mayStayInRole(db: DatabaseSync, eId: number, pId: number, rankBefore: number): boolean {
  if (!positionStillValid(db, eId, pId)) return false;
  const list = personList(db, pId);
  const index = list.findIndex((row) => row.eventId === eId);
  const own = list[index];
  if (!own || own.rank === rankBefore) return true;
  const wrong = (x: Participation, n: Participation): boolean => ranksDecide(x, n) && x.rank > n.rank;
  return !list.slice(0, index).some((row) => wrong(row, own)) && !list.slice(index + 1).some((row) => wrong(own, row));
}

/** Call after the event's date changes: moves the event in the lists of those participants where it is out of order. */
export function repositionEvent(db: DatabaseSync, eId: number): void {
  const sql = 'SELECT id, p_id AS pId, er_id AS roleId FROM EventDetails WHERE e_id = ? ORDER BY p_ord, id';
  const participants = db.prepare(sql).all(eId) as unknown as { id: number; pId: number; roleId: number | null }[];
  const store = db.prepare('UPDATE EventDetails SET e_ord = ? WHERE id = ?');
  for (const { id, pId, roleId } of participants) {
    if (positionStillValid(db, eId, pId)) continue;
    // Role 0 never exists, so it ranks the same as a missing role.
    store.run(eOrdFor(db, pId, eId, roleId ?? 0, false), id);
  }
}
