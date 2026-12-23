import type { DatabaseSync } from 'node:sqlite';
import type { GDate } from '../atdb/dates.ts';
import { RecTable } from '../atdb/rec-tables.ts';
import { requiredSex, roleAllowedForEvent, roleKind, roleMaxCount } from '../atdb/roles.ts';
import { WorkspaceError } from './errors.ts';
import { cardInsertDe, deleteObject, editObject, insertObject, refOf, setDate, setLink } from './genery-write.ts';
import type { RecRef } from './genery-write.ts';
import { eOrdFor, pOrdFor, repositionEvent } from './event-order.ts';
import { eventDisplayName } from './display-names.ts';
import { personId } from './ops-person.ts';

export { BUILTIN_EVENT_TYPE_NAMES, eventDisplayName, eventTypeName } from './display-names.ts';
import { runOperation } from './workspace.ts';
import type { Actor, OpRecord, Workspace } from './workspace.ts';

export const EventField = { Place: 28, Date: 29 } as const;

export function eventId(db: DatabaseSync, guid: string): number {
  const ref = refOf(db, guid);
  if (ref.recTable !== RecTable.Event) throw new WorkspaceError(`object ${guid} is not an event`);
  return ref.recId;
}

function eventTypeOf(db: DatabaseSync, id: number): number {
  return (db.prepare('SELECT et_id FROM Events WHERE id = ?').get(id) as { et_id: number }).et_id;
}

function placeRef(db: DatabaseSync, guid: string): RecRef {
  const ref = refOf(db, guid);
  if (ref.recTable !== RecTable.Place) throw new WorkspaceError(`object ${guid} is not a place`);
  return ref;
}

const eventRef = (id: number): RecRef => ({ recTable: RecTable.Event, recId: id });

export function createEvent(
  ws: Workspace,
  args: { eventTypeId: number; date?: GDate; placeGuid?: string; actor: Actor },
): { op: OpRecord; guid: string } {
  const { result, op } = runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'create-event',
      summary: `create event type ${args.eventTypeId}`,
      params: { eventTypeId: args.eventTypeId, dated: args.date !== undefined, placeGuid: args.placeGuid ?? null },
    },
    (db) => {
      if (!db.prepare('SELECT 1 AS ok FROM EventTypes WHERE id = ?').get(args.eventTypeId)) {
        throw new WorkspaceError(`unknown event type ${args.eventTypeId}`);
      }
      const place = args.placeGuid !== undefined ? placeRef(db, args.placeGuid) : null;
      const made = insertObject(db, 'Events', { et_id: args.eventTypeId });
      cardInsertDe(db, made.recTable, made.recId);
      if (args.date !== undefined) setDate(db, eventRef(made.recId), EventField.Date, args.date);
      if (place) setLink(db, eventRef(made.recId), EventField.Place, place);
      return made.guid;
    },
  );
  return { op: op!, guid: result };
}

export function setEventDate(ws: Workspace, args: { guid: string; date: GDate | null; actor: Actor }): OpRecord | null {
  return runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-event-date',
      summary: `set-date ${args.guid.slice(0, 8)}`,
      params: { eventGuid: args.guid, dated: args.date !== null },
    },
    (db) => {
      const id = eventId(db, args.guid);
      if (!setDate(db, eventRef(id), EventField.Date, args.date)) return;
      editObject(db, RecTable.Event, id);
      repositionEvent(db, id);
    },
  ).op;
}

export function setEventPlace(ws: Workspace, args: { guid: string; placeGuid: string | null; actor: Actor }): OpRecord | null {
  return runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-event-place',
      summary: `set-place ${args.guid.slice(0, 8)}`,
      params: { eventGuid: args.guid, placeGuid: args.placeGuid },
    },
    (db) => {
      const id = eventId(db, args.guid);
      const place = args.placeGuid === null ? null : placeRef(db, args.placeGuid);
      if (setLink(db, eventRef(id), EventField.Place, place)) editObject(db, RecTable.Event, id);
    },
  ).op;
}

/** Role, duplicate, maxcount and sex checks for a new participation. */
export function checkParticipation(db: DatabaseSync, pId: number, eId: number, roleId: number): void {
  if (db.prepare('SELECT 1 AS ok FROM EventDetails WHERE p_id = ? AND e_id = ?').get(pId, eId)) {
    throw new WorkspaceError(`person #${pId} already takes part in event #${eId}`);
  }
  checkRole(db, pId, eId, roleId);
}

/** Whether the person can have this role beside the others in the event; `own` is the person's row there, if any. */
export function checkRole(db: DatabaseSync, pId: number, eId: number, roleId: number, own: number | null = null): void {
  const etId = eventTypeOf(db, eId);
  if (!roleAllowedForEvent(db, roleId, etId)) {
    throw new WorkspaceError(`role ${roleId} is not allowed for event type ${etId}`);
  }
  const max = roleMaxCount(db, roleId);
  if (max !== null) {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM EventDetails WHERE e_id = ? AND er_id = ? AND id IS NOT ?').get(eId, roleId, own) as { n: number }).n;
    if (n >= max) throw new WorkspaceError(`role ${roleId} of event #${eId} allows ${max} participant(s)`);
  }
  const sex = (db.prepare('SELECT sex FROM Persons WHERE id = ?').get(pId) as { sex: number | null }).sex;
  const need = requiredSex(roleKind(db, roleId));
  if (need !== null && (sex === 1 || sex === 2) && sex !== need) {
    throw new WorkspaceError(`role ${roleId} needs sex ${need}, person #${pId} has sex ${sex}`);
  }
}

/**
 * Places the participation by the rules of event-order.ts and writes it. Participations are not logged:
 * no Log row, no Recs.de.
 */
export function insertParticipation(db: DatabaseSync, pId: number, eId: number, roleId: number): number {
  const eOrd = eOrdFor(db, pId, eId, roleId, true);
  const pOrd = pOrdFor(db, eId, roleId);
  const res = db
    .prepare('INSERT INTO EventDetails (p_id, e_id, er_id, e_ord, p_ord) VALUES (?, ?, ?, ?, ?)')
    .run(pId, eId, roleId, eOrd, pOrd);
  return Number(res.lastInsertRowid);
}

/**
 * Adds a participant as Genery's event card does: the participation row, then the card's save
 * (Log action 1 and Recs.de for the event).
 */
export function addParticipant(
  ws: Workspace,
  args: { eventGuid: string; personGuid: string; roleId: number; actor: Actor },
): OpRecord {
  const { op } = runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'add-participant',
      summary: `add participant ${args.personGuid.slice(0, 8)} to ${args.eventGuid.slice(0, 8)} as role ${args.roleId}`,
      params: { eventGuid: args.eventGuid, personGuid: args.personGuid, roleId: args.roleId },
    },
    (db) => {
      const eId = eventId(db, args.eventGuid);
      const pId = personId(db, args.personGuid);
      checkParticipation(db, pId, eId, args.roleId);
      insertParticipation(db, pId, eId, args.roleId);
      editObject(db, RecTable.Event, eId);
    },
  );
  return op!;
}

export function removeParticipant(ws: Workspace, args: { eventGuid: string; personGuid: string; actor: Actor }): OpRecord {
  const { op } = runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'remove-participant',
      summary: `remove participant ${args.personGuid.slice(0, 8)} from ${args.eventGuid.slice(0, 8)}`,
      params: { eventGuid: args.eventGuid, personGuid: args.personGuid },
    },
    (db) => {
      const eId = eventId(db, args.eventGuid);
      const pId = personId(db, args.personGuid);
      const res = db.prepare('DELETE FROM EventDetails WHERE p_id = ? AND e_id = ?').run(pId, eId);
      if (Number(res.changes) === 0) throw new WorkspaceError(`person #${pId} does not take part in event #${eId}`);
      editObject(db, RecTable.Event, eId);
    },
  );
  return op!;
}

/** Deletes an event; participations, date, place and other values go with it. */
export function deleteEvent(ws: Workspace, args: { guid: string; actor: Actor }): OpRecord {
  const { op } = runOperation(
    ws,
    { actor: args.actor, kind: 'delete-event', summary: `delete event ${args.guid.slice(0, 8)}`, params: { eventGuid: args.guid } },
    (db) => {
      const id = eventId(db, args.guid);
      deleteObject(db, 'Events', RecTable.Event, id, eventDisplayName(db, id));
    },
  );
  return op!;
}

/** Birth event type and its roles (EventRoles: 1 = the born, 2 = father, 3 = mother). */
const BIRTH_TYPE = 1;
const ROLE_BORN = 1;
export const PARENT_ROLE = { father: 2, mother: 3 } as const;

/**
 * Gives a person a father or mother as Genery's person card does:
 * - the child's Birth event (where the child has role 1) is reused; without one a bare Birth is created
 *   (Log action NULL, Recs.de stays NULL) with the child in it;
 * - the parent joins it (not logged);
 * - the child counts as edited (Log action 1, Recs.de = now); the event itself does not.
 * A different person already holding the role is replaced, as in Genery.
 */
export function setParent(
  ws: Workspace,
  args: { childGuid: string; parentGuid: string; parent: keyof typeof PARENT_ROLE; actor: Actor },
): OpRecord | null {
  const { op } = runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-parent',
      summary: `set ${args.parent} of ${args.childGuid.slice(0, 8)} to ${args.parentGuid.slice(0, 8)}`,
      params: { childGuid: args.childGuid, parentGuid: args.parentGuid, parent: args.parent },
    },
    (db) => setParentTx(db, personId(db, args.childGuid), personId(db, args.parentGuid), args.parent),
  );
  return op;
}

/** The Birth event where the person is the born one, or null. */
export function birthEventOf(db: DatabaseSync, childId: number): number | null {
  const r = db
    .prepare(
      `SELECT ed.e_id FROM EventDetails ed JOIN Events e ON e.id = ed.e_id
       WHERE ed.p_id = ? AND ed.er_id = ? AND e.et_id = ? ORDER BY ed.e_ord, ed.id LIMIT 1`,
    )
    .get(childId, ROLE_BORN, BIRTH_TYPE) as { e_id: number } | undefined;
  return r?.e_id ?? null;
}

/** Body of setParent; `parentId` null clears the role. Returns whether anything changed. */
export function setParentTx(db: DatabaseSync, childId: number, parentId: number | null, which: keyof typeof PARENT_ROLE): boolean {
  const roleId = PARENT_ROLE[which];
  if (childId === parentId) throw new WorkspaceError('a person cannot be their own parent');
  let eId = birthEventOf(db, childId);
  const holder =
    eId === null
      ? undefined
      : (db.prepare('SELECT p_id FROM EventDetails WHERE e_id = ? AND er_id = ?').get(eId, roleId) as { p_id: number } | undefined);
  if ((holder?.p_id ?? null) === parentId) return false;
  if (holder) db.prepare('DELETE FROM EventDetails WHERE e_id = ? AND er_id = ?').run(eId, roleId);
  if (parentId !== null) {
    if (eId === null) {
      eId = insertObject(db, 'Events', { et_id: BIRTH_TYPE }).recId;
      insertParticipation(db, childId, eId, ROLE_BORN);
    }
    checkParticipation(db, parentId, eId, roleId);
    insertParticipation(db, parentId, eId, roleId);
  }
  editObject(db, RecTable.Person, childId);
  return true;
}
