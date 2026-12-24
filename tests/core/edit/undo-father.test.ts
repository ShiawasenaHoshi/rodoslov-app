import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORK_FILE } from '../../../src/core/workspace/workspace.ts';
import { sidecarFor } from '../../../src/core/workspace/session.ts';
import type { Edit } from '../../../src/model/edits.ts';
import { dumpDatabase } from '../../helpers/db-dump.ts';
import { makeTempDir } from '../../helpers/fixtures.ts';
import { inventedTree } from '../../helpers/invented.ts';

type Ids = Record<string, string>;
const man = (ref: string): Edit => ({ op: 'create', table: 'person', ref, cols: { sex: 1 } });
const father = (child: string, parent: string | null): Edit => ({ op: 'setParent', which: 'father', child, parent });

/*
 * The father's participation is the last row of EventDetails, so replacing him gives its id to the new one.
 * What else took a Recs row, and when, decides which rows of Recs are reused.
 */
const CASES: [string, (i: Ids) => Edit[][]][] = [
  ['an existing father, nothing else touched', (i) => [[father(i.fekla!, i.ivan2!)]]],
  ['a person added before the replacement', (i) => [[man('n')], [father(i.fekla!, i.ivan2!)]]],
  ['a father created in the same batch', (i) => [[man('n'), father(i.fekla!, '$n')]]],
  ['two new fathers one after another', (i) => [[man('n'), father(i.fekla!, '$n')], [man('m'), father(i.fekla!, '$m')]]],
  ['the father cleared, then created and set in one batch', (i) => [[father(i.fekla!, null), man('n'), father(i.fekla!, '$n')]]],
  ['the father cleared and a person created in one batch', (i) => [[father(i.fekla!, null), man('n')]]],
  ['a father with a new birth of another child in the same batch', (i) => [[father(i.fekla!, null), man('n'), father('$n', i.ivan1!), father(i.fekla!, '$n')]]],
];

describe('undo of a replaced father', () => {
  it.each(CASES)('%s', async (_name, make) => {
    const { d, ids, file } = await inventedTree(await makeTempDir());
    const work = join(sidecarFor(file), WORK_FILE);
    await d.apply({ summary: 'first father', edits: [father(ids.fekla!, ids.ivan1!)] });
    const states = [dumpDatabase(work)];
    for (const edits of make(ids)) {
      await d.apply({ summary: 'replace', edits });
      states.push(dumpDatabase(work));
    }
    // Twice, so that a redo is undone as well.
    for (let round = 0; round < 2; round++) {
      for (let n = states.length - 2; n >= 0; n--) { await d.undo(); expect(dumpDatabase(work)).toBe(states[n]); }
      for (let n = 1; n < states.length; n++) { await d.redo(); expect(dumpDatabase(work)).toBe(states[n]); }
    }
  });
});
