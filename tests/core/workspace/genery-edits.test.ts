import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { setParent } from '../../../src/core/workspace/ops-event.ts';
import { deletePerson } from '../../../src/core/workspace/ops-person.ts';
import { createWorkspace } from '../../../src/core/workspace/workspace.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { editPicture, guidIn } from '../../helpers/genery-compare.ts';

/**
 * Edits made in Genery 6.4.2's window on copies of its Pushkin sample (plus a few persons made
 * by Rodoslov), each with the file saved before the edit. We replay the same edit through our
 * ops on the "before" file and compare both results table by table, Recs.de and Log included.
 */
const DIR = resolve(import.meta.dirname, '../../fixtures/genery');
const file = (n: string): string => join(DIR, n);

async function replay(before: string, edit: (ws: Awaited<ReturnType<typeof createWorkspace>>) => void): Promise<string> {
  const ws = await createWorkspace(before, join(await makeTempDir(), 'r.rodoslov'));
  edit(ws);
  return ws.workFile;
}

describe('edit2: Genery deleted person 40, then gave person 41 a father (person 15) on 41\'s card', () => {
  const before = file('edit2-before.atdb');

  it('our deletePerson + setParent write the same rows, positions, Recs.de and Log rows', async () => {
    const work = await replay(before, (ws) => {
      deletePerson(ws, { guid: guidIn(before, 13, 40), actor: 'owner' });
      setParent(ws, { childGuid: guidIn(before, 13, 41), parentGuid: guidIn(before, 13, 15), parent: 'father', actor: 'owner' });
    });
    const genery = editPicture(before, file('edit2.atdb'));
    const ours = editPicture(before, work);
    expect(ours.tables).toEqual(genery.tables);
    expect(ours.recs).toEqual(genery.recs);
    expect(ours.oldLogKept && genery.oldLogKept).toBe(true);
    // Genery saved the child's card twice (7 s before the Birth event appeared, and after);
    // our setParent is one card save. Everything else matches row for row.
    expect(genery.newLog).toEqual(['7|139|2|Проживание, 1900', '13|40|2|NULL', '13|41|1|NULL', '7|139|NULL|NULL', '13|41|1|NULL']);
    expect(ours.newLog).toEqual(['7|139|2|Проживание, 1900', '13|40|2|NULL', '7|139|NULL|NULL', '13|41|1|NULL']);
  });

  it('the father\'s new undated Birth goes before his 1743 death (e_ord 4, death shifts to 5)', async () => {
    const work = await replay(before, (ws) => {
      deletePerson(ws, { guid: guidIn(before, 13, 40), actor: 'owner' });
      setParent(ws, { childGuid: guidIn(before, 13, 41), parentGuid: guidIn(before, 13, 15), parent: 'father', actor: 'owner' });
    });
    const order = (path: string): string[] =>
      editPicture(before, path).tables.EventDetails!.filter((r) => r.split('|')[1] === '15');
    expect(order(work)).toEqual(order(file('edit2.atdb')));
  });
});

describe('edit3: Genery deleted person 42, one of two «Участник» of a «Проживание»', () => {
  const before = file('edit3-before.atdb');

  it('the event stays with the other participant; only the person delete is logged', async () => {
    const work = await replay(before, (ws) => deletePerson(ws, { guid: guidIn(before, 13, 42), actor: 'owner' }));
    const genery = editPicture(before, file('edit3.atdb'));
    const ours = editPicture(before, work);
    expect(ours.tables).toEqual(genery.tables);
    expect(ours.recs).toEqual(genery.recs);
    expect(ours.oldLogKept && genery.oldLogKept).toBe(true);
    expect(genery.newLog).toEqual(['13|42|2|NULL']);
    expect(ours.newLog).toEqual(genery.newLog);
  });
});
