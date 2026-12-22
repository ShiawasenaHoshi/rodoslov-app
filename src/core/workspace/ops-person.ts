import type { DatabaseSync } from 'node:sqlite';
import { RecTable } from '../atdb/rec-tables.ts';
import { requiredSex, roleKind } from '../atdb/roles.ts';
import { PersonField, eventDisplayName } from './display-names.ts';
import { WorkspaceError } from './errors.ts';
import { cardInsertDe, deleteObject, editObject, guidOf, insertObject, refOf, setStr } from './genery-write.ts';
import { runOperation } from './workspace.ts';
import type { Actor, OpRecord, Workspace } from './workspace.ts';

export type Sex = 1 | 2 | 3 | null;

export { PersonField } from './display-names.ts';

function checkSex(sex: Sex): void {
  if (sex !== null && sex !== 1 && sex !== 2 && sex !== 3) throw new WorkspaceError(`bad sex value ${String(sex)}`);
}

/** Resolves a guid to a person id, refusing objects of other tables. */
export function personId(db: DatabaseSync, guid: string): number {
  const ref = refOf(db, guid);
  if (ref.recTable !== RecTable.Person) throw new WorkspaceError(`object ${guid} is not a person`);
  return ref.recId;
}

export function createPerson(
  ws: Workspace,
  args: { sex: Sex; surname?: string; name?: string; patronymic?: string; actor: Actor },
): { op: OpRecord; guid: string } {
  checkSex(args.sex);
  const { result, op } = runOperation(
    ws,
    { actor: args.actor, kind: 'create-person', summary: 'create person', params: { sex: args.sex } },
    (db) => {
      const made = insertObject(db, 'Persons', { sex: args.sex });
      cardInsertDe(db, made.recTable, made.recId);
      const ref = { recTable: made.recTable, recId: made.recId };
      const parts: [number, string | undefined][] = [
        [PersonField.Surname, args.surname],
        [PersonField.Name, args.name],
        [PersonField.Patronymic, args.patronymic],
      ];
      for (const [f, text] of parts) {
        const t = text?.trim();
        if (t) setStr(db, ref, f, t);
      }
      return made.guid;
    },
  );
  return { op: op!, guid: result };
}

/** Refuses a sex that contradicts the role of any of the person's participations. */
export function setSex(ws: Workspace, args: { guid: string; sex: Sex; actor: Actor }): OpRecord | null {
  checkSex(args.sex);
  return runOperation(
    ws,
    {
      actor: args.actor,
      kind: 'set-sex',
      summary: `set-sex ${args.guid.slice(0, 8)} ${String(args.sex)}`,
      params: { guid: args.guid, sex: args.sex },
    },
    (db) => {
      const id = personId(db, args.guid);
      checkSexAgainstRoles(db, id, args.sex);
      const res = db.prepare('UPDATE Persons SET sex = ? WHERE id = ? AND sex IS NOT ?').run(args.sex, id, args.sex);
      if (Number(res.changes) > 0) editObject(db, RecTable.Person, id);
    },
  ).op;
}

/** Roles never counted as main: Birth/Baptism parents. */
const NEVER_MAIN_ROLES: ReadonlySet<number> = new Set([2, 3, 10, 11]);
/** Roles always counted as main. */
const ALWAYS_MAIN_ROLES: ReadonlySet<number> = new Set([1, 4, 5, 6, 9]);

/** Whether a participation counts as main. */
function isMainParticipation(db: DatabaseSync, roleId: number): boolean {
  if (NEVER_MAIN_ROLES.has(roleId)) return false;
  if (ALWAYS_MAIN_ROLES.has(roleId)) return true;
  const r = db.prepare('SELECT ismain FROM EventRoles WHERE id = ?').get(roleId) as { ismain: number | null } | undefined;
  return Boolean(r?.ismain);
}

/**
 * The event's "main persons": participants in a main role when the event type has any main role,
 * otherwise every participant.
 */
function mainPersons(db: DatabaseSync, eId: number): number[] {
  const hasMain = Boolean(
    db.prepare('SELECT 1 AS ok FROM EventRoles er JOIN Events e ON e.et_id = er.et_id WHERE e.id = ? AND er.ismain = 1').get(eId),
  );
  const rows = db.prepare('SELECT p_id, er_id FROM EventDetails WHERE e_id = ? ORDER BY p_ord, id').all(eId) as {
    p_id: number;
    er_id: number;
  }[];
  return rows.filter((r) => !hasMain || isMainParticipation(db, r.er_id)).map((r) => r.p_id);
}

/**
 * Events Genery deletes together with the person: each event of the person, in e_ord order,
 * whose main persons are exactly this one person. So a Birth goes with the child (the parents'
 * roles 2/3 never count), a Wedding stays while the other spouse is there, a «Проживание»
 * (a type without main roles) goes only when the person is its sole participant, and an event
 * where the person holds a non-main role next to no main participant stays (possibly empty).
 * Observed in Genery 6.4.2: edit2 (sole «Участник» → event deleted), edit3 (two «Участник» →
 * event kept with one), earlier Birth/Wedding checks.
 */
function eventsOwnedBy(db: DatabaseSync, pId: number): number[] {
  const rows = db.prepare('SELECT e_id FROM EventDetails WHERE p_id = ? ORDER BY e_ord, id').all(pId) as { e_id: number }[];
  return rows.map((r) => r.e_id).filter((eId) => {
    const main = mainPersons(db, eId);
    return main.length === 1 && main[0] === pId;
  });
}

/**
 * Deletes a person as Genery 6.4.2 does: first the events left without another main
 * participant (Log action 2, "<type>, <date>"), then the person (Log action 2, name NULL);
 * remaining participations, values and links go with it (cascades and triggers).
 */
export function deletePerson(ws: Workspace, args: { guid: string; actor: Actor }): OpRecord {
  const { op } = runOperation(
    ws,
    { actor: args.actor, kind: 'delete-person', summary: `delete person ${args.guid.slice(0, 8)}`, params: { guid: args.guid } },
    (db) => deletePersonTx(db, personId(db, args.guid)),
  );
  return op!;
}

export function deletePersonTx(db: DatabaseSync, id: number): void {
  for (const eId of eventsOwnedBy(db, id)) deleteObject(db, 'Events', RecTable.Event, eId, eventDisplayName(db, eId));
  deleteObject(db, 'Persons', RecTable.Person, id, null);
}

export function checkSexAgainstRoles(db: DatabaseSync, id: number, sex: Sex): void {
  if (sex === 1 || sex === 2) {
    const parts = db.prepare('SELECT e_id, er_id FROM EventDetails WHERE p_id = ? ORDER BY e_ord, id').all(id) as {
      e_id: number;
      er_id: number;
    }[];
    for (const p of parts) {
      const need = requiredSex(roleKind(db, p.er_id));
      if (need !== null && need !== sex) {
        // ids only: error text must not carry names (it may end up in logs or the journal)
        const event = guidOf(db, { recTable: RecTable.Event, recId: p.e_id }).slice(0, 8);
        throw new WorkspaceError(`sex ${sex} conflicts with role ${p.er_id} in event ${event}`);
      }
    }
  }
}
