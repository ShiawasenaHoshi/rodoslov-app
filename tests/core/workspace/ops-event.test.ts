import { describe, expect, it } from 'vitest';
import type { GDate } from '../../../src/core/atdb/dates.ts';
import { WorkspaceError } from '../../../src/core/workspace/errors.ts';
import {
  addParticipant,
  createEvent,
  deleteEvent,
  removeParticipant,
  setEventDate,
  setEventPlace,
  setParent,
} from '../../../src/core/workspace/ops-event.ts';
import { createPerson, deletePerson } from '../../../src/core/workspace/ops-person.ts';
import { history, redo, undo } from '../../../src/core/workspace/workspace.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import type { Workspace } from '../../../src/core/workspace/workspace.ts';
import { idOf, roundTrip, rows, setup, year } from './ops-helpers.ts';

const julianBirth: GDate = {
  type: 0,
  first: { d: 26, m: 5, y: 1799 },
  second: { d: null, m: null, y: null },
  calendar: 1,
  calendar2: 0,
};

function placeGuid(w: Workspace): string {
  const r = rows<{ guid: Uint8Array }>(w, 'SELECT guid FROM Recs WHERE rec_table = 14 ORDER BY rec_id LIMIT 1')[0]!;
  return Buffer.from(r.guid).toString('hex');
}

function eOrds(w: Workspace, personGuid: string): { e_id: number; e_ord: number }[] {
  return rows(w, 'SELECT e_id, e_ord FROM EventDetails WHERE p_id = ? ORDER BY e_ord', idOf(w, personGuid));
}

const person = (w: Workspace, sex: 1 | 2 | 3 | null, surname?: string, name?: string, patronymic?: string) =>
  createPerson(w, { sex, surname, name, patronymic, actor: 'owner' }).guid;

describe('event operations', () => {
  it('createEvent with a Julian date and a place; undo/redo exact', async () => {
    const w = await setup();
    const place = placeGuid(w);
    const { guid } = roundTrip(w, () => createEvent(w, { eventTypeId: 1, date: julianBirth, placeGuid: place, actor: 'owner' }));
    const id = idOf(w, guid);
    expect(rows(w, 'SELECT et_id FROM Events WHERE id = ?', id)).toEqual([{ et_id: 1 }]);
    const d = rows<{ d: number; m: number; y: number; calendar: number; type: number; sort: number }>(
      w,
      'SELECT d, m, y, calendar, type, sort FROM ValuesDates WHERE rec_table = 7 AND rec_id = ? AND f_id = 29',
      id,
    );
    expect(d).toEqual([{ d: 26, m: 5, y: 1799, calendar: 1, type: 0, sort: 179906061 }]);
    expect(rows(w, 'SELECT vlink_table FROM ValuesLinks WHERE rec_table = 7 AND rec_id = ? AND f_id = 28', id)).toEqual([
      { vlink_table: 14 },
    ]);
    expect(rows(w, 'SELECT action FROM Log WHERE rec_table = 7 AND rec_id = ?', id)).toEqual([{ action: null }]);
    expect(JSON.stringify(history(w).find((o) => o.kind === 'create-event')?.params ?? null)).toContain('"eventTypeId":1');
  });

  it('createEvent rejects unknown types and non-place places', async () => {
    const w = await setup();
    expect(() => createEvent(w, { eventTypeId: 999, actor: 'owner' })).toThrow(WorkspaceError);
    const p = person(w, 1);
    expect(() => createEvent(w, { eventTypeId: 1, placeGuid: p, actor: 'owner' })).toThrow(WorkspaceError);
  });

  it('birth: child, father and mother with role and sex rules; p_ord in order', async () => {
    const w = await setup();
    const birth = createEvent(w, { eventTypeId: 1, date: julianBirth, actor: 'owner' }).guid;
    const child = person(w, 1, 'Пушкин', 'Александр', 'Сергеевич');
    const father = person(w, 1);
    const mother = person(w, 2);
    roundTrip(w, () => addParticipant(w, { eventGuid: birth, personGuid: child, roleId: 1, actor: 'owner' }));
    expect(() => addParticipant(w, { eventGuid: birth, personGuid: mother, roleId: 2, actor: 'owner' })).toThrow(WorkspaceError);
    roundTrip(w, () => addParticipant(w, { eventGuid: birth, personGuid: father, roleId: 2, actor: 'owner' }));
    roundTrip(w, () => addParticipant(w, { eventGuid: birth, personGuid: mother, roleId: 3, actor: 'owner' }));
    const eId = idOf(w, birth);
    expect(rows(w, 'SELECT p_id, er_id, p_ord FROM EventDetails WHERE e_id = ? ORDER BY p_ord', eId)).toEqual([
      { p_id: idOf(w, child), er_id: 1, p_ord: 1 },
      { p_id: idOf(w, father), er_id: 2, p_ord: 2 },
      { p_id: idOf(w, mother), er_id: 3, p_ord: 3 },
    ]);
    // every participant change edits the event
    expect(rows(w, 'SELECT 1 FROM Log WHERE rec_table = 7 AND rec_id = ? AND action = 1', eId)).toHaveLength(3);
    // maxcount: a second father
    const father2 = person(w, 1);
    expect(() => addParticipant(w, { eventGuid: birth, personGuid: father2, roleId: 2, actor: 'owner' })).toThrow(/allows 1/);
    // same person twice
    expect(() => addParticipant(w, { eventGuid: birth, personGuid: father, roleId: 27, actor: 'owner' })).toThrow(/already/);
    // unknown sex may take a sexed role
    const unknown = person(w, 3);
    const birth2 = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: birth2, personGuid: unknown, roleId: 3, actor: 'owner' });
    // role of another event type
    expect(() => addParticipant(w, { eventGuid: birth2, personGuid: father2, roleId: 10, actor: 'owner' })).toThrow(/not allowed/);
  });

  it('universal role 27 is accepted on any event type, including user types', async () => {
    const w = await setup();
    const p = person(w, 2);
    for (const t of [1, 3, 201]) {
      const e = createEvent(w, { eventTypeId: t, actor: 'owner' }).guid;
      roundTrip(w, () => addParticipant(w, { eventGuid: e, personGuid: p, roleId: 27, actor: 'owner' }));
    }
    expect(eOrds(w, p)).toHaveLength(3);
  });

  it('e_ord: a new 1825 event goes between 1820 and 1830, which shifts to 3', async () => {
    const w = await setup();
    const p = person(w, 1);
    const e1820 = createEvent(w, { eventTypeId: 5, date: year(1820), actor: 'owner' }).guid;
    const e1830 = createEvent(w, { eventTypeId: 5, date: year(1830), actor: 'owner' }).guid;
    const e1825 = createEvent(w, { eventTypeId: 5, date: year(1825), actor: 'owner' }).guid;
    const undated = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e1820, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: e1830, personGuid: p, roleId: 26, actor: 'owner' });
    roundTrip(w, () => addParticipant(w, { eventGuid: e1825, personGuid: p, roleId: 26, actor: 'owner' }));
    expect(eOrds(w, p)).toEqual([
      { e_id: idOf(w, e1820), e_ord: 1 },
      { e_id: idOf(w, e1825), e_ord: 2 },
      { e_id: idOf(w, e1830), e_ord: 3 },
    ]);
    roundTrip(w, () => addParticipant(w, { eventGuid: undated, personGuid: p, roleId: 26, actor: 'owner' }));
    expect(eOrds(w, p).at(-1)).toEqual({ e_id: idOf(w, undated), e_ord: 4 });
    // an earlier event goes first and shifts everything
    const e1810 = createEvent(w, { eventTypeId: 5, date: year(1810), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e1810, personGuid: p, roleId: 26, actor: 'owner' });
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([e1810, e1820, e1825, e1830, undated].map((g) => idOf(w, g)));
  });

  it('e_ord: «до» dates (type 2) sort by sort2', async () => {
    const w = await setup();
    const p = person(w, 1);
    const e1820 = createEvent(w, { eventTypeId: 5, date: year(1820), actor: 'owner' }).guid;
    const e1830 = createEvent(w, { eventTypeId: 5, date: year(1830), actor: 'owner' }).guid;
    const before1825 = createEvent(w, { eventTypeId: 5, date: { ...year(1825), type: 2 }, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e1820, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: e1830, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: before1825, personGuid: p, roleId: 26, actor: 'owner' });
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([e1820, before1825, e1830].map((g) => idOf(w, g)));
  });

  it('soft e_ord: undoing an older add succeeds after a newer add shifted its e_ord', async () => {
    const w = await setup();
    const p = person(w, 1);
    const a = createEvent(w, { eventTypeId: 5, date: year(1830), actor: 'owner' }).guid;
    const b = createEvent(w, { eventTypeId: 5, date: year(1820), actor: 'owner' }).guid;
    const first = addParticipant(w, { eventGuid: a, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: b, personGuid: p, roleId: 26, actor: 'owner' });
    expect(eOrds(w, p)).toEqual([
      { e_id: idOf(w, b), e_ord: 1 },
      { e_id: idOf(w, a), e_ord: 2 },
    ]);
    undo(w, first.id, 'owner');
    expect(eOrds(w, p)).toEqual([{ e_id: idOf(w, b), e_ord: 1 }]);
  });

  it('setEventDate edits the event and repositions it for every participant; undo/redo exact', async () => {
    const w = await setup();
    const p = person(w, 1);
    const q = person(w, 2);
    const e1820 = createEvent(w, { eventTypeId: 5, date: year(1820), actor: 'owner' }).guid;
    const e1825 = createEvent(w, { eventTypeId: 5, date: year(1825), actor: 'owner' }).guid;
    const e1830 = createEvent(w, { eventTypeId: 5, date: year(1830), actor: 'owner' }).guid;
    for (const e of [e1820, e1825, e1830]) addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: e1820, personGuid: q, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: e1830, personGuid: q, roleId: 26, actor: 'owner' });
    roundTrip(w, () => setEventDate(w, { guid: e1820, date: year(1840), actor: 'owner' }));
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([e1825, e1830, e1820].map((g) => idOf(w, g)));
    expect(eOrds(w, p).at(-1)!.e_ord).toBe(4);
    expect(eOrds(w, q).map((r) => r.e_id)).toEqual([e1830, e1820].map((g) => idOf(w, g)));
    const eId = idOf(w, e1820);
    expect(rows(w, 'SELECT y FROM ValuesDates WHERE rec_table = 7 AND rec_id = ? AND f_id = 29', eId)).toEqual([{ y: 1840 }]);
    expect(rows(w, 'SELECT 1 FROM Log WHERE rec_table = 7 AND rec_id = ? AND action = 1', eId).length).toBeGreaterThan(0);
    // a date change that keeps the order leaves e_ord untouched
    const snapshot = eOrds(w, p);
    roundTrip(w, () => setEventDate(w, { guid: e1825, date: year(1826), actor: 'owner' }));
    expect(eOrds(w, p)).toEqual(snapshot);
    // unchanged date: no operation; clearing the date: undoable
    expect(setEventDate(w, { guid: e1825, date: year(1826), actor: 'owner' })).toBeNull();
    roundTrip(w, () => setEventDate(w, { guid: e1825, date: null, actor: 'owner' }));
    expect(rows(w, 'SELECT 1 FROM ValuesDates WHERE rec_table = 7 AND rec_id = ? AND f_id = 29', idOf(w, e1825))).toHaveLength(0);
  });

  it('setEventPlace sets, changes and clears f28; rejects non-places', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    const place = placeGuid(w);
    roundTrip(w, () => setEventPlace(w, { guid: e, placeGuid: place, actor: 'owner' }));
    expect(setEventPlace(w, { guid: e, placeGuid: place, actor: 'owner' })).toBeNull();
    roundTrip(w, () => setEventPlace(w, { guid: e, placeGuid: null, actor: 'owner' }));
    expect(rows(w, 'SELECT 1 FROM ValuesLinks WHERE rec_table = 7 AND rec_id = ? AND f_id = 28', idOf(w, e))).toHaveLength(0);
    expect(() => setEventPlace(w, { guid: e, placeGuid: person(w, 1), actor: 'owner' })).toThrow(WorkspaceError);
  });

  it('removeParticipant deletes the row and edits the event; refuses non-participants', async () => {
    const w = await setup();
    const p = person(w, 1);
    const e = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    roundTrip(w, () => removeParticipant(w, { eventGuid: e, personGuid: p, actor: 'owner' }));
    expect(eOrds(w, p)).toHaveLength(0);
    expect(() => removeParticipant(w, { eventGuid: e, personGuid: p, actor: 'owner' })).toThrow(WorkspaceError);
  });

  it('deleteEvent cascades and logs action 2 as "<type>, <date as Genery shows it>" (no participants)', async () => {
    const w = await setup();
    const birth = createEvent(w, { eventTypeId: 1, date: julianBirth, placeGuid: placeGuid(w), actor: 'owner' }).guid;
    const child = person(w, 1, 'Пушкин', 'Александр', 'Сергеевич');
    const father = person(w, 1, 'Пушкин', 'Сергей', 'Львович');
    addParticipant(w, { eventGuid: birth, personGuid: child, roleId: 1, actor: 'owner' });
    addParticipant(w, { eventGuid: birth, personGuid: father, roleId: 2, actor: 'owner' });
    const id = idOf(w, birth);
    roundTrip(w, () => deleteEvent(w, { guid: birth, actor: 'owner' }));
    expect(rows(w, 'SELECT 1 FROM Events WHERE id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM EventDetails WHERE e_id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM ValuesDates WHERE rec_table = 7 AND rec_id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT 1 FROM ValuesLinks WHERE rec_table = 7 AND rec_id = ?', id)).toHaveLength(0);
    expect(rows(w, 'SELECT name FROM Log WHERE rec_table = 7 AND rec_id = ? AND action = 2', id)).toEqual([
      { name: 'Рождение, 06(26).06(05).1799' },
    ]);
  });

  it('deleteEvent names user types from f134; an undated event is named by its type alone', async () => {
    const w = await setup();
    const trip = createEvent(w, { eventTypeId: 201, actor: 'owner' }).guid;
    deleteEvent(w, { guid: trip, actor: 'owner' });
    const death = createEvent(w, { eventTypeId: 2, date: year(1837), actor: 'owner' }).guid;
    deleteEvent(w, { guid: death, actor: 'owner' });
    // Genery reuses ids, so both deletes may log the same rec_id: read the latest two by Log id
    const logged = rows<{ name: string }>(w, 'SELECT name FROM Log WHERE rec_table = 7 AND action = 2 ORDER BY id DESC LIMIT 2');
    expect(logged.map((r) => r.name)).toEqual(['Смерть, 1837', 'Поездка']);
  });
});

/** Undo `opId`, then check redo of that undo and a second undo reproduce the dumps exactly. */
function undoAndCheck(w: Workspace, opId: number): void {
  const preUndo = dumpDatabase(w.workFile);
  const u = undo(w, opId, 'owner');
  const postUndo = dumpDatabase(w.workFile);
  const r = redo(w, u.id, 'owner');
  expect(dumpDatabase(w.workFile)).toBe(preUndo);
  undo(w, r.id, 'owner');
  expect(dumpDatabase(w.workFile)).toBe(postUndo);
}

const pOrds = (w: Workspace, eventGuid: string): { p_id: number; p_ord: number }[] =>
  rows(w, 'SELECT p_id, p_ord FROM EventDetails WHERE e_id = ? ORDER BY p_ord', idOf(w, eventGuid));

describe('ordering collisions after selective undo', () => {
  it('e_ord: undoing a removal after a newer add keeps positions distinct and chronological', async () => {
    const w = await setup();
    const p = person(w, 1);
    const a = createEvent(w, { eventTypeId: 5, date: year(1820), actor: 'owner' }).guid;
    const x = createEvent(w, { eventTypeId: 5, date: year(1830), actor: 'owner' }).guid;
    const b = createEvent(w, { eventTypeId: 5, date: year(1810), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: a, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: x, personGuid: p, roleId: 26, actor: 'owner' });
    const rm = removeParticipant(w, { eventGuid: a, personGuid: p, actor: 'owner' });
    addParticipant(w, { eventGuid: b, personGuid: p, roleId: 26, actor: 'owner' });
    // Genery puts 1810 at the first row not correctly before it: 1830 at 2
    expect(eOrds(w, p).map((r) => r.e_ord)).toEqual([2, 3]);
    undoAndCheck(w, rm.id);
    // the restored row takes back its free slot 1
    const after = eOrds(w, p);
    expect(after.map((r) => r.e_ord)).toEqual([1, 2, 3]);
    expect(after.map((r) => r.e_id)).toEqual([a, b, x].map((g) => idOf(w, g)));
  });

  it('p_ord: undoing the removal of the last participant after a newer add keeps p_ord distinct', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    const [p1, p2, p3, p4] = [person(w, 1), person(w, 2), person(w, 1), person(w, 2)];
    for (const p of [p1, p2, p3]) addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    // a later participation elsewhere, so the removed row's id is not reused (Genery reuses max ids)
    addParticipant(w, { eventGuid: createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid, personGuid: p1, roleId: 26, actor: 'owner' });
    const rm = removeParticipant(w, { eventGuid: e, personGuid: p3, actor: 'owner' });
    addParticipant(w, { eventGuid: e, personGuid: p4, roleId: 26, actor: 'owner' });
    undoAndCheck(w, rm.id);
    const ords = pOrds(w, e);
    expect(ords.map((r) => r.p_ord)).toEqual([1, 2, 3, 4]);
    // the restored row is placed again as Genery inserts it : equal role ord → last
    expect(ords.map((r) => r.p_id)).toEqual([p1, p2, p4, p3].map((g) => idOf(w, g)));
  });

  it('p_ord: undoing deletePerson after a newer add keeps p_ord distinct', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    const [p1, p2, p3] = [person(w, 1), person(w, 2), person(w, 1)];
    // p1 is the main participant (child), so deleting p2 (mother) keeps the event
    addParticipant(w, { eventGuid: e, personGuid: p1, roleId: 1, actor: 'owner' });
    addParticipant(w, { eventGuid: e, personGuid: p2, roleId: 3, actor: 'owner' });
    addParticipant(w, { eventGuid: createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid, personGuid: p1, roleId: 26, actor: 'owner' });
    const del = deletePerson(w, { guid: p2, actor: 'owner' });
    addParticipant(w, { eventGuid: e, personGuid: p3, roleId: 2, actor: 'owner' });
    undoAndCheck(w, del.id);
    expect(pOrds(w, e).map((r) => r.p_ord)).toEqual([1, 2, 3]);
  });
});

describe('ordering after undo of updates', () => {
  it('e_ord: undoing a date change after a newer add re-places the restored row chronologically', async () => {
    const w = await setup();
    const p = person(w, 1);
    const x = createEvent(w, { eventTypeId: 5, date: year(1800), actor: 'owner' }).guid;
    const y = createEvent(w, { eventTypeId: 5, date: year(1900), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: x, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: y, personGuid: p, roleId: 26, actor: 'owner' });
    const sd = setEventDate(w, { guid: y, date: year(1700), actor: 'owner' })!;
    const z = createEvent(w, { eventTypeId: 5, date: year(1750), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: z, personGuid: p, roleId: 26, actor: 'owner' });
    expect(eOrds(w, p)).toEqual([
      { e_id: idOf(w, y), e_ord: 1 },
      { e_id: idOf(w, z), e_ord: 2 },
      { e_id: idOf(w, x), e_ord: 3 },
    ]);
    undoAndCheck(w, sd.id);
    const after = eOrds(w, p);
    expect(new Set(after.map((r) => r.e_ord)).size).toBe(3);
    expect(after.map((r) => r.e_id)).toEqual([z, x, y].map((g) => idOf(w, g)));
  });

  it('undo succeeds when an UPDATE only shifted a soft column of a row deleted since', async () => {
    const w = await setup();
    const p = person(w, 1);
    const a = createEvent(w, { eventTypeId: 5, date: year(1900), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: a, personGuid: p, roleId: 26, actor: 'owner' });
    const c = createEvent(w, { eventTypeId: 5, date: year(1800), actor: 'owner' }).guid;
    const addC = addParticipant(w, { eventGuid: c, personGuid: p, roleId: 26, actor: 'owner' }); // shifts a to 2
    removeParticipant(w, { eventGuid: a, personGuid: p, actor: 'owner' });
    undoAndCheck(w, addC.id);
    expect(eOrds(w, p)).toEqual([]);
  });
});

describe('event display names and params', () => {
  it('a «before 1850» birth is named with the formatted date', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 1, date: { ...year(1850), type: 2 }, actor: 'owner' }).guid;
    const c = person(w, 1, 'Иванов', 'Иван');
    addParticipant(w, { eventGuid: e, personGuid: c, roleId: 1, actor: 'owner' });
    deleteEvent(w, { guid: e, actor: 'owner' });
    expect(rows(w, 'SELECT name FROM Log WHERE rec_table = 7 AND action = 2 ORDER BY id DESC LIMIT 1')).toEqual([
      { name: 'Рождение, До 1850' },
    ]);
  });

  it('setEventDate keeps the date out of journal params', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    setEventDate(w, { guid: e, date: year(1799), actor: 'owner' });
    const op = history(w).find((o) => o.kind === 'set-event-date')!;
    expect(op.params).toEqual({ eventGuid: e, dated: true });
    expect(JSON.stringify(history(w))).not.toContain('1799');
  });
});

describe('Genery ordering rules ', () => {
  it('p_ord follows EventRoles.ord, not insertion order: father added before the child goes after it', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    const [father, mother, child] = [person(w, 1), person(w, 2), person(w, 1)];
    addParticipant(w, { eventGuid: e, personGuid: mother, roleId: 3, actor: 'owner' });
    addParticipant(w, { eventGuid: e, personGuid: father, roleId: 2, actor: 'owner' });
    roundTrip(w, () => addParticipant(w, { eventGuid: e, personGuid: child, roleId: 1, actor: 'owner' }));
    expect(pOrds(w, e)).toEqual([
      { p_id: idOf(w, child), p_ord: 1 },
      { p_id: idOf(w, father), p_ord: 2 },
      { p_id: idOf(w, mother), p_ord: 3 },
    ]);
  });

  it('p_ord: equal role ords keep insertion order', async () => {
    const w = await setup();
    const e = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    const ps = [person(w, 1), person(w, 2), person(w, 1)];
    for (const p of ps) addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    expect(pOrds(w, e).map((r) => r.p_id)).toEqual(ps.map((g) => idOf(w, g)));
  });

  it('e_ord: an undated event goes by its type ord (birth 200 < residence 300 < death 400)', async () => {
    const w = await setup();
    const p = person(w, 1);
    const death = createEvent(w, { eventTypeId: 2, date: year(1900), actor: 'owner' }).guid;
    const res = createEvent(w, { eventTypeId: 5, date: year(1850), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: res, personGuid: p, roleId: 26, actor: 'owner' });
    addParticipant(w, { eventGuid: death, personGuid: p, roleId: 4, actor: 'owner' });
    const birth = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    roundTrip(w, () => addParticipant(w, { eventGuid: birth, personGuid: p, roleId: 1, actor: 'owner' }));
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([birth, res, death].map((g) => idOf(w, g)));
    // an undated residence goes before the death, after the dated one
    const res2 = createEvent(w, { eventTypeId: 5, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: res2, personGuid: p, roleId: 26, actor: 'owner' });
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([birth, res, res2, death].map((g) => idOf(w, g)));
  });

  it("e_ord: a father's child born after his death goes after it, an undated one before it", async () => {
    const w = await setup();
    const father = person(w, 1);
    const death = createEvent(w, { eventTypeId: 2, date: year(1743), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: death, personGuid: father, roleId: 4, actor: 'owner' });
    const posthumous = createEvent(w, { eventTypeId: 1, date: year(1744), actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: posthumous, personGuid: father, roleId: 2, actor: 'owner' });
    const undated = createEvent(w, { eventTypeId: 1, actor: 'owner' }).guid;
    addParticipant(w, { eventGuid: undated, personGuid: father, roleId: 2, actor: 'owner' });
    expect(eOrds(w, father).map((r) => r.e_id)).toEqual([undated, death, posthumous].map((g) => idOf(w, g)));
  });

  it('e_ord: a date change re-places the event only when it is out of order; clearing a date never moves it', async () => {
    const w = await setup();
    const p = person(w, 1);
    const [a, b, c] = [1800, 1850, 1900].map((y) => createEvent(w, { eventTypeId: 5, date: year(y), actor: 'owner' }).guid) as [string, string, string];
    for (const e of [a, b, c]) addParticipant(w, { eventGuid: e, personGuid: p, roleId: 26, actor: 'owner' });
    setEventDate(w, { guid: b, date: year(1820), actor: 'owner' });
    expect(eOrds(w, p).map((r) => r.e_ord)).toEqual([1, 2, 3]);
    roundTrip(w, () => setEventDate(w, { guid: a, date: year(1950), actor: 'owner' }));
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([b, c, a].map((g) => idOf(w, g)));
    setEventDate(w, { guid: b, date: null, actor: 'owner' });
    expect(eOrds(w, p).map((r) => r.e_id)).toEqual([b, c, a].map((g) => idOf(w, g)));
  });
});

describe('setParent (Genery person card «Отец»/«Мать»)', () => {
  it('creates the Birth implicitly (de NULL), adds child and parent, logs a save of the child only', async () => {
    const w = await setup();
    const [child, father, mother] = [person(w, 1), person(w, 1), person(w, 2)];
    const op = roundTrip(w, () => setParent(w, { childGuid: child, parentGuid: father, parent: 'father', actor: 'owner' }));
    expect(op).not.toBeNull();
    const birth = rows<{ e_id: number }>(w, 'SELECT e_id FROM EventDetails WHERE p_id = ? AND er_id = 1', idOf(w, child))[0]!.e_id;
    expect(rows(w, 'SELECT de FROM Recs WHERE rec_table = 7 AND rec_id = ?', birth)).toEqual([{ de: null }]);
    expect(rows(w, 'SELECT action FROM Log WHERE rec_table = 7 AND rec_id = ?', birth)).toEqual([{ action: null }]);
    expect(rows(w, 'SELECT action FROM Log WHERE rec_table = 13 AND rec_id = ? ORDER BY id', idOf(w, child))).toEqual([
      { action: null },
      { action: 1 },
    ]);
    expect(rows(w, 'SELECT COUNT(*) AS n FROM Log WHERE rec_table = 13 AND rec_id = ?', idOf(w, father))).toEqual([{ n: 1 }]);
    setParent(w, { childGuid: child, parentGuid: mother, parent: 'mother', actor: 'owner' });
    expect(rows(w, 'SELECT er_id, p_ord FROM EventDetails WHERE e_id = ? ORDER BY p_ord', birth)).toEqual([
      { er_id: 1, p_ord: 1 },
      { er_id: 2, p_ord: 2 },
      { er_id: 3, p_ord: 3 },
    ]);
    expect(setParent(w, { childGuid: child, parentGuid: father, parent: 'father', actor: 'owner' })).toBeNull();
    expect(() => setParent(w, { childGuid: child, parentGuid: person(w, 2), parent: 'father', actor: 'owner' })).toThrow(WorkspaceError);
  });
});

describe('Recs.de and Log on create (Genery cards)', () => {
  it('a new person and a new event get de = di and only the insert Log row', async () => {
    const w = await setup();
    const p = createPerson(w, { sex: 1, surname: 'Новиков', actor: 'owner' }).guid;
    const e = createEvent(w, { eventTypeId: 5, date: year(1900), actor: 'owner' }).guid;
    for (const [t, g] of [[13, p], [7, e]] as const) {
      expect(rows(w, 'SELECT de = di AS same FROM Recs WHERE rec_table = ? AND rec_id = ?', t, idOf(w, g))).toEqual([{ same: 1 }]);
      expect(rows(w, 'SELECT action FROM Log WHERE rec_table = ? AND rec_id = ?', t, idOf(w, g))).toEqual([{ action: null }]);
    }
  });
});
