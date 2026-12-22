import { existsSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyEdits } from '../../src/core/edit/apply-edits.ts';
import { createEmptyFile, readSnapshot } from '../../src/core/edit/files.ts';
import { lockPathFor } from '../../src/core/atdb/genery-lock.ts';
import { closeFile, openFile, saveFile } from '../../src/core/workspace/session.ts';
import { undo } from '../../src/core/workspace/workspace.ts';
import { parseGDate } from '../../src/core/atdb/dates.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F } from '../../src/model/fields.ts';
import { buildModel } from '../../src/model/model.ts';
import type { Model } from '../../src/model/model.ts';
import { makeTempDir } from '../helpers/fixtures.ts';

const EMPTY = new URL('../../assets/empty.atdb', import.meta.url).pathname;
const text = (target: string, field: number, value: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text: value } });
const read = (file: string): Model => buildModel(readSnapshot(file, file).layer);

/** The main scenario on a tree of our own, so that it is covered without any file made by Genery. */
describe('a new tree: open, edit, save into the same file, reopen, undo', () => {
  it('keeps every step', async () => {
    const file = join(await makeTempDir(), 'tree.atdb');
    await createEmptyFile(EMPTY, file);
    const first = await openFile(file);
    expect(existsSync(lockPathFor(file))).toBe(true);
    applyEdits(first.ws, {
      summary: 'family',
      edits: [
        { op: 'create', ref: 'dad', table: 'person', cols: { sex: 1 } }, text('$dad', F.Name, 'Макар'), text('$dad', F.Surname, 'Снежков'),
        { op: 'create', ref: 'kid', table: 'person', cols: { sex: 2 } }, text('$kid', F.Name, 'Анна'),
        { op: 'create', ref: 'b', table: 'event', cols: { eventType: 1 } },
        { op: 'join', event: '$b', person: '$kid', role: 1 }, { op: 'join', event: '$b', person: '$dad', role: 2 },
        { op: 'set', target: '$b', field: F.EventDate, value: { kind: 'date', date: parseGDate('ju:1877-04-12') } },
      ],
    });
    expect(read(file).persons.size).toBe(0); // nothing reaches the file before saving
    await saveFile(file);
    await copyFile(file, `${file}.copy`);

    const m = read(file);
    const [dad, kid] = [...m.persons.keys()] as [number, number];
    expect([m.surname(dad), m.givenName(kid), m.father(kid), m.children(dad)]).toEqual(['Снежков', 'Анна', dad, [kid]]);
    expect(m.eventDate(m.birthEvent(kid)!)).toMatchObject({ calendar: 1, first: { d: 12, m: 4, y: 1877 } });

    const { opId } = applyEdits(first.ws, { summary: 'rename', edits: [text(m.persons.get(dad)!.meta.guid, F.Name, 'Лука')] });
    await saveFile(file);
    expect([read(file).givenName(dad), read(`${file}.copy`).givenName(dad)]).toEqual(['Лука', 'Макар']);
    expect(existsSync(`${file}.bak`)).toBe(true);
    undo(first.ws, opId!, 'owner');
    await saveFile(file);
    expect(read(file).givenName(dad)).toBe('Макар');
    await closeFile(file);
    expect(existsSync(lockPathFor(file))).toBe(false);
  });
});
