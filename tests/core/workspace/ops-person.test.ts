import { describe, expect, it } from 'vitest';
import { WorkspaceError } from '../../../src/core/workspace/errors.ts';
import { addParticipant, createEvent } from '../../../src/core/workspace/ops-event.ts';
import { createPerson, deletePerson, setSex } from '../../../src/core/workspace/ops-person.ts';
import { deleteObject, insertObject, setLink, setStr } from '../../../src/core/workspace/genery-write.ts';
import { history, runOperation } from '../../../src/core/workspace/workspace.ts';
import type { Workspace } from '../../../src/core/workspace/workspace.ts';
import type { GDate } from '../../../src/core/atdb/dates.ts';
import { idOf, roundTrip, rows, setup } from './ops-helpers.ts';

const exact = (y: number, m: number, d: number, calendar = 0): GDate => ({
  type: 0,
  first: { d, m, y },
  second: { d: null, m: null, y: null },
  calendar,
  calendar2: 0,
});
const julian = (y: number, m: number, d: number): GDate => exact(y, m, d, 1);

describe('person operations', () => {
  it('createPerson inserts the person, name values and Log(NULL); undo/redo exact', async () => {
    const w = await setup();
    const { guid } = roundTrip(w, () =>
      createPerson(w, { sex: 1, surname: 'Иванов', name: 'Иван', patronymic: 'Иванович', actor: 'owner' }),
    );
    const id = idOf(w, guid);
    expect(rows<{ sex: number }>(w, 'SELECT sex FROM Persons WHERE id = ?', id)).toEqual([{ sex: 1 }]);
    expect(
      rows<{ f_id: number; vstr: string }>(w, 'SELECT f_id, vstr FROM ValuesStr WHERE rec_table = 13 AND rec_id = ? ORDER BY f_id', id),
    ).toEqual([
      { f_id: 64, vstr: 'Иванов' },
      { f_id: 66, vstr: 'Иван' },
      { f_id: 67, vstr: 'Иванович' },
    ]);
    expect(rows(w, 'SELECT action, name FROM Log WHERE rec_table = 13 AND rec_id = ?', id)).toEqual([{ action: null, name: null }]);
  });

  it('createPerson keeps personal text out of journal params', async () => {
    const w = await setup();
    createPerson(w, { sex: 2, surname: 'Секретова', actor: 'owner' });
    expect(JSON.stringify(history(w))).not.toContain('Секретова');
  });

  it('setSex edits the person (de + Log 1), is a no-op when unchanged, undo/redo exact', async () => {
    const w = await setup();
    const { guid } = createPerson(w, { sex: null, actor: 'owner' });
    roundTrip(w, () => setSex(w, { guid, sex: 2, actor: 'owner' }));
    const id = idOf(w, guid);
    expect(rows(w, 'SELECT sex FROM Persons WHERE id = ?', id)).toEqual([{ sex: 2 }]);
    expect(rows(w, 'SELECT 1 FROM Log WHERE rec_table = 13 AND rec_id = ? AND action = 1', id)).toHaveLength(1);
    expect(setSex(w, { guid, sex: 2, actor: 'owner' })).toBeNull();
  });

  it('setSex refuses to make a «Мать» male, allows unknown', async () => {
    const w = await setup();
    const mother = createPerson(w, { sex: 2, actor: 'owner' }).guid;
    const birth = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: birth, personGuid: mother, roleId: 3, actor: 'owner' });
    expect(() => setSex(w, { guid: mother, sex: 1, actor: 'owner' })).toThrow(WorkspaceError);
    expect(() => setSex(w, { guid: mother, sex: 1, actor: 'owner' })).toThrow(
      new RegExp(`^sex 1 conflicts with role 3 in event ${birth.slice(0, 8)}$`),
    );
    roundTrip(w, () => setSex(w, { guid: mother, sex: 3, actor: 'owner' }));
  });

  it('deletePerson cascades participations, values and Log(action 2, name NULL); rejects non-persons', async () => {
    const w = await setup();
    const p = createPerson(w, { sex: 1, surname: 'Петров', name: 'Пётр', actor: 'owner' }).guid;
    const e = createEvent(w, { eventTypeId: 5, date: { ...exact(1900, 1, 1), first: { d: null, m: null, y: 1900 } }, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    const other = createPerson(w, { sex: 2, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e, personGuid: other, roleId: 26, actor: 'owner' });
    const id = idOf(w, p);
    const eventId = idOf(w, e);
    roundTrip(w, () => deletePerson(w, { guid: p, actor: 'owner' }));
    expect(rows(w, 'SELECT 1 FROM Persons WHERE id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM EventDetails WHERE p_id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM ValuesStr WHERE rec_table = 13 AND rec_id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT name FROM Log WHERE rec_table = 13 AND rec_id = ? AND action = 2', id)).toEqual([{ name: null }]);
    // «Проживание» has no main roles, so both participants are its main persons: it stays with
    // the other one (observed in Genery 6.4.2)
    expect(rows(w, 'SELECT p_id FROM EventDetails WHERE e_id = ?', eventId)).toEqual([{ p_id: idOf(w, other) }]);
    expect(rows(w, 'SELECT 1 FROM Log WHERE rec_table = 7 AND rec_id = ? AND action = 2', eventId)).toHaveLength(0);
    // the sole participant takes it along, Log "<type>, <date>"
    roundTrip(w, () => deletePerson(w, { guid: other, actor: 'owner' }));
    expect(rows(w, 'SELECT 1 FROM Events WHERE id = ?', eventId)).toHaveLength(0);
    expect(rows(w, 'SELECT name FROM Log WHERE rec_table = 7 AND rec_id = ? AND action = 2', eventId)).toEqual([
      { name: 'Проживание, 1900' },
    ]);
    expect(() => deletePerson(w, { guid: e, actor: 'owner' })).toThrow(WorkspaceError);
  });

  it('deletePerson deletes the events where the person is the only main participant (Genery 6.4.2)', async () => {
    const w = await setup();
    const her = createPerson(w, { sex: 2, surname: 'Иванова', name: 'Мария', actor: 'owner' }).guid;
    const him = createPerson(w, { sex: 1, actor: 'owner' }).guid;
    const father = createPerson(w, { sex: 1, actor: 'owner' }).guid;
    const mother = createPerson(w, { sex: 2, actor: 'owner' }).guid;
    const birth = createEvent(w, { eventTypeId: 1, date: julian(1832, 5, 19), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: birth, personGuid: her, roleId: 1, actor: 'owner' });
    addParticipant(w, { eventGuid: birth, personGuid: father, roleId: 2, actor: 'owner' });
    addParticipant(w, { eventGuid: birth, personGuid: mother, roleId: 3, actor: 'owner' });
    const death = createEvent(w, { eventTypeId: 2, date: exact(1919, 3, 7), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: death, personGuid: her, roleId: 4, actor: 'owner' });
    const wedding = createEvent(w, { eventTypeId: 3, date: exact(1850, 1, 1), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: wedding, personGuid: him, roleId: 5, actor: 'owner' });
    addParticipant(w, { eventGuid: wedding, personGuid: her, roleId: 6, actor: 'owner' });
    const ids = { her: idOf(w, her), birth: idOf(w, birth), death: idOf(w, death), wedding: idOf(w, wedding) };
    const emptyEvents = 'SELECT id FROM Events WHERE id NOT IN (SELECT e_id FROM EventDetails) ORDER BY id';
    const emptyBefore = rows(w, emptyEvents);
    const logBefore = rows<{ m: number }>(w, 'SELECT COALESCE(MAX(id), 0) AS m FROM Log')[0]!.m;

    roundTrip(w, () => deletePerson(w, { guid: her, actor: 'owner' }));

    // (1) birth goes although the parents take part with non-main roles; death goes too
    expect(rows(w, 'SELECT id FROM Events WHERE id IN (?, ?)', ids.birth, ids.death)).toEqual([]);
    expect(rows(w, 'SELECT 1 FROM EventDetails WHERE e_id IN (?, ?)', ids.birth, ids.death)).toHaveLength(0);
    // (2) the wedding stays: the husband also has a main role; only her participation goes
    expect(rows(w, 'SELECT p_id, er_id FROM EventDetails WHERE e_id = ?', ids.wedding)).toEqual([{ p_id: idOf(w, him), er_id: 5 }]);
    // (3) events first, named "<type>, <date>", then the person with name NULL
    expect(rows(w, 'SELECT rec_table, rec_id, action, name FROM Log WHERE id > ? ORDER BY id', logBefore)).toEqual([
      { rec_table: 7, rec_id: ids.birth, action: 2, name: 'Рождение, 31(19).05.1832' },
      { rec_table: 7, rec_id: ids.death, action: 2, name: 'Смерть, 07.03.1919' },
      { rec_table: 13, rec_id: ids.her, action: 2, name: null },
    ]);
    // (4) no event without participants is left behind
    expect(rows(w, emptyEvents)).toEqual(emptyBefore);
    // the parents remain
    expect(rows(w, 'SELECT 1 FROM Persons WHERE id IN (?, ?)', idOf(w, father), idOf(w, mother))).toHaveLength(2);
  });

  it('deletePerson keeps an event where another person holds a main role (father in a birth)', async () => {
    const w = await setup();
    const child = createPerson(w, { sex: 1, actor: 'owner' }).guid;
    const father = createPerson(w, { sex: 1, actor: 'owner' }).guid;
    const birth = createEvent(w, { eventTypeId: 1, date: exact(1900, 1, 1), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: birth, personGuid: child, roleId: 1, actor: 'owner' });
    addParticipant(w, { eventGuid: birth, personGuid: father, roleId: 2, actor: 'owner' });
    roundTrip(w, () => deletePerson(w, { guid: father, actor: 'owner' }));
    expect(rows(w, 'SELECT p_id, er_id FROM EventDetails WHERE e_id = ?', idOf(w, birth))).toEqual([
      { p_id: idOf(w, child), er_id: 1 },
    ]);
    expect(rows(w, 'SELECT 1 FROM Events WHERE id = ?', idOf(w, birth))).toHaveLength(1);
  });

  it('deletePerson removes an incoming link (Source f138 «Персона»); undo restores it exactly', async () => {
    const w = await setup();
    const p = createPerson(w, { sex: 1, actor: 'owner' }).guid;
    const pid = idOf(w, p);
    const src = testOp(w, (db) => {
      const s = insertObject(db, 'Sources', {});
      setLink(db, s, 138, { recTable: 13, recId: pid });
      return s.recId;
    });
    const link = 'SELECT f_id, rec_table, rec_id FROM ValuesLinks WHERE vlink_table = 13 AND vlink_id = ?';
    expect(rows(w, link, pid)).toEqual([{ f_id: 138, rec_table: 16, rec_id: src }]);
    roundTrip(w, () => deletePerson(w, { guid: p, actor: 'owner' }));
    expect(rows(w, link, pid)).toEqual([]);
    expect(rows(w, 'SELECT 1 FROM Sources WHERE id = ?', src)).toHaveLength(1);
  });

  it('deleting a place removes the incoming event place link (f28); undo restores it exactly', async () => {
    const w = await setup();
    const placeId = rows<{ id: number }>(w, 'SELECT id FROM Places ORDER BY id LIMIT 1')[0]!.id;
    const placeGuid = Buffer.from(
      rows<{ guid: Uint8Array }>(w, 'SELECT guid FROM Recs WHERE rec_table = 14 AND rec_id = ?', placeId)[0]!.guid,
    ).toString('hex');
    const e = createEvent(w, { eventTypeId: 5, placeGuid, actor: 'owner' }).guid;
    const link = 'SELECT f_id, rec_table, rec_id FROM ValuesLinks WHERE vlink_table = 14 AND vlink_id = ? AND rec_id = ?';
    expect(rows(w, link, placeId, idOf(w, e))).toEqual([{ f_id: 28, rec_table: 7, rec_id: idOf(w, e) }]);
    roundTrip(w, () =>
      runOperation(w, { actor: 'owner', kind: 'test', summary: 't' }, (db) => deleteObject(db, 'Places', 14, placeId, 'place')).op,
    );
    expect(rows(w, link, placeId, idOf(w, e))).toEqual([]);
    expect(rows(w, 'SELECT 1 FROM Events WHERE id = ?', idOf(w, e))).toHaveLength(1);
  });

  it('setStr refuses an object with two values of a single-valued field', async () => {
    const w = await setup();
    const p = createPerson(w, { sex: 1, surname: 'Один', actor: 'owner' }).guid;
    const pid = idOf(w, p);
    testOp(w, (db) => {
      db.prepare("INSERT INTO ValuesStr (f_id, rec_table, rec_id, lang, vstr) VALUES (64, 13, ?, NULL, 'Два')").run(pid);
    });
    expect(() => testOp(w, (db) => setStr(db, { recTable: 13, recId: pid }, 64, 'Три'))).toThrow(WorkspaceError);
    expect(() => testOp(w, (db) => setStr(db, { recTable: 13, recId: pid }, 64, 'Три'))).toThrow(/2 values for field 64/);
  });
});

function testOp<T>(w: Workspace, fn: Parameters<typeof runOperation<T>>[2]): T {
  return runOperation(w, { actor: 'owner', kind: 'test', summary: 't' }, fn).result;
}
