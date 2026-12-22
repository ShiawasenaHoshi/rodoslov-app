import { join } from 'node:path';
import { parseGDate } from '../../src/core/atdb/dates.ts';
import { applyEdits } from '../../src/core/edit/apply-edits.ts';
import { createEmptyFile, readSnapshot } from '../../src/core/edit/files.ts';
import { openFile } from '../../src/core/workspace/session.ts';
import type { Edit } from '../../src/model/edits.ts';
import { F } from '../../src/model/fields.ts';
import { buildModel } from '../../src/model/model.ts';
import type { Model } from '../../src/model/model.ts';
import { sampleTree, makeTempDir } from '../helpers/fixtures.ts';

const EMPTY = new URL('../../assets/empty.atdb', import.meta.url).pathname;

export interface PersonSpec { sex?: 1 | 2; name?: string; surname?: string; birthSurname?: string; patronymic?: string }
/** [role, person key] pairs; the date uses the CLI syntax of `parseGDate`. */
export interface EventSpec { type: number; who: [number, string][]; date?: string; place?: string }
export interface Built { m: Model; id: (key: string) => number; key: (id: number) => string }

export const str = (target: string, field: number, text: string): Edit => ({ op: 'set', target, field, value: { kind: 'str', text } });
export const birth = (child: string, father: string | null, mother: string | null, date?: string): EventSpec => ({
  type: 1, who: [[1, child], ...(father ? [[2, father] as [number, string]] : []), ...(mother ? [[3, mother] as [number, string]] : [])], ...(date ? { date } : {}),
});
export const wedding = (h: string, w: string, date?: string): EventSpec => ({ type: 3, who: [[5, h], [6, w]], ...(date ? { date } : {}) });
export const death = (p: string, date?: string): EventSpec => ({ type: 2, who: [[4, p]], ...(date ? { date } : {}) });

/** Writes a small family through the real edit path and reads it back as a Model. */
export async function build(people: Record<string, PersonSpec>, events: EventSpec[], extra: Edit[] = []): Promise<Built> {
  const file = join(await makeTempDir(), 'new.atdb');
  await createEmptyFile(EMPTY, file);
  const { ws } = await openFile(file);
  const edits: Edit[] = [];
  for (const [k, p] of Object.entries(people)) {
    edits.push({ op: 'create', ref: k, table: 'person', cols: { sex: p.sex ?? null } }, str(`$${k}`, F.Name, p.name ?? k));
    if (p.surname) edits.push(str(`$${k}`, F.Surname, p.surname));
    if (p.birthSurname) edits.push(str(`$${k}`, F.BirthSurname, p.birthSurname));
    if (p.patronymic) edits.push(str(`$${k}`, F.Patronymic, p.patronymic));
  }
  events.forEach((e, i) => {
    edits.push({ op: 'create', ref: `e${i}`, table: 'event', cols: { eventType: e.type } });
    for (const [role, who] of e.who) edits.push({ op: 'join', event: `$e${i}`, person: `$${who}`, role });
    if (e.date) edits.push({ op: 'set', target: `$e${i}`, field: F.EventDate, value: { kind: 'date', date: parseGDate(e.date) } });
    if (e.place) edits.push({ op: 'set', target: `$e${i}`, field: F.EventPlace, value: { kind: 'link', to: e.place } });
  });
  // places and sources first: events may point to them
  const refs = applyEdits(ws, { summary: 'test', edits: [...extra.filter((x) => x.op === 'create'), ...edits, ...extra.filter((x) => x.op !== 'create')] }).refs;
  const m = buildModel(readSnapshot(file, ws.workFile).layer);
  const id = (k: string): number => m.meta(refs[k]!)!.recId;
  const keys = new Map(Object.keys(people).map((k) => [id(k), k]));
  return { m, id, key: (x) => keys.get(x) ?? String(x) };
}
export const pushkin = (): Model => buildModel(readSnapshot(sampleTree(), sampleTree()).layer);
